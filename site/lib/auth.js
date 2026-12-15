import {createHmac, randomBytes} from 'node:crypto'
import {createRemoteJWKSet, decodeJwt, decodeProtectedHeader, EncryptJWT, jwtDecrypt, jwtVerify} from 'jose'

// This service knows a website profile only. The coordinator has no endpoint
// that accepts a website session or an identity provider token as a machine grant.
const google=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const session='__Host-luma', challenge='__Host-luma-challenge'
const lifetime=8*3600, ttl=600
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

// Whitelist fields separately from server settings. Never expose a privileged key
// or allow a browser-supplied destination for verification requests.
export function publicSupabase(value){
  if(typeof value?.url!=='string' || !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.supabase\.co$/.test(value.url) ||
     typeof value.publishableKey!=='string' || !/^sb_publishable_[A-Za-z0-9_-]{8,128}$/.test(value.publishableKey)) return null
  return {url:value.url,publishableKey:value.publishableKey,passkeys:value.passkeys===true,
    google:value.google===true,email:value.email===true,
    ...(value.signup===false?{signup:false}:{}),...(value.recovery===false?{recovery:false}:{})}
}
function settings({clientId,secret,supabase}){
  const key=Buffer.from(secret||'','base64url'), project=publicSupabase(supabase)
  const enabled=key.length===32 && (supabase==null ?
    /^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId) : !!project)
  return {key,project,enabled}
}
function namespace(project){return 'supabase:'+new URL(project.url).hostname.split('.')[0]+':'}
// Domain separation keeps the browser wrapping key independent of session
// encryption and inbox proofs. The pinned issuer and verified subject survive
// a fresh login. An email address is never sufficient to recover a pairing.
function rememberKey(key,origin,project,active){
  const root=createHmac('sha256',key).update('luma.workspace.remember.v1').digest()
  const subject=active.sub.slice(namespace(project).length)
  return createHmac('sha256',root)
    .update(JSON.stringify([origin,project.url+'/auth/v1',subject])).digest('base64url')
}

function cookie(name,value='',seconds=0){
  return `${name}=${value}; Max-Age=${seconds}; HttpOnly; Secure; Path=/; SameSite=Lax`
}
function field(req,name){
  return (req.headers.cookie||'').split(';').map(p=>p.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)
}
function reply(res,status,json){res.statusCode=status;res.end(JSON.stringify(json))}

async function decryptCookie(req,name,key,origin){
  const token=field(req,name)
  if(!token||token.length>3800) return
  try{
    return (await jwtDecrypt(token,key,{keyManagementAlgorithms:['dir'],contentEncryptionAlgorithms:['A256GCM'],
      issuer:origin,audience:name,requiredClaims:['iat','exp']})).payload
  }catch{return}
}

async function activeSession(req,{key,project,enabled},origin){
  if(!enabled) return
  const active=await decryptCookie(req,session,key,origin)
  if(typeof active?.sub!=='string' || !active.sub || active.sub.length>255) return
  if(active.provider==='supabase'){
    if(!project || !active.sub.startsWith(namespace(project)) ||
       !uuid.test(active.sub.slice(namespace(project).length))) return
  }else if((active.provider && active.provider!=='google') || active.sub.startsWith('supabase:')) return
  // Legacy Google profiles have no provider field. Honor their original expiry
  // and binding without linking them to a new identity by email.
  return active
}

// Never accept a provider token or a challenge cookie as a website session.
export async function signedInSubject(req,options){
  return (await activeSession(req,settings(options),options.origin))?.sub
}

async function supabaseLogin(body,nonce,project){
  const jwt=body?.accessToken
  if(body?.nonce!==nonce || typeof jwt!=='string' || jwt.length>10000 ||
     Object.keys(body).length!==2 || !Object.hasOwn(body,'nonce') || !Object.hasOwn(body,'accessToken') ||
     !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) throw new Error()
  // Unverified claims are only early rejection checks. The configured Auth
  // service must authenticate this exact token and return a confirmed user.
  const p=decodeJwt(jwt), now=Math.floor(Date.now()/1000)
  const audience=Array.isArray(p.aud) && p.aud.length===1 ? p.aud[0] : p.aud
  if(!['ES256','RS256','HS256'].includes(decodeProtectedHeader(jwt).alg) ||
     p.iss!==project.url+'/auth/v1' || audience!=='authenticated' || p.role!=='authenticated' ||
     p.is_anonymous!==false || typeof p.sub!=='string' || !uuid.test(p.sub) ||
     typeof p.session_id!=='string' || !uuid.test(p.session_id) ||
     !Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp) || p.exp<=p.iat ||
     p.iat>now+10 || p.iat<now-ttl || p.exp<=now) throw new Error()
  const response=await fetch(project.url+'/auth/v1/user',{
    method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),
    headers:{apikey:project.publishableKey,Authorization:'Bearer '+jwt,Accept:'application/json'}
  })
  if(response.status!==200 || response.redirected) throw new Error()
  const user=await response.json()
  const confirmed=Date.parse(user?.email_confirmed_at)
  if(user?.id!==p.sub || user.aud!=='authenticated' || user.role!=='authenticated' ||
     user.is_anonymous!==false || typeof user.email!=='string' || user.email.length>320 ||
     !/^[^\s@]+@[^\s@]+$/.test(user.email) || user.email!==p.email ||
     typeof user.email_confirmed_at!=='string' || !Number.isFinite(confirmed) ||
     confirmed>Date.now()+10000 || p.exp<=Date.now()/1000) throw new Error()
  const display=user.user_metadata?.full_name || user.user_metadata?.name
  const name=typeof display==='string' && display.trim() ? display.trim().slice(0,100) : user.email
  return {provider:'supabase',sub:namespace(project)+user.id,email:user.email,name}
}

export function identity({clientId,secret,supabase,sync=false,keys=google,origin='https://luma.kaikoh.io'}){
  const config=settings({clientId,secret,supabase})
  const {key,project,enabled}=config
  const seal=(payload,purpose,seconds)=>new EncryptJWT(payload)
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience(purpose)
    .setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+seconds).encrypt(key)
  const read=(req,name)=>decryptCookie(req,name,key,origin)
  const profile=({email,name})=>({name,email})
  return async function handler(req,res){
    res.setHeader('Content-Type','application/json; charset=utf-8')
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('Vary','Cookie, Origin')
    const error=(code,message)=>reply(res,code,{error:message})
    if(req.headers.host!==new URL(origin).host ||
       (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) ||
       ((req.method!=='GET' || req.headers.origin!==undefined) && req.headers.origin!==origin)) return error(403,'Use the Luma website.')
    if(req.method==='DELETE'){
      res.setHeader('Set-Cookie',[cookie(session),cookie(challenge)])
      return reply(res,200,{ok:true})
    }
    if(!enabled) return req.method==='GET'?reply(res,200,{user:null}):error(503,'Sign-in is unavailable.')
    if(req.method==='GET'){
      const active=await activeSession(req,config,origin)
      if(active){
        const workspace=req.headers['x-luma-workspace']==='1'
        const remember=workspace && sync && req.headers['x-luma-remember']==='1' &&
          (req.headers['sec-fetch-site']==='same-origin' || req.headers.origin===origin) &&
          project && active.provider==='supabase' && typeof active.binding==='string' && /^[\w-]{43}$/.test(active.binding)
        return reply(res,200,{user:profile(active),
          ...(project?{provider:active.provider||'google',supabase:project}:{}),
          ...(workspace?{binding:active.binding,sync}:{}),
          ...(remember?{rememberKey:rememberKey(key,origin,project,active)}:{})})
      }
      let {nonce}=await read(req,challenge)||{}
      if(!nonce){
        nonce=randomBytes(32).toString('base64url')
        res.setHeader('Set-Cookie',cookie(challenge,await seal({nonce},challenge,ttl),ttl))
      }
      return reply(res,200,{user:null,nonce,...(project?{supabase:project}:{clientId})})
    }
    if(req.method!=='POST') return error(405,'Unsupported method.')
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return error(415,'Send JSON.')
    if(Number(req.headers['content-length'])>12288) return error(413,'Request too large.')
    try{
      const {nonce}=await read(req,challenge)||{}
      if(!nonce) return error(401,'Refresh the page and try again.')
      const complete=async account=>{
        const token=await seal({...account,binding:randomBytes(32).toString('base64url')},session,lifetime)
        res.setHeader('Set-Cookie',[cookie(challenge),cookie(session,token,lifetime)])
        return reply(res,200,{user:profile(account),...(project?{provider:account.provider,supabase:project}:{})})
      }
      if(project) return await complete(await supabaseLogin(req.body,nonce,project))
      const jwt=req.body?.credential
      if(typeof jwt!=='string'||jwt.length>10000) return error(401,'Refresh the page and try again.')
      const {payload:p}=await jwtVerify(jwt,keys,{
        issuer:['accounts.google.com','https://accounts.google.com'],audience:clientId,
        algorithms:['RS256'],maxTokenAge:'10m',clockTolerance:10,requiredClaims:['exp','iat','sub','nonce']
      })
      if(p.nonce!==nonce || p.aud!==clientId || (p.azp && p.azp!==clientId) ||
         typeof p.sub!=='string' || !p.sub || p.sub.length>255 || p.email_verified!==true ||
         typeof p.email!=='string' || !p.email || p.email.length>320) throw new Error()
      return await complete({email:p.email,name:typeof p.name==='string'?p.name.slice(0,100):p.email,sub:p.sub})
    }catch{
      return error(401,(project?'Sign-in':'Google sign-in')+' could not be verified. Refresh and try again.')
    }
  }
}

import {hostedPassport} from '../public/passport-session.js'
import {createHash, createHmac, randomBytes} from 'node:crypto'
import {createRemoteJWKSet, decodeJwt, decodeProtectedHeader, EncryptJWT, jwtDecrypt, jwtVerify} from 'jose'

// This service knows a website profile only. The coordinator has no endpoint
// that accepts a website session or an identity provider token as a machine grant.
const google=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const session='__Host-luma', challenge='__Host-luma-challenge'
const renewal='__Host-luma-renewal', renewalAge=30*86400, renewalWindow=60
const aclCookies=['__Host-luma-acl','__Host-luma-acl-1','__Host-luma-acl-2']
const partSize=3500
const lifetime=8*3600, ttl=600
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

// A person who has just signed in is fresh for five minutes. Only signedInAt says when that was.
export const freshSignIn=(signedInAt,now)=>Number.isFinite(signedInAt) && signedInAt<=now && now-signedInAt<=300000

// The tokens that left this portal, by digest, until each ends. The signed part is kept beside the whole token,
// because one signature can be written in more than one way.
const given=new Map()
const digests=jwt=>[jwt,jwt.slice(0,jwt.lastIndexOf('.'))].map(part=>createHash('sha256').update(part).digest('hex'))
export function handedOut(jwt){
  let until
  try{until=decodeJwt(jwt).exp*1000}catch{return} // What is no token cannot be posted as a sign-in.
  for(const [id,end] of given) if(end<=Date.now()) given.delete(id)
  for(const id of digests(jwt)) given.set(id,until)
}
// An old token posted again, or one that was handed out, is no sign-in. This can only refuse.
function justIssued(jwt){
  const age=Date.now()/1000-decodeJwt(jwt).iat
  return age<=300 && age>=-60 && !digests(jwt).some(id=>given.get(id)>Date.now())
}

// Whitelist fields separately from server settings. Never expose a privileged key
// or allow a browser-supplied destination for verification requests.
export function publicSupabase(value){
  if(typeof value?.url!=='string' || !/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.supabase\.co$/.test(value.url) ||
     typeof value.publishableKey!=='string' || !/^sb_publishable_[A-Za-z0-9_-]{8,128}$/.test(value.publishableKey)) return null
  const {passportClientId}=value
  if(passportClientId!==undefined && (typeof passportClientId!=='string' || !uuid.test(passportClientId))) return null
  return {url:value.url,publishableKey:value.publishableKey,passkeys:value.passkeys===true,
    google:value.google===true,email:value.email===true,
    ...(passportClientId?{passportClientId}:{}),
    ...(value.signup===false?{signup:false}:{}),...(value.recovery===false?{recovery:false}:{})}
}
// Only an operator-verified one-to-one move between projects can preserve
// the original Luma identity. Keep this mapping out of the public settings.
function preservedSubjects(supabase,project){
  if(!supabase || (!Object.hasOwn(supabase,'preservedSubjects') && !Object.hasOwn(supabase,'preservedFor'))) return
  const input=supabase.preservedSubjects
  const invalid=()=>{throw Error('Invalid preserved Supabase identities. Check the destination and one-to-one account mapping.')}
  if(!project || supabase.preservedFor!==project.url || !input || typeof input!=='object' ||
     ![Object.prototype,null].includes(Object.getPrototypeOf(input))) invalid()
  const subjects=new Map(),prior=new Set(),prefix=namespace(project)
  for(const [id,sub] of Object.entries(input)){
    const old=typeof sub==='string' && /^supabase:([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?):(.+)$/.exec(sub)
    if(!uuid.test(id) || !old || !uuid.test(old[2]) || sub.startsWith(prefix) || prior.has(sub)) invalid()
    prior.add(sub)
    subjects.set(prefix+id,sub)
  }
  if(!subjects.size) invalid()
  return subjects
}
function settings({clientId,secret,supabase}){
  const key=Buffer.from(secret||'','base64url'), project=publicSupabase(supabase)
  const enabled=key.length===32 && (supabase==null ?
    /^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId) : !!project)
  return {key,project,enabled,acl:supabase?.acl===true,subjects:preservedSubjects(supabase,project)}
}
function namespace(project){return 'supabase:'+new URL(project.url).hostname.split('.')[0]+':'}
const workspaceSubject=(config,sub)=>config.subjects?.get(sub) ?? sub
// Require a new login when a mapping is added, replaced or removed. The
// identity cookie and ACL proof always name the actual verified login.
function migrationBinding({key,subjects},sub){
  const old=subjects?.get(sub)
  if(old) return createHmac('sha256',key).update('luma.workspace.migration.v1')
    .update(JSON.stringify([sub,old])).digest('base64url')
}
// Domain separation keeps the browser wrapping key independent of session
// encryption and inbox proofs. The pinned issuer and verified subject survive
// a fresh login. An email address is never sufficient to recover a pairing.
function rememberKey(key,origin,project,active){
  const root=createHmac('sha256',key).update('luma.workspace.remember.v1').digest()
  const subject=active.sub.slice(namespace(project).length)
  return createHmac('sha256',root)
    .update(JSON.stringify([origin,project.url+'/auth/v1',subject])).digest('base64url')
}
// A pool follows the verified account across fresh sign-ins. Keep this key
// separate from browser-only storage, cookie encryption and routing proofs.
function poolKey(key,origin,sub){
  return createHmac('sha256',key).update('luma.workspace.pools.v1')
    .update(JSON.stringify([origin,sub])).digest('base64url')
}

function cookie(name,value='',seconds=0){
  return `${name}=${value}; Max-Age=${seconds}; HttpOnly; Secure; Path=/; SameSite=Lax`
}
function field(req,name){
  return (req.headers.cookie||'').split(';').map(p=>p.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)
}
function reply(res,status,json){res.statusCode=status;res.end(JSON.stringify(json))}

async function decryptCookie(req,name,key,origin,parts=1){
  if(!Number.isInteger(parts) || parts<1 || parts>aclCookies.length) return
  const chunks=name===aclCookies[0]?aclCookies.slice(0,parts).map(k=>field(req,k)):[field(req,name)]
  if(chunks.some(c=>!c||c.length>3800)) return
  try{
    return (await jwtDecrypt(chunks.join(''),key,{keyManagementAlgorithms:['dir'],contentEncryptionAlgorithms:['A256GCM'],
      issuer:origin,audience:name,requiredClaims:['iat','exp']})).payload
  }catch{return}
}

async function activeSession(req,config,origin){
  const {key,project,enabled,acl,subjects}=config
  if(!enabled) return
  const active=await decryptCookie(req,session,key,origin)
  if(typeof active?.sub!=='string' || !active.sub || active.sub.length>255) return
  if(active.provider==='supabase'){
    if(!project || !active.sub.startsWith(namespace(project)) ||
       !uuid.test(active.sub.slice(namespace(project).length))) return
  }else if(subjects || (active.provider && active.provider!=='google') || active.sub.startsWith('supabase:')) return
  if(active.migration!==migrationBinding(config,active.sub)) return
  if(acl){
    if(active.provider!=='supabase' || !Number.isInteger(active.parts) ||
       typeof active.binding!=='string' || !/^[\w-]{43}$/.test(active.binding)) return
    const proof=await decryptCookie(req,aclCookies[0],key,origin,active.parts)
    if(!proof || proof.sub!==active.sub || proof.binding!==active.binding || proof.exp!==active.exp ||
       typeof proof.jwt!=='string' || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(proof.jwt)) return
    return {...active,jwt:proof.jwt}
  }
  // Legacy Google profiles are eligible only on portals without Supabase ACLs.
  return active
}

// Never accept a provider token or a challenge cookie as a website session.
export async function signedInSubject(req,options){
  return (await activeSession(req,settings(options),options.origin))?.sub
}

export async function workspaceSession(req,options){
  const config=settings(options)
  const s=await activeSession(req,config,options.origin)
  if(typeof s?.binding==='string' && /^[\w-]{43}$/.test(s.binding))
    return {sub:workspaceSubject(config,s.sub),binding:s.binding,email:s.email,name:s.name,expires:s.exp*1000,signedInAt:s.signedInAt,...(config.acl?{jwt:s.jwt,universeScope:config.project.url+'/auth/v1/'+s.sub.slice(namespace(config.project).length)}:{})}
}

export async function universeSession(req,options){
  const config=settings(options)
  if(!config.acl) return
  const s=await activeSession(req,config,options.origin)
  if(s?.jwt) return {project:config.project,subject:s.sub.slice(namespace(config.project).length),jwt:s.jwt}
}

const refreshToken=value=>typeof value==='string' && value.length>0 && value.length<=1800 && /^[!-~]+$/.test(value)

async function supabaseAccount(jwt,project,expected){
  if(typeof jwt!=='string' || jwt.length>10000 ||
     !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) throw new Error()
  // Unverified claims are only early rejection checks. The configured Auth
  // service must authenticate this exact token and return a confirmed user.
  const p=decodeJwt(jwt), now=Math.floor(Date.now()/1000)
  const audience=Array.isArray(p.aud) && p.aud.length===1 ? p.aud[0] : p.aud
  if(!['ES256','RS256','HS256'].includes(decodeProtectedHeader(jwt).alg) ||
     (p.client_id!==undefined && p.client_id!==project.passportClientId) ||
     p.iss!==project.url+'/auth/v1' || audience!=='authenticated' || p.role!=='authenticated' ||
     p.is_anonymous!==false || typeof p.sub!=='string' || !uuid.test(p.sub) ||
     typeof p.session_id!=='string' || !uuid.test(p.session_id) ||
     !Number.isSafeInteger(p.iat) || !Number.isSafeInteger(p.exp) || p.exp<=p.iat ||
     p.iat>now+10 || p.iat<now-ttl || p.exp<=now) throw new Error()
  if(expected && (p.client_id!==project.passportClientId ||
     namespace(project)+p.sub!==expected.sub || p.session_id!==expected.providerSession)) return null
  const response=await fetch(project.url+'/auth/v1/user',{
    method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(expected?3500:5000),
    headers:{apikey:project.publishableKey,Authorization:'Bearer '+jwt,Accept:'application/json'}
  })
  if(response.status!==200 || response.redirected) {
    if(expected && (response.status===401 || response.status===403)) return null
    throw new Error()
  }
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

async function rotatePassport(project,saved){
  const response=await fetch(project.url+'/auth/v1/oauth/token',{
    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3500),
    headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},
    body:new URLSearchParams({grant_type:'refresh_token',client_id:project.passportClientId,refresh_token:saved.refresh})
  })
  if(response.status===400 || response.status===401 || response.status===403) return null
  if(!response.ok || response.redirected) throw new Error()
  const {access_token:jwt,refresh_token:refresh=saved.refresh}=await response.json()
  if(!refreshToken(refresh)) throw new Error()
  const account=await supabaseAccount(jwt,project,saved)
  return account && {account,jwt,refresh}
}

// The encrypted ACL session holds the verified user token. Method status
// is optional and must never block signing in or opening a workspace.
export async function signInMethods(project,active){
  if(!active.jwt) return null
  try{
    const response=await fetch(project.url+'/rest/v1/rpc/kaikoh_sign_in_methods',{
      method:'POST',body:'{}',redirect:'error',credentials:'omit',cache:'no-store',
      signal:AbortSignal.timeout(3500),headers:{apikey:project.publishableKey,
        Authorization:'Bearer '+active.jwt,'Content-Type':'application/json',Accept:'application/json'}
    })
    if(!response.ok || response.redirected) return null
    const {passkey,password,google}=await response.json() ?? {}
    if(active.exp<=Date.now()/1000 || ![passkey,password,google].every(value=>typeof value==='boolean')) return null
    return {passkey,password,google}
  }catch{return null}
}

export function identity({clientId,secret,supabase,sync=false,keys=google,origin='https://luma.kaikoh.io'}){
  const config=settings({clientId,secret,supabase})
  const {key,project,enabled}=config
  const seal=(payload,purpose,seconds,until=Math.floor(Date.now()/1000)+seconds)=>new EncryptJWT(payload)
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience(purpose)
    .setIssuedAt().setExpirationTime(until).encrypt(key)
  const read=(req,name)=>decryptCookie(req,name,key,origin)
  const canRenew=enabled && config.acl && !!project?.passportClientId
  const nearlyExpired=active=>!active || active.exp<=Math.floor(Date.now()/1000)+renewalWindow
  async function renewalSession(req,active){
    if(!canRenew || !field(req,renewal)) return
    const saved=await read(req,renewal)
    if(saved?.client!==project.passportClientId || saved?.issuer!==project.url ||
       !refreshToken(saved.refresh) || !uuid.test(saved.providerSession) ||
       typeof saved.sub!=='string' || !saved.sub.startsWith(namespace(project)) ||
       !/^[\w-]{43}$/.test(saved.binding) || saved.migration!==migrationBinding(config,saved.sub) ||
       (active && (active.sub!==saved.sub || active.binding!==saved.binding))) return
    return saved
  }
  async function aclSession(account,jwt,binding,refresh){
    const migration=migrationBinding(config,account.sub)
    const now=Math.floor(Date.now()/1000), claims=decodeJwt(jwt)
    const until=Math.min(now+lifetime,claims.exp), age=until-now
    if(!Number.isSafeInteger(age) || age<=0) throw new Error()
    const encrypted=await seal({sub:account.sub,binding,jwt},aclCookies[0],age,until)
    const pieces=Array.from({length:Math.ceil(encrypted.length/partSize)},
      (_,i)=>encrypted.slice(i*partSize,(i+1)*partSize))
    if(pieces.length>aclCookies.length) throw new Error()
    const token=await seal({...account,binding,migration,parts:pieces.length},session,age,until)
    const saved=refresh && await seal({sub:account.sub,binding,migration,refresh,issuer:project.url,
      client:project.passportClientId,providerSession:claims.session_id,signedInAt:account.signedInAt},renewal,renewalAge)
    if(token.length>3800 || saved?.length>3800 || token.length+encrypted.length+(saved?.length||0)>13000)
      throw new Error()
    const proof=aclCookies.map((name,i)=>cookie(name,pieces[i],pieces[i]?age:0))
    return [cookie(session,token,age),...proof,...(saved?[cookie(renewal,saved,renewalAge)]:[])]
  }
  // Tabs normally serialize renewal with sign-out. Share an in-flight exchange
  // when two requests still arrive with the same rotating credential.
  const pending=new Map()
  function rotate(req,saved){
    const id=field(req,renewal)
    const current=pending.get(id)
    if(current) return current
    const result=rotatePassport(project,saved).finally(()=>pending.delete(id))
    pending.set(id,result)
    return result
  }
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
      const active=await activeSession(req,config,origin)
      const passport=hostedPassport(origin,project) &&
        (active?.provider==='supabase' || !!await renewalSession(req,active))
      const clear=config.acl || field(req,aclCookies[0]) ? aclCookies.map(name=>cookie(name)) : []
      if(field(req,renewal)) clear.push(cookie(renewal))
      res.setHeader('Set-Cookie',[cookie(session),cookie(challenge),...clear])
      return reply(res,200,passport?{ok:true,passport:true}:{ok:true})
    }
    if(!enabled) return req.method==='GET'?reply(res,200,{user:null}):error(503,'Sign-in is unavailable.')
    if(req.method==='GET'){
      const active=await activeSession(req,config,origin)
      const renew=nearlyExpired(active) && req.headers['sec-fetch-site']==='same-origin' &&
        !!await renewalSession(req,active)
      if(active){
        if(req.headers['x-luma-methods']==='1' && req.headers['x-luma-binding']!==undefined &&
           req.headers['x-luma-binding']!==active.binding) return error(409,'Account changed.')
        if(req.headers['x-luma-methods']==='1' && active.provider==='supabase' && project?.passportClientId &&
           (req.headers['sec-fetch-site']==='same-origin' || req.headers.origin===origin))
          return reply(res,200,{user:profile(active),methods:await signInMethods(project,active)})
        const workspace=req.headers['x-luma-workspace']==='1'
        if(workspace) res.setHeader('X-Luma-Session-Expires',String(active.exp*1000))
        const bound=workspace && sync &&
          (req.headers['sec-fetch-site']==='same-origin' || req.headers.origin===origin) &&
          typeof active.binding==='string' && /^[\w-]{43}$/.test(active.binding)
        const remember=bound && req.headers['x-luma-remember']==='1' && project && active.provider==='supabase'
        const pools=bound && req.headers['x-luma-pools']==='1'
        return reply(res,200,{user:profile(active),
          ...(renew?{renew:true}:{}),
          ...(project?{provider:active.provider||'google',supabase:project}:{}),
          ...(workspace?{binding:active.binding,sync}:{}),
          ...(pools?{poolKey:poolKey(key,origin,workspaceSubject(config,active.sub))}:{}),
          ...(remember?{rememberKey:rememberKey(key,origin,project,active)}:{})})
      }
      if(renew) return reply(res,200,{user:null,supabase:project,renew:true})
      let {nonce}=await read(req,challenge)||{}
      if(!nonce){
        nonce=randomBytes(32).toString('base64url')
        res.setHeader('Set-Cookie',cookie(challenge,await seal({nonce},challenge,ttl),ttl))
      }
      return reply(res,200,{user:null,nonce,...(project?{supabase:project}:{clientId}),
        ...(config.acl && field(req,session)?{reauth:true}:{})})
    }
    if(req.method!=='POST') return error(405,'Unsupported method.')
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return error(415,'Send JSON.')
    if(Number(req.headers['content-length'])>12288) return error(413,'Request too large.')
    if(req.body?.renew===true && Object.keys(req.body).length===1){
      const active=await activeSession(req,config,origin)
      if(!nearlyExpired(active)) return reply(res,200,{ok:true})
      const saved=await renewalSession(req,active)
      if(!saved) return reply(res,200,{ok:false})
      try{
        const result=await rotate(req,saved)
        if(!result){
          res.setHeader('Set-Cookie',[cookie(session),...aclCookies.map(name=>cookie(name)),cookie(renewal)])
          return reply(res,200,{ok:false})
        }
        res.setHeader('Set-Cookie',await aclSession({...result.account,signedInAt:saved.signedInAt},result.jwt,saved.binding,result.refresh))
        return reply(res,200,{ok:true})
      }catch{return error(503,'Could not renew sign-in. Try again shortly.')}
    }
    try{
      const {nonce}=await read(req,challenge)||{}
      if(!nonce) return error(401,'Refresh the page and try again.')
      const complete=async(account,refresh)=>{
        const binding=randomBytes(32).toString('base64url')
        const migration=migrationBinding(config,account.sub)
        const clear=field(req,renewal) && !refresh ? [cookie(renewal)] : []
        if(justIssued(project?req.body.accessToken:req.body.credential)) account={...account,signedInAt:Date.now()}
        if(config.acl){
          // The access token was verified by the pinned project above. Only
          // its encrypted envelope is split, with the count sealed in the
          // profile. Both cookies must authenticate the same login and expiry.
          if(account.provider!=='supabase') throw new Error()
          res.setHeader('Set-Cookie',[...await aclSession(account,req.body.accessToken,binding,refresh),...clear,cookie(challenge)])
        }else{
          const token=await seal({...account,binding,migration},session,lifetime)
          res.setHeader('Set-Cookie',[cookie(challenge),cookie(session,token,lifetime),...clear])
        }
        return reply(res,200,{user:profile(account),...(project?{provider:account.provider,supabase:project}:{})})
      }
      if(project){
        const body=req.body
        const refresh=Object.hasOwn(body||{},'passportRefresh') ? body.passportRefresh : undefined
        if(body?.nonce!==nonce || !Object.hasOwn(body,'accessToken') ||
           Object.keys(body).length!==(refresh===undefined?2:3) ||
           (refresh!==undefined && (!project.passportClientId || !refreshToken(refresh)))) throw new Error()
        const account=await supabaseAccount(body.accessToken,project)
        if(refresh!==undefined && decodeJwt(body.accessToken).client_id!==project.passportClientId) throw new Error()
        return await complete(account,canRenew?refresh:undefined)
      }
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

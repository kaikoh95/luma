import {randomBytes} from 'node:crypto'
import {createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify} from 'jose'

// This service knows a website profile only. The coordinator has no endpoint
// that accepts a website session or a Google ID token as a machine grant.
const google=createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const session='__Host-luma', challenge='__Host-luma-challenge'
const lifetime=8*3600, ttl=600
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

// Never accept a Google credential or a challenge cookie as a website session.
export async function signedInSubject(req,{clientId,secret,origin}){
  const key=Buffer.from(secret||'','base64url')
  if(key.length!==32 || !/^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) return
  const {sub}=await decryptCookie(req,session,key,origin)||{}
  if(typeof sub==='string' && sub && sub.length<=255) return sub
}

export function identity({clientId,secret,sync=false,keys=google,origin='https://luma.kaikoh.io'}){
  const key=Buffer.from(secret||'','base64url')
  const enabled=key.length===32 && /^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)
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
       (req.method!=='GET' && req.headers.origin!==origin)) return error(403,'Use the Luma website.')
    if(req.method==='DELETE'){
      res.setHeader('Set-Cookie',[cookie(session),cookie(challenge)])
      return reply(res,200,{ok:true})
    }
    if(!enabled) return req.method==='GET'?reply(res,200,{user:null}):error(503,'Sign-in is unavailable.')
    if(req.method==='GET'){
      const active=await read(req,session)
      if(active) return reply(res,200,{user:profile(active),...(req.headers['x-luma-workspace']==='1'?{binding:active.binding,sync}:{})})
      let {nonce}=await read(req,challenge)||{}
      if(!nonce){
        nonce=randomBytes(32).toString('base64url')
        res.setHeader('Set-Cookie',cookie(challenge,await seal({nonce},challenge,ttl),ttl))
      }
      return reply(res,200,{user:null,clientId,nonce})
    }
    if(req.method!=='POST') return error(405,'Unsupported method.')
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')) return error(415,'Send JSON.')
    if(Number(req.headers['content-length'])>12288) return error(413,'Request too large.')
    try{
      const {nonce}=await read(req,challenge)||{}
      const jwt=req.body?.credential
      if(!nonce || typeof jwt!=='string'||jwt.length>10000) return error(401,'Refresh the page and try again.')
      const {payload:p}=await jwtVerify(jwt,keys,{
        issuer:['accounts.google.com','https://accounts.google.com'],audience:clientId,
        algorithms:['RS256'],maxTokenAge:'10m',clockTolerance:10,requiredClaims:['exp','iat','sub','nonce']
      })
      if(p.nonce!==nonce || p.aud!==clientId || (p.azp && p.azp!==clientId) ||
         typeof p.sub!=='string' || !p.sub || p.sub.length>255 || p.email_verified!==true ||
         typeof p.email!=='string' || !p.email || p.email.length>320) throw new Error()
      const user={email:p.email,name:typeof p.name==='string'?p.name.slice(0,100):p.email}
      res.setHeader('Set-Cookie',[cookie(challenge),cookie(session,await seal({...user,sub:p.sub,binding:randomBytes(32).toString('base64url')},session,lifetime),lifetime)])
      return reply(res,200,{user})
    }catch{
      return error(401,'Google sign-in could not be verified. Refresh and try again.')
    }
  }
}

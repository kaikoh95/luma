// One static, anonymous document. No browser profile, cookies, subresources,
// redirects, proxy, authentication challenges or retries.
import {Resolver} from 'node:dns/promises'
import {get as httpsGet} from 'node:https'
import {BlockList,isIP} from 'node:net'
import {Problem} from './core.js'
import {publicStart} from '../web/browser-review.js'

const invalid='Use a public HTTPS page without sign-in, credentials, ports, query parameters or fragments.'
const unavailable='Luma Browser couldn’t read this public page.'
const limit=1024*1024
const maxURL=495 // Keep the entire address visible in the 500-character “Read ” approval.
const privateSuffix=/(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/i
const restricted=/(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i
const opaque=/(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i
function safePart(raw){
  const part=decodeURIComponent(raw).normalize('NFKC')
  return part!=='.' && part!=='..' && /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
    !restricted.test(part) && !opaque.test(part)
}

export function publicPage(value){
  // Inspect the original authority and path too. URL normalizes away
  // explicit :443, empty credentials and traversal segments.
  if(typeof value==='string' && value.length<=maxURL && value.isWellFormed() && !/[\s\\?#\p{C}]/u.test(value)){
    const match=/^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(value)
    if(match) try{
      const url=new URL(value),host=url.hostname
      if(url.href.length<=maxURL && host===match[1].toLowerCase() && host.length<=253 &&
        /\.[a-z]{2,63}$/.test(host) && !isIP(host) && !privateSuffix.test(host) &&
        host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) && safePart(label)) &&
        !url.pathname.includes('//') && (match[2]||'').split('/').every(safePart)) return url
    }catch{ /* URL and decoding errors may contain the input. */ }
  }
  throw new Problem(400,invalid)
}

// Conservative globally routable subset only. In particular exclude shared
// and link-local space, IPv4-mapped addresses, translation and tunnel ranges.
const blocked=new BlockList()
for(const [ip,bits] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['168.63.129.16',32],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.31.196.0',24],
  ['192.52.193.0',24],['192.88.99.0',24],['192.168.0.0',16],['192.175.48.0',24],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]
]) blocked.addSubnet(ip,bits)
for(const [ip,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['2620:4f:8000::',48],['3fff::',20]])
  blocked.addSubnet(ip,bits,'ipv6')
function routable(ip,family){
  if(typeof ip!=='string' || ip.includes('%') || isIP(ip)!==family) return false
  return family===4?!blocked.check(ip):/^[23][a-f0-9]{3}:/i.test(ip) && !blocked.check(ip,'ipv6')
}
async function addresses(resolver,hostname,family){
  // Absolute names avoid the local search suffix. Never accept a partially
  // vetted set just because the other record family timed out.
  try{
    const ips=await resolver.resolve(hostname+'.',family===4?'A':'AAAA')
    if(!Array.isArray(ips) || ips.length>64 || !ips.every(ip=>routable(ip,family))) throw new Error()
    return ips
  }catch(error){
    if(error?.code==='ENODATA') return []
    throw error
  }
}

// The task browser connects to a vetted, literal address over TLS. It can
// load separate public asset hosts, including a human sign-in provider.
export async function browserAddress(hostname,resolver=new Resolver({timeout:3000,tries:1})){
  if(typeof hostname!=='string' || hostname.length>253 || !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(hostname) ||
    privateSuffix.test(hostname) || !hostname.split('.').every(s=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)))
    throw new Error('Unavailable address')
  try{
    const [v4,v6]=await Promise.all([addresses(resolver,hostname,4),addresses(resolver,hostname,6)])
    const ip=v4[0]||v6[0]
    if(!ip) throw new Error('Unavailable address')
    return ip
  }finally{resolver.cancel()}
}

export async function fetchPublicPage(url,signal,{resolver,get=httpsGet}={}){
  const {hostname,pathname}=publicPage(url instanceof URL?url.href:url)
  return new Promise((resolve,reject)=>{
    let request,response,done=false
    const abort=()=>finish('Page read stopped.')
    const fail=()=>finish(unavailable)
    const timer=setTimeout(()=>finish('The public page took too long to load.'),10000)
    function finish(error,text){
      if(done) return
      done=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',abort)
      resolver?.cancel()
      if(error){
        response?.destroy()
        request?.destroy()
        const problem=new Problem(409,error)
        // A person can check the public address independently. Never hand
        // the site response or authentication state to a planner.
        if([401,403].includes(response?.statusCode)) problem.needsPerson=true
        else if(!signal?.aborted) problem.readerUnavailable=true
        reject(problem)
      }else resolve(text)
    }
    if(signal?.aborted) return abort()
    signal?.addEventListener('abort',abort,{once:true})
    function receive(res){
      if(done) return res.destroy()
      response=res
      res.on('error',fail).once('aborted',fail).once('close',fail)
      const type=res.headers['content-type']||'',length=res.headers['content-length']
      if(res.statusCode!==200 || !/^text\/html(?:\s*;\s*charset\s*=\s*(?:"utf-?8"|utf-?8))?$/i.test(type.trim()) ||
        !/^identity$/i.test(res.headers['content-encoding']??'identity') ||
        (length!==undefined && (!/^\d+$/.test(length) || Number(length)>limit))) return fail()
      // Do not retain a Buffer per chunk. Highly fragmented replies must
      // count against the same limit as a contiguous page.
      const bytes=Buffer.alloc(length===undefined?limit:Number(length))
      let size=0
      res.on('data',chunk=>{
        if(done) return
        if(!Buffer.isBuffer(chunk) || size+chunk.length>bytes.length) return fail()
        size+=chunk.copy(bytes,size)
      })
      res.once('end',()=>{
        if(done) return
        if(!size || !res.complete || (length!==undefined && size!==Number(length))) return fail()
        try{
          const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size))
          if(!text.trim() || text.includes('\0')) return fail()
          finish(null,text)
        }catch{fail()}
      })
    }
    async function start(){
      resolver??=new Resolver({timeout:3500,tries:1})
      const [v4,v6]=await Promise.all([addresses(resolver,hostname,4),addresses(resolver,hostname,6)])
      if(done) return
      const ip=v4[0]||v6[0]
      if(!ip) return fail()
      // A literal destination avoids a second lookup. Keep the original
      // identity for both HTTP routing and normal TLS certificate checks.
      request=get({hostname:ip,servername:hostname,port:443,method:'GET',path:pathname,
        agent:false,rejectUnauthorized:true,minVersion:'TLSv1.2',maxHeaderSize:16384,
        headers:{Host:hostname,Accept:'text/html','Accept-Encoding':'identity',Connection:'close',
          'User-Agent':'Luma/1.0 (automated public page reader)'}},receive)
      request.on('error',fail).once('upgrade',(_res,socket)=>{socket.destroy();fail()})
    }
    start().catch(fail)
  })
}

// Only a user-initiated tab may include a public query or fragment. The
// anonymous reader and model-initiated navigations still use publicPage.
export function browserPage(value){
  if(!publicStart(value)) throw new Problem(400,'Enter a public HTTPS address without private access details.')
  publicPage(value.split(/[?#]/,1)[0])
  return new URL(value)
}

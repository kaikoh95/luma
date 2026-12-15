// An installed desktop joins another hub as a peer. Credentials stay in this process.
import {createHash, randomUUID} from 'node:crypto'
import {chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import https from 'node:https'
import {isIPv4} from 'node:net'
import {join} from 'node:path'
import tls from 'node:tls'
import {site,cloudExchange} from './cloud.js'
import {Problem, requireThat} from './core.js'
import {safeName} from './files.js'

const maxFile=32*1024*1024
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const credential=/^[A-Za-z0-9_-]{43}$/
const mime=/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i
const badLink='Use a fresh Luma pairing link from the coordinator.'
const offline='Unable to reach the coordinator. Check the connection and try again.'
function endpoint({host,port,pin}) {
  if(host===site && port===443) return typeof pin==='string' && /^[a-f0-9]{64}$/.test(pin)
  return typeof host==='string' && isIPv4(host) &&
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host) &&
    Number.isInteger(port) && port>0 && port<=65535 && typeof pin==='string' && /^[a-f0-9]{64}$/.test(pin)
}
function invitation(link){
  requireThat(typeof link==='string' && link.length<=1024,400,badLink)
  const match=/^luma:\/\/pair\?([^?#\s]+)$/.exec(link.trim())
  requireThat(match,400,badLink)
  const params=new URLSearchParams(match[1])
  const origin=/^https:\/\/([\d.]+):([1-9]\d{0,4})$/.exec(params.get('url'))
  const code=params.get('code')
  const peer=params.get('url')===site?{host:site,port:443,pin:params.get('pin')}:{host:origin?.[1],port:Number(origin?.[2]),pin:params.get('pin')}
  requireThat(params.size===3 && endpoint(peer) && credential.test(code),400,badLink)
  return {peer,code}
}
async function collect(stream,max){
  const length=Number(stream.headers['content-length']||0)
  const chunks=[]
  let size=0
  requireThat(length<=max,413,'The transfer is too large.')
  for await(const chunk of stream){
    size+=chunk.length
    requireThat(size<=max,413,'The transfer is too large.')
    chunks.push(chunk)
  }
  requireThat(stream.complete!==false && (!length || size===length),400,'The transfer is incomplete.')
  return Buffer.concat(chunks,size)
}

// The invitation authenticates a self-signed leaf. Do not even construct the HTTP
// request until this exact TLS connection has passed the DER fingerprint check.
async function exchange(peer,path,body,headers={},binary=false){
  if(peer.host===site) return cloudExchange(peer,path,body)
  let socket,deadline
  try {
    socket=tls.connect({host:peer.host,port:peer.port,minVersion:'TLSv1.2',rejectUnauthorized:false})
    deadline=setTimeout(()=>socket.destroy(new Error('Timeout')),binary || body?.length>16384?120000:50000)
    const response=await new Promise((resolve,reject)=>{
      socket.once('error',reject)
      socket.once('secureConnect',()=>{
        const cert=socket.getPeerCertificate()?.raw
        if(!cert || createHash('sha256').update(cert).digest('hex')!==peer.pin)
          return reject(new Problem(502,'The coordinator’s certificate does not match. Check its identity and pair again.'))
        const request=https.request({host:peer.host,port:peer.port,createConnection:()=>socket,
          path:'/v1/'+path,method:body?'POST':'GET',headers:{
            ...(peer.token?{Authorization:'Bearer '+peer.token}:{}),
            ...(body?{'Content-Type':'application/json','Content-Length':body.length,...headers}:{})
          }},resolve)
        request.on('error',reject)
        request.end(body)
      })
    })
    const status=response.statusCode
    if(status===401) throw new Problem(401,'This machine was unpaired. Pair again to reconnect.')
    requireThat(status<300 || status>=400,502,'The coordinator returned an unexpected redirect.')
    const bytes=await collect(response,binary && status===200?maxFile:16*1024*1024)
    if(binary && status===200) return {bytes,headers:response.headers}
    const value=JSON.parse(bytes.toString('utf8'))
    if(status>=400) {
      const message=value?.error
      const safe=typeof message==='string' && message.length<400 && !/[A-Za-z0-9_-]{43}/.test(message)
      throw new Problem(status,safe?message:'The coordinator could not complete the request.')
    }
    requireThat(value && typeof value==='object' && !Array.isArray(value),502,offline)
    return value
  } catch(error){
    if(error instanceof Problem) throw error
    throw new Problem(502,offline)
  } finally {
    clearTimeout(deadline)
    socket?.destroy()
  }
}
function json(data,screen=false) {
  if(data===undefined) return
  requireThat(data && typeof data==='object' && !Array.isArray(data),400,'Expected a JSON object.')
  const bytes=Buffer.from(JSON.stringify(data))
  requireThat(bytes.length<=(screen?550000:16384),413,'The message is too long.')
  return bytes
}

export class MacLink {
  #file
  #peer=null
  #pairing=false
  constructor(dir){
    mkdirSync(dir,{recursive:true,mode:0o700})
    this.#file=join(dir,'mac-link.json')
    if(!existsSync(this.#file)) return
    try {
      const info=lstatSync(this.#file)
      if(!info.isFile() || info.size>4096) return
      chmodSync(this.#file,0o600)
      const p=JSON.parse(readFileSync(this.#file,'utf8'))
      if(endpoint(p) && uuid.test(p.id) && credential.test(p.token) &&
        typeof p.name==='string' && typeof p.accountName==='string') this.#peer=p
    } catch { /* An unreadable link must not initiate requests. */ }
  }
  get connected(){return !!this.#peer}
  get info(){
    if(!this.#peer) return null
    const {id,name,host,accountName}=this.#peer
    return {id,name,host,accountName}
  }
  #save(peer){
    const temp=this.#file+'.'+randomUUID()
    try {
      writeFileSync(temp,JSON.stringify(peer),{mode:0o600,flag:'wx',flush:true})
      renameSync(temp,this.#file)
      this.#peer=peer
    } finally {rmSync(temp,{force:true})}
  }
  async pair(link,name,catalog,capabilities,platform='macos'){
    const {peer,code}=invitation(link)
    requireThat(!this.connected && !this.#pairing,409,'Disconnect the coordinator before pairing again.')
    requireThat(typeof name==='string' && name.trim() && name.length<=60 && !/\p{C}/u.test(name),400,'Choose a device name of up to 60 characters.')
    requireThat(Array.isArray(capabilities),400,'Select supported actions.')
    const list=items=>Array.isArray(items)?items.filter(item=>typeof item==='string' && item.length<=100):[]
    const apps=list(catalog?.apps).slice(0,180)
    const data={code,name:name.trim(),platform,capabilities,catalog:{apps,browsers:list(catalog?.browsers).slice(0,30)}}
    while(apps.length && Buffer.byteLength(JSON.stringify(data))>16384) apps.pop()
    this.#pairing=true
    try {
      const response=await exchange(peer,'pair',json(data))
      requireThat(uuid.test(response.deviceId) && credential.test(response.token),502,'Invalid response from the coordinator.')
      const accountName=typeof response.account?.name==='string'?response.account.name:''
      this.#save({...peer,id:response.deviceId,name:data.name,accountName,token:response.token})
      return this.info
    } finally {this.#pairing=false}
  }
  async #send(path,body,headers,binary){
    const peer=this.#peer
    requireThat(peer,409,'Pair with a coordinator first.')
    try {
      const value=await exchange(peer,path,body,headers,binary)
      requireThat(peer===this.#peer,409,'The pool link changed.')
      if(path==='state' && typeof value.account?.name==='string' && value.account.name!==peer.accountName){
        peer.accountName=value.account.name
        this.#save(peer)
      }
      return value
    } catch(error){
      if(error.status===401 && peer===this.#peer) this.forget()
      throw error
    }
  }
  async call(path,data){
    const resolve=typeof path==='string' && /^jobs\/[a-f0-9-]{36}\/resolve$/.test(path) && uuid.test(path.split('/')[1])
    requireThat(data===undefined?path==='state':resolve || ['ask','sessions','agent','assist','destinations','shares','goals','schedules','clipboard','resources','placement','unpair'].includes(path),
      400,'Unsupported pool link operation.')
    const result=await this.#send(path,json(data,path==='assist' && data?.op==='host' && !!data.reply?.result?.image))
    if(path==='unpair') this.forget()
    return result
  }
  async upload(req){
    const peer=this.#peer
    requireThat(peer,409,'Pair with a coordinator first.')
    const name=safeName(req.headers['x-luma-filename'])
    const type=(req.headers['content-type']||'').split(';')[0]
    const bytes=await collect(req,maxFile)
    requireThat(bytes.length,400,'Choose a nonempty file.')
    requireThat(peer===this.#peer,409,'The pool link changed.')
    return this.#send('clips',bytes,{'X-Luma-Filename':encodeURIComponent(name),'Content-Type':mime.test(type)?type:'application/octet-stream'})
  }
  async download(id,res){
    requireThat(typeof id==='string' && uuid.test(id),400,'Choose an attachment.')
    const {bytes,headers}=await this.#send('clips/'+id,undefined,undefined,true)
    const type=headers['content-type']
    const disposition=headers['content-disposition']||''
    res.writeHead(200,{'Content-Length':bytes.length,'Content-Type':mime.test(type)?type:'application/octet-stream',
      'Content-Disposition':/^attachment; filename\*=UTF-8''[\w!%~.\-]+$/i.test(disposition)?disposition:'attachment',
      'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"})
    res.end(bytes)
  }
  async unlink(){
    if(this.connected) {
      try {await this.call('unpair',{})} catch(e){if(e.status!==401) throw e}
    }
    return {ok:true}
  }
  forget(){
    this.#peer=null
    rmSync(this.#file,{force:true})
    return {ok:true}
  }
}

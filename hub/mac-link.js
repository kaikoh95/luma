import {requestBytes} from './reference-payload.js'
// An installed desktop joins another hub as a peer. Credentials stay in this process.
import {createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID} from 'node:crypto'
import {chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import https from 'node:https'
import {isIPv4} from 'node:net'
import {dirname, join} from 'node:path'
import tls from 'node:tls'
import {isDeepStrictEqual} from 'node:util'
import {site,cloudExchange} from './cloud.js'
import {pairingSecrets,privatePairing} from './pairing-code.js'
import {Problem, requireThat} from './core.js'
import {safeName} from './files.js'
import {clipTextFits} from './clip-store.js'
import {pipeline} from 'node:stream/promises'

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const credential=/^[A-Za-z0-9_-]{43}$/
const mime=/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i
const badLink='Use a fresh Luma pairing code or link from the coordinator.'
const offline='Unable to reach the coordinator. Check the connection and try again.'
function endpoint({host,port,pin}) {
  if(host===site && port===443) return typeof pin==='string' && /^[a-f0-9]{64}$/.test(pin)
  return typeof host==='string' && isIPv4(host) &&
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host) &&
    Number.isInteger(port) && port>0 && port<=65535 && typeof pin==='string' && /^[a-f0-9]{64}$/.test(pin)
}
function invitation(link){
  requireThat(typeof link==='string' && link.length<=1024,400,badLink)
  const app=pairingSecrets(link)
  if(app) return {peer:{host:site,port:443,pin:app.pin},code:app.code}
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
async function exchange(peer,path,body,headers={},binary=false,current,send){
  if(peer.host===site) return cloudExchange(peer,path,body,send)
  let socket,deadline
  try {
    socket=tls.connect({host:peer.host,port:peer.port,minVersion:'TLSv1.2',rejectUnauthorized:false})
    // A file has no deadline for the whole of it, only for a silence.
    const file=typeof binary==='function' || !!body?.stream
    if(file) socket.setTimeout(120000,()=>socket.destroy(new Error('Timeout')))
    else deadline=setTimeout(()=>socket.destroy(new Error('Timeout')),body?.length>16384?120000:50000)
    const response=await new Promise((resolve,reject)=>{
      socket.once('error',reject)
      socket.once('secureConnect',()=>{
        const cert=socket.getPeerCertificate()?.raw
        if(!cert || createHash('sha256').update(cert).digest('hex')!==peer.pin)
          return reject(new Problem(502,'The coordinator’s certificate does not match. Check its identity and pair again.'))
        if(current && !current()) return reject(new Problem(409,'The connection changed.'))
        const request=https.request({host:peer.host,port:peer.port,createConnection:()=>socket,
          path:'/v1/'+path,method:body?'POST':'GET',headers:{
            ...(peer.token?{Authorization:'Bearer '+peer.token}:{}),
            ...(body?{'Content-Type':'application/json',...(body.length===undefined?{}:{'Content-Length':body.length}),...headers}:{})
          }},resolve)
        request.on('error',reject)
        if(body?.stream) pipeline(body.stream,request).catch(reject)
        else request.end(body)
      })
    })
    const status=response.statusCode
    if(status===401) throw new Problem(401,'This machine was unpaired. Pair again to reconnect.')
    requireThat(status<300 || status>=400,502,'The coordinator returned an unexpected redirect.')
    if(typeof binary==='function' && status===200) return await binary(response)
    const bytes=await collect(response,16*1024*1024)
    const value=JSON.parse(bytes.toString('utf8'))
    if(status>=400) {
      const message=value?.error
      const safe=typeof message==='string' && message.length<400 && !/[A-Za-z0-9_-]{43}/.test(message)
      throw Object.assign(new Problem(status,safe?message:'The coordinator could not complete the request.'),value?.code==='update_needed'?{code:'update_needed'}:{})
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
function json(data,limit=16384) {
  if(data===undefined) return
  requireThat(data && typeof data==='object' && !Array.isArray(data),400,'Expected a JSON object.')
  const bytes=Buffer.from(JSON.stringify(data))
  requireThat(bytes.length<=limit,413,'The message is too long.')
  return bytes
}

// A sealed record holds sealed in place of token: nonce, ciphertext and tag.
const bound=({id,host,port,pin})=>Buffer.from(JSON.stringify(['luma.link.v1',id,host,port,pin]))
function sealRecord({token,...fields},key){
  const nonce=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(bound(fields))
  const body=Buffer.concat([cipher.update(token,'utf8'),cipher.final()])
  return {...fields,sealed:Buffer.concat([nonce,body,cipher.getAuthTag()]).toString('base64')}
}
function openRecord({sealed,...fields},key){
  try {
    const bytes=Buffer.from(sealed,'base64')
    const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16})
    decipher.setAAD(bound(fields))
    decipher.setAuthTag(bytes.subarray(-16))
    const token=Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString('utf8')
    return credential.test(token)?{...fields,token}:null
  } catch {return null}
}
// Windows cannot open a folder to flush it, and never has a key to seal with.
function flushFolder(path){
  if(process.platform==='win32') return
  const folder=openSync(path,'r')
  try {fsyncSync(folder)} finally {closeSync(folder)}
}

// Contract 6.4, THE OPPOSITE ORDER: the answer while the main computer has no v1.
export const mainOld=()=>Object.assign(new Problem(409,'Update Luma on your main computer'),{code:'update_needed'})

export class MacLink {
  // True while the coordinator of this link has no v1: hub/linked.js sets it at each read of the state. No write
  // leaves then but the unpair, and the link stays.
  old=false
  #file
  #peer=null
  #key=null
  #locked=null // The sealed record that no key has opened.
  #sealed=false // Whether the present file is sealed.
  #marker // Stands once seal() has run for this profile. forget() leaves it.
  #pairing=false
  #capture
  #changing=false
  #relay // The send of the relay, where the caller hands one in.
  constructor(dir,send){
    this.#relay=send
    mkdirSync(dir,{recursive:true,mode:0o700})
    this.#file=join(dir,'mac-link.json')
    this.#marker=join(dir,'mac-link.sealed')
    if(!existsSync(this.#file)) return
    try {
      const info=lstatSync(this.#file)
      if(!info.isFile() || info.size>4096) return
      chmodSync(this.#file,0o600)
      const p=JSON.parse(readFileSync(this.#file,'utf8'))
      if(!endpoint(p) || !uuid.test(p.id) || typeof p.name!=='string' || typeof p.accountName!=='string') return
      if(credential.test(p.token)) this.#peer=p
      else if(p.token===undefined && typeof p.sealed==='string') {
        this.#locked=p
        this.#sealed=true
      }
    } catch { /* An unreadable link must not initiate requests. */ }
  }
  async load({key}){
    this.#key=key?.length===32?Buffer.from(key):null
    if(!this.#locked || !this.#key) return
    const peer=openRecord(this.#locked,this.#key)
    if(!peer) return
    this.#peer=peer
    this.#locked=null
  }
  async seal(){
    if(!this.#key || this.#locked) return {ok:false,code:'no_key'}
    // The marker comes first, so no stop can leave a sealed file without it.
    writeFileSync(this.#marker,'',{mode:0o600,flush:true})
    flushFolder(dirname(this.#marker))
    if(!this.#peer || this.#sealed) return {ok:true}
    const temp=this.#file+'.'+randomUUID()
    try {
      writeFileSync(temp,JSON.stringify(sealRecord(this.#peer,this.#key)),{mode:0o600,flag:'wx',flush:true})
      const back=openRecord(JSON.parse(readFileSync(temp,'utf8')),this.#key)
      requireThat(isDeepStrictEqual(back,this.#peer),500,'The link could not be sealed.')
      renameSync(temp,this.#file)
      this.#sealed=true
      flushFolder(dirname(this.#file))
    } finally {rmSync(temp,{force:true})}
    return {ok:true}
  }
  get locked(){return !!this.#locked}
  get connected(){return !!this.#peer}
  // LINKINFO of Contract 5.24. No token is in it. Canonical JSON of these four values is their JSON.
  get pairing(){
    if(!this.#peer) return null
    const {id,host,port,pin}=this.#peer
    return {device:id,pairing:createHash('sha256').update(JSON.stringify([id,host,port,pin])).digest('hex')}
  }
  get info(){
    if(!this.#peer) return null
    const {id,name,host,accountName,hostGoals}=this.#peer
    return {id,name,host,accountName,...(hostGoals===true?{hostGoals:true}:{})}
  }
  setHostGoals(id,enabled){
    requireThat(this.#peer && this.#peer.id===id && typeof enabled==='boolean',409,'Reopen the linked coordinator.')
    this.#save({...this.#peer,hostGoals:enabled})
    return this.info
  }
  #save(peer){
    const temp=this.#file+'.'+randomUUID()
    const sealed=!!this.#key && (this.#sealed || existsSync(this.#marker))
    try {
      writeFileSync(temp,JSON.stringify(sealed?sealRecord(peer,this.#key):peer),{mode:0o600,flag:'wx',flush:true})
      renameSync(temp,this.#file)
      this.#peer=peer
      this.#locked=null
      this.#sealed=sealed
    } finally {rmSync(temp,{force:true})}
  }
  async pair(link,name,catalog,capabilities,platform='macos',profile={},via){
    const {peer,code}=invitation(link)
    requireThat(!this.connected && !this.#pairing,409,'Disconnect the coordinator before pairing again.')
    // Refused before anything is sent: once seal() has run, a token is never stored in clear.
    if(!this.#key && existsSync(this.#marker))
      throw Object.assign(new Problem(409,'The key for this link is unavailable, so it cannot pair.'),{code:'no_key'})
    requireThat(typeof name==='string' && name.trim() && name.length<=60 && !/\p{C}/u.test(name),400,'Choose a device name of up to 60 characters.')
    requireThat(Array.isArray(capabilities),400,'Select supported actions.')
    const list=items=>Array.isArray(items)?items.filter(item=>typeof item==='string' && item.length<=100):[]
    const apps=list(catalog?.apps).slice(0,180)
    const data={code,name:name.trim(),platform,capabilities,catalog:{apps,browsers:list(catalog?.browsers).slice(0,30)}}
    if(platform==='macos' && peer.host!==site && profile.clipSync===false) data.clipSync=false
    while(apps.length && Buffer.byteLength(JSON.stringify(data))>16384) apps.pop()
    this.#pairing=true
    try {
      const response=await exchange(peer,'pair',json(data),{},false,undefined,via??this.#relay)
      requireThat(uuid.test(response.deviceId) && credential.test(response.token),502,'Invalid response from the coordinator.')
      const accountName=typeof response.account?.name==='string'?response.account.name:''
      // Only a new, direct owner pairing can acquire automatic capture.
      // Legacy links and other accounts retain their manual sharing flow.
      if(peer.host!==site && platform==='macos' && response.account?.id==='owner' &&
         response.account.role==='owner' && typeof response.clipSync==='boolean'){
        const start=response.clipSync && profile.clipSync!==false
        peer.capture={auto:start && profile.autoClip!==false,autoMedia:start && profile.autoMedia!==false}
      }
      this.#save({...peer,id:response.deviceId,name:data.name,accountName,token:response.token})
      // Whether the code was the owner's own: the person who links then takes that computer as theirs.
      this.ownPaired=response.account?.id==='owner' && response.account.role==='owner'
      return this.info
    } finally {this.#pairing=false}
  }
  // The device id alone is insufficient. A new pairing, restart, permission
  // change or lost connection also invalidates any pending capture.
  stopCapture(){this.#capture=null}
  // Whether this pairing takes this Mac's own copies at all. The coordinator is asked again for each one.
  capturing(){
    const peer=this.#peer, may=peer?.capture && peer.host!==site && !this.#changing?peer.capture:undefined
    return {text:may?.auto===true,media:may?.autoMedia===true}
  }
  captureState(state){
    const peer=this.#peer
    const me=state.devices?.find(d=>d.id===peer?.id)
    if(!peer?.capture || peer.host===site || this.#changing || state.self!==peer.id ||
       state.account?.id!=='owner' || state.account.role!=='owner' || me?.platform!=='macos' ||
       me.shared || me.accountId!=='owner' || typeof state.clipSync!=='boolean'){
      this.stopCapture()
      return
    }
    const enabled=state.clipSync,auto=enabled && peer.capture.auto===true,autoMedia=enabled && peer.capture.autoMedia===true
    const prev=this.#capture
    if(prev?.peer!==peer || prev.until<=Date.now() || prev.enabled!==enabled || prev.auto!==auto || prev.autoMedia!==auto)
      this.#capture={peer,key:randomUUID(),enabled,auto,autoMedia}
    this.#capture.until=Date.now()+15000
    return {id:peer.id,key:this.#capture.key,auto,autoMedia}
  }
  #captureMatches(binding,mode){
    const active=this.#capture
    return !!active && active.peer===this.#peer && active.until>Date.now() && !this.#changing &&
      binding?.id===active.peer.id && binding.key===active.key && (!mode || active[mode]===true)
  }
  async clipboard(data){
    if(typeof data.text==='string') requireThat(!privatePairing(data.text),400,'Keep pairing invitations out of clipboard history.')
    if(Object.hasOwn(data,'automatic')){
      const valid=()=>this.#captureMatches(data.automatic,'auto')
      requireThat(valid() && typeof data.text==='string' && clipTextFits(data.text) && data.text.trim() &&
        Object.keys(data).length===2,409,'Clipboard capture changed. Review the linked account.')
      return this.#send('clipboard',json({text:data.text},requestBytes),undefined,false,valid)
    }
    const {localCapture,...body}=data
    const peer=this.#peer
    const disabling=data.enabled===false && peer?.capture && peer.host!==site
    if(!disabling && !Object.hasOwn(data,'localCapture')) return this.call('clipboard',data)
    if(Object.hasOwn(data,'localCapture')) requireThat(this.#captureMatches(localCapture) &&
      typeof localCapture.auto==='boolean' && typeof localCapture.autoMedia==='boolean' && typeof data.enabled==='boolean',
      409,'Clipboard settings changed. Reopen the linked account.')
    requireThat(!this.#changing,409,'A clipboard change is already pending.')
    this.#changing=true
    this.stopCapture()
    try{
      // Opt-outs take effect locally even if the remote save fails.
      const next={auto:!!(data.enabled && localCapture.auto),autoMedia:!!(data.enabled && localCapture.autoMedia)}
      peer.capture={auto:next.auto && peer.capture.auto,autoMedia:next.autoMedia && peer.capture.autoMedia}
      this.#save(peer)
      const result=await this.call('clipboard',body)
      requireThat(peer===this.#peer && result?.ok===true,409,'The connection changed.')
      peer.capture=next
      this.#save(peer)
      return result
    }finally{this.#changing=false}
  }
  async #send(path,body,headers,binary,allowed){
    const peer=this.#peer
    requireThat(peer,409,'Pair with a coordinator first.')
    if(this.old && body && path!=='unpair') throw mainOld()
    const current=()=>peer===this.#peer && (!allowed || allowed())
    requireThat(current(),409,'Clipboard capture changed.')
    try {
      const value=await exchange(peer,path,body,headers,binary,current,this.#relay)
      requireThat(peer===this.#peer,409,'The connection changed.')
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
    requireThat(data===undefined?path==='state':resolve || ['ask','sessions','agent','assist','destinations','shares','goals','schedules','clipboard','resources','placement','unpair','connector','portalId'].includes(path),
      400,'Unsupported pool link operation.')
    const result=await this.#send(path,json(data,requestBytes))
    if(path==='unpair') this.forget()
    return result
  }
  async upload(req){
    const peer=this.#peer
    requireThat(peer,409,'Pair with a coordinator first.')
    const key=req.headers['x-luma-capture'],id=req.headers['x-luma-linked-device']
    const allowed=key===undefined?undefined:()=>this.#captureMatches({id,key},'autoMedia')
    requireThat((id===undefined || id===peer.id) && (!allowed || allowed()),409,'Clipboard capture changed.')
    const name=safeName(req.headers['x-luma-filename'])
    const type=(req.headers['content-type']||'').split(';')[0]
    const length=req.headers['content-length']
    requireThat(length!=='0',400,'Choose a nonempty file.')
    requireThat(peer===this.#peer,409,'The connection changed.')
    return this.#send('clips',{stream:req,length:length===undefined?undefined:Number(length)},{'X-Luma-Filename':encodeURIComponent(name),'Content-Type':mime.test(type)?type:'application/octet-stream'},false,allowed)
  }
  async download(id,res){
    requireThat(typeof id==='string' && uuid.test(id),400,'Choose an attachment.')
    await this.#send('clips/'+id,undefined,undefined,async response=>{
    const {headers}=response
    const type=headers['content-type']
    const disposition=headers['content-disposition']||''
    res.writeHead(200,{...(headers['content-length']?{'Content-Length':headers['content-length']}:{}),'Content-Type':mime.test(type)?type:'application/octet-stream',
      'Content-Disposition':/^attachment; filename\*=UTF-8''[\w!%~.\-]+$/i.test(disposition)?disposition:'attachment',
      'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"})
    await pipeline(response,res)
    })
  }
  async unlink(){
    this.stopCapture()
    if(this.connected) {
      try {await this.call('unpair',{})} catch(e){if(e.status!==401) throw e}
    }
    return {ok:true}
  }
  forget(){
    this.stopCapture()
    this.old=false
    this.#peer=null
    this.#locked=null
    this.#sealed=false
    rmSync(this.#file,{force:true})
    return {ok:true}
  }
}

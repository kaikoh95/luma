const text=new TextEncoder(), utf8=new TextDecoder()
const encode=bytes=>{
  let s=''
  for(let i=0;i<bytes.length;i+=4096) s+=String.fromCharCode(...bytes.subarray(i,i+4096))
  return btoa(s).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
const decode=str=>Uint8Array.from(atob(str.replaceAll('-','+').replaceAll('_','/')),x=>x.charCodeAt(0))
const digest=async str=>crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',text.encode(str)),'AES-GCM',false,['encrypt','decrypt'])
async function seal(key,aad,value){
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:text.encode(aad)},key,text.encode(JSON.stringify(value)))
  const packet=new Uint8Array(12+bytes.byteLength)
  packet.set(iv)
  packet.set(new Uint8Array(bytes),12)
  return encode(packet)
}
async function read(key,aad,packet){
  const bytes=decode(packet)
  const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:text.encode(aad)},key,bytes.subarray(12))
  return JSON.parse(utf8.decode(data))
}
function validPeer(p){
  return typeof p?.id==='string' && p.id.length>0 && p.id.length<=128 &&
    typeof p.pin==='string' && /^[a-f0-9]{64}$/.test(p.pin) &&
    typeof p.token==='string' && /^[\w-]{43}$/.test(p.token)
}
// Browser sessions share a verified membership. No user-supplied account
// identifiers, email addresses or navigation state determine access.
const membership='luma.workspace.pool.v1|'+location.origin
const tokenPattern=/^[\w-]{43}$/
export function accountKey(value){
  if(typeof value!=='string'||!tokenPattern.test(value)) throw new Error('Sign in again to access your Constellations.')
  return crypto.subtle.importKey('raw',decode(value),'AES-GCM',false,['encrypt','decrypt'])
}
// Optional browser protection. The service can derive the account key, but
// the independently random pool key stays on trusted browsers. Only the
// encrypted membership and a random lookup id travel through the relay.
// Keep the backup out of serializable peers, chat context and URLs.
const privatePrefix='LumaBrowser1'
const localKeys=new WeakMap()
const localName=id=>'luma.browser.v1.'+id
const localAAD=id=>membership+'|key|'+id
const linkAAD=id=>membership+'|link|'+id
const privateId=packet=>typeof packet==='string' && packet.startsWith(privatePrefix)?
  packet.slice(privatePrefix.length,privatePrefix.length+24):null

async function makeBrowserKey(key){
  const id=encode(crypto.getRandomValues(new Uint8Array(18)))
  const secret=encode(crypto.getRandomValues(new Uint8Array(32)))
  const backup=await seal(key,localAAD(id),{secret})
  const chat=await accountKey(secret)
  try{
    // Do this before consuming a one-time invitation. A storage failure
    // must never silently fall back to a link usable by the whole account.
    localStorage.setItem(localName(id),backup)
    if(localStorage.getItem(localName(id))!==backup) throw Error()
  }catch{throw Object.assign(Error('Allow browser storage before linking a protected Constellation.'),{name:'BrowserStorageError'})}
  return {id,chat,backup}
}

async function unlock(key,packet,backup){
  const id=privateId(packet)
  if(!/^[\w-]{24}$/.test(id||'') || typeof backup!=='string' ||
     !/^[\w-]{38,256}$/.test(backup)) throw Error()
  const {secret}=await read(key,localAAD(id),backup)
  const chat=await accountKey(secret)
  const entry=await read(chat,linkAAD(id),packet.slice(privatePrefix.length+24))
  if(!validPeer(entry)) throw Error()
  return {entry,local:{id,chat,backup}}
}

export function privateChatKey(pool){return localKeys.get(pool)?.chat}
export function forgetPoolKey(pool){
  const id=localKeys.get(pool)?.id||privateId(pool?.lockedBox)
  if(id) try{localStorage.removeItem(localName(id))}catch{}
  localKeys.delete(pool)
}
export function exportPoolKey(pool){
  const local=localKeys.get(pool)
  if(!local) throw Error('Open a protected Constellation in a trusted browser first.')
  return 'LumaKey1.'+local.id+'.'+local.backup
}
export async function importPoolKey(key,pool,file){
  let local
  try{
    if(!pool?.locked || typeof file!=='string' || file.length>512) throw Error()
    const [kind,id,backup,...extra]=file.trim().split('.')
    if(extra.length || kind!=='LumaKey1' || id!==privateId(pool.lockedBox)) throw Error()
    // Authenticate both the local backup and the matching coordinator
    // record before replacing anything previously saved on this browser.
    local=(await unlock(key,pool.lockedBox,backup)).local
  }catch{throw Error('Choose the Luma key file for this account and Constellation.')}
  try{
    localStorage.setItem(localName(local.id),local.backup)
    if(localStorage.getItem(localName(local.id))!==local.backup) throw Error()
  }catch{throw Error('Allow storage in this browser to save your Constellation key.')}
}
export async function openPools(key,pools){
  return Promise.all(pools.map(async({id,box,expires,offline,computer},index)=>{
    const mac=typeof computer==='string' && /^[a-f0-9]{32}$/.test(computer)?{computer}:{}
    if(offline===true && box===undefined && typeof id==='string' && /^[a-f0-9]{32}$/.test(id) &&
       Number.isSafeInteger(expires) && expires>Date.now())
      return {pool:id,expires,offline:true,title:'Constellation '+(index+1)+' · Offline',...mac}
    if(typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(expires) || expires<=Date.now())
      throw new Error('This Constellation is unavailable. Refresh your account.')
    const marker=privateId(box)
    if(marker!==null){
      try{
        const {entry,local}=await unlock(key,box,localStorage.getItem(localName(marker)))
        const pool={...entry,pool:id,expires,...mac}
        localKeys.set(pool,local)
        return pool
      }catch{
        return {locked:true,lockedBox:box,pool:id,expires,title:'Locked Constellation · '+id.slice(-6),...mac}
      }
    }
    const entry=await read(key,membership,box)
    if(!validPeer(entry)) throw new Error('This Constellation is unavailable. Refresh your account.')
    return {...entry,pool:id,expires,...mac}
  }))
}
// A code that this browser shows. It is read as a typed one, so that both sides derive the same.
export async function newPairingCode(){
  const alphabet='0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  const key=Array.from(crypto.getRandomValues(new Uint8Array(24)),byte=>alphabet[byte&31]).join('')
  return {...await pairingCode(key),shortCode:key.match(/.{4}/g).join('-')}
}
export async function pairingCode(raw){
  if(raw.startsWith('luma://pair?')) return invitation(raw)
  // Letters that look like digits are read as the digits they stand in for.
  const code=raw.replace(/[\s-]/g,'').toUpperCase().replaceAll('O','0').replace(/[IL]/g,'1')
  if(raw.length>1024 || !/^[0-9A-HJKMNP-TV-Z]{24}$/.test(code))
    throw new Error('Enter the pairing code shown in Luma on your computer.')
  const key=await crypto.subtle.importKey('raw',text.encode(code),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const derive=async label=>new Uint8Array(await crypto.subtle.sign('HMAC',key,text.encode('luma.pair.v1:'+label)))
  const [pin,secret,verifier]=await Promise.all([derive('pin'),derive('code'),derive('device')])
  const challenge=new Uint8Array(await crypto.subtle.digest('SHA-256',text.encode(encode(verifier))))
  return {pin:hex(pin),code:encode(secret),challenge:hex(challenge),verifier:encode(verifier)}
}
const hex=bytes=>Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('')
const deadCode="That code didn't work. It may have expired. Get a new code in Luma on your computer."
// One typed code signs the computer in and pairs this browser. A 409 says the computer is signed in
// already or the code is dead, so only linking can tell. A claimed computer needs a moment to make
// its invitation, and linking answers 403 until it has.
export async function joinComputer({pin,code,challenge},{claim,link,alive=()=>{},
  wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now}){
  let claimed=false
  if(challenge){
    try{claimed=(await claim(challenge))?.ok===true}
    catch(error){if(error.status!==409) throw error}
  }
  const until=now()+20000
  for(;;){
    try{return await link({pin,code})}
    catch(error){
      if(error.status!==403) throw error
      if(!claimed || now()>=until) throw new Error(deadCode)
    }
    await wait(2000)
    alive()
  }
}
export function invitation(raw){
  const params=new URLSearchParams(raw.slice('luma://pair?'.length))
  const pin=params.get('pin'),code=params.get('code')
  if(!raw.startsWith('luma://pair?') || params.size!==3 || params.get('url')!==location.origin ||
    !/^[a-f0-9]{64}$/.test(pin) || !tokenPattern.test(code))
    throw new Error('Use a fresh Pair invitation from your coordinator.')
  return {pin,code}
}
// A desktop sign-in challenge is a public digest. A pairing link, by contrast,
// grants access. Decode that link once in memory and never take it through SSO.
const deviceReturn='luma.workspace.device.v1'
const challengePattern=/^[a-f0-9]{64}$/
const fiveMinutes=300000
// An invitation by email waits through the sign-in, in this tab and for a day.
const joinReturn='luma.workspace.join.v1'
const joinPattern=/^[0-9A-HJKMNP-TV-Z-]{24,29}$/
const oneDay=86400000
export function keptJoin(){
  try{
    const kept=JSON.parse(sessionStorage.getItem(joinReturn))
    if(joinPattern.test(kept?.join) && kept.expires>Date.now() && kept.expires<=Date.now()+oneDay)
      return {join:kept.join,expires:kept.expires}
    sessionStorage.removeItem(joinReturn)
  }catch{ /* The link can be opened again. */ }
}
export function forgetJoin(){
  try{sessionStorage.removeItem(joinReturn)}catch{}
}
export function takeComputerRequest(initial=false){
  const hash=location.hash
  if(hash.startsWith('#join=')){
    // The code grants access: it leaves the address bar at once.
    history.replaceState(null,'',location.pathname)
    const join=hash.slice(6).toUpperCase()
    if(!joinPattern.test(join)) return {invalid:true}
    const request={join,expires:Date.now()+oneDay}
    try{sessionStorage.setItem(joinReturn,JSON.stringify(request))}catch{}
    return request
  }
  const incoming=/^#(?:device|pair)(?:=|$)/i.test(hash)
  if(!incoming && !initial) return
  if(incoming) history.replaceState(null,'',location.pathname)
  const now=Date.now(),expires=now+fiveMinutes
  let previous
  try{
    const raw=sessionStorage.getItem(deviceReturn)
    sessionStorage.removeItem(deviceReturn)
    if(raw && raw.length<200) previous=JSON.parse(raw)
  }catch{ /* A fresh link still works with storage disabled. */ }
  if(incoming){
    const challenge=hash.slice(8)
    if(hash.startsWith('#device=') && challengePattern.test(challenge)) return {challenge,expires}
    if(hash.startsWith('#pair=') && hash.length<=3080){
      try{
        const link=decodeURIComponent(hash.slice(6))
        if(link.length<=1024 && encodeURIComponent(link)===hash.slice(6))
          return {pair:invitation(link),expires}
      }catch{ /* Show one generic error, never the URL. */ }
    }
    return {invalid:true}
  }
  if(hash) return
  if(!previous || typeof previous.challenge!=='string' || !challengePattern.test(previous.challenge) ||
     !Number.isSafeInteger(previous.expires) || previous.expires>expires) return keptJoin()
  if(previous.expires<=now) return {invalid:true}
  return {challenge:previous.challenge,expires:previous.expires}
}
export function rememberComputer({challenge,expires}){
  if(challengePattern.test(challenge) && expires>Date.now()){
    try{sessionStorage.setItem(deviceReturn,JSON.stringify({challenge,expires}))}catch{}
  }
}
// A cache belongs to one in-memory peer object. Each request captures its
// own immutable base so overlapping refreshes cannot combine two versions.
const snapshots=new WeakMap()
const largeSections=['jobs','goals','schedules','workflows','linkedWork','chatSessions','metrics']
// Authenticate the envelope first. Cap the decoded output as it arrives,
// before parsing it or replacing any verified pool state.
async function unpack(data){
  if(!data?.gzipV1) return data
  const failed=()=>new Error('Could not read the workspace update. Refresh to try again.')
  const {size,gzipV1}=data
  if(!Number.isSafeInteger(size) || size<1 || size>24*1024*1024 ||
    typeof gzipV1!=='string' || !/^[\w-]+$/.test(gzipV1)) throw failed()
  try{
    const reader=new Blob([decode(gzipV1)]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    const bytes=new Uint8Array(size)
    let offset=0
    for(;;){
      const {done,value}=await reader.read()
      if(done) break
      if(offset+value.length>size){await reader.cancel();throw failed()}
      bytes.set(value,offset)
      offset+=value.length
    }
    if(offset!==size) throw failed()
    const state=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
    if(!state?.snapshotV1) throw failed()
    return state
  }catch{throw failed()}
}
function restore(target,base,data){
  if(!data?.snapshotV1){
    if(snapshots.get(target)===base) snapshots.delete(target)
    return data
  }
  const {snapshotV1:tags,...state}=data
  const invalid=()=>new Error('Could not verify the workspace update. Refresh to try again.')
  if(state.self!==target.id || !state.account?.id || !state.browserSession ||
     typeof tags!=='object' || Array.isArray(tags)) throw invalid()
  const saved={}
  for(const [name,tag] of Object.entries(tags)){
    if(!largeSections.includes(name) || typeof tag!=='string' || !tokenPattern.test(tag)) throw invalid()
    if(Object.hasOwn(state,name)) saved[name]=structuredClone(state[name])
    else{
      if(!base || base.account!==state.account.id || base.tags[name]!==tag || !Object.hasOwn(base.saved,name)) throw invalid()
      saved[name]=base.saved[name]
      state[name]=structuredClone(saved[name])
    }
  }
  if(snapshots.get(target)===base) snapshots.set(target,{account:state.account.id,tags,saved})
  return state
}
export async function exchange(target,op,data,id,send,{long}={}){
  const sync=op==='state' && !!target.pool
  const base=sync?snapshots.get(target):undefined
  if(sync) data={...data,snapshotV1:base?.tags||{},linkedWorkV1:true,gzipV1:typeof DecompressionStream==='function'}
  const {pin,code,token}=target
  const request=crypto.randomUUID()
  const key=await digest(token||code)
  const box=await seal(key,'luma.task.v1:request:'+pin,{op,data,id,request,at:Date.now(),token})
  const noteWrite=typeof data?.text==='string' && (data.kind==='notes' && ['create','edit'].includes(data.op) ||
    ['insights','previewStart'].includes(data.op))
  const upload=op==='localUniverse' && data?.op==='chunk' || op==='organizer' && (noteWrite && box.length>32768 || data?.op==='attachment' && ['write','saveTranscript'].includes(data.action) && box.length>65536)
  // What is over the small size of a send goes one at a time, as a long message. A piece of a file goes as one.
  const piece=upload || op==='engine' && long==='file' && box.length>32768
  const way=piece?'noteFile':box.length>32768?'chatMessage':'send'
  if(box.length>760000)
    throw Object.assign(new Error('This is too much to send at once. Send fewer or smaller things.'),{status:413,code:'too_large'})
  let result
  try{result=await send({op:way,pin,box})}
  catch(error){
    if(error.status===401 || error.status===403) snapshots.delete(target)
    throw error
  }
  const message=await read(key,'luma.task.v1:response:'+pin,result.box)
  if(message.request!==request) throw new Error('Unverified response. Check the coordinator.')
  if(message.status!==200){
    const error=new Error(String(message.data?.error||'The coordinator declined this request.').slice(0,320))
    if(message.status===401 || message.status===403) snapshots.delete(target)
    error.status=message.status
    const code=message.data?.code
    if(typeof code==='string' && /^[a-z][a-z0-9_]{0,39}$/.test(code)) error.code=code
    throw error
  }
  if(sync){
    try{return {data:restore(target,base,await unpack(message.data)),receipt:result.receipt}}
    catch(error){snapshots.delete(target);throw error}
  }
  return {data:message.data,receipt:result.receipt}
}
export async function linkPool(key,target,send,{privateLink=false,name,id}={}){
  const local=privateLink?await makeBrowserKey(key):null
  let binding=false
  try{
    return await pair(key,target,send,local,()=>{binding=true},{name,id})
  }catch(error){
    // After a bind has been attempted, its acknowledgement might have
    // been lost. Keep the key so reloading can still open that pool.
    if(local && !binding) try{localStorage.removeItem(localName(local.id))}catch{}
    throw error
  }
}
async function pair(key,target,send,local,bind,who={}){
  const {pin,code}=target
  if(code){
    const {data}=await exchange(target,'pair',{platform:'web',capabilities:[],name:who.name||'Luma web account',
      ...(who.id?{browserId:who.id}:{}),code},undefined,send)
    target={id:data.deviceId,pin,token:data.token}
  }
  if(!validPeer(target)) throw new Error('Could not confirm access to this Constellation.')
  const {data,receipt}=await exchange(target,'state',{},undefined,send)
  if(data.self!==target.id || !data.account || !data.browserSession || !tokenPattern.test(receipt))
    throw new Error('This invitation could not be confirmed. Check access on your coordinator.')
  const host=data.devices.find(d=>d.id===data.pool.coordinatorId)
  const title=[host?.name,data.account.name].filter(Boolean).join(' · ').slice(0,132)
  const entry={pin,id:target.id,token:target.token,title}
  const box=local?privatePrefix+local.id+await seal(local.chat,linkAAD(local.id),entry):await seal(key,membership,entry)
  bind()
  const grant=await send({op:'link',box,pin,receipt})
  const pool={...entry,pool:grant.id,expires:grant.expires}
  if(local) localKeys.set(pool,local)
  return {pool,state:data}
}

// Never widen a previous tab grant without an explicit choice on that tab.
const oldTab='luma.workspace.v1',oldSaved='luma.workspace.remember.v1'
export async function legacyAccess(binding,getRememberKey){
  try{
    const packet=sessionStorage.getItem(oldTab)
    if(packet && packet.length<8192){
      const previous=await read(await digest(binding),oldTab,packet)
      if(validPeer(previous)) return previous
    }
  }catch{}
  try{
    const packet=localStorage.getItem(oldSaved)
    if(!packet || packet.length>4096) return
    const key=await accountKey(await getRememberKey())
    const {peer,expires}=await read(key,oldSaved+'|'+location.origin,packet)
    if(validPeer(peer) && Number.isSafeInteger(expires) && expires>Date.now()) return {...peer,remembered:packet}
  }catch{}
}
export function removeLegacy(previous){
  try{sessionStorage.removeItem(oldTab)}catch{}
  try{if(previous?.remembered===localStorage.getItem(oldSaved)) localStorage.removeItem(oldSaved)}catch{}
}

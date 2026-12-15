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
  if(typeof value!=='string'||!tokenPattern.test(value)) throw new Error('Sign in again to access your machine pools.')
  return crypto.subtle.importKey('raw',decode(value),'AES-GCM',false,['encrypt','decrypt'])
}
export async function openPools(key,pools){
  return Promise.all(pools.map(async({id,box,expires,offline},index)=>{
    if(offline===true && box===undefined && typeof id==='string' && /^[a-f0-9]{32}$/.test(id) &&
       Number.isSafeInteger(expires) && expires>Date.now())
      return {pool:id,expires,offline:true,title:'Pool '+(index+1)+' · Offline'}
    const entry=await read(key,membership,box)
    if(!validPeer(entry) || !/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(expires) || expires<=Date.now())
      throw new Error('This pool is unavailable. Refresh your account.')
    return {...entry,pool:id,expires}
  }))
}
export function invitation(raw){
  const params=new URLSearchParams(raw.slice('luma://pair?'.length))
  const pin=params.get('pin'),code=params.get('code')
  if(!raw.startsWith('luma://pair?') || params.size!==3 || params.get('url')!==location.origin ||
    !/^[a-f0-9]{64}$/.test(pin) || !tokenPattern.test(code))
    throw new Error('Use a fresh Pair web workspace invitation from your coordinator.')
  return {pin,code}
}
// A desktop sign-in challenge is a public digest. A pairing link, by contrast,
// grants access. Decode that link once in memory and never take it through SSO.
const deviceReturn='luma.workspace.device.v1'
const challengePattern=/^[a-f0-9]{64}$/
const fiveMinutes=300000
export function takeComputerRequest(initial=false){
  const hash=location.hash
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
  if(hash || !previous || typeof previous.challenge!=='string' || !challengePattern.test(previous.challenge) ||
     !Number.isSafeInteger(previous.expires) || previous.expires>expires) return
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
const largeSections=['jobs','goals','schedules','workflows','chatSessions','metrics']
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
export async function exchange(target,op,data,id,send){
  const sync=op==='state' && !!target.pool
  const base=sync?snapshots.get(target):undefined
  if(sync) data={...data,snapshotV1:base?.tags||{},gzipV1:typeof DecompressionStream==='function'}
  const {pin,code,token}=target
  const request=crypto.randomUUID()
  const key=await digest(token||code)
  const box=await seal(key,'luma.task.v1:request:'+pin,{op,data,id,request,at:Date.now(),token})
  if(box.length>65536) throw new Error('Shorten your request.')
  let result
  try{result=await send({op:'send',pin,box})}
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
    throw error
  }
  if(sync){
    try{return {data:restore(target,base,await unpack(message.data)),receipt:result.receipt}}
    catch(error){snapshots.delete(target);throw error}
  }
  return {data:message.data,receipt:result.receipt}
}
export async function linkPool(key,target,send){
  const {pin,code}=target
  if(code){
    const {data}=await exchange(target,'pair',{platform:'web',capabilities:[],name:'Luma web account',code},undefined,send)
    target={id:data.deviceId,pin,token:data.token}
  }
  if(!validPeer(target)) throw new Error('Could not confirm access to this pool.')
  const {data,receipt}=await exchange(target,'state',{},undefined,send)
  if(data.self!==target.id || !data.account || !data.browserSession || !tokenPattern.test(receipt))
    throw new Error('This invitation could not be confirmed. Check access on your coordinator.')
  const host=data.devices.find(d=>d.id===data.pool.coordinatorId)
  const title=[host?.name,data.account.name].filter(Boolean).join(' · ').slice(0,132)
  const entry={pin,id:target.id,token:target.token,title}
  const box=await seal(key,membership,entry)
  const grant=await send({op:'link',box,pin,receipt})
  return {pool:{...entry,pool:grant.id,expires:grant.expires},state:data}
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

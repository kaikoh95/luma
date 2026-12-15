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
  return Promise.all(pools.map(async({id,box,expires})=>{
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
export async function exchange(target,op,data,id,send){
  const {pin,code,token}=target
  const request=crypto.randomUUID()
  const key=await digest(token||code)
  const box=await seal(key,'luma.task.v1:request:'+pin,{op,data,id,request,at:Date.now(),token})
  if(box.length>32768) throw new Error('Shorten your request.')
  const result=await send({op:'send',pin,box})
  const message=await read(key,'luma.task.v1:response:'+pin,result.box)
  if(message.request!==request) throw new Error('Unverified response. Check the coordinator.')
  if(message.status!==200){
    const error=new Error(String(message.data?.error||'The coordinator declined this request.').slice(0,320))
    error.status=message.status
    throw error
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

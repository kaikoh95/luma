export const universeId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
// What the store of a signed-in Universe takes for one file: the bucket of supabase/migrations. A Universe on this
// computer has its disk as the bound.
export const universeOriginalLimit=25*1024*1024
export const universeGraphLimit=4*1024*1024
const encode=new TextEncoder()
const decode=new TextDecoder('utf-8',{fatal:true})
const base64=/^[\w-]+$/

export function universeEncode(bytes){
  let binary=''
  for(let i=0;i<bytes.length;i+=32768) binary+=String.fromCharCode(...bytes.subarray(i,i+32768))
  return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
function fromBase64(text){
  if(typeof text!=='string' || !base64.test(text)) throw Error('Invalid Universe ciphertext.')
  const bytes=Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
  if(universeEncode(bytes)!==text) throw Error('Invalid Universe encoding.')
  return bytes
}
export {fromBase64 as universeDecode}
export const createUniverseRecovery=()=>universeEncode(crypto.getRandomValues(new Uint8Array(32)))
export async function universeKeyBytes(recovery,scope){
  if(typeof recovery!=='string' || recovery.length!==43 || typeof scope!=='string' || !scope)
    throw Error('Enter a Universe recovery key.')
  const key=await crypto.subtle.importKey('raw',fromBase64(recovery),'HKDF',false,['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt:encode.encode(scope),
    info:encode.encode('luma.universe.v1')},key,256))
}
export async function importUniverseKey(data){
  if(typeof data==='string') data=fromBase64(data)
  if(data?.length!==32) throw Error('Invalid Universe runtime key.')
  return crypto.subtle.importKey('raw',data,'AES-GCM',false,['encrypt','decrypt'])
}
export const universeKey=async(recovery,scope)=>importUniverseKey(await universeKeyBytes(recovery,scope))
const params=(iv,kind,id)=>({name:'AES-GCM',iv,additionalData:encode.encode(JSON.stringify(['luma.universe.v1',kind,id]))})
export async function sealUniverseBytes(key,kind,id,bytes){
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const encrypted=await crypto.subtle.encrypt(params(iv,kind,id),key,bytes)
  const result=new Uint8Array(iv.length+encrypted.byteLength)
  result.set(iv)
  result.set(new Uint8Array(encrypted),iv.length)
  return result
}
export async function openUniverseBytes(key,kind,id,bytes){
  if(bytes.length<28) throw Error('Invalid Universe ciphertext.')
  try{return new Uint8Array(await crypto.subtle.decrypt(params(bytes.subarray(0,12),kind,id),key,bytes.subarray(12)))}
  catch{throw Error('This key could not unlock Universe data.')}
}
export async function sealUniverseGraph(key,version,graph){
  const ciphertext=universeEncode(await sealUniverseBytes(key,'graph',version,encode.encode(JSON.stringify(graph))))
  if(ciphertext.length>universeGraphLimit) throw Error('Universe is full. Remove an entry before adding more.')
  return ciphertext
}
export async function openUniverseGraph(key,{version,ciphertext}){
  if(!universeId.test(version) || typeof ciphertext!=='string' || ciphertext.length>universeGraphLimit)
    throw Error('Invalid Universe graph.')
  const graph=JSON.parse(decode.decode(await openUniverseBytes(key,'graph',version,fromBase64(ciphertext))))
  if(graph?.schema!==1 || !Array.isArray(graph.entries) || !Array.isArray(graph.themes) ||
      !Array.isArray(graph.machines) || !Array.isArray(graph.proposals) ||
      !Array.isArray(graph.reviewed) || !Array.isArray(graph.garbage) || !graph.settings)
    throw Error('This Universe graph version is unavailable.')
  return graph
}

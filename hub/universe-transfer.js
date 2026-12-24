import {randomUUID} from 'node:crypto'
import {Problem,requireThat} from './core.js'
import {universeGraphLimit,universeId} from '../web/universe-crypto.js'

const block=180_000
const ttl=5*60_000
// A file of a Universe on this computer has no number: it is staged in memory, and then lies on the disk.
const size=id=>id?Number.MAX_SAFE_INTEGER:universeGraphLimit+256
function room(length){
  try{return Buffer.allocUnsafe(length)}
  catch{throw new Problem(413,'This computer has no memory for a file this large. Split or shrink it.')}
}

// The relay sees only the pairing envelope. Stage at most two writes on the
// coordinator, and commit the complete payload once under its graph version.
export function universeTransfer(local,allowed){
  const staged=new Map()
  return async(self,data)=>{
    const verify=()=>requireThat(allowed(self),403,'Use the linked owner workspace.')
    verify()
    for(const [key,entry] of staged) if(entry.until<=Date.now() || !allowed(entry.self)) staged.delete(key)
    const {op,id,offset,transfer}=data
    requireThat(id===undefined || universeId.test(id),400,'Choose a Universe original.')
    if(op==='status' && !local.exists()) return {available:false}
    const {store,dataKey,id:universeIdLabel}=await local.connection()
    verify()
    if(op==='status') return {available:true,id:universeIdLabel}
    if(op==='key') return {dataKey}
    if(op==='delete' && id){await store.original('DELETE',id);return {ok:true}}
    if(op==='read'){
      requireThat(Number.isSafeInteger(offset) && offset>=0,400,'Choose a Universe offset.')
      if(id){
        const {bytes,end}=store.originalChunk(id,offset,block)
        return {chunk:bytes.toString('base64url'),end}
      }
      const {scope,row}=await store.read()
      requireThat(offset===0 || row.version===data.version,409,'Universe changed. Reload and try again.')
      requireThat(offset<=row.ciphertext.length,400,'Choose a Universe offset.')
      return {scope,version:row.version,chunk:row.ciphertext.slice(offset,offset+block),end:row.ciphertext.length}
    }
    if(op==='begin'){
      requireThat(Number.isSafeInteger(data.length) && data.length>0 && data.length<=size(id),413,'This Universe update is too large.')
      requireThat(staged.size<2 && ![...staged.values()].some(entry=>entry.self===self),409,'A Universe upload is already in progress.')
      const key=randomUUID()
      staged.set(key,{self,id,bytes:room(data.length),received:0,until:Date.now()+ttl})
      return {transfer:key}
    }
    const entry=staged.get(transfer)
    requireThat(entry?.self===self && entry.id===id,409,'Start the Universe upload again.')
    if(op==='cancel'){staged.delete(transfer);return {ok:true}}
    if(op==='chunk'){
      const {chunk}=data
      requireThat(offset===entry.received && typeof chunk==='string' && /^[\w-]+$/.test(chunk) && chunk.length<=Math.ceil(block*4/3),400,'Invalid Universe chunk.')
      const bytes=Buffer.from(chunk,'base64url')
      requireThat(bytes.length<=block && bytes.length+offset<=entry.bytes.length,413,'This Universe update is too large.')
      bytes.copy(entry.bytes,offset)
      entry.received+=bytes.length
      return {ok:true}
    }
    requireThat(op==='commit' && entry.received===entry.bytes.length,400,'Finish uploading Universe before saving.')
    staged.delete(transfer)
    verify()
    if(id) await store.original('PUT',id,entry.bytes)
    else{
      let value
      try{value=JSON.parse(entry.bytes.toString())}catch{throw new Problem(400,'Invalid Universe update.')}
      await store.write(value)
    }
    return {ok:true}
  }
}

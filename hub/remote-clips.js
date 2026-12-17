// Hosted workspaces can read the account's already shared clips. No browser
// opt-in, local pasteboard access, arbitrary paths or write operations here.
import {readChunk,maxFile} from './files.js'
import {requireThat} from './core.js'

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const unavailable='This attachment is no longer available.'

export function handleClips(hub,self,data){
  hub.maintain()
  const account=hub.identity(self)
  const viewer=hub.clipOwner(self)
  const desktop=['macos','windows','linux'].includes(viewer?.platform)
  requireThat((desktop || (viewer?.platform==='web' && Date.parse(viewer.expiresAt)>Date.now())) &&
    viewer.cloudPin && hub.data.cloud?.expires>Date.now(),403,'Use a linked workspace or desktop to view shared clips.')
  if(desktop){
    const {op,...fields}=data||{}
    if(op==='set'){
      requireThat(Object.keys(fields).length>0 && Object.keys(fields).every(k=>['enabled','retentionDays'].includes(k)),400,'Invalid sync settings.')
      return hub.clipboard(self,fields)
    }
    requireThat(viewer.clipSync===true,403,'Enable sync on this computer first.')
    if(op==='share' || op==='delete'){
      requireThat(Object.keys(fields).length===1 && (op==='share'?typeof fields.text==='string':uuid.test(fields.id)),400,'Invalid clip.')
      return hub.clipboard(self,op==='share'?{text:fields.text}:{delete:fields.id})
    }
  }
  const list=data?.op==='list'
  requireThat(list || data?.op==='read',403,'Shared clipboard history is read-only.')
  requireThat(Object.keys(data).length===(list?(data.before===undefined?1:2):3) && (!list || data.before===undefined || typeof data.before==='string' && uuid.test(data.before)) && (list ||
    (typeof data.id==='string' && uuid.test(data.id) && Number.isSafeInteger(data.offset))),400,'Invalid clip request.')

  // Check both the account stamped on the item and the current opt-in of the
  // actual sender on every chunk. Sharing a machine never grants its history.
  const senders=hub.clipSenders(account.id)
  const clips=[]
  let found=data.before===undefined
  for(const clip of hub.data.clips){
    if(clip.accountId!==account.id || !senders.has(clip.from) || !uuid.test(clip.id)) continue
    if(!found){found=clip.id===data.before;continue}
    const {id,from,kind='text',text,createdAt,name,mime,size,fingerprint}=clip
    if(kind==='text'){
      if(list && typeof text==='string' && text.length<=1800) clips.push({id,from,kind,text,createdAt})
    }else if(['file','audio','video','image'].includes(kind) && Number.isSafeInteger(size) && size>0 &&
      size<=maxFile && /^[0-9a-f]{64}$/.test(fingerprint) && typeof name==='string' && name.length<=240 &&
      !/[\\/\p{C}]/u.test(name) && typeof mime==='string' && /^[a-z]+\/[\w.+-]{1,48}$/.test(mime)){
      if(!list && id===data.id) return readChunk(hub.files,clip,data.offset)
      if(list && hub.files.saved.has(id)) clips.push({id,from,kind,name,mime,size,fingerprint,createdAt})
    }
    if(clips.length>50) break
  }
  requireThat(list,404,unavailable)
  requireThat(found,409,'Clipboard history changed. Return to the latest clips.')
  const more=clips.length>50
  if(more) clips.pop()
  return {enabled:senders.size>0,clips,...(senders.size?{clipRetentionDays:hub.data.clipRetention?.[account.id]??90}:{}),
    ...(more?{clipCursor:clips.at(-1).id}:{})}
}

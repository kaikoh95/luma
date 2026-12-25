// Hosted workspaces can read the account's already shared clips. No browser
// opt-in, local pasteboard access, arbitrary paths or write operations here.
import {clipTextFits,fitClips} from './clip-store.js'
import {requireThat,clipWay} from './core.js'

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const unavailable='This attachment is no longer available.'

// Contract 5.22: the clips and their files come from the rows, in today's form.
const clipsFor=(hub,self,way)=>way.page(hub,self,{whole:true}).clips
const chunk=(hub,self,way,clip,offset)=>way.download(hub,self,clip.id,offset).then(part=>{
  requireThat(part,404,unavailable)
  return part
})

function attachment({kind,size,fingerprint,name,mime}){
  return ['file','audio','video','image'].includes(kind) && Number.isSafeInteger(size) && size>0 &&
      /^[0-9a-f]{64}$/.test(fingerprint) && typeof name==='string' && name.length<=240 &&
      !/[\\/\p{C}]/u.test(name) && typeof mime==='string' && /^[a-z]+\/[\w.+-]{1,48}$/.test(mime)
}

function exact(data,...keys){
  return Object.keys(data).length===keys.length+1 && keys.every(k=>Object.hasOwn(data,k))
}

// Only a phone can change its own opt-in. Verify the original sender on
// every read, including when sync changes in the middle of a download.
export function phoneClipboard(hub,self,data){
  const way=clipWay(hub)
  hub.maintain()
  const device=hub.clipOwner(self)
  requireThat(device?.cloudPin && ['ios','android'].includes(device.platform) &&
    hub.data.cloud?.expires>Date.now(),403,'Open Clipboard on your paired phone.')
  if(data.op==='begin' && exact(data,'name','mime','size')) return hub.files.beginUpload(hub,self,data)
  if((data.op==='write' && exact(data,'id','offset','bytes')) || (data.op==='cancel' && exact(data,'id')))
    return hub.files.transfer(hub,self,data)
  if((data.op==='read' && exact(data,'id','offset')) || (Object.keys(data).length===1 && data.delete)){
    const account=hub.files.access(hub,self)
    const id=data.op==='read'?data.id:data.delete
    requireThat(typeof id==='string' && uuid.test(id),400,'Choose a clipboard item.')
    const clip=clipsFor(hub,self,way).find(c=>c.id===id && c.accountId===account)
    requireThat(clip && hub.clipSenders(account).has(clip.from),404,unavailable)
    if(data.op==='read'){
      requireThat(attachment(clip),404,unavailable)
      return chunk(hub,self,way,clip,data.offset)
    }
  }else{
    requireThat(Object.keys(data).length===1 && (typeof data.enabled==='boolean' ||
      typeof data.text==='string'),400,'Choose a clipboard setting or item.')
  }
  return hub.clipboard(self,data)
}

export function phoneClips(hub,self,state){
  const result={clipSyncV1:true,clipFilesV1:true,clips:[]}
  const way=hub.adapters?.clipboard
  if(!state.clipSync || !way || way.offline) return result
  const account=hub.identity(self).id
  const senders=hub.clipSenders(account)
  let remaining=128*1024
  for(const clip of clipsFor(hub,self,way)){
    const {accountId,id,from,kind='text',text,createdAt,name,size,mime,fingerprint}=clip
    if(accountId!==account || !senders.has(from) || !uuid.test(id)) continue
    const item={id,from,kind,createdAt}
    if(kind==='text' && typeof text==='string') item.text=text
    else if(attachment(clip)) Object.assign(item,{name,text:name,size,mime,fingerprint})
    else continue
    // A text that the rest of the reply has no room for is left out, and the older clips still go.
    const bytes=Buffer.byteLength(JSON.stringify(item))
    if(bytes>remaining) continue
    remaining-=bytes
    result.clips.push(item)
    if(result.clips.length===50) break
  }
  return result
}

export function handleClips(hub,self,data){
  const way=clipWay(hub)
  hub.maintain()
  const account=hub.identity(self)
  const viewer=hub.clipOwner(self)
  const desktop=['macos','windows','linux'].includes(viewer?.platform)
  requireThat((desktop || (viewer?.platform==='web' && Date.parse(viewer.expiresAt)>Date.now())) &&
    viewer.cloudPin && hub.data.cloud?.expires>Date.now(),403,'Use a linked workspace or desktop to view shared clips.')
  if(data?.op==='paste'){
    requireThat(Object.keys(data).length===2 && typeof data.text==='string',400,'Invalid clip.')
    return hub.clipboard(self,{paste:data.text})
  }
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
  for(const clip of clipsFor(hub,self,way)){
    if(clip.accountId!==account.id || !senders.has(clip.from) || !uuid.test(clip.id)) continue
    if(!found){found=clip.id===data.before;continue}
    const {id,from,kind='text',text,createdAt,name,mime,size,fingerprint}=clip
    if(kind==='text'){
      if(list && typeof text==='string' && clipTextFits(text)) clips.push({id,from,kind,text,createdAt})
    }else if(attachment(clip)){
      if(!list && id===data.id) return chunk(hub,self,way,clip,data.offset)
      if(list) clips.push({id,from,kind,name,mime,size,fingerprint,createdAt})
    }
    if(clips.length>50) break
  }
  requireThat(list,404,unavailable)
  requireThat(found,409,'Clipboard history changed. Return to the latest clips.')
  const shown=fitClips(clips.slice(0,50)),more=clips.length>shown.length
  return {enabled:senders.size>0,clips:shown,...(senders.size?{clipRetentionDays:way.state(hub,self).days}:{}),
    ...(more?{clipCursor:shown.at(-1).id}:{})}
}

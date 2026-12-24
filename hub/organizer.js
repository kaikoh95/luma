import {item} from './note-item.js'
import {randomUUID} from 'node:crypto'
import {handleNotePreviews} from './note-previews.js'
import {previewNote,selectNoteWriter} from './note-writing.js'
import {notesRefused,requireThat} from './core.js'


// Only the coordinator's built-in Luma items. Project explicit fields and page
// the response so unrelated records and large histories never enter the relay.
const size=10
// A part of a file of a note on its way, which may be as large as a full piece.
export const noteUpload=data=>data?.op==='attachment' && ['write','saveTranscript'].includes(data.action)
const shareChanges=new WeakMap()
function withShareChange(hub,id,operation){
  let pending=shareChanges.get(hub)
  if(!pending){pending=new Set();shareChanges.set(hub,pending)}
  requireThat(!pending.has(id),409,'Sharing is being updated. Try again in a moment.')
  pending.add(id)
  return Promise.resolve().then(operation).finally(()=>pending.delete(id))
}
function pageIndex(value){
  requireThat(value===undefined || (Number.isSafeInteger(value) && value>=0),400,'Choose a valid page.')
  return value??0
}
export function page(rows,index,kind){
  const n=Math.min(index,Math.max(0,Math.ceil(rows.length/size)-1))
  return {index:n,items:rows.slice(n*size,(n+1)*size).map(row=>item(kind,row))}
}

const noteOps=new Set(['list','create','edit','remove','pin','toggle','draft','publish','published','attachment',
  'publicNoteStatus','sharePublicNote','revokePublicNote','previewStart','previewHistory','previewRead','previewDelete'])
export const handlesNotes=({kind,op})=>(kind===undefined || kind==='notes') && noteOps.has(op)
export function mustAttach(files,data){
  const {kind}=data
  requireThat(files && !Object.hasOwn(data,'accountId') && (kind===undefined || kind==='notes'),403,'Use the local app or your linked owner workspace.')
}
export function previewsOf(hub,self,data,metrics,project){
  const owner=hub.identity(self).id==='owner'
  requireThat(owner && !Object.hasOwn(data,'accountId'),403,'Use the owner workspace to review writing previews.')
  return handleNotePreviews(hub,self,data,metrics,project)
}
function notSharing(hub,id){
  requireThat(!shareChanges.get(hub)?.has(id),409,'Sharing is being updated. Try again in a moment.')
}
// A shared note is taken back from the public before it goes.
export async function removeShared(hub,self,id,marks,remove){
  notSharing(hub,id)
  if(!await marks.has(id)) return remove()
  return withShareChange(hub,id,async()=>{
    await hub.publicNotes.publicNote(self,'revokePublicNote',id)
    await marks.drop(id)
    return remove()
  })
}

// The share actions of a note, over the notes and the marks of either store.
export function shareNote(hub,self,data,{readable,project,marks,shows}){
  const {op,id,version}=data
  requireThat(hub.identity(self).id==='owner' && hub.publicNotes?.signedIn,403,'Sign in on the coordinator to share a note.')
  requireThat(!Object.hasOwn(data,'text') && typeof id==='string',400,'Choose a saved note.')
  const note=readable().find(row=>row.id===id)
  requireThat(note,404,'This note is no longer available.')
  if(op==='publicNoteStatus') return hub.publicNotes.publicNote(self,op,id)
  return withShareChange(hub,id,async()=>{
    const current=readable().find(row=>row.id===id)
    requireThat(current,404,'This note is no longer available.')
    const newShare=op==='sharePublicNote' && !await marks.has(id)
    if(op==='sharePublicNote'){
      requireThat(version===project(current).version && shows(current).trim(),409,'Save the latest note before sharing.')
      if(newShare) await marks.add(id)
    }
    try{
      return await hub.publicNotes.publicNote(self,op,id,op==='sharePublicNote'?shows(current):undefined)
    }catch(error){
      if(newShare && error.definitelyUnpublished){
        try{await marks.drop(id)}catch{}
      }
      throw error
    }
  })
}

export function handleOrganizer(hub,self,data,metrics){
  const account=hub.identity(self),owner=account.id==='owner'
  requireThat(data && typeof data==='object' && !Array.isArray(data),400,'Choose an organizer action.')
  const {kind,op,id,text,seconds,version}=data
  // Membership is resolved from the authenticated pairing. Keep member
  // notebooks outside the host's notes, agent context and timer inventory.
  if(!owner){
    requireThat(account.role==='member' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(account.id) &&
      !Object.hasOwn(data,'accountId') && (kind===undefined || kind==='notes') &&
      !['selectWriter','insights'].includes(op),403,'Use your own notebook in this Constellation.')
  }
  if(op==='selectWriter') return selectNoteWriter(hub,self,data)
  if(op==='insights') return previewNote(hub,self,data,metrics)
  const adapter=hub.adapters?.notes
  if(handlesNotes(data)){
    if(!adapter) throw notesRefused()
    return adapter.handle(hub,self,data,metrics)
  }
  // Timers go on where the notes cannot be read, with an empty notebook beside them.
  requireThat(kind==='timers',400,'Choose notes or timers.')
  let timerPage=pageIndex(data.timerPage)
  if(op!=='list'){
    requireThat(['create','edit','remove'].includes(op),400,'create')
    const rows=hub.data.timers
    const index=op==='create'?-1:rows.findIndex(row=>row.id===id)
    if(op!=='create'){
      requireThat(typeof id==='string' && index>=0,404,'string')
      requireThat(version===item(kind,rows[index]).version,409,'This item changed on another device. Refresh and check it before continuing.')
    }
    if(op==='remove') rows.splice(index,1)
    else{
      requireThat(Number.isInteger(seconds) && seconds>=1 && seconds<=86400,400,'Choose a timer between one second and 24 hours.')
      // Restart with a new ID so the native notification is cancelled and replaced.
      if(op==='edit') rows.splice(index,1)
      rows.unshift({id:randomUUID(),seconds,endsAt:Date.now()+seconds*1000})
      timerPage=0
    }
    hub.save()
  }
  if(adapter && !adapter.offline){
    const {noteFilter,noteQuery,notePage}=data
    return adapter.handle(hub,self,{op:'list',noteFilter,noteQuery,notePage,timerPage},metrics)
  }
  const timers=page(hub.data.timers,timerPage,'timers')
  return {now:Date.now(),autosave:true,libraryV1:true,publishV1:true,pageSize:size,notes:[],notePage:0,totalNotes:0,noteCount:0,
    pinnedCount:0,draftCount:0,openTaskCount:0,timers:timers.items,timerPage:timers.index,totalTimers:hub.data.timers.length}
}

import {item} from './note-item.js'
import {randomUUID} from 'node:crypto'
import {handleNotePreviews} from './note-previews.js'
import {noteWriter,previewNote,selectNoteWriter} from './note-writing.js'
import {notesRefused,requireThat} from './core.js'
import {canAttach,editableNote,noteFileLimits,replaceNoteText} from './note-files.js'
import {markLocalNote,visibleNotes} from './local-work.js'
import {fitsNoteDocument,noteDocumentMessage,noteRows,noteSearch} from '../web/note-lines.js'

// Only the coordinator's built-in Luma items. Project explicit fields and page
// the response so unrelated records and large histories never enter the relay.
const size=10
const validDraftId=id=>typeof id==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
const validText=({op,text,checkpoint,draft})=>typeof text==='string' && text.isWellFormed() && fitsNoteDocument(text) &&
  (op==='edit' || !!text.trim() || (checkpoint===true && draft===true))
const shareChanges=new WeakMap()
function withShareChange(hub,id,operation){
  let pending=shareChanges.get(hub)
  if(!pending){pending=new Set();shareChanges.set(hub,pending)}
  requireThat(!pending.has(id),409,'Sharing is being updated. Try again in a moment.')
  pending.add(id)
  return Promise.resolve().then(operation).finally(()=>pending.delete(id))
}
const publishedNote=row=>row.draft?row.published:row
function pageIndex(value){
  requireThat(value===undefined || (Number.isSafeInteger(value) && value>=0),400,'Choose a valid page.')
  return value??0
}
export function page(rows,index,kind){
  const n=Math.min(index,Math.max(0,Math.ceil(rows.length/size)-1))
  return {index:n,items:rows.slice(n*size,(n+1)*size).map(row=>item(kind,row))}
}

function library(rows,index,noteFilter,noteQuery,created,project){
  const matches=noteSearch(noteQuery)
  // One byte per row. Scan the text once, without sorting the actual notes or
  // accumulating copies, normalized strings or task arrays for every match.
  const selected=new Uint8Array(rows.length)
  let totalNotes=0,pinnedCount=0,draftCount=0,openTaskCount=0,matchingPins=0
  for(const [i,row] of rows.entries()){
    const pinned=row.pinned===true
    if(pinned) pinnedCount++
    if(row.draft) draftCount++
    let open=0
    if(row.text.includes('[ ]')){
      for(const {task} of noteRows(row.text)) if(task && !task.checked) open++
      openTaskCount+=open
    }
    if((noteFilter==='pinned' && !pinned) || (noteFilter==='drafts' && !row.draft) ||
       (noteFilter==='tasks' && !open) || !matches(row.text)) continue
    selected[i]=1
    if(pinned) matchingPins++
    totalNotes++
  }
  // A new note is the first unpinned result when it matches. Other changes
  // keep the requested page, clamped if the last match on a page disappears.
  if(created && selected[0]) index=Math.floor(matchingPins/size)
  const notePage=Math.min(index,Math.max(0,Math.ceil(totalNotes/size)-1))
  const start=notePage*size,notes=[]
  let pin=0,other=matchingPins,needed=Math.min(size,totalNotes-start)
  for(let i=0;needed && i<rows.length;i++){
    if(!selected[i]) continue
    const offset=(rows[i].pinned===true?pin++:other++)-start
    if(offset<0 || offset>=size) continue
    const note=project(rows[i])
    if(note.text.length>5000){
      // The full revision and its attachments are fetched independently.
      note.text=note.text.slice(0,5000).toWellFormed()
      note.excerpt=true
    }
    notes[offset]=note
    needed--
  }
  return {libraryV1:true,publishV1:true,noteFilter,noteQuery,notes,notePage,totalNotes,noteCount:rows.length,pinnedCount,draftCount,openTaskCount}
}

function checklistLine(row,line){
  requireThat(Number.isSafeInteger(line) && line>=0,400,'Choose a valid checklist line.')
  for(const record of noteRows(row.text)){
    if(record.line===line && record.task) return record.task
    if(record.line>=line) break
  }
  requireThat(false,400,'Choose a checklist item outside a code block.')
}
function toggle(row,{line,checked},now){
  requireThat(typeof checked==='boolean',400,'Choose a checklist line and its new state.')
  const task=checklistLine(row,line)
  requireThat(task.checked!==checked,409,'This task is already in that state. Refresh your notes.')
  row.text=row.text.slice(0,task.index)+(checked?'x':' ')+row.text.slice(task.index+1)
  row.updatedAt=new Date(now).toISOString()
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
const todayMarks=hub=>({
  has:id=>hub.data.sharedNoteIds?.includes(id),
  add(id){
    hub.data.sharedNoteIds??=[]
    hub.data.sharedNoteIds.push(id)
    try{hub.save()}catch(error){hub.data.sharedNoteIds.pop();throw error}
  },
  drop(id){
    const tracked=hub.data.sharedNoteIds
    hub.data.sharedNoteIds=tracked.filter(value=>value!==id)
    try{hub.save()}catch{hub.data.sharedNoteIds=tracked}
  }
})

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
  const adapter=hub.adapters?.notes
  if(adapter!==undefined && handlesNotes(data)){
    if(!adapter) throw notesRefused()
    return adapter.handle(hub,self,data,metrics)
  }
  const notebook=owner?hub.data.notes:hub.data.memberNotes?.[account.id]??[]
  const readable=()=>owner?visibleNotes(hub,self):notebook
  const writing=()=>owner?noteWriter(hub,self):{enabled:false}
  const publicShareV1=owner && hub.publicNotes?.signedIn===true
  const files=owner && !!hub.noteFiles && canAttach(hub,self)
  const project=row=>item('notes',row,files)
  if(['publicNoteStatus','sharePublicNote','revokePublicNote'].includes(op))
    return shareNote(hub,self,data,{readable,project,marks:todayMarks(hub),shows:note=>note.text})
  if(op==='published' || op==='publish'){
    requireThat(!Object.hasOwn(data,'accountId'),403,'Use your own notebook in this Constellation.')
    if(op==='published'){
      requireThat((kind===undefined || kind==='notes') && typeof id==='string',400,'Choose a saved note.')
      const note=readable().find(row=>row.id===id)
      requireThat(note,404,'This note is no longer available.')
      const published=publishedNote(note)
      return {note:published?project(published):null}
    }
  }
  if(op==='attachment'){
    mustAttach(files,data)
    // File-only drafts become real notes only once their first upload is
    // complete. A cancelled transfer must never leave a blank note behind.
    if(data.draftId!==undefined){
      requireThat(validDraftId(data.draftId) && id===undefined && version===undefined &&
        ['write','cancel','uploadStatus'].includes(data.action),400,'Choose a file for a new note.')
      if(data.action==='uploadStatus'){
        const existing=readable().find(row=>row.id===data.draftId)
        if(existing && existing.attachments?.some(file=>file.id===data.fileId))
          return hub.noteFiles.handle(hub,self,existing,data,project)
      }
      requireThat(!notebook.some(row=>row.id===data.draftId),409,'This note already exists. Reopen it to add files.')
      return hub.noteFiles.handle(hub,self,undefined,data,project)
    }
    let note=readable().find(row=>row.id===id)
    if(data.published===true){
      requireThat(['read','transcript'].includes(data.action),400,'Edit attachments on the current note.')
      if(note) note=publishedNote(note)
    }
    requireThat(note,404,'This note is no longer available.')
    return hub.noteFiles.handle(hub,self,note,data,project)
  }
  if(op==='selectWriter') return selectNoteWriter(hub,self,data)
  if(op==='insights') return previewNote(hub,self,data,metrics)
  if(['previewStart','previewHistory','previewRead','previewDelete'].includes(op)){
    return previewsOf(hub,self,data,metrics,project)
  }
  if(op==='draft'){
    const note=id!==undefined && readable().find(row=>row.id===id)
    requireThat(id===undefined || note,404,'This note is no longer available.')
    if(data.checkLine!==undefined){
      // A planning handoff is a read. Return proof of the displayed line,
      // without transmitting the rest of the note a second time.
      requireThat(note && typeof id==='string',400,'Select a saved note.')
      requireThat(project(note).version===version,409,'The note changed. Refresh and review the latest task.')
      const task=checklistLine(note,data.checkLine)
      requireThat(!task.checked,409,'This task is complete. Choose an open task.')
      return {note:{id,version},openLine:data.checkLine}
    }
    return {autosave:true,publishV1:true,previewHistoryV1:owner,publicShareV1,writing:writing(),...(files?{attachmentsV1:{...noteFileLimits,recordings:true,...(hub.noteFiles.transcribe?{speech:true}:{})}}:{}),...(note?{note:project(note)}:{})}
  }
  const {noteFilter='all',noteQuery=''}=data
  requireThat(['all','pinned','drafts','tasks'].includes(noteFilter),400,'Choose all notes, pinned notes, drafts or open tasks.')
  requireThat(typeof noteQuery==='string' && noteQuery.length<=120 && noteQuery.isWellFormed(),400,'Use up to 120 characters to search notes.')
  const notePage=pageIndex(data.notePage)
  let timerPage=pageIndex(data.timerPage)
  const now=Date.now()
  const checkpoint=data.checkpoint===true
  requireThat(data.draft===undefined || typeof data.draft==='boolean',400,'Choose a valid note revision.')
  if(checkpoint){
    requireThat(kind==='notes' && (op==='create'||op==='edit'),400,'Choose a note to save.')
    requireThat(validText(data),400,typeof text==='string' && !fitsNoteDocument(text)?noteDocumentMessage:'Enter valid note text.')
    if(op==='create'){
      // Preserve one identity across retries if the reply was lost. Never
      // infer the new ID from a filtered or concurrently reordered list.
      requireThat(validDraftId(data.draftId),
        400,'Reopen the editor to start a new note.')
      const prior=notebook.find(row=>row.id===data.draftId)
      if(prior){
        requireThat(readable().includes(prior) && prior.text===text,409,'This item changed on another device. Check the saved copy before continuing.')
        return {saved:project(prior)}
      }
    }
  }
  if(op!=='list'){
    requireThat(kind==='notes' || kind==='timers',400,'Choose notes or timers.')
    requireThat(['create','edit','remove'].includes(op) || (kind==='notes' && ['pin','toggle','publish'].includes(op)),400,'Choose a supported organizer action.')
    const rows=kind==='notes'?notebook:hub.data.timers
    const index=op==='create'?-1:rows.findIndex(row=>row.id===id)
    if(op!=='create'){
      requireThat(typeof id==='string' && index>=0 && (kind!=='notes' || readable().includes(rows[index])),
        404,'This item no longer exists. Refresh the organizer.')
      if(checkpoint && rows[index].text===text && typeof version==='string') return {saved:project(rows[index])}
      requireThat(version===item(kind,rows[index]).version,409,'This item changed on another device. Refresh and check it before continuing.')
    }
    if(op==='remove' && kind==='notes' && owner) notSharing(hub,id)
    if(op==='remove' && kind==='notes' && owner && hub.data.sharedNoteIds?.includes(id)){
      return withShareChange(hub,id,async()=>{
        await hub.publicNotes.publicNote(self,'revokePublicNote',id)
        hub.data.sharedNoteIds=hub.data.sharedNoteIds.filter(value=>value!==id)
        return handleOrganizer(hub,self,data,metrics)
      })
    }
    const prior=rows[index],localWork=hub.data.cloud?.localWork
    if(op==='publish'){
      if(!prior.draft) return {saved:project(prior)}
      const current={...prior,updatedAt:new Date(now).toISOString()}
      delete current.draft
      delete current.published
      rows[index]=current
    }else if(op==='remove') rows.splice(index,1)
    else if(op==='pin'){
      requireThat(typeof data.pinned==='boolean',400,'Choose whether to pin this note.')
      requireThat((rows[index].pinned===true)!==data.pinned,409,'This pin is already in that state. Refresh your notes.')
      if(data.pinned) rows[index].pinned=true
      else delete rows[index].pinned
    }else if(op==='toggle'){
      const current=editableNote(prior,data.draft)
      toggle(current,data,now)
      rows[index]=current
    }else if(kind==='notes'){
      requireThat(validText(data),400,typeof text==='string' && !fitsNoteDocument(text)?noteDocumentMessage:'Enter valid note text.')
      const time=new Date(now).toISOString()
      const value=checkpoint?text:text.trim()
      if(op==='edit'){
        rows[index]=editableNote(prior,data.draft)
        replaceNoteText(rows[index],value)
        rows[index].updatedAt=time
      }else rows.unshift({id:checkpoint?data.draftId:randomUUID(),text:value,createdAt:time,...(data.draft?{draft:true}:{})})
    }else{
      requireThat(Number.isInteger(seconds) && seconds>=1 && seconds<=86400,400,'Choose a timer between one second and 24 hours.')
      // Restart with a new ID so the native notification is cancelled and replaced.
      if(op==='edit') rows.splice(index,1)
      rows.unshift({id:randomUUID(),seconds,endsAt:now+seconds*1000})
      timerPage=0
    }
    if(!owner){
      if(rows.length) (hub.data.memberNotes??={})[account.id]=notebook
      else delete hub.data.memberNotes?.[account.id]
    }else if(kind==='notes' && ['create','edit','toggle','publish'].includes(op)) markLocalNote(hub,self,rows[op==='create'?0:index].id)
    try{hub.save()}catch(error){
      // A failed checkpoint or publication must leave the previous revision usable.
      if(kind==='notes' && ['create','edit','toggle','publish'].includes(op)){
        if(prior) rows[index]=prior
        else rows.shift()
        if(!owner && !rows.length) delete hub.data.memberNotes[account.id]
        if(hub.data.cloud) hub.data.cloud.localWork=localWork
      }
      throw error
    }
    if(checkpoint || op==='publish') return {saved:project(rows[op==='create'?0:index])}
  }
  const notes=library(readable(),notePage,noteFilter,noteQuery.trim(),op==='create' && kind==='notes',project)
  const clockRows=owner?hub.data.timers:[]
  const timers=page(clockRows,timerPage,'timers')
  return {now,autosave:true,writing:writing(),publicShareV1,pageSize:size,...notes,
    timers:timers.items,timerPage:timers.index,totalTimers:clockRows.length}
}

// The coordinator owns these previews. No draft, attachment content, expanded
// references or authorization to repeat a request goes into the work log.
import {createHash} from 'node:crypto'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {notesOffline,visibleNotes} from './local-work.js'
import {noteWriterAuthorized,prepareNotePreview} from './note-writing.js'
import {execution} from '../web/usage-report.js'

const perNote=10,total=100
const now=()=>new Date().toISOString()
const uuid=id=>typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
const lf=text=>text.replace(/\r\n?/g,'\n')
const changed='The note changed. Review the latest version before generating a preview.'
const unavailable='This preview is no longer available.'
const reused='This preview request ID was already used.'
const stillRunning='Wait for this preview to finish before removing it.'
const selections=['text','diagram','excerpt','transcript','media']
const permitted=(hub,self,sender)=>noteWriterAuthorized(hub,self,sender) &&
  (self===baseId || hub.data.cloud?.expires>Date.now() && !hub.data.cloud.signedOut)

// Removing an old preview must not turn a delayed duplicate into a fresh
// model call. Keep only recent opaque IDs after the content is forgotten.
function retire(data,rows){
  if(rows.length) data.retiredNotePreviews=[...rows.map(row=>row.requestId),...data.retiredNotePreviews||[]].slice(0,1024)
}
export function pruneNotePreviews(data){
  if(!data.notePreviews?.length) return false
  const ids=new Set(data.notes.map(note=>note.id))
  const removed=data.notePreviews.filter(row=>!ids.has(row.id))
  if(!removed.length) return false
  retire(data,removed)
  data.notePreviews=data.notePreviews.filter(row=>ids.has(row.id))
  return true
}
function interrupt(row){
  row.state='interrupted'
  row.finishedAt=now()
  row.error='The coordinator restarted. This preview was not retried.'
}
export function recoverNotePreviews(data){
  let dirty=pruneNotePreviews(data)
  for(const row of data.notePreviews||[]) if(row.state==='running'){
    interrupt(row)
    dirty=true
  }
  return dirty
}

function sourceSelection(note,text,selection){
  requireThat(typeof text==='string',400,'Choose note content to preview.')
  const source=lf(note.text),excerpt=lf(text)
  if(selection===undefined){
    requireThat(source===excerpt,409,changed)
    return
  }
  requireThat(selection && selections.includes(selection.kind) &&
    Object.keys(selection).every(key=>['kind','start','end'].includes(key)),400,'Choose a valid selection.')
  const {kind,start,end}=selection
  const range=kind==='text'||kind==='diagram'
  if(start===undefined && end===undefined){
    if(range) requireThat(source.includes(excerpt),409,changed)
    return {kind}
  }
  requireThat(range && Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start>=0 && start<end && end<=source.length,400,'Choose a valid note range.')
  requireThat(source.slice(start,end)===excerpt,409,changed)
  return {kind,start,end}
}
function summary({text,selection,digest,...fields}){
  return fields
}
function shown(row,note,project){
  const preview=summary(row)
  if(row.state==='complete') preview.text=row.text
  if(row.selection) preview.selection=project(note).version===row.version?{...row.selection}:{kind:row.selection.kind}
  return preview
}
// The fields that make two requests the same one, the machine and the row to be, for both stores.
function prepare(hub,self,data,metrics,project,note,sender){
  const {id,version,requestId,selection,...options}=data
  // Bind retries to the exact submitted fields, independent of JSON key order.
  const sorted=value=>Object.keys(value).sort().map(key=>[key,value[key]])
  const digest=createHash('sha256').update(JSON.stringify([version,sorted(options),selection && sorted(selection)])).digest('base64url')
  const make=running=>{
    requireThat(project(note).version===version,409,changed)
    const selected=sourceSelection(note,options.text,selection)
    requireThat(!running,409,'This note already has a preview in progress.')
    // The machine of the route. It is known once the route is.
    let target=options.target??baseId
    const guard=()=>requireThat(permitted(hub,self,sender) &&
      (target===baseId || !hub.device(target,self).shared) &&
      visibleNotes(hub,self).some(current=>current.id===id && current.createdAt===note.createdAt),
      403,'Open this note in its owner workspace.')
    const plan=prepareNotePreview(hub,self,{...options,op:'insights'},metrics,{guard})
    target=plan.choice.machine
    const machine=plan.choice.machineName
    const request=lf(options.instructions||'').split('\n\nLuma references\n',1)[0].trim().slice(0,200).replace(/[\uD800-\uDBFF]$/,'')
    const row={id,version,requestId,digest,state:'running',createdAt:now(),mode:options.mode,
      provider:plan.choice.id,name:plan.choice.name,target,machine,
      ...(request?{request}:{}),...(selected?{selection:selected}:{}),...execution({model:plan.model,effort:plan.effort})}
    return {row,plan,guard}
  }
  return {digest,make}
}
const failure=error=>error?.status===429?'The model is busy. Generate a new preview when it is available.':
  error?.status===413?'The selected model could not fit this request. Choose another model or select a section.':
  'The preview could not finish. Check the note and writing provider.'
// Generates for a row that is already kept. active says whether it still waits, keep writes what came of it.
function run({plan,guard,row},active,keep){
  setImmediate(async()=>{
    if(!await active()) return
    try{
      guard()
      const result=await plan.generate()
      if(!await active()) return
      // Edits while generating leave a historical preview, never a write to
      // the note. Deletion, revocation or hidden local work discard the result.
      guard()
      const settings=execution(result.execution)
      if(settings?.model) row.model=settings.model
      if(settings?.effort) row.effort=settings.effort
      row.text=result.text
      row.state='complete'
    }catch(error){
      if(!await active()) return
      row.state='failed'
      row.error=failure(error)
    }
    row.finishedAt=now()
    await keep()
  })
}
function start(hub,self,data,metrics,project,note,sender){
  const {id,requestId}=data
  const rows=hub.data.notePreviews||[]
  const {digest,make}=prepare(hub,self,data,metrics,project,note,sender)
  const prior=rows.find(row=>row.requestId===requestId)
  requireThat(!hub.data.retiredNotePreviews?.includes(requestId) &&
    (!prior || prior.id===id && prior.digest===digest),409,reused)
  if(prior) return {preview:summary(prior)}
  const made=make(rows.some(row=>row.id===id && row.state==='running')),{row}=made
  const next=[row,...rows]
  const removed=[]
  if(next.filter(item=>item.id===id).length>perNote)
    removed.push(...next.splice(next.findLastIndex(item=>item.id===id),1))
  if(next.length>total){
    const index=next.findLastIndex(item=>item.state!=='running')
    requireThat(index>=0,429,'Wait for a preview to finish before starting another.')
    removed.push(...next.splice(index,1))
  }
  const retired=hub.data.retiredNotePreviews
  hub.data.notePreviews=next
  retire(hub.data,removed)
  try{hub.save()}catch(error){
    hub.data.notePreviews=rows
    hub.data.retiredNotePreviews=retired
    throw error
  }
  // Commit the ID before scheduling any work. There is no restart queue.
  // A failed disk write leaves the result in memory. The durable running
  // marker still prevents a retry if the coordinator exits first.
  run(made,()=>row.state==='running' && hub.data.notePreviews?.includes(row),()=>{try{hub.save()}catch{}})
  return {preview:summary(row)}
}

// Over the rows (Contract 5.11, 4): the previews of a note are one row of texts, the retired IDs another, both in
// today's JSON. hub.data keeps neither. The limit is for each note: no row lists the notes that have previews.
const generating=new WeakMap(),turns=new WeakMap()
async function overRows(hub,self,data,metrics,project,sender){
  const {op,id,requestId}=data,adapter=hub.adapters.notes
  requireThat(!notesOffline(hub),503,'coordinator_offline')
  const note=typeof id==='string' && visibleNotes(hub,self).find(row=>row.id===id)
  requireThat(note,404,'This note is no longer available.')
  if(op!=='previewHistory') requireThat(uuid(requestId),400,'Choose a valid preview request.')
  if(!generating.has(hub)) generating.set(hub,new Set())
  const running=generating.get(hub)
  // A running row that this process does not generate was left by a hub that ended.
  const change=async edit=>{
    let next
    await adapter.aside(hub,'previews_'+id,before=>{
      const rows=JSON.parse(before||'[]')
      for(const row of rows) if(row.state==='running' && !running.has(row.requestId)) interrupt(row)
      next=edit(rows)
      return next.length?JSON.stringify(next):null
    })
    return next
  }
  const retired=async (added=[])=>JSON.parse(await adapter.aside(hub,'previews_retired',before=>
    added.length?JSON.stringify([...added,...JSON.parse(before||'[]')].slice(0,1024)):before)||'[]')
  const answer=async()=>{
    const rows=await change(rows=>rows)
    if(op==='previewStart'){
      const {digest,make}=prepare(hub,self,data,metrics,project,note,sender)
      const prior=rows.find(row=>row.requestId===requestId)
      requireThat(!(await retired()).includes(requestId) && (!prior || prior.digest===digest),409,reused)
      if(prior) return {preview:summary(prior)}
      const made=make(rows.some(row=>row.state==='running')),{row}=made
      const next=[row,...rows]
      await retired(next.splice(perNote).map(item=>item.requestId))
      running.add(requestId)
      try{await change(()=>next)}catch(error){running.delete(requestId);throw error}
      run(made,()=>true,async()=>{
        // A row that went meanwhile is not put back. A write that fails leaves it running, so it reads interrupted.
        try{await change(rows=>rows.map(item=>item.requestId===requestId?row:item))}catch{}
        running.delete(requestId)
      })
      return {preview:summary(row)}
    }
    requireThat(Object.keys(data).every(key=>key==='op'||key==='id'||key==='requestId' && op!=='previewHistory'),
      400,'Choose a valid preview action.')
    if(op==='previewHistory') return {previews:rows.map(summary)}
    const row=rows.find(item=>item.requestId===requestId)
    requireThat(row,404,unavailable)
    if(op==='previewRead') return {preview:shown(row,note,project)}
    requireThat(op==='previewDelete',400,'Choose a valid preview action.')
    requireThat(row.state!=='running',409,stillRunning)
    await retired([requestId])
    await change(rows=>rows.filter(item=>item.requestId!==requestId))
    return {ok:true}
  }
  // One request of previews at a time, so that two starts cannot both pass the same check.
  const turn=(turns.get(hub)||Promise.resolve()).then(answer)
  turns.set(hub,turn.catch(()=>{}))
  return turn
}

export function handleNotePreviews(hub,self,data,metrics,project){
  const {op,id,requestId}=data
  const sender=hub.clipOwner(self)
  requireThat(permitted(hub,self,sender),403,'Open Notes on the coordinator or its linked owner workspace.')
  // With the rows every answer is a promise.
  if(hub.adapters?.notes!==undefined) return overRows(hub,self,data,metrics,project,sender)
  const note=typeof id==='string' && visibleNotes(hub,self).find(row=>row.id===id)
  requireThat(note,404,'This note is no longer available.')
  if(op!=='previewHistory') requireThat(uuid(requestId),400,'Choose a valid preview request.')
  if(op==='previewStart') return start(hub,self,data,metrics,project,note,sender)
  requireThat(Object.keys(data).every(key=>key==='op'||key==='id'||key==='requestId' && op!=='previewHistory'),
    400,'Choose a valid preview action.')
  const rows=hub.data.notePreviews||[]
  if(op==='previewHistory') return {previews:rows.filter(row=>row.id===id).map(summary)}
  const row=rows.find(item=>item.id===id && item.requestId===requestId)
  requireThat(row,404,unavailable)
  if(op==='previewRead') return {preview:shown(row,note,project)}
  requireThat(op==='previewDelete',400,'Choose a valid preview action.')
  requireThat(row.state!=='running',409,stillRunning)
  retire(hub.data,[row])
  rows.splice(rows.indexOf(row),1)
  hub.save()
  return {ok:true}
}

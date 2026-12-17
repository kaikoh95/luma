// The coordinator owns these previews. No draft, attachment content, expanded
// references or authorization to repeat a request goes into the work log.
import {createHash} from 'node:crypto'
import {baseId} from './coordinator.js'
import {requireThat} from './core.js'
import {visibleNotes} from './local-work.js'
import {noteWriterAuthorized,prepareNotePreview} from './note-writing.js'
import {execution} from '../web/usage-report.js'

const perNote=10,total=100
const now=()=>new Date().toISOString()
const uuid=id=>typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
const lf=text=>text.replace(/\r\n?/g,'\n')
const changed='The note changed. Review the latest version before generating a preview.'
const unavailable='This preview is no longer available.'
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
export function recoverNotePreviews(data){
  let dirty=pruneNotePreviews(data)
  for(const row of data.notePreviews||[]) if(row.state==='running'){
    row.state='interrupted'
    row.finishedAt=now()
    row.error='The coordinator restarted. This preview was not retried.'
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
function start(hub,self,data,metrics,project,note,sender){
  const {id,version,requestId,selection,...options}=data
  const rows=hub.data.notePreviews||[]
  // Bind retries to the exact submitted fields, independent of JSON key order.
  const sorted=value=>Object.keys(value).sort().map(key=>[key,value[key]])
  const digest=createHash('sha256').update(JSON.stringify([version,sorted(options),selection && sorted(selection)])).digest('base64url')
  const prior=rows.find(row=>row.requestId===requestId)
  requireThat(!hub.data.retiredNotePreviews?.includes(requestId) &&
    (!prior || prior.id===id && prior.digest===digest),409,'This preview request ID was already used.')
  if(prior) return {preview:summary(prior)}
  requireThat(project(note).version===version,409,changed)
  const selected=sourceSelection(note,options.text,selection)
  requireThat(!rows.some(row=>row.id===id && row.state==='running'),409,'This note already has a preview in progress.')
  const target=options.target??baseId
  const guard=()=>requireThat(permitted(hub,self,sender) &&
    (target===baseId || !hub.device(target,self).shared) &&
    visibleNotes(hub,self).some(current=>current.id===id && current.createdAt===note.createdAt),
    403,'Open this note in its owner workspace.')
  const plan=prepareNotePreview(hub,self,{...options,op:'insights'},metrics,{guard})
  const machine=hub.device(target,self).name
  const request=lf(options.instructions||'').split('\n\nLuma references\n',1)[0].trim().slice(0,200).replace(/[\uD800-\uDBFF]$/,'')
  const row={id,version,requestId,digest,state:'running',createdAt:now(),mode:options.mode,
    provider:plan.choice.id,name:plan.choice.name,target,machine,
    ...(request?{request}:{}),...(selected?{selection:selected}:{}),...execution({model:plan.model,effort:plan.effort})}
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
  setImmediate(async()=>{
    const active=()=>row.state==='running' && hub.data.notePreviews?.includes(row)
    if(!active()) return
    try{
      guard()
      const result=await plan.generate()
      if(!active()) return
      // Edits while generating leave a historical preview, never a write to
      // the note. Deletion, revocation or hidden local work discard the result.
      guard()
      const settings=execution(result.execution)
      if(settings?.model) row.model=settings.model
      if(settings?.effort) row.effort=settings.effort
      row.text=result.text
      row.state='complete'
    }catch(error){
      if(!active()) return
      row.state='failed'
      row.error=error?.status===429?'The model is busy. Generate a new preview when it is available.':
        error?.status===413?'The selected model could not fit this request. Choose another model or select a section.':
        'The preview could not finish. Check the note and writing provider.'
    }
    row.finishedAt=now()
    // A failed disk write leaves the result in memory. The durable running
    // marker still prevents a retry if the coordinator exits first.
    try{hub.save()}catch{}
  })
  return {preview:summary(row)}
}

export function handleNotePreviews(hub,self,data,metrics,project){
  const {op,id,requestId}=data
  const sender=hub.clipOwner(self)
  requireThat(permitted(hub,self,sender),403,'Open Notes on the coordinator or its linked owner workspace.')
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
  if(op==='previewRead'){
    const preview=summary(row)
    if(row.state==='complete') preview.text=row.text
    if(row.selection) preview.selection=project(note).version===row.version?{...row.selection}:{kind:row.selection.kind}
    return {preview}
  }
  requireThat(op==='previewDelete',400,'Choose a valid preview action.')
  requireThat(row.state!=='running',409,'Wait for this preview to finish before removing it.')
  retire(hub.data,[row])
  rows.splice(rows.indexOf(row),1)
  hub.save()
  return {ok:true}
}

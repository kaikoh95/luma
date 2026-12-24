// Note files travel through the organizer's existing authenticated channel.
// Only completed file descriptors belong in luma.json. Store the bytes under
// attachments so coordinator moves keep them, separate from shared clips.
import {createHash,randomUUID} from 'node:crypto'
import {closeSync,fsyncSync,fstatSync,lstatSync,mkdirSync,openSync,readdirSync,renameSync,rmSync,writeFileSync,writeSync} from 'node:fs'
import {join} from 'node:path'
import {requireThat} from './core.js'
import {baseId} from './coordinator.js'
import {markLocalNote} from './local-work.js'
import {chunkSize,fileType,maxAccount,maxFile,readChunk,safeName} from './files.js'
import {moveNoteAnchor} from '../web/note-lines.js'

const maxFiles=10
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const stale='This note changed. Reopen it before updating attachments.'
const unavailable='This attachment is no longer available.'
export const noteFileLimits=Object.freeze({chunkSize,maxFile,maxFiles,anchors:true})
export const noteUpload=data=>data?.op==='attachment' && ['write','saveTranscript'].includes(data.action)

// The current row stays editable. Only the first draft change keeps a copy
// of the published revision. File arrays are replaced, never edited in place.
export function editableNote(note,draft){
  const next={...note}
  if(draft===true && !note?.draft){
    next.draft=true
    if(note){
      const {id,text,createdAt,updatedAt,pinned,attachments}=note
      next.published={id,text,createdAt,updatedAt,pinned,attachments}
    }
  }
  return next
}

function retainedFiles(notes){
  const keep=new Map()
  for(const note of notes){
    for(const revision of [note,note.published]){
      for(const file of revision?.attachments||[]){
        keep.set(file.id,file.size)
        if(file.transcript) keep.set(file.transcript.id,file.transcript.size)
      }
    }
  }
  return keep
}

export function replaceNoteText(note,text){
  if(note.text!==text && note.attachments?.length){
    note.attachments=note.attachments.map(file=>file.anchor===undefined?file:
      {...file,anchor:moveNoteAnchor(file.anchor,note.text,text)})
  }
  note.text=text
}

export function canAttach(hub,self){
  if(self===baseId) return true
  return hub.data.cloud?.expires>Date.now() && !hub.data.cloud.signedOut &&
    hub.data.devices.some(d=>d.id===self && d.accountId==='owner' && d.platform==='web' &&
      d.cloudPin && Date.parse(d.expiresAt)>Date.now())
}

function persist(hub,self,note,attachments,{draft,draftId}){
  // Commit a new row atomically. A failed save must keep all existing files.
  const {notes,cloud}=hub.data,index=notes.indexOf(note),previous=cloud?.localWork
  const now=new Date().toISOString()
  const updated=editableNote(note,draft)
  if(note) updated.updatedAt=now
  else Object.assign(updated,{id:draftId,text:'',createdAt:now})
  if(attachments.length) updated.attachments=attachments
  else delete updated.attachments
  if(note) notes[index]=updated
  else notes.unshift(updated)
  try{
    markLocalNote(hub,self,updated.id)
    hub.save()
  }catch(error){
    if(note) notes[index]=note
    else notes.shift()
    if(cloud) cloud.localWork=previous
    throw error
  }
  return updated
}

export class NoteFiles {
  pending=new Map()
  // Completed transcripts are private, immutable sidecars. Only their revision
  // is projected into inventory. Draft edits never overwrite published text.
  checkSpace(notes,size){
    let total=size
    for(const bytes of retainedFiles(notes).values()) total+=bytes
    for(const upload of this.pending.values()) total+=upload.size
    requireThat(total<=maxAccount,413,'Notes can hold 256 MiB of files. Remove an attachment first.')
  }
  saveTranscript(notes,text){
    requireThat(typeof text==='string' && text.isWellFormed() && !text.includes('\0') &&
      Buffer.byteLength(text)<=96000,413,'Use a transcript of up to 96 KB.')
    if(!text.trim()) return
    const id=randomUUID(),size=Buffer.byteLength(text)
    this.checkSpace(notes,size)
    writeFileSync(join(this.root,id),text,{flag:'wx',mode:0o600,flush:true})
    this.saved.add(id)
    return {id,size}
  }
  speech(self,file,data){
    const job=this.job
    if(data.action==='transcribe'){
      requireThat(this.transcribe && file.sound!==false,409,'On-device transcription is unavailable for this recording.')
      requireThat(!job || job.done,409,'A transcription is already running.')
      requireThat(typeof data.language==='string' && /^[a-zA-Z-]{2,35}$/.test(data.language),400,'Choose a language.')
      if(job) this.stopSpeech(job)
      const next=this.job={id:randomUUID(),self,fileId:file.id,controller:new AbortController()}
      next.timer=setTimeout(()=>this.stopSpeech(next),15*60*1000).unref()
      this.transcribe({path:join(this.root,file.id),language:data.language},[],next.controller.signal)
        .then(result=>{
          if(typeof result?.text==='string' && result.text.trim() && Buffer.byteLength(result.text)<=96000)
            next.text=result.text
          else next.error='No transcript available. Check the sound, file format and installed speech language on the Mac.'
        }).catch(()=>{next.error='Transcription stopped. Try again or paste a transcript.'})
        .finally(()=>{next.done=true})
      return {jobId:next.id}
    }
    requireThat(job && job.self===self && job.fileId===file.id && job.id===data.jobId,404,'This transcription expired.')
    if(data.action==='cancelSpeech') this.stopSpeech(job)
    return {done:!!job.done,text:job.text,error:job.error}
  }
  stopSpeech(job){
    if(this.job!==job) return
    clearTimeout(job.timer)
    job.controller.abort()
    this.job=null
  }
  constructor(parent){
    this.parent=parent
    this.root=join(parent,'notes')
    const names=this.ready()?readdirSync(this.root):[]
    this.saved=new Set(names.filter(name=>idPattern.test(name.replace(/\.part$/,''))))
  }
  ready(){
    return lstatSync(this.parent,{throwIfNoEntry:false})?.isDirectory() &&
      lstatSync(this.root,{throwIfNoEntry:false})?.isDirectory()
  }
  // The deletion of a file takes it from the disk, where no revision of a note names it any more. Nothing goes
  // because luma.json does not name it (Contract 6.3).
  drop(notes,ids){
    const keep=retainedFiles(notes)
    for(const id of ids) if(this.saved.has(id) && !keep.has(id)){
      if(this.job?.fileId===id) this.stopSpeech(this.job)
      try{
        if(!this.ready()) return
        rmSync(join(this.root,id),{force:true})
        this.saved.delete(id)
      }catch{ /* the file stays */ }
    }
  }
  cancel(id){
    const upload=this.pending.get(id)
    if(!upload) return
    this.pending.delete(id)
    clearTimeout(upload.timer)
    if(upload.fd!==undefined) closeSync(upload.fd)
    try{if(this.ready()) rmSync(join(this.root,id+'.part'),{force:true})}
    catch{this.saved.add(id+'.part')}
  }
  close(){
    if(this.job) this.stopSpeech(this.job)
    for(const id of this.pending.keys()) this.cancel(id)
  }
  begin(hub,self,note,{fileId,draftId,draft=false,version,name,mime='',size,anchor}){
    requireThat(this.pending.size<4,429,'Finish another attachment first.')
    requireThat(!this.saved.has(fileId),409,'Choose the file again.')
    requireThat(anchor===undefined || (Number.isSafeInteger(anchor) && anchor>=0 && anchor<=(note?.text.length??0)),
      400,'Choose a position in the saved note.')
    requireThat(typeof name==='string' && name.length<=240 && name.isWellFormed() &&
      typeof mime==='string' && mime.length<=256,400,'Choose a file with a valid name and type.')
    name=safeName(encodeURIComponent(name))
    requireThat(Number.isSafeInteger(size) && size>0 && size<=maxFile,413,'Choose a nonempty file up to 32 MiB.')
    this.checkSpace(hub.data.notes,size)
    requireThat(lstatSync(this.parent).isDirectory(),404,unavailable)
    mkdirSync(this.root,{recursive:true,mode:0o700})
    requireThat(this.ready(),404,unavailable)
    const fd=openSync(join(this.root,fileId+'.part'),'wx',0o600)
    const upload={fd,self,note,draftId,draft,version,name,mime,size,anchor,offset:0,hash:createHash('sha256'),sample:Buffer.alloc(0),
      timer:setTimeout(()=>this.cancel(fileId),15*60*1000).unref()}
    this.pending.set(fileId,upload)
    return upload
  }
  handle(hub,self,note,data,project){
    const {fileId,action,version,offset,bytes}=data
    requireThat(typeof fileId==='string' && idPattern.test(fileId),400,'Choose a valid attachment.')
    const attachments=note?.attachments||[],file=attachments.find(f=>f.id===fileId)
    if(action==='read'){
      requireThat(file && this.ready(),404,unavailable)
      return readChunk(this,file,offset)
    }
    if(['transcript','saveTranscript','transcribe','speechStatus','cancelSpeech'].includes(action)){
      requireThat(file && ['audio','video'].includes(file.kind) && this.ready(),404,unavailable)
      if(action==='transcript'){
        requireThat(file.transcript && file.transcript.id===data.revision,409,stale)
        return {text:Buffer.from(readChunk(this,file.transcript,0).bytes,'base64url').toString('utf8')}
      }
      if(action!=='saveTranscript') return this.speech(self,file,data)
      requireThat(version===project(note).version && data.draft===true,409,stale)
      const transcript=this.saveTranscript(hub.data.notes,data.text)
      try{
        const next=attachments.map(item=>item===file?{...item,transcript}:item)
        return {saved:project(persist(hub,self,note,next,data))}
      }finally{this.drop(hub.data.notes,[transcript?.id,file.transcript?.id])}
    }
    let upload=this.pending.get(fileId)
    requireThat(!upload || (upload.self===self && upload.note===note && upload.draftId===data.draftId),404,unavailable)
    if(action==='uploadStatus'){
      if(file) return {fileId,offset:file.size,saved:project(note)}
      if(upload && upload.version!==version) this.cancel(fileId)
      return {fileId,offset:this.pending.get(fileId)?.offset??0}
    }
    if(action==='cancel'){
      this.cancel(fileId)
      return {ok:true}
    }
    requireThat(action==='write' || action==='remove',400,'Choose an attachment action.')
    requireThat(data.draft===undefined || typeof data.draft==='boolean',400,'Choose a valid note revision.')
    if(note) requireThat(version===project(note).version,409,stale)
    if(action==='remove'){
      requireThat(file,404,unavailable)
      const saved=project(persist(hub,self,note,attachments.filter(f=>f!==file),data))
      this.drop(hub.data.notes,[file.id,file.transcript?.id])
      return {saved}
    }
    requireThat(attachments.length<maxFiles,413,'A note can hold up to 10 files.')
    requireThat(typeof bytes==='string' && bytes.length && bytes.length<=chunkSize*4/3,400,'Invalid attachment chunk.')
    const chunk=Buffer.from(bytes,'base64url')
    requireThat(chunk.toString('base64url')===bytes,400,'Invalid attachment chunk.')
    requireThat(offset===(upload?.offset??0),409,'The upload changed. Choose the file again.')
    if(upload) requireThat(data.anchor===undefined || data.anchor===upload.anchor,409,'The attachment position changed. Choose the file again.')
    if(upload) requireThat(data.draft===undefined || data.draft===upload.draft,409,stale)
    if(!upload){
      upload=this.begin(hub,self,note,data)
      if(data.recording) upload.recording=data.recording
    }
    let transcript
    try{
      requireThat(upload.version===version,409,stale)
      requireThat(this.ready(),404,unavailable)
      requireThat(offset+chunk.length<=upload.size,400,'Attachment exceeds the selected file size.')
      if(upload.sample.length<24) upload.sample=Buffer.concat([upload.sample,chunk.subarray(0,24-upload.sample.length)])
      requireThat(writeSync(upload.fd,chunk)===chunk.length,500,'Cannot save the attachment.')
      upload.hash.update(chunk)
      upload.offset+=chunk.length
      if(upload.offset<upload.size){
        upload.timer.refresh()
        return {fileId,offset:upload.offset}
      }
      const path=join(this.root,fileId),temp=path+'.part'
      fsyncSync(upload.fd)
      const opened=fstatSync(upload.fd),stat=lstatSync(temp)
      requireThat(stat.isFile() && stat.nlink===1 && stat.size===upload.size &&
        stat.dev===opened.dev && stat.ino===opened.ino,409,unavailable)
      closeSync(upload.fd)
      upload.fd=undefined
      const [kind,mime]=fileType(upload.mime,upload.sample)
      const added={id:fileId,name:upload.name,kind,mime,size:upload.size,fingerprint:upload.hash.digest('hex')}
      if(upload.recording){
        const {sound,duration,text}=upload.recording
        requireThat(['audio','video'].includes(kind) && typeof sound==='boolean' &&
          Number.isSafeInteger(duration) && duration>=0 && duration<=86400,400,'Invalid recording details.')
        Object.assign(added,{sound,duration})
        if(text) added.transcript=transcript=this.saveTranscript(hub.data.notes,text)
      }
      if(upload.anchor!==undefined) added.anchor=upload.anchor
      renameSync(temp,path)
      this.saved.add(fileId)
      this.cancel(fileId)
      const saved=project(persist(hub,self,note,[...attachments,added],upload))
      return {fileId,offset:upload.offset,saved}
    }catch(error){
      this.cancel(fileId)
      this.drop(hub.data.notes,[fileId,transcript?.id])
      throw error
    }
  }
}

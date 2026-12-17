// Note files travel through the organizer's existing authenticated channel.
// Only completed file descriptors belong in luma.json. Store the bytes under
// attachments so coordinator moves keep them, separate from shared clips.
import {createHash} from 'node:crypto'
import {closeSync,fsyncSync,fstatSync,lstatSync,mkdirSync,openSync,readdirSync,renameSync,rmSync,writeSync} from 'node:fs'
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
export const noteUpload=data=>data?.op==='attachment' && data.action==='write'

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
    for(const file of note.attachments||[]) keep.set(file.id,file.size)
    for(const file of note.published?.attachments||[]) keep.set(file.id,file.size)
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
  constructor(parent,notes){
    this.parent=parent
    this.root=join(parent,'notes')
    const names=this.ready()?readdirSync(this.root):[]
    this.saved=new Set(names.filter(name=>idPattern.test(name.replace(/\.part$/,''))))
    this.prune(notes)
  }
  ready(){
    return lstatSync(this.parent,{throwIfNoEntry:false})?.isDirectory() &&
      lstatSync(this.root,{throwIfNoEntry:false})?.isDirectory()
  }
  prune(notes){
    if(!this.saved.size && !this.pending.size) return
    for(const [id,upload] of this.pending){
      if(upload.note?!notes.includes(upload.note):notes.some(row=>row.id===upload.draftId)) this.cancel(id)
    }
    const keep=retainedFiles(notes)
    for(const id of this.saved) if(!keep.has(id)){
      try{
        if(!this.ready()) return
        rmSync(join(this.root,id),{force:true})
        this.saved.delete(id)
      }catch{ /* retry on the next save */ }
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
    let total=size
    for(const bytes of retainedFiles(hub.data.notes).values()) total+=bytes
    for(const upload of this.pending.values()) total+=upload.size
    requireThat(total<=maxAccount,413,'Notes can hold 256 MiB of files. Remove an attachment first.')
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
    let upload=this.pending.get(fileId)
    requireThat(!upload || (upload.self===self && upload.note===note && upload.draftId===data.draftId),404,unavailable)
    if(action==='cancel'){
      this.cancel(fileId)
      return {ok:true}
    }
    requireThat(action==='write' || action==='remove',400,'Choose an attachment action.')
    requireThat(data.draft===undefined || typeof data.draft==='boolean',400,'Choose a valid note revision.')
    if(note) requireThat(version===project(note).version,409,stale)
    if(action==='remove'){
      requireThat(file,404,unavailable)
      return {saved:project(persist(hub,self,note,attachments.filter(f=>f!==file),data))}
    }
    requireThat(attachments.length<maxFiles,413,'A note can hold up to 10 files.')
    requireThat(typeof bytes==='string' && bytes.length && bytes.length<=chunkSize*4/3,400,'Invalid attachment chunk.')
    const chunk=Buffer.from(bytes,'base64url')
    requireThat(chunk.toString('base64url')===bytes,400,'Invalid attachment chunk.')
    requireThat(offset===(upload?.offset??0),409,'The upload changed. Choose the file again.')
    if(upload) requireThat(data.anchor===undefined || data.anchor===upload.anchor,409,'The attachment position changed. Choose the file again.')
    if(upload) requireThat(data.draft===undefined || data.draft===upload.draft,409,stale)
    if(!upload) upload=this.begin(hub,self,note,data)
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
      if(upload.anchor!==undefined) added.anchor=upload.anchor
      renameSync(temp,path)
      this.saved.add(fileId)
      this.cancel(fileId)
      const saved=project(persist(hub,self,note,[...attachments,added],upload))
      return {fileId,offset:upload.offset,saved}
    }catch(error){
      this.cancel(fileId)
      this.prune(hub.data.notes)
      throw error
    }
  }
}

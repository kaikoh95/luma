import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, createReadStream, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { requireThat } from './core.js'

export const maxFile=32*1024*1024
export const maxAccount=256*1024*1024
const knownBlob=/^[\da-f-]{36}(?:\.part)?$/
const clipboardImage=/^Image (?:\d{10}\.(?:png|jpe?g|gif|webp)|\d{4}-\d{2}-\d{2} \d{6}\.png)$/
const mediaTypes=new Set(['audio/mpeg','audio/mp4','audio/x-m4a','audio/ogg','audio/wav','audio/x-wav','audio/flac','audio/webm',
  'video/mp4','video/quicktime','video/webm','video/ogg','application/pdf','text/plain','text/csv','application/zip','image/heic','image/heif'])
export function safeName(raw) {
  let name
  try {name=decodeURIComponent(raw||'').normalize('NFC')} catch {}
  requireThat(name && name.trim() && !/[\\/\p{C}]/u.test(name) && name!=='.' && name!=='..' && Buffer.byteLength(name)<=240,400,'Pick a file with a short, valid name.')
  return name.trim().replace(/[:*?"<>|]/g,'_').replace(/^[. ]+|[. ]+$/g,'')||'attachment'
}
export function fileType(header,sample) {
  const hex=sample.toString('hex')
  if(hex.startsWith('89504e470d0a1a0a')) return ['image','image/png']
  if(hex.startsWith('ffd8ff')) return ['image','image/jpeg']
  if(/^47494638(37|39)61/.test(hex)) return ['image','image/gif']
  if(/^52494646.{8}57454250/.test(hex)) return ['image','image/webp']
  const type=(header||'').split(';')[0].trim().toLowerCase()
  if(!mediaTypes.has(type)) return ['file','application/octet-stream']
  return [/^(video|audio)\//.test(type)?type.split('/')[0]:'file',type]
}
export const chunkSize=384*1024
const unavailable='This attachment is no longer available.'
export function readChunk(files,item,offset){
  requireThat(files.saved.has(item.id),404,unavailable)
  requireThat(Number.isSafeInteger(offset) && offset>=0 && offset<item.size,400,'Invalid attachment offset.')
  const path=join(files.root,item.id)
  let fd
  try{
    if(!lstatSync(files.root).isDirectory()) throw Error()
    const stat=lstatSync(path)
    if(!stat.isFile() || stat.nlink!==1 || stat.size!==item.size) throw Error()
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const opened=fstatSync(fd)
    if(!opened.isFile() || opened.nlink!==1 || opened.size!==item.size ||
       opened.dev!==stat.dev || opened.ino!==stat.ino) throw Error()
    // Base64url here and again in the encrypted response. Keep the outer
    // packet below 760,000 characters even for a full chunk.
    const bytes=Buffer.alloc(Math.min(chunkSize,item.size-offset))
    if(readSync(fd,bytes,0,bytes.length,offset)!==bytes.length) throw Error()
    return {id:item.id,offset,bytes:bytes.toString('base64url')}
  }catch{
    requireThat(false,404,unavailable)
  }finally{
    if(fd!==undefined) closeSync(fd)
  }
}

export class ClipStorage {
  constructor(dir,items) {
    this.root=join(dir,'attachments')
    mkdirSync(this.root,{recursive:true,mode:0o700})
    this.saved=new Set(readdirSync(this.root).filter(id=>knownBlob.test(id)))
    this.prune(items)
    this.active=0
  }
  prune(items) {
    if(!this.saved.size) return
    const keep=new Set(items.map(c=>c.id))
    for(const id of this.saved) if(!keep.has(id)){
      try {rmSync(join(this.root,id),{force:true});this.saved.delete(id)} catch { /* retry on next save */ }
    }
  }
  access(hub,self) {
    const account=hub.identity(self)
    requireThat(hub.clipOwner(self).clipSync,403,'Enable clipboard sync on this device first.')
    return account.id
  }
  async upload(hub,self,req){
    const accountId=this.access(hub,self)
    const name=safeName(req.headers['x-luma-filename'])
    requireThat(this.active<4,429,'Finish another upload first.')
    requireThat(Number(req.headers['content-length']||0)<=maxFile,413,'Files must be 32 MiB or smaller.')
    const id=randomUUID(),path=join(this.root,id)
    this.active++
    try {
      const file=await open(path+'.part','wx',0o600)
      let size=0,sample=Buffer.alloc(0)
      const hash=createHash('sha256')
      try {
        for await(const chunk of req) {
          size+=chunk.length
          requireThat(size<=maxFile,413,'Files must be 32 MiB or smaller.')
          if(sample.length<24) sample=Buffer.concat([sample,chunk.subarray(0,24-sample.length)])
          hash.update(chunk)
          await file.writeFile(chunk)
        }
        await file.sync()
      } finally {await file.close()}
      requireThat(size>0 && req.complete,400,'The attachment is empty or incomplete.')
      this.access(hub,self)
      hub.maintain()
      const [kind,mime]=fileType(req.headers['content-type'],sample)
      const fingerprint=hash.digest('hex')
      const latest=hub.data.clips.find(c=>c.accountId===accountId)
      // Native watchers may name the same bitmap with different timestamps.
      // Keep deliberately named attachments and non-image uploads distinct.
      if(latest?.fingerprint===fingerprint && latest.size===size && this.saved.has(latest.id) &&
          (latest.from===self || kind==='image') && hub.clipEcho(self,latest) &&
          (latest.name===name || (kind==='image' && clipboardImage.test(latest.name) && clipboardImage.test(name))))
        return {ok:true,clip:latest}
      const clip={id,name,text:name,from:self,accountId,kind,mime,size,fingerprint,createdAt:new Date().toISOString()}
      const others=hub.data.clips.filter(c=>c.accountId===accountId)
      requireThat(others.reduce((n,c)=>n+(c.size||0),size)<=maxAccount,413,'Your account has 256 MiB of file space. Delete a clip first.')
      renameSync(path+'.part',path)
      this.saved.add(id)
      const previous=hub.data.clips
      hub.data.clips=[clip,...previous]
      hub.clipsChanged(accountId)
      try {hub.save()} catch(e) {hub.data.clips=previous;this.prune(previous);throw e}
      return {ok:true,clip}
    } finally {
      this.active--
      rmSync(path+'.part',{force:true})
    }
  }
  download(hub,self,id,res){
    const accountId=this.access(hub,self)
    hub.maintain()
    const clip=hub.data.clips.find(c=>c.id===id && c.accountId===accountId && c.size)
    requireThat(clip && this.saved.has(id),404,'Attachment is unavailable.')
    const path=join(this.root,id)
    requireThat(statSync(path,{throwIfNoEntry:false})?.size===clip.size,404,'Attachment is unavailable.')
    const safe=encodeURIComponent(clip.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))
    res.writeHead(200,{'Content-Type':clip.mime,'Content-Length':clip.size,
      'Content-Disposition':"attachment; filename*=UTF-8''"+safe,'Content-Security-Policy':"default-src 'none'; sandbox"})
    const stream=createReadStream(path)
    res.on('close',()=>stream.destroy())
    stream.on('error',()=>res.destroy())
    stream.pipe(res)
  }
}

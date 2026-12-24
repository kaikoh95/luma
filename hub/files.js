import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, writeSync, fstatSync, lstatSync, openSync, mkdirSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { requireThat, clipWay } from './core.js'

export const maxFile=32*1024*1024
export const maxAccount=256*1024*1024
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

export class ClipStorage {
  constructor(dir) {
    this.root=join(dir,'attachments')
    mkdirSync(this.root,{recursive:true,mode:0o700})
    this.active=0
  }
  access(hub,self) {
    const account=hub.identity(self)
    requireThat(hub.clipOwner(self).clipSync,403,'Enable clipboard sync on this device first.')
    return account.id
  }
  async upload(hub,self,req){
    const accountId=this.access(hub,self)
    clipWay(hub)
    const name=safeName(req.headers['x-luma-filename'])
    requireThat(this.active+this.#uploads.size<4,429,'Finish another upload first.')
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
      return await this.commit(hub,self,{accountId,id,name,type:req.headers['content-type'],sample,hash,size})
    } finally {
      this.active--
      rmSync(path+'.part',{force:true})
    }
  }
  commit(hub,self,{accountId,id,name,type,sample,hash,size}){
    const [kind,mime]=fileType(type,sample)
    const fingerprint=hash.digest('hex')
    // The file is read from its part, which the caller takes away after.
    return clipWay(hub).file(hub,self,{name,kind,mime,size,fingerprint,path:join(this.root,id)+'.part'}).then(done=>{
      requireThat(done.ok,413,'Your account has 256 MiB of file space. Delete a clip first.')
      return {ok:true,clip:done.clip}
    })
  }

  // Native relay uploads use the same final validation, deduplication,
  // retention and account quota as a direct upload. An incomplete file is
  // never a clip and must not be readable through any account.
  #uploads=new Map()
  cancelUploads(self){
    for(const [id,item] of this.#uploads) if(!self || item.self===self) this.cancelUpload(id)
  }
  cancelUpload(id){
    const item=this.#uploads.get(id)
    if(!item) return
    this.#uploads.delete(id)
    clearTimeout(item.timer)
    if(item.fd!==undefined) closeSync(item.fd)
    rmSync(join(this.root,id+'.part'),{force:true})
  }
  beginUpload(hub,self,{name,mime,size}){
    const accountId=this.access(hub,self)
    const way=clipWay(hub)
    requireThat(typeof name==='string' && name.isWellFormed() && name.length<=240 &&
      typeof mime==='string' && mime.length<=160,400,'Choose an attachment.')
    name=safeName(encodeURIComponent(name))
    requireThat(Number.isSafeInteger(size) && size>0 && size<=maxFile,413,'Files must be nonempty and at most 32 MiB.')
    const pending=[...this.#uploads.values()]
    requireThat(this.active+pending.length<4 && !pending.some(u=>u.self===self),429,'Finish the current upload first.')
    const total=[{accountId,size:way.begin(hub,self)},...pending].reduce((sum,c)=>sum+(c.accountId===accountId?c.size||0:0),size)
    requireThat(total<=maxAccount,413,'Your account has 256 MiB of file space. Delete a clip first.')
    requireThat(lstatSync(this.root).isDirectory(),404,unavailable)
    const id=randomUUID(),fd=openSync(join(this.root,id+'.part'),'wx',0o600)
    const item={accountId,self,id,fd,name,type:mime,size,offset:0,sample:Buffer.alloc(0),
      hash:createHash('sha256'),timer:setTimeout(()=>this.cancelUpload(id),120000).unref()}
    this.#uploads.set(id,item)
    return {id}
  }
  transfer(hub,self,{op,id,offset,bytes}){
    const accountId=this.access(hub,self),item=this.#uploads.get(id)
    clipWay(hub)
    requireThat(item?.self===self && item.accountId===accountId,404,unavailable)
    if(op==='cancel'){
      this.cancelUpload(id)
      return {ok:true}
    }
    requireThat(op==='write' && Number.isSafeInteger(offset) && offset===item.offset,409,'The upload changed. Choose the file again.')
    requireThat(typeof bytes==='string' && bytes.length && bytes.length<=chunkSize*4/3,400,'Invalid attachment chunk.')
    const chunk=Buffer.from(bytes,'base64url')
    requireThat(chunk.toString('base64url')===bytes && chunk.length && offset+chunk.length<=item.size,400,'Invalid attachment bytes.')
    try{
      if(item.sample.length<24) item.sample=Buffer.concat([item.sample,chunk.subarray(0,24-item.sample.length)])
      requireThat(writeSync(item.fd,chunk)===chunk.length,500,'Cannot save the attachment.')
      item.hash.update(chunk)
      item.offset+=chunk.length
      item.timer.refresh()
      const reply={ok:true,offset:item.offset}
      if(item.offset===item.size){
        fsyncSync(item.fd)
        const opened=fstatSync(item.fd),stat=lstatSync(join(this.root,id+'.part'))
        requireThat(stat.isFile() && stat.nlink===1 && stat.size===item.size &&
          opened.dev===stat.dev && opened.ino===stat.ino,409,unavailable)
        closeSync(item.fd)
        item.fd=undefined
        const done=this.commit(hub,self,item)
        // The part stays until the new rows have read it, and no other call finds it.
        this.#uploads.delete(id)
        clearTimeout(item.timer)
        this.active++
        return done.then(({clip})=>({...reply,clip})).finally(()=>{
          this.active--
          rmSync(join(this.root,id+'.part'),{force:true})
        })
      }
      return reply
    }catch(error){
      this.cancelUpload(id)
      throw error
    }
  }
  download(hub,self,id,res){
    this.access(hub,self)
    return clipWay(hub).download(hub,self,id,res)
  }
}

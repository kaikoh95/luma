// Account-encrypted web history and the sealed workspace link live on the
// coordinator. Only a locally paired web device can own a record. A relay
// command cannot choose a filename or invoke a machine action.
import {constants,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync,lstatSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import {dirname,join} from 'node:path'

const digest=s=>createHash('sha256').update(s).digest('hex')
const id=s=>typeof s==='string' && /^[0-9a-f]{32}$/.test(s)
const sha=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s)
const box=(s,max)=>typeof s==='string' && s.length>=38 && s.length<=max &&
  /^[A-Za-z0-9_-]+$/.test(s) && Buffer.from(s,'base64url').toString('base64url')===s
const revision=n=>Number.isSafeInteger(n) && n>=0
const record=r=>r && id(r.pool) && box(r.access,4096) && revision(r.revision) &&
  (r.revision===0?r.box===null:box(r.box,131072)) && Object.keys(r).length===4
const same=(a,b)=>a.pool===b.pool && a.access===b.access && a.revision===b.revision && a.box===b.box
export const fingerprint=r=>digest(JSON.stringify([r.pool,r.access,r.revision,r.box]))

export function workspaceStore(hub){
  const dir=join(dirname(hub.file),'web-workspaces')
  const cache=new Map()
  const allowed=d=>d.platform==='web' && sha(d.cloudPin) && Date.parse(d.expiresAt)>Date.now()
  const filename=d=>digest(d.id)+'.json'
  function folder(){
    try{
      if(!lstatSync(dir).isDirectory()) throw Error('Invalid workspace directory')
      return true
    }catch(e){if(e.code==='ENOENT') return false; throw e}
  }
  function read(d){
    if(cache.has(d)) return cache.get(d)
    if(!folder()) return
    const path=join(dir,filename(d))
    try{
      const info=lstatSync(path)
      if(!info.isFile() || info.size>140000) throw Error('Invalid workspace file')
      const r=JSON.parse(readFileSync(path,'utf8'))
      if(!record(r)) throw Error('Invalid workspace data')
      cache.set(d,r)
      return r
    }catch(e){if(e.code!=='ENOENT') throw e}
  }
  function write(d,r){
    if(!record(r)) throw Error('Invalid workspace update')
    if(!folder()) mkdirSync(dir,{mode:0o700})
    const path=join(dir,filename(d)),temp=path+'.'+randomBytes(12).toString('hex')
    try{
      const flag=constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_SYNC
      writeFileSync(temp,JSON.stringify(r),{mode:0o600,flag})
      renameSync(temp,path)
      cache.set(d,r)
    }finally{rmSync(temp,{force:true})}
  }
  let known
  function prune(){
    const devices=hub.data.devices.filter(allowed)
    for(const d of cache.keys()) if(!devices.includes(d)) cache.delete(d)
    const keep=new Set(devices.map(filename)),tag=[...keep].sort().join(',')
    if(tag===known) return
    if(folder()) for(const name of readdirSync(dir)){
      if(/^[a-f0-9]{64}\.json(\.[a-f0-9]{24})?$/.test(name) && !keep.has(name))
        rmSync(join(dir,name),{force:true})
    }
    known=tag
  }
  function run(d,q){
    if(!hub.data.devices.includes(d) || !allowed(d) || !id(q?.pool)) return {status:403}
    const old=read(d)
    if(q.op==='bind'){
      if(!box(q.access,4096)) return {status:400}
      // A pre-commit failure can leave a provisional link. Only the relay
      // can bind an unclaimed route, and a saved conversation is immutable
      // here even if a delayed bind arrives.
      if(!old || old.access!==q.access || old.pool!==q.pool){
        if(old?.revision) return {status:409}
        write(d,{pool:q.pool,access:q.access,revision:0,box:null})
      }
      return {status:200}
    }
    if(!old || old.pool!==q.pool) return {status:403}
    if(q.op==='access') return {status:200,box:old.access}
    const matches=q.revision===old.revision && old.box && sha(q.baseHash) && digest(old.box)===q.baseHash
    if(q.op==='transcript') return matches?
      {status:200,revision:old.revision,baseHash:q.baseHash,unchanged:true}:
      {status:200,revision:old.revision,box:old.box}
    if(q.op!=='saveTranscript' || !box(q.box,131072)) return {status:400}
    if(q.revision!==old.revision || !revision(q.revision+1) || (q.baseHash!==undefined && !matches)) return {status:409}
    write(d,{...old,box:q.box,revision:q.revision+1})
    return {status:200,revision:q.revision+1}
  }
  // A lost response may cause a retry. Never roll back an existing copy.
  function restore(d,r){
    if(!hub.data.devices.includes(d) || !allowed(d) || !record(r)) return false
    const before=read(d)
    if(before && !same(before,r)) return false
    if(!before) write(d,r)
    cache.delete(d)
    return same(read(d),r)
  }
  function bound(device){
    try{return allowed(device) && !!read(device)}catch{return false}
  }
  // A link with a browser key of its own: the portal stored a box that only that browser can open.
  function privateLink(device){
    return bound(device) && read(device).access.startsWith('LumaBrowser1')
  }
  return {run,prune,restore,bound,privateLink,pool:d=>bound(d)?read(d).pool:undefined}
}

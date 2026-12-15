// The caller verifies the signed-in account against an active grant. Only
// server-generated grant IDs select files. No names, messages or keys here.
import {constants,mkdirSync,readFileSync,renameSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import {join} from 'node:path'

function validBox(box){
  return typeof box==='string' && box.length>=38 && box.length<=131072 &&
    /^[\w-]+$/.test(box) && Buffer.from(box,'base64url').toString('base64url')===box
}

export function transcripts(dir){
  const folder=join(dir,'transcripts')
  function file(id){
    if(typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id)) throw Error('Invalid pool')
    return join(folder,id+'.json')
  }
  function read(id){
    try{
      const {revision,box}=JSON.parse(readFileSync(file(id),'utf8'))
      if(!Number.isSafeInteger(revision) || revision<1 || !validBox(box)) throw Error('Invalid history')
      return {revision,box}
    }catch(error){
      if(error.code==='ENOENT') return {revision:0,box:null}
      throw error
    }
  }
  function save(id,revision,box,baseHash){
    if(!Number.isSafeInteger(revision) || revision<0 || !Number.isSafeInteger(revision+1) || !validBox(box))
      throw Error('Invalid history')
    const before=read(id)
    if(before.revision!==revision) return null
    if(baseHash!==undefined && (!before.box || createHash('sha256').update(before.box).digest('hex')!==baseHash)) return null
    mkdirSync(folder,{recursive:true,mode:0o700})
    const path=file(id),temp=path+'.'+randomBytes(12).toString('hex')
    try{
      const flag=constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_SYNC
      writeFileSync(temp,JSON.stringify({revision:revision+1,box}),{flag,mode:0o600})
      renameSync(temp,path)
    }finally{rmSync(temp,{force:true})}
    return {revision:revision+1}
  }
  function remove(id){rmSync(file(id),{force:true})}
  function prune(activeIds){
    let entries
    try{entries=readdirSync(folder)}catch(error){if(error.code==='ENOENT') return; throw error}
    for(const entry of entries){
      const match=/^([a-f0-9]{32})\.json(\.[a-f0-9]{24})?$/.exec(entry)
      if(match && (match[2] || !activeIds.has(match[1]))) rmSync(join(folder,entry),{force:true})
    }
  }
  return {read,save,remove,prune}
}

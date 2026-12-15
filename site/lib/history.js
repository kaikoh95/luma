// Read-only compatibility for pre-0.6.29 hosted chats. A confirmed copy
// on the coordinator, revocation or grant expiry removes the old file.
import {readFileSync,readdirSync,rmSync} from 'node:fs'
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
  function remove(id){rmSync(file(id),{force:true})}
  function prune(activeIds){
    let entries
    try{entries=readdirSync(folder)}catch(error){if(error.code==='ENOENT') return; throw error}
    for(const entry of entries){
      const match=/^([a-f0-9]{32})\.json(\.[a-f0-9]{24})?$/.exec(entry)
      if(match && (match[2] || !activeIds.has(match[1]))) rmSync(join(folder,entry),{force:true})
    }
  }
  return {read,remove,prune}
}

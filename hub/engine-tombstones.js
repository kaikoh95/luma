// Contract 4B: every ended connection, outside the store, its copies and its backups. One JSON line each. A
// tombstone is written before the journal says ended. An absent file is made here: only openRecord knows whether a
// host has had one, and it raises tombstones_missing.
import { closeSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'

// A new or renamed file lasts through a power cut only once its folder is flushed. A system that cannot do that is
// passed over.
export function flushFolder(folder){
  let fd
  try{
    fd=openSync(folder,'r')
    fsyncSync(fd)
  }catch{}
  finally{if(fd!==undefined) closeSync(fd)}
}

const named=connection=>typeof connection==='string' && connection!==''

function read(line){
  let value
  try{value=JSON.parse(line)}catch{}
  if(!named(value?.connection)) throw new Error('tombstones_damaged')
  return value.connection
}

export function openTombstones({file}){
  let bytes
  try{bytes=readFileSync(file)}catch(error){if(error.code!=='ENOENT') throw error}
  // what follows the last newline is a line that was cut, and add never returned for it
  let size=bytes ? bytes.lastIndexOf(10)+1 : 0
  const known=new Set(size ? bytes.toString('utf8',0,size-1).split('\n').map(read) : [])
  let fd=openSync(file,bytes ? 'r+' : 'wx+',0o600)
  if(!bytes){
    fsyncSync(fd)
    flushFolder(dirname(file))
  }else if(size<bytes.length){
    ftruncateSync(fd,size)
    fsyncSync(fd)
  }
  return {
    has:connection=>known.has(connection),
    list:()=>[...known],
    add(connections){
      if(!connections.every(named)) throw new TypeError('A tombstone needs a connection ID.')
      const fresh=[...new Set(connections)].filter(connection=>!known.has(connection))
      if(!fresh.length) return
      const data=Buffer.from(fresh.map(connection=>JSON.stringify({connection})+'\n').join(''))
      try{
        for(let done=0;done<data.length;) done+=writeSync(fd,data,done,data.length-done,size+done)
        fsyncSync(fd)
      }catch(error){
        // half a line would become a damaged middle line at the next add
        try{ftruncateSync(fd,size)}catch{}
        throw error
      }
      size+=data.length
      for(const connection of fresh) known.add(connection)
    },
    close(){
      if(fd!==null) closeSync(fd)
      fd=null
    }
  }
}

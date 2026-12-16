// Read-only compatibility for pre-0.6.29 hosted chats. A confirmed copy
// on the coordinator, revocation or grant expiry removes the old file.
import {readFileSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'

function validBox(box){
  return typeof box==='string' && box.length>=38 && box.length<=131072 &&
    /^[\w-]+$/.test(box) && Buffer.from(box,'base64url').toString('base64url')===box
}
function checkPool(id){
  if(typeof id!=='string' || !/^[a-f0-9]{32}$/.test(id)) throw Error('Invalid pool')
}
function checked({revision,box}){
  if(!Number.isSafeInteger(revision) || revision<1 || !validBox(box)) throw Error('Invalid history')
  return {revision,box}
}

// Only a one-time seed can insert legacy ciphertext. New transcripts always
// go to the paired coordinator and have no SQL write path here.
export function storedTranscripts(sql){
  sql.exec('CREATE TABLE IF NOT EXISTS luma_legacy_history (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, box TEXT NOT NULL)')
  function seed(rows,ids){
    if(!Array.isArray(rows) || rows.length>ids.size) throw Error('Invalid history list')
    for(const row of rows){
      const {id}=row
      checkPool(id)
      if(!ids.has(id)) throw Error('No legacy grant')
      const {revision,box}=checked(row)
      sql.exec('INSERT INTO luma_legacy_history (id,revision,box) VALUES (?,?,?)',id,revision,box)
    }
  }
  function read(id){
    checkPool(id)
    const [entry]=sql.exec('SELECT revision,box FROM luma_legacy_history WHERE id=?',id)
    return entry?checked(entry):{revision:0,box:null}
  }
  function remove(id){
    checkPool(id)
    sql.exec('DELETE FROM luma_legacy_history WHERE id=?',id)
  }
  function prune(activeIds){
    const entries=[...sql.exec('SELECT id FROM luma_legacy_history')]
    for(const {id} of entries) if(!activeIds.has(id)) remove(id)
  }
  return {seed,read,remove,prune}
}

export function transcripts(dir){
  const folder=join(dir,'transcripts')
  function file(id){
    checkPool(id)
    return join(folder,id+'.json')
  }
  function read(id){
    try{
      return checked(JSON.parse(readFileSync(file(id),'utf8')))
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

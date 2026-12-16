import {createHash} from 'node:crypto'
import {dashboardSections} from '../web/local-snapshot.js'
import {baseId} from './coordinator.js'
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'

const compress=promisify(gzip)
// A first visit or a large changed section can exceed one encrypted relay
// response. Compress on a worker before sealing, only when the client opts in.
async function pack(view){
  const bytes=Buffer.from(JSON.stringify(view))
  if(bytes.length>24*1024*1024) return view
  const encoded=await compress(bytes,{level:1})
  if(encoded.length*4/3+100>=bytes.length) return view
  return {gzipV1:encoded.toString('base64url'),size:bytes.length}
}

// Only replace large, repeatable sections. Each request first computes a
// fresh authorized view, including every device, grant and availability flag.
// There is no shared coordinator cache or client-controlled field selection.
const sections=['jobs','goals','schedules','workflows','chatSessions','metrics']
export function workspaceSnapshot(state,data){
  const prior=data?.snapshotV1
  if(!prior || typeof prior!=='object' || Array.isArray(prior) || !state.browserSession) return state
  const {result,changed}=diff(state,prior,data.linkedWorkV1===true?[...sections,'linkedWork']:sections,'snapshotV1')
  return data.gzipV1===true && changed>=65536?pack(result):result
}

// Only a loopback coordinator dashboard can opt in. Keep authorization,
// settings, live machine state and all editable controls fresh on every read.
export function localSnapshot(state,header){
  if(typeof header!=='string' || header.length>1024 || state.self!==baseId || state.account?.id!=='owner') return state
  let prior
  try{prior=JSON.parse(header)}catch{return state}
  if(!prior || typeof prior!=='object' || Array.isArray(prior)) return state
  return diff(state,prior,dashboardSections,'dashboardV1').result
}

function diff(state,prior,keys,field){
  const stamps={}
  const result={...state}
  let changed=0
  for(const key of keys){
    const serialized=JSON.stringify(state[key])
    if(!serialized || serialized.length<512) continue
    const tag=createHash('sha256').update(JSON.stringify([state.self,state.account.id,key])).update(serialized).digest('base64url')
    stamps[key]=tag
    // The digest is over the exact current serialized value, including order.
    if(Object.hasOwn(prior,key) && prior[key]===tag) delete result[key]
    else changed+=serialized.length
  }
  if(Object.keys(stamps).length) result[field]=stamps
  return {result,changed}
}

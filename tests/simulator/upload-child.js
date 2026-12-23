// One host of uploads in a process of its own, which its parent ends by process ID at a named point. The store is
// a small file that is flushed before an append answers, so that what stands after the end is what was stored.
// Run: node upload-child.js <folder> [point] [take]. With take it is a recording, whose block is reserved first. At the point it prints 'at <point>' and waits to be ended.
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openJournal, tableNames } from '../../hub/engine-journal.js'
import { createUploads } from '../../hub/workspace-uploads.js'
import { raw } from '../../web/workspace-crypto.js'

export const CHUNK = 384*1024
export const account='acct-1', workspace='ws-1'
export const channel={device:'device-1', account, workspace}
// The head of a WebM as a recorder writes it: finish looks at it.
export const webmHead=Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810442858102', 'hex')
export const recording=Buffer.from(Array.from({length:2*CHUNK+1000}, (_, i)=>(i*31+(i>>11))&255))
webmHead.copy(recording)
export const pieceOf=(bytes, index)=>bytes.subarray(index*CHUNK, (index+1)*CHUNK)
export const owner={kind:'owner', id:'none', label:'none'}
export const noteRow=(id, x={})=>({kind:'note', id, revision:1, title:id, account, workspace, author:owner, draftedBy:null,
  withheld:false, restrictedTo:'none', draftOf:'none', ownerOfChat:'none', universe:'none', status:'known',
  operation:null, digest:null, body:{text:'first\nsecond\n', diagrams:[], published:null, files:[]}, ...x})
export const replicaRow=(id, x={})=>({id, workspace, account, publicKey:'synthetic', via:'direct', cursor:0, keyVersion:1,
  envelope:{recipient:'synthetic', keyVersion:1, ephemeral:'synthetic', box:'synthetic'}, state:'active', ...x})
export const seedChanges=()=>[
  {table:'replicas', id:channel.device, value:replicaRow(channel.device)},
  {table:'notes', id:'note-1', value:noteRow('note-1')}
]
export const keys={current:()=>({version:1, key:new Uint8Array(32).fill(7)}), at:v=>v===1 ? new Uint8Array(32).fill(7) : null}

export function fileStore (path) {
  let file=null
  return {
    open () {
      if(file!==null) throw new Error('writer_held')
      file=openSync(path, 'a+')
      const entries=[], tables=Object.fromEntries(tableNames.map(name=>[name,new Map()]))
      // A last line that was cut off was never answered.
      for(const line of readFileSync(path, 'utf8').split('\n').slice(0,-1)){
        const record=JSON.parse(line)
        entries.push(...record.entries)
        for(const {table,id,value} of record.changes) value===null ? tables[table].delete(id) : tables[table].set(id, value)
      }
      return {entries, tables}
    },
    async append ({entries, changes}) {
      writeSync(file, JSON.stringify({entries, changes})+'\n')
      fsyncSync(file)
      return {seq:0}
    },
    close () { if(file!==null) closeSync(file); file=null }
  }
}

export function host (dir, {store=fileStore(join(dir, 'store')), hookedKeys=keys}={}) {
  let now=1000
  const clock={now:()=>++now}
  const journal=openJournal({store, clock, moves:{}, versions:[1,0]})
  const uploads=createUploads({journal, clock, workspace, account, folder:dir, keys:hookedKeys, head:{}})
  return {journal, uploads}
}

export const request=async()=>({upload:'upload-1', file:'file-1', note:'note-1', name:'take.webm', mime:'audio/webm',
  size:recording.length, raw:await raw(recording), pieces:3, anchor:6})
// A take: first the reservation of its block, then the same upload with its file.
export const take=async()=>({...await request(), sound:true, duration:4, block:'block-1'})
export const reservation=async()=>({...await take(), size:null, raw:null, pieces:null, duration:null})

async function main (dir, point, mode) {
  let label=null
  const reach = async name => {
    if(label+':'+name!==point) return
    process.stdout.write('at '+point+'\n')
    setInterval(()=>{}, 1000)
    await new Promise(()=>{})
  }
  const inner=fileStore(join(dir, 'store'))
  const store={...inner, append:async given=>{
    await reach('append-before')
    const answer=await inner.append(given)
    await reach('append-after')
    return answer
  }}
  // The key is asked for right before a piece is written.
  const {journal, uploads}=host(dir, {store, hookedKeys:{...keys, current:async()=>{ await reach('write-before'); return keys.current() }}})
  if(mode==='take'){
    label='reserve'
    // A recorder that stopped has its file: it reserves only where it has no receipt of a reservation.
    if((await uploads.status(channel, {upload:'upload-1'})).state===undefined)
      await uploads.begin(channel, await reservation())
  }
  label='begin'
  const begun=await uploads.begin(channel, mode==='take' ? await take() : await request())
  const sent=[]
  for(let index=0; index<3; index++){
    if(begun.got[index]!==null) continue
    label='piece-'+index
    sent.push(index)
    await uploads.piece(channel, {upload:'upload-1', index, bytes:pieceOf(recording, index)})
  }
  label='finish'
  const first=await uploads.finish(channel, {upload:'upload-1'})
  const again=await uploads.finish(channel, {upload:'upload-1'})
  await journal.close()
  process.stdout.write('done '+JSON.stringify({got:begun.got.map(x=>x!==null), sent, first, again})+'\n')
}

if(process.argv[1]===fileURLToPath(import.meta.url)) await main(process.argv[2], process.argv[3]||null, process.argv[4])

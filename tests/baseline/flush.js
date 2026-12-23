// What one safe write costs: an append flushed to disk, by each way the run journal could flush it.
//   node tests/baseline/flush.js smoke
//   node tests/baseline/flush.js record --allowance-ms <main's figure>
// Either command writes flush.json and, through crash.js, crash.json.
//
// On a Mac, Node's fsync is already the full drive flush: libuv 1.52.1 as Node 26.13.0 bundles it
// (deps/uv/src/unix/fs.c, uv__fs_fsync) tries F_FULLFSYNC, then F_BARRIERFSYNC, then fsync. The bundled SQLite
// (deps/sqlite/sqlite3.c, full_fsync) calls plain fsync unless fullfsync is on, and then F_FULLFSYNC.

import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {closeSync,fsyncSync,mkdirSync,mkdtempSync,openSync,rmSync,statSync,writeFileSync,writeSync} from 'node:fs'
import {cpus,loadavg,release,tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {rank} from './record.js'

// A greeting makes two flushed appends (Contract J), so main's allowance is held against two, one after the other.
export const plans={smoke:{passes:1,samples:6},recorded:{passes:3,samples:200}}
const appendBytes=4096
const pragmasOf=full=>({journal_mode:'wal',synchronous:2,fullfsync:full,checkpoint_fullfsync:full})
const ways=[
  {way:'node-fsync',flush:'full-drive',pragmas:null},
  {way:'sqlite-fsync',flush:'fsync',pragmas:pragmasOf(0)},
  {way:'sqlite-fullfsync',flush:'full-drive',pragmas:pragmasOf(1)}]
const missing=[{what:'windows',why:'No Windows machine ran this. Its flush behaviour is not measured.'}]

export const judge=({p95},allowanceMs)=>p95===null||allowanceMs===null?null:p95<allowanceMs

function timeFile(dir,bytes,samples){
  const file=join(dir,'journal'),fd=openSync(file,'a',0o600),times=[]
  try{
    for(let i=0;i<samples;i++){
      const start=performance.now()
      writeSync(fd,bytes)
      fsyncSync(fd)
      times.push(performance.now()-start)
    }
    return {times,fileBytes:statSync(file).size,pragmas:null}
  }finally{closeSync(fd)}
}

function timeSqlite(dir,bytes,samples,wanted){
  const file=join(dir,'journal.db'),db=new DatabaseSync(file),times=[]
  try{
    for(const [name,value] of Object.entries(wanted)) db.exec('PRAGMA '+name+'='+value)
    const pragmas=Object.fromEntries(Object.keys(wanted)
      .map(name=>[name,Object.values(db.prepare('PRAGMA '+name).get())[0]]))
    db.exec('CREATE TABLE journal(seq INTEGER PRIMARY KEY, entry BLOB)')
    const insert=db.prepare('INSERT INTO journal(entry) VALUES (?)')
    for(let i=0;i<samples;i++){
      const start=performance.now()
      insert.run(bytes)
      times.push(performance.now()-start)
    }
    return {times,fileBytes:statSync(file).size+statSync(file+'-wal').size,pragmas}
  }finally{db.close()}
}

const stats=times=>rank(times.map(ms=>Math.round(ms*1000)/1000))

function machineOf(dir){
  const disk={fileSystem:'unknown',protocol:'unknown',location:'unknown',solidState:'unknown'}
  let os=process.platform+' '+release()
  if(process.platform==='darwin'){
    const run=(file,...args)=>execFileSync(file,args,{encoding:'utf8',timeout:10000})
    os='macOS '+run('/usr/bin/sw_vers','-productVersion').trim()
    const device=run('/bin/df','-P',dir).trim().split('\n').at(-1).split(/\s+/)[0]
    const info=run('/usr/sbin/diskutil','info',device)
    const read=label=>info.match(new RegExp('^\\s*'+label+':\\s*(.+?)\\s*$','m'))?.[1]??'unknown'
    Object.assign(disk,{fileSystem:read('File System Personality'),protocol:read('Protocol'),
      location:read('Device Location'),solidState:read('Solid State')})
  }
  return {chip:cpus()[0].model,os,node:process.versions.node,sqlite:process.versions.sqlite,disk}
}

export function measure({dir,smoke,allowanceMs=null}){
  const plan=smoke?plans.smoke:plans.recorded,bytes=randomBytes(appendBytes),before=loadavg()
  const passes=Array.from({length:plan.passes},(_,i)=>({pass:i+1,ways:ways.map(({way,flush,pragmas})=>{
    const folder=mkdtempSync(join(dir,way+'-'))
    try{
      const made=pragmas?timeSqlite(folder,bytes,plan.samples,pragmas):timeFile(folder,bytes,plan.samples)
      const pairs=Array.from({length:plan.samples/2},(_,n)=>made.times[2*n]+made.times[2*n+1])
      const greeting=stats(pairs)
      return {way,flush,samples:plan.samples,fileBytes:made.fileBytes,pragmas:made.pragmas,
        append:stats(made.times),greeting,met:judge(greeting,allowanceMs)}
    }finally{rmSync(folder,{recursive:true,force:true})}
  })}))
  const record={version:1,kind:'flush',smoke,date:new Date().toISOString(),machine:machineOf(dir),
    load:{before,after:loadavg()},appendBytes,
    allowance:{ms:allowanceMs,over:'p95 of two flushed appends'},passes,missing:structuredClone(missing)}
  validate(record)
  return record
}

// Every object of a record holds exactly the fields listed for it. A line names a place, never a refused value.
export function closed(value,fields,place){
  if(value===null||typeof value!=='object'||Array.isArray(value)) throw Error(place+' is not an object')
  const extra=Object.keys(value).filter(key=>!fields.includes(key)).length
  if(extra) throw Error(place+' has '+extra+' of its fields that the format does not list')
  for(const field of fields) if(value[field]===undefined) throw Error(place+' has no field '+field)
}

export function validate(record){
  closed(record,['version','kind','smoke','date','machine','load','appendBytes','allowance','passes','missing'],'record')
  closed(record.machine,['chip','os','node','sqlite','disk'],'machine')
  closed(record.machine.disk,['fileSystem','protocol','location','solidState'],'machine.disk')
  closed(record.load,['before','after'],'load')
  closed(record.allowance,['ms','over'],'allowance')
  for(const row of record.missing) closed(row,['what','why'],'missing')
  if(!record.missing.some(row=>row.what==='windows')) throw Error('missing does not list windows')
  for(const pass of record.passes){
    closed(pass,['pass','ways'],'passes')
    for(const row of pass.ways){
      closed(row,['way','flush','samples','fileBytes','pragmas','append','greeting','met'],'way')
      for(const [name,count] of [['append',row.samples],['greeting',row.samples/2]]){
        const figures=row[name]
        closed(figures,['n','p50','p95','max'],name)
        if(figures.n<40&&figures.p95!==null) throw Error('a p95 of fewer than 40 values is refused: '+name)
        if(figures.n!==count) throw Error(name+'.n does not fit the sample count')
      }
      if(row.met!==judge(row.greeting,record.allowance.ms)) throw Error('met does not fit the p95 and the allowance')
    }
    if(pass.ways.map(row=>row.way).join()!==ways.map(row=>row.way).join()) throw Error('a pass does not name each way')
    pass.ways.forEach((row,i)=>{
      if(JSON.stringify(row.pragmas)!==JSON.stringify(ways[i].pragmas)) throw Error('pragmas read back are not those asked')
    })
  }
}

export function asRecorded(record){
  validate(record)
  if(record.smoke) throw Error('a smoke record is not the recorded one')
  if(record.allowance.ms===null) throw Error('the recorded run needs main\'s allowance')
  const {passes,samples}=plans.recorded
  if(record.passes.length!==passes||record.passes.some(pass=>pass.ways.some(row=>row.samples!==samples))){
    throw Error('the recorded run has '+passes+' passes of '+samples+' appends for each way')
  }
}

async function command(args){
  const [mode,flag,figure]=args,smoke=mode==='smoke',allowanceMs=flag==='--allowance-ms'?Number(figure):null
  const known=(smoke||mode==='record')&&(args.length===1||args.length===3&&allowanceMs>0)
  if(!known||!smoke&&allowanceMs===null){
    throw Error('use: flush.js smoke [--allowance-ms <ms>] | flush.js record --allowance-ms <ms>')
  }
  const out=join(dirname(fileURLToPath(import.meta.url)),'results','step-2','flush.json')
  const dir=mkdtempSync(join(tmpdir(),'luma-flush-'))
  let record
  try{record=measure({dir,smoke,allowanceMs})}finally{rmSync(dir,{recursive:true,force:true})}
  if(!smoke) asRecorded(record)
  mkdirSync(dirname(out),{recursive:true})
  writeFileSync(out,JSON.stringify(record,null,2)+'\n')
  await (await import('./crash.js')).write(smoke)
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  await command(process.argv.slice(2))
}

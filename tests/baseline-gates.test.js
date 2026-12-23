import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,test} from 'node:test'
import * as flush from './baseline/flush.js'
import * as crash from './baseline/crash.js'

const dir=mkdtempSync(join(tmpdir(),'luma-gates-'))
let flushed,crashed
before(async()=>{
  flushed=flush.measure({dir,smoke:true,allowanceMs:50})
  crashed=await crash.run({smoke:true})
})
after(()=>rmSync(dir,{recursive:true,force:true}))

const copy=value=>structuredClone(value)
const alive=pid=>{
  try{process.kill(pid,0);return true}catch(error){return error.code!=='ESRCH'}
}
// A full record made from the smoke one with chosen times, so that no test depends on how fast this disk is.
function full(ms){
  const record=copy(flushed),plan=flush.plans.recorded
  record.smoke=false
  record.passes=Array.from({length:plan.passes},(_,i)=>({pass:i+1,ways:record.passes[0].ways.map(way=>{
    const stats=n=>({n,p50:ms,p95:ms,max:ms})
    return {...way,samples:plan.samples,append:stats(plan.samples),greeting:stats(plan.samples/2),met:ms<50}
  })}))
  return record
}

test('a record holds only listed fields',()=>{
  flush.validate(flushed)
  crash.validate(crashed)
  for(const [module,record,places] of [
    [flush,flushed,[r=>r,r=>r.machine,r=>r.machine.disk,r=>r.passes[0].ways[0],r=>r.passes[0].ways[0].append]],
    [crash,crashed,[r=>r,r=>r.ranOn,r=>r.child,r=>r.left,r=>r.stopped[0]]]]){
    for(const place of places){
      const extra=copy(record)
      place(extra).note='private text'
      assert.throws(()=>module.validate(extra),/does not list/)
      const short=copy(record)
      delete place(short)[Object.keys(place(short))[0]]
      assert.throws(()=>module.validate(short),/has no field/)
    }
  }
})

test('each way of flushing is named in the record, with its sample count',()=>{
  const names=['node-fsync','sqlite-fsync','sqlite-fullfsync']
  assert.deepEqual(flushed.passes[0].ways.map(way=>way.way),names)
  for(const way of flushed.passes[0].ways){
    assert.equal(way.samples,flush.plans.smoke.samples)
    assert.equal(way.append.n,way.samples)
    assert.equal(way.greeting.n,way.samples/2)
    assert.equal(way.fileBytes>=way.samples*flushed.appendBytes,true)
  }
  const dropped=copy(flushed)
  dropped.passes[0].ways.pop()
  assert.throws(()=>flush.validate(dropped),/way/)
})

test('the Windows figure stands as missing',()=>{
  assert.equal(flushed.missing.some(row=>row.what==='windows'),true)
  const without=copy(flushed)
  without.missing=[]
  assert.throws(()=>flush.validate(without),/windows/)
})

test('the fake child is stopped by process ID at the end of every run',{timeout:30000},async()=>{
  const seen=[]
  await crash.run({smoke:true,started:pids=>seen.push(pids)})
  await assert.rejects(crash.run({smoke:true,started:pids=>{
    seen.push(pids)
    throw Error('cut short')
  }}),/cut short/)
  assert.equal(seen.length,2)
  for(const {starter,child} of seen){
    assert.equal(alive(starter),false)
    assert.equal(alive(child),false)
  }
  for(const row of crashed.stopped){
    assert.match(row.how,/process ID/)
    assert.equal(row.gone,true)
  }
})

test('the SQLite rows read their pragmas back',()=>{
  const [file,plain,whole]=flushed.passes[0].ways
  assert.equal(file.pragmas,null)
  assert.deepEqual(plain.pragmas,{journal_mode:'wal',synchronous:2,fullfsync:0,checkpoint_fullfsync:0})
  assert.deepEqual(whole.pragmas,{journal_mode:'wal',synchronous:2,fullfsync:1,checkpoint_fullfsync:1})
  const wrong=copy(flushed)
  wrong.passes[0].ways[2].pragmas.fullfsync=0
  assert.throws(()=>flush.validate(wrong),/pragmas/)
})

test('a p95 of fewer than 40 values is refused',()=>{
  assert.equal(flushed.passes[0].ways[0].append.p95,null)
  const claimed=copy(flushed)
  claimed.passes[0].ways[0].append.p95=1
  assert.throws(()=>flush.validate(claimed),/p95 of fewer than 40/)
  flush.validate(full(5))
})

test('the record says whether main\'s allowance was met',()=>{
  assert.equal(flushed.allowance.ms,50)
  assert.equal(flushed.passes[0].ways[0].met,null)
  assert.equal(flush.judge({p95:12},50),true)
  assert.equal(flush.judge({p95:50},50),false)
  assert.equal(flush.judge({p95:null},50),null)
  assert.equal(flush.judge({p95:12},null),null)
  const claimed=full(60)
  claimed.passes[0].ways[0].met=true
  assert.throws(()=>flush.validate(claimed),/met/)
  const unset=full(5)
  unset.allowance.ms=null
  for(const way of unset.passes.flatMap(pass=>pass.ways)) way.met=null
  assert.throws(()=>flush.asRecorded(unset),/allowance/)
})

test('crash.json says what ran on, what stopped and what output was left',()=>{
  assert.equal(crashed.ranOn.provider,'fake')
  assert.match(crashed.ranOn.os,/^macOS |^linux |^win32 /)
  assert.equal(crashed.ranOn.node,process.versions.node)
  assert.deepEqual(crashed.stopped.map(row=>row.what),['starter','fake child'])
  assert.equal(crashed.child.survivedStarter,true)
  assert.equal(crashed.child.stdin,'ended')
  assert.equal(crashed.child.stdoutWrite,'EPIPE')
  assert.equal(crashed.left.linesReadByStarter>0,true)
  assert.equal(crashed.left.linesTriedAfterStop>0,true)
  assert.equal(crashed.left.outputFilesOnDisk,0)
})

test('a smoke record says so and is refused as the recorded one',()=>{
  assert.equal(flushed.smoke,true)
  assert.equal(crashed.smoke,true)
  assert.throws(()=>flush.asRecorded(flushed),/smoke/)
  assert.throws(()=>crash.asRecorded(crashed),/smoke/)
  flush.asRecorded(full(5))
  crash.asRecorded({...copy(crashed),smoke:false})
})

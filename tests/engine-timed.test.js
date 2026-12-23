// tests/simulator/timed.js: the times of both runtimes, taken on the real clock with synthetic fixtures.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {asRecord,inChild,paired,timed} from './simulator/timed.js'
import {problems} from './simulator/outcome.js'

const one={'cold-start-ms':1,'resume-ms':1,'luma-added-ms':1,load:40}
const of=(result,measure,side)=>result.figures.filter(s=>s.measure===measure && s.side===side)

test('cold start and resume time are taken on both sides, with their attempts',async()=>{
  const result=await timed({mode:'smoke',attempts:one,measures:['cold-start-ms','resume-ms'],stores:['small']})
  for(const measure of ['cold-start-ms','resume-ms']) for(const side of ['engine','today']){
    const [series,...more]=of(result,measure,side)
    assert.equal(more.length,0,measure+' '+side)
    assert.deepEqual(problems(series,'SERIES'),[])
    assert.equal(series.attempts,1)
    assert.equal(series.samples.length,1)
    assert.ok(series.samples[0]>0)
    assert.equal(series.case,'none')
  }
})

test('a timed run uses the real clock and names the flush it added',async()=>{
  const result=await timed({mode:'smoke',attempts:one,measures:['luma-added-ms','load'],stores:['small']})
  const [engine]=of(result,'luma-added-ms','engine'), today=of(result,'luma-added-ms','today')
  assert.equal(today.length,2,'both of today\'s routes')
  assert.equal(engine.conditions.flush.added,'sqlite-fullfsync')
  assert.ok(engine.conditions.flush.ms>0)
  for(const series of today) assert.deepEqual(series.conditions.flush,{added:'none',ms:0})
  // a greeting waits for two flushed appends, which only a real clock makes it do
  assert.ok(engine.samples[0]>=1.5*engine.conditions.flush.ms,String(engine.samples[0]))
  assert.equal(engine.clock,'real')
  assert.ok(engine.conditions.stateBytes>0)
  const {unloadedP95,loadedP95,attempts}=result.ownerUnderLoad
  assert.ok(unloadedP95>0 && loadedP95>0)
  assert.equal(attempts,40)
  // the load gets through the door: atlas and three more like it, with reads that pass and calls that are refused
  assert.equal(result.load.connections,4)
  assert.equal(result.load.loops,32)
  assert.ok(result.load.done>0,'reads that ended as done')
  assert.ok(result.load.refused>0,'calls beyond a limit')
  // a refused loop waits for the next second, so it does not spin
  assert.ok(result.load.refused<=32*(result.load.seconds+2),JSON.stringify(result.load))
  assert.equal(result.largeStore,null,'the large store was not asked for')
})

test('the load runs on both stores, with reads that end as done beside the owner on each',async()=>{
  const result=await timed({mode:'smoke',attempts:one,measures:['load'],stores:['small','large']})
  const runs={small:result,large:result.largeStore}
  for(const [store,{ownerUnderLoad,load}] of Object.entries(runs)){
    assert.equal(ownerUnderLoad.attempts,40,store)
    assert.ok(ownerUnderLoad.unloadedP95>0 && ownerUnderLoad.loadedP95>0,store)
    assert.ok(load.done>0,store+': no read ended as done beside the owner')
    // 39 pauses of at least 20 ms stand between the owner's greetings
    assert.ok(load.seconds>=0.78,store+' '+load.seconds)
  }
  assert.ok(runs.small.load.stateBytes<1e6,String(runs.small.load.stateBytes))
  assert.ok(runs.large.load.stateBytes>4e6,String(runs.large.load.stateBytes))
})

test('a burst of reads is queued beside the owner on both stores, and in every round the reads end as done',async()=>{
  const result=await timed({mode:'smoke',attempts:one,measures:['burst'],stores:['small','large']})
  for(const [store,{burst}] of Object.entries({small:result,large:result.largeStore})){
    // the job itself fails on a round in which a read did not end as done
    assert.deepEqual([burst.rounds,burst.reads,burst.done,burst.refused],[20,800,800,0],store)
    assert.ok(burst.ownerP50>0 && burst.ownerP95>=burst.ownerP50 && burst.slowest>=burst.ownerP95,
      store+' '+JSON.stringify(burst))
  }
  assert.equal(result.ownerUnderLoad,null,'the load was not asked for')
})

test('the load says the slowest greeting beside each p95, outside what the record takes',async()=>{
  const result=await timed({mode:'smoke',attempts:one,measures:['load'],stores:['small','large']})
  for(const {ownerUnderLoad,load} of [result,result.largeStore]){
    assert.deepEqual(Object.keys(ownerUnderLoad),['unloadedP95','loadedP95','attempts'])
    assert.ok(load.unloadedSlowest>=ownerUnderLoad.unloadedP95)
    assert.ok(load.loadedSlowest>=ownerUnderLoad.loadedP95)
  }
})

test('a burst round with a read that does not end as done fails the job',async()=>{
  await assert.rejects(inChild({job:'burst',side:'engine',store:'small',deviceClass:'desktop'},{timeoutMs:60000}),
    /round 0: 40 of 40 reads did not end as done/)
})

test('a load from which no read ends as done fails the job',async()=>{
  await assert.rejects(inChild({job:'load',side:'engine',attempts:40,deviceClass:'desktop'},{timeoutMs:60000}),
    /no read ended as done/)
})

test('the cold start takes the small store only, on both sides',async()=>{
  const result=await timed({mode:'smoke',attempts:one,measures:['cold-start-ms'],stores:['small','large']})
  assert.deepEqual(result.figures.map(s=>s.side+' '+s.conditions.store),['engine small','today small'])
})

test('a child that passes its time limit leaves no folder behind',async()=>{
  const error=await inChild({job:'cold',side:'today',store:'small',attempts:1000},{timeoutMs:1500})
    .then(()=>assert.fail('it ran on'),error=>error)
  assert.match(error.message,/time limit/)
  assert.ok(error.root,'the parent knows the folder')
  assert.equal(existsSync(error.root),false)
})

test('a series with one side only is refused',()=>{
  const series=(side,store='small')=>({measure:'resume-ms',case:'none',side,conditions:{store}})
  assert.doesNotThrow(()=>paired([series('engine'),series('today')]))
  assert.throws(()=>paired([series('engine')]),/resume-ms none small.*one side/)
  assert.throws(()=>paired([series('engine'),series('today'),series('today','large')]),/large/)
})

test('a smoke run says so and is refused as the record',async()=>{
  const smoke=await timed({mode:'smoke',attempts:one,measures:[],stores:['small']})
  assert.equal(smoke.smoke,true)
  assert.equal(smoke.run.passes,0)
  assert.throws(()=>asRecord(smoke),/smoke/)
  const whole={...smoke,smoke:false,run:{...smoke.run,passes:1}}
  assert.equal(asRecord(whole),whole)
  assert.throws(()=>asRecord({...whole,run:{...whole.run,passes:0}}),/smoke/)
})

test('a child process is ended by its process ID and has a time limit',async()=>{
  const error=await inChild({job:'hang'},{timeoutMs:1000}).then(()=>assert.fail('it ran on'),error=>error)
  assert.match(error.message,/time limit/)
  assert.ok(Number.isInteger(error.pid))
  assert.throws(()=>process.kill(error.pid,0),{code:'ESRCH'})
})

// hub/beam-host.js:33-35 ends a process that has two arguments after the script name once the product is loaded
test('the command takes its two arguments, so its own process loads no product',()=>{
  const script=fileURLToPath(new URL('./simulator/timed.js',import.meta.url))
  const run=spawnSync(process.execPath,[script,'neither','nothing'],{encoding:'utf8',timeout:30000})
  assert.match(run.stderr,/smoke\|record <file>/)
  assert.equal(run.status,2)
})

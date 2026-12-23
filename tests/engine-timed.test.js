// tests/simulator/timed.js: the times of both runtimes, taken on the real clock with synthetic fixtures.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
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

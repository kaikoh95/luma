import test,{before} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {bootCoordinator} from './baseline/coordinator.js'
import {cases,sized,parts,measure,evidence,findingOf,splitBody,seriesFor,diagramNotes,limits} from './baseline/turn.js'
import {madeUpUsage} from './baseline/scripted-agent.js'
import {workerResult} from '../hub/agent-workers.js'

// One smoke run of every case, shared by the tests that read it.
let out
before(async()=>{out=await measure({attempts:{turns:1,cold:1,few:1}})},{timeout:110000})

const rows=(name,measureName,filter={})=>out.series.filter(row=>row.case===name && row.measure===measureName &&
  Object.entries({state:'warm',...filter}).filter(([,value])=>value!==undefined).every(([key,value])=>row[key]===value))
const one=(name,measureName,filter)=>{
  const found=rows(name,measureName,filter)
  assert.equal(found.length,1,name+' '+measureName+' '+JSON.stringify(filter??{}))
  return found[0]
}
const value=(name,measureName,filter)=>one(name,measureName,{attempt:'first',...filter}).samples[0]
const partSum=(name,attempt='first')=>parts.reduce((total,part)=>
  total+(one(name,'assembled-bytes',{part,attempt}).samples[0]??0),0)
const measured=name=>evidence.get(name).results[0]

test('the module exports the turn cases and runs each of them',()=>{
  assert.equal(cases.length,29)
  assert.deepEqual([...new Set([...out.series,...out.missing].map(row=>row.case))].sort(),[...cases].sort())
  for(const row of out.series){
    assert.equal(row.attempts,row.samples.length+row.overLimit+row.harnessDrops+row.refused,row.case+' '+row.measure)
    assert.equal(row.surface,'coordinator')
  }
})

test('a clean greeting on the reference route makes one model call',()=>{
  assert.equal(value('greeting-native','calls'),1)
  assert.equal(value('greeting-native','tool-steps'),0)
  assert.equal(value('greeting-native','optional-reads'),0)
})

test('the state file is rewritten eight times, at these lines',()=>{
  assert.equal(value('greeting-native','state-writes'),8)
  assert.deepEqual(measured('greeting-native').saves.filter(save=>save.own).map(save=>save.site),[
    'hub/cloud.js:533','hub/sessions.js:728','hub/metrics.js:358','hub/agent.js:1090','hub/agent.js:1090',
    'hub/metrics.js:358','hub/agent.js:1090','hub/sessions.js:995'])
})

test('the byte parts add up to the transport body',()=>{
  const body=JSON.stringify({model:'m',instructions:'Be "brief".\n',input:JSON.stringify({goal:'hi\n\nLuma references\n@Note[a] →\n"x"',
    availableTools:[['a']],previousMessages:'user: "é"'}),text:{format:{type:'json_schema',schema:{type:'object'}}}})
  const split=splitBody(body)
  assert.equal(Object.values(split.parts).reduce((a,b)=>a+b,0),Buffer.byteLength(body))
  assert.ok(split.parts.references>0 && split.parts['tool-schemas']>0 && split.parts.history>0)
  for(const name of cases.filter(name=>!['diagram-picker','recording-refused','greeting-actions'].includes(name))){
    const attempt=name==='greeting-rate-limited' || name==='greeting-invalid-decision'?'retry':'first'
    assert.equal(partSum(name,attempt),value(name,'transport-bytes',{attempt}),name)
  }
})

test('no planted word appears in any series',()=>{
  const text=JSON.stringify(out.series)+JSON.stringify(out.findings)
  for(const word of ['lantern','willow','meadow','Studio','Rowan','Atlas','Plan ','Luma references','scripted program',
    'Say hello','A short meeting','synthetic']) assert.ok(!text.includes(word),word)
})

test('a rate-limited and an invalid attempt are retries, each counted once against the run\'s own row',()=>{
  for(const name of ['greeting-rate-limited','greeting-invalid-decision']){
    assert.equal(value(name,'calls',{attempt:'retry'}),2,name)
    assert.equal(measured(name).row.calls,2,name)
    assert.equal(measured(name).observedCalls,2,name)
    assert.equal(rows(name,'calls',{attempt:'first'}).length,0,name)
    assert.equal(rows(name,'meter-fallback-input',{attempt:'retry'}).length,1,name)
  }
})

test('learning is background, a delegated chat is a child, and neither is in the first attempt',()=>{
  assert.equal(value('greeting-learning','calls'),1)
  assert.equal(value('greeting-learning','calls',{attempt:'background'}),1)
  assert.equal(value('greeting-learning','transport-bytes'),value('greeting-native','transport-bytes'))
  assert.equal(value('delegated-chat','calls'),1)
  assert.equal(value('delegated-chat','calls',{attempt:'child'}),1)
  assert.equal(partSum('delegated-chat'),value('delegated-chat','transport-bytes'))
})

test('with no scripted usage the run\'s input is the meter\'s fallback and the call is not measured',()=>{
  const {row}=measured('greeting-native')
  assert.equal(row.measured,0)
  assert.equal(value('greeting-native','meter-fallback-input'),row.input)
  const assembled=partSum('greeting-native')
  assert.equal(value('greeting-native','estimated-input'),Math.ceil(assembled/4))
  assert.notEqual(value('greeting-native','estimated-input'),row.input)
  for(const reported of [madeUpUsage.input_tokens,1300]) assert.ok(out.series.every(series=>
    series.case!=='greeting-agent-report' || series.measure==='transport-bytes' || !series.samples.includes(reported)))
  assert.equal(rows('greeting-agent-report','meter-fallback-input').length,0)
})

test('a made-up report reaches the run\'s input in each program\'s shape, and every call is measured',async()=>{
  assert.equal(measured('greeting-agent-report').row.input,1300)
  assert.equal(measured('greeting-agent-report').row.measured,1)
  assert.deepEqual(out.findings[0].paths,['greeting-agent-report'])
  const decision=JSON.stringify({tool:'finish',input:'{}',answer:'Done'})
  const events=(...list)=>list.map(event=>JSON.stringify(event)).join('\n')
  const shapes={
    claude:{output:JSON.stringify({type:'result',subtype:'success',is_error:false,result:decision,
      usage:{input_tokens:16,output_tokens:11,cache_read_input_tokens:8,cache_creation_input_tokens:4}}),input:28,out:11},
    codex:{output:events({type:'item.completed',item:{type:'agent_message',text:decision}},
      {type:'turn.completed',usage:{input_tokens:31,cached_input_tokens:20,output_tokens:6}}),input:31,out:6,cached:20},
    gemini:{output:JSON.stringify({response:decision,stats:{tools:{byName:{}},models:{
      alpha:{tokens:{prompt:13,candidates:1,thoughts:3,cached:4}},beta:{tokens:{prompt:12,candidates:2,thoughts:5,cached:2}}}}}),
      input:25,out:11,cached:6}
  }
  for(const [id,shape] of Object.entries(shapes)){
    const worker=async()=>workerResult(id,{code:0,output:shape.output})
    const scanWorkers=async()=>[{id:'worker:'+id,kind:'worker',name:id,detected:true,available:true,external:true,detail:''}]
    const c=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-report-')),agentOptions:{worker,scanWorkers}})
    try{
      const {agent,sessions}=c.app.hub
      await agent.scan()
      const {revision}=await agent.handle('mac',{op:'describe'})
      await agent.handle('mac',{op:'set',revision,enabled:true,provider:'worker:'+id,consent:true,workerConsent:true})
      const turnId=randomUUID()
      await sessions.ask('mac',{chatId:randomUUID(),turnId,text:'hi',target:'mac',agent:true,luma:true,modelFirst:true})
      const usage=await c.usage(turnId)
      assert.equal(usage.input,shape.input,id)
      assert.equal(usage.output,shape.out,id)
      assert.equal(usage.measured,usage.calls,id)
      assert.ok(usage.cached<=usage.input,id)
      if(shape.cached) assert.equal(usage.cached,shape.cached,id)
    }finally{await c.close()}
  }
})

test('cached tokens in a scripted usage figure count once, and every total grows by the same input',async()=>{
  const c=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-totals-')),
    model:{times:[0],script:[{kind:'json',value:{tool:'finish',input:'{}',answer:'Done'},usage:{input:100,output:5,cached:40}}]}})
  try{
    const {hub}=c.app
    const totals=()=>{
      const group=hub.data.usage.owner
      return {total:group?.total.input??0,days:(group?.timeline?.days??[]).reduce((sum,day)=>sum+day.input,0)}
    }
    const start=totals(),chatId=randomUUID(),turnId=randomUUID()
    await hub.sessions.ask('mac',{chatId,turnId,text:'hi',target:'mac',agent:true,luma:true,modelFirst:true})
    const usage=await c.usage(turnId),after=totals()
    assert.deepEqual([usage.input,usage.cached],[100,40])
    assert.equal(hub.data.usage.owner.sessions.find(row=>row.id===chatId).input,100)
    assert.equal(after.total-start.total,100)
    assert.equal(after.days-start.days,100)
  }finally{await c.close()}
})

test('the learning call does not add to the chat\'s row',()=>{
  const learned=measured('greeting-learning').chatRows
  assert.deepEqual(learned.filter(row=>row.thisChat).map(row=>[row.category,row.calls]),[['Chat',1]])
  // Earlier attempts left their own chat rows and learning rows. No learning row is a chat's.
  assert.ok(learned.some(row=>row.category==='Universe'))
  assert.ok(learned.filter(row=>row.category==='Universe').every(row=>!row.thisChat))
  assert.ok(learned.filter(row=>row.category==='Chat').every(row=>row.calls===1))
})

test('greeting-tool-rounds is five calls behind one run figure, their sum, and reaches 12,500',()=>{
  const {row,calls}=measured('greeting-tool-rounds')
  assert.equal(value('greeting-tool-rounds','calls'),5)
  assert.equal(value('greeting-tool-rounds','tool-steps'),4)
  const each=calls.map((call,i)=>(calls[i+1]?.inputBefore??row.input)-call.inputBefore)
  assert.equal(each.length,5)
  assert.ok(row.input>=12500)
  assert.ok(each.every(input=>input>0))
  assert.equal(each.reduce((a,b)=>a+b,0),value('greeting-tool-rounds','meter-fallback-input'))
})

test('the finding follows Contract A on made-up series',()=>{
  const series=(name,...samples)=>({case:name,measure:'meter-fallback-input',attempt:'first',samples})
  const run=['greeting-native','greeting-actions','greeting-connector-tools','greeting-universe-always','greeting-tool-rounds',
    'greeting-worker','machine-task']
  const made=[series('greeting-native',3000),series('greeting-actions',12499,12500),series('greeting-connector-tools',12500),
    series('greeting-universe-always',40000),series('greeting-tool-rounds',11000),series('greeting-worker'),series('machine-task',99999),
    {...series('greeting-native',90000),attempt:'retry'},{...series('greeting-native',80000),call:1}]
  const finding=findingOf(run,made,['greeting-agent-report'])
  assert.equal(finding.result,'named')
  assert.deepEqual(finding.reached,[{case:'greeting-actions',input:12500},{case:'greeting-connector-tools',input:12500}])
  assert.deepEqual(finding.largest,{case:'greeting-actions',input:12500})
  assert.deepEqual(finding.sized,[{case:'greeting-universe-always',input:40000},{case:'greeting-tool-rounds',input:11000}])
  assert.deepEqual(finding.cases,cases.filter(name=>run.includes(name)))
  const quiet=findingOf(run,[series('greeting-native',3000),series('greeting-universe-always',40000)])
  assert.equal(quiet.result,'not-reproduced')
  assert.deepEqual(quiet.paths,[])
})

test('the run\'s finding holds the sized cases apart',()=>{
  const [finding]=out.findings
  assert.equal(finding.key,'greeting-13k')
  assert.deepEqual(finding.sized.map(row=>row.case),sized)
  assert.ok(finding.sized[0].input>=12500,'greeting-universe-always reaches 12,500')
  assert.equal(finding.result,'not-reproduced')
})

test('a paired desktop\'s actions never reach the input, so greeting-actions is cut',()=>{
  assert.deepEqual(out.missing,[{phrase:'first-turn-cost',part:'tool-schemas',need:'harness-limit',case:'greeting-actions'}])
  assert.equal(measured('greeting-actions').desktopActions,false)
  assert.equal(measured('greeting-actions').actions,measured('greeting-native').actions)
  assert.ok(!out.findings[0].cases.includes('greeting-actions'))
})

test('native.run is among the tools offered on greeting-worker',()=>{
  assert.ok(measured('greeting-worker').offered.includes('native.run'))
})

test('what Luma cannot see is marked unknown, never zero',()=>{
  for(const part of ['provider-context','unsplit']){
    const row=one('greeting-native','assembled-bytes',{part})
    assert.deepEqual([row.unknown,row.attempts,row.samples.length,row.discarded],[true,0,0,0])
  }
  assert.equal(one('recording-refused','meter-fallback-input').unknown,true)
  assert.ok(value('machine-task','assembled-bytes',{part:'unsplit'})>0)
})

test('a cold sample is a new process with one argument, and it finishes',()=>{
  assert.deepEqual(evidence.get('greeting-native').coldArgs,[1])
  assert.equal(value('greeting-native','calls',{state:'cold'}),1)
  assert.equal(value('greeting-in-text','calls',{state:'cold'}),1)
})

test('the picker case fails before any model call and is recorded as failed',()=>{
  const row=one('diagram-picker','calls')
  assert.deepEqual([row.outcome,row.samples[0]],['failed',0])
  assert.equal(measured('diagram-picker').observedCalls,0)
})

test('a refused recording holds one sample for each attempt, with outcome refused',()=>{
  const row=one('recording-refused','calls')
  assert.deepEqual([row.outcome,row.attempts,row.samples.length,row.refused],['refused',1,1,0])
  assert.equal(one('recording-accepted','calls').outcome,'complete')
})

test('the other cases are what their names say',()=>{
  assert.equal(value('greeting-desktop','state-writes'),7)
  assert.ok(value('greeting-long-history','assembled-bytes',{part:'history'})>
    value('greeting-native','assembled-bytes',{part:'history'}))
  assert.deepEqual([...measured('greeting-few-tools').offered].sort(),[...measured('greeting-native').offered].sort())
  assert.deepEqual([...measured('greeting-all-tools').offered].sort(),[...measured('greeting-native').offered].sort())
  assert.equal(measured('greeting-connector-tools').offered.length,measured('greeting-native').offered.length+24)
  assert.ok(value('greeting-universe-guided','assembled-bytes',{part:'knowledge'})>0)
  assert.ok(value('greeting-universe-always','assembled-bytes',{part:'knowledge'})+
    value('greeting-universe-always','assembled-bytes',{part:'owner-instructions'})>=40000)
  assert.ok(value('greeting-busy-slot','queue-ms')>500)
  assert.ok(value('greeting-rate-limited','retry-wait-ms',{attempt:'retry'})>=900)
  assert.equal(value('machine-task','calls'),2)
  assert.ok(value('machine-task','provider-tool-events')>0)
  assert.equal(value('machine-task','provider-processes'),2)
  assert.equal(value('notes-writing','calls'),1)
  assert.equal(value('scheduled-greeting','calls'),1)
  assert.ok(value('recording-accepted','assembled-bytes',{part:'media'})>0)
})

test('turn-ms ends at the save that finishes the turn',()=>{
  for(const [name,attempt] of [['greeting-busy-slot','first'],['greeting-rate-limited','retry'],['greeting-tool-rounds','first']]){
    const time=measureName=>value(name,measureName,{attempt})
    assert.ok(time('turn-ms')>=time('queue-ms')+time('model-ms')+time('retry-wait-ms'),name)
  }
})

test('the two diagram notes lie on either side of 10,000 characters, and the long one is read by revision',()=>{
  assert.ok(diagramNotes.short.length<10000)
  assert.ok(diagramNotes.long.length>10000)
  assert.equal(value('diagram-reference-short','optional-reads'),0)
  assert.equal(value('diagram-reference-long','optional-reads'),1)
})

test('a planner that ran as a program has a model time',()=>{
  for(const name of ['greeting-worker','greeting-agent-report','machine-task']) assert.ok(value(name,'model-ms')>0,name)
  for(const name of ['diagram-picker','recording-refused']) assert.equal(value(name,'model-ms'),0,name)
})

test('a failed or over-limit attempt is counted, and a series takes its outcome from all its attempts',()=>{
  const made=(state,calls,observedCalls=calls)=>({figures:{calls},measured:{state,observedCalls,row:{input:calls*100}}})
  const series=(name,...results)=>seriesFor(name,'warm',{results,state:{},sizes:{stateBytesStart:1,stateBytesEnd:2}})
  const calls=(name,...results)=>{
    const row=series(name,...results).find(row=>row.measure==='calls')
    assert.equal(row.attempts,row.samples.length+row.overLimit+row.harnessDrops+row.refused)
    return [row.outcome,row.samples,row.overLimit,row.attempts]
  }
  const done=made('complete',1),failed=made('failed',3),over={over:true}
  assert.deepEqual(calls('greeting-native',done,failed,done),['complete',[1,1],1,3])
  assert.deepEqual(calls('greeting-native',failed,done),['complete',[1],1,2])
  assert.deepEqual(calls('greeting-native',done,over),['complete',[1],1,2])
  assert.deepEqual(calls('greeting-native',failed,failed),['failed',[3,3],0,2])
  assert.deepEqual(calls('greeting-native',over,over),['failed',[],2,2])
  assert.deepEqual(series('greeting-native',done,failed).find(row=>row.measure==='meter-fallback-input').samples,[100])
  assert.deepEqual(calls('recording-refused',made('failed',0)),['refused',[0],0,1])
  assert.deepEqual(calls('recording-refused',made('complete',1)),['complete',[1],0,1])
})

test('a turn past the limit is counted as over it and the measure goes on',async()=>{
  const limit=limits.turnMs
  limits.turnMs=300
  try{
    const run=await measure({attempts:{turns:1,cold:0,few:1},only:['greeting-rate-limited','greeting-native']})
    const calls=name=>run.series.find(row=>row.case===name && row.measure==='calls')
    assert.deepEqual([calls('greeting-rate-limited').samples,calls('greeting-rate-limited').overLimit],[[],1])
    assert.deepEqual(calls('greeting-native').samples,[1])
  }finally{limits.turnMs=limit}
},{timeout:60000})

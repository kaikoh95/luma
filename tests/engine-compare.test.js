// The comparison of tests/simulator/compare.js, tried on one synthetic case with made-up outcomes.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {compare,maintenance,writeRecord} from './simulator/compare.js'
import {FAULTS,MEASURES,problems} from './simulator/outcome.js'
import {limits} from '../hub/engine-contract.js'

const root=fileURLToPath(new URL('..',import.meta.url))
const sha=letter=>'sha256:'+letter.repeat(64)
const synthetic=(name='greeting')=>({name,fixtureSha:sha('f'),steps:()=>[],expect:{},
  today:{possible:['answer'],notPossible:[]}})

const receipt={v:1,id:'rcpt_1',operation:'op_1',action:'luma.ask',version:1,target:{kind:'chat',id:'c1',revision:null},
  digest:sha('d'),run:'run_1',step:0,epoch:7,executor:{kind:'coordinator',machine:'m1'},attempt:1,outcome:'done',
  proof:null,revision:null,evidence:null,approver:null,requester:{kind:'web',id:'w1',account:'a1',machine:'m1',grant:'none',origin:'none'},at:1}

const outcome=(side,name,{requester,route},change={})=>({side,case:name,requester,route,fixtureSha:sha('f'),
  scriptSha:sha('s'),executorSha:sha('e'),completed:true,endedBy:'itself',limitMs:null,states:['running','done'],
  receipts:side==='engine'?[structuredClone(receipt)]:[],effects:0,wrongTargets:0,duplicates:0,
  modelCalls:{luma:1,provider:0,retry:0,background:0},reads:0,probes:0,launches:0,cards:0,
  input:{parts:side==='engine'?Object.fromEntries(['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media','wrapper','other'].map(k=>[k,100])):'unknown',assembledBytes:1000,transportBytes:1200,estimatedInput:250},
  writes:{appends:2,flushes:2,bytes:600},runBytes:900,ms:'not-timed',evidence:null,not:[],...change})

// change: (side, options) -> fields laid over the made-up outcome
const sidesOf=(change=()=>({}))=>{
  const asked=[]
  const side=which=>async(made,options)=>{
    asked.push({side:which,case:made.name,...options})
    return outcome(which,made.name,options,change(which,options,made.name))
  }
  return {asked,sides:{engine:side('engine'),today:side('today')}}
}

const series=(measure,side,samples,name='none')=>({measure,unit:measure.endsWith('-ms')?'ms':'bytes',side,case:name,
  clock:'real',attempts:samples.length,discarded:0,samples,conditions:{store:'small',stateBytes:0,flush:'none'}})
const values=(n,value)=>Array.from({length:n},()=>value)
const timed=(names=['greeting'])=>['engine','today'].flatMap(side=>[
  series('cold-start-ms',side,values(10,100)),series('resume-ms',side,values(40,20)),
  ...names.map(name=>series('luma-added-ms',side,values(40,5),name))])

const faultRows=()=>FAULTS.map(fault=>({fault,
  engine:outcome('engine','greeting',{requester:'app',route:'engine'}),today:{notPossible:'made up'}}))
const facts=(more={})=>({build:{commit:'abc1234',clean:true},machine:{chip:'Apple M3 Max',memoryGB:64,os:'macOS 26.0',power:'mains',lowPower:false},runtime:{node:'26.13.0'},
  run:{date:'2026-12-23T00:00:00.000Z',passes:1,loadBefore:[1,1,1],loadAfter:[1,1,1]},faults:faultRows(),...more})

const counted={engine:{'product-lines':10,'product-files':1,'tool-places':1,packages:0,'unpacked-bytes':0},
  today:{'product-lines':20,'product-files':2,'tool-places':8,packages:0,'unpacked-bytes':0}}

const run=({cases=[synthetic()],change,series:given=timed(),...rest}={})=>{
  const {sides,asked}=sidesOf(change)
  return compare({cases,sides,series:given,counted,print:()=>{},...facts(),...rest}).then(result=>({...result,asked}))
}
const failed=(result,check)=>result.gate.failures.filter(failure=>failure.check===check)

test('both sides carry the same hashes or the record is refused',async()=>{
  const good=await run()
  assert.equal(good.record.fixtureSha,sha('f'))
  assert.deepEqual(problems(good.record,'RECORD'),[])
  assert.deepEqual(good.asked.map(a=>[a.side,a.requester,a.route,a.clock].join(' ')),[
    'engine app engine scripted','engine portal engine scripted','engine agent engine scripted',
    'today app direct-chat scripted','today app agent-route scripted',
    'today portal direct-chat scripted','today portal agent-route scripted'])
  for(const field of ['fixtureSha','scriptSha','executorSha'])
    await assert.rejects(run({change:side=>side==='today'?{[field]:sha('0')}:{}}),new RegExp(field))
  const faults=faultRows()
  faults[0].today={outcome:outcome('today','greeting',{requester:'app',route:'agent-route'},{scriptSha:sha('0')})}
  await assert.rejects(run({faults}),/scriptSha/)
})

test('every measure of the proof is present or listed as missing',async()=>{
  const full=await run()
  assert.deepEqual(failed(full,'absent'),[])
  const have=new Set(full.record.figures.map(figure=>figure.measure))
  for(const measure of MEASURES)
    assert.ok(have.has(measure) || ['assembled-bytes','estimated-input','run-bytes','write-bytes'].includes(measure),measure)
  assert.deepEqual(full.record.missing.map(row=>row.what+' '+row.need),
    ['agent no-path-today','answer-quality paid-call','provider-tokens paid-call','windows-flush windows-machine',
      'the cost of opening a saved key real-provider'])
  const short=await run({series:timed().filter(s=>!(s.measure==='resume-ms' && s.side==='engine')),
    change:side=>side==='engine'?{runBytes:'unknown'}:{}})
  assert.deepEqual(failed(short,'absent').map(f=>f.measure+' '+f.side).sort(),['resume-ms engine','run-bytes engine'])
  const blind=await run({change:side=>side==='today'?{runBytes:'unknown'}:{}})
  assert.deepEqual(failed(blind,'absent'),[])
  assert.ok(blind.record.missing.some(row=>row.what==='today:run-bytes' && row.need==='no-path-today'))
})

test('p95 is refused below 40 values',async()=>{
  const few=timed().map(s=>s.measure==='resume-ms'?series('resume-ms',s.side,values(39,s.side==='engine'?30:20)):s)
  const result=await run({series:few})
  assert.deepEqual(failed(result,'p95-refused').map(f=>f.side).sort(),['engine','today'])
  assert.equal(result.summaries.find(s=>s.measure==='resume-ms').p95,null)
  assert.ok(!result.record.worse.some(row=>row.figure.startsWith('resume-ms')))
  assert.equal((await run()).summaries.find(s=>s.measure==='resume-ms').p95,20)
})

test('a worse measure needs a size and a cause',async()=>{
  const change=side=>side==='engine'?{runBytes:1500,reads:0}:{}
  const slow=timed().map(s=>s.measure==='cold-start-ms' && s.side==='engine'?series('cold-start-ms','engine',values(10,130)):s)
  const bare=await run({change,series:slow})
  const row=bare.record.worse.find(r=>r.figure==='greeting:app:agent-route:run-bytes')
  assert.deepEqual([row.today,row.engine,row.cause],[900,1500,''])
  assert.deepEqual(bare.record.worse.find(r=>r.figure==='cold-start-ms:none:small:p50').engine,[130])
  assert.ok(failed(bare,'no-cause').some(f=>f.figure===row.figure))
  const folder=await mkdtemp(join(tmpdir(),'compare-'))
  try{
    const file=join(folder,'record.json')
    await assert.rejects(writeRecord(file,bare.record),/cause/)
    const causes=Object.fromEntries(bare.record.worse.map(r=>[r.figure,'the journal keeps the run']))
    const explained=await run({change,series:slow,causes})
    assert.deepEqual(failed(explained,'no-cause'),[])
    await writeRecord(file,explained.record)
    assert.deepEqual(JSON.parse(await readFile(file,'utf8')),explained.record)
    // one better, one worse and one missing figure stand in the one record
    assert.ok(explained.record.figures.some(f=>f.measure==='product-lines' && f.side==='engine' && f.samples[0]===10))
    assert.ok(!explained.record.worse.some(r=>r.figure.startsWith('product-lines')))
    assert.ok(explained.record.missing.some(r=>r.what==='provider-tokens'))
  } finally { await rm(folder,{recursive:true,force:true}) }
})

test('expected differences are named: planner calls, repeated answers, diagram text, the agent\'s card and the writes of its press',async()=>{
  const names=['machine-run','lost-turn-reply','diagram-read']
  const result=await run({cases:names.map(synthetic),series:timed(names),change:(side,{requester},name)=>{
    if(side==='today') return name==='machine-run'?{modelCalls:{luma:3,provider:0,retry:0,background:0}}
      :name==='diagram-read'?{evidence:{revision:1,sha:sha('1')}}:{}
    if(name==='diagram-read') return {evidence:{revision:1,sha:sha('2')}}
    return requester==='agent' && name==='machine-run'
      ?{cards:1,writes:{appends:4,flushes:4,bytes:900}}:{}
  }})
  const named=new Set(result.expected.map(row=>row.name))
  assert.deepEqual([...named].sort(),['agent-card','agent-press-writes','diagram-text','planner-calls','repeated-answers'])
  assert.ok(!result.record.worse.some(row=>/:agent:.*(cards|writes|write-bytes)/.test(row.figure)))
  // more model calls than today are no planner calls, and the owner's extra writes are no press
  const worse=await run({change:(side,{requester})=>side==='engine' && requester==='app'
    ?{modelCalls:{luma:2,provider:0,retry:0,background:0},writes:{appends:3,flushes:2,bytes:600}}:{}})
  const figures=worse.record.worse.map(row=>row.figure)
  assert.ok(figures.includes('greeting:app:agent-route:modelCalls.luma'))
  assert.ok(figures.includes('greeting:app:agent-route:writes.appends'))
})

test('duplicates and wrong targets fail the gate',async()=>{
  assert.equal((await run()).gate.passed,true)
  for(const field of ['duplicates','wrongTargets']){
    for(const value of [1,'unknown']){
      const result=await run({change:(side,{requester})=>side==='engine' && requester==='agent'?{[field]:value}:{}})
      assert.equal(result.gate.passed,false)
      assert.equal(failed(result,field).length,1)
    }
    assert.equal((await run({change:side=>side==='today'?{[field]:1}:{}})).gate.passed,true)
    const faults=faultRows()
    faults[0].engine[field]=1
    assert.equal(failed(await run({faults}),field).length,1)
  }
  const other=await run({change:(side,{requester})=>side==='engine' && requester==='agent'
    ?{receipts:[{...receipt,digest:sha('9')}]}:{}})
  assert.deepEqual(failed(other,'receipts-differ').map(f=>f.differs),[['digest']])
})

test('the three maintenance counts repeat',async()=>{
  const first=await maintenance(root),second=await maintenance(root)
  assert.deepEqual(first,second)
  for(const side of ['engine','today'])
    for(const key of ['product-lines','product-files','tool-places']) assert.ok(first[side][key]>0,side+' '+key)
  assert.equal(first.today['tool-places'],8)
  assert.equal(first.engine['tool-places'],1)
  assert.ok(first.today.packages>=0 && first.engine.packages>=0)
})

test('an incomplete case of the engine fails the gate, and one of today is a result with the limit that ended it',async()=>{
  const stopped={completed:false,endedBy:'simulator',limitMs:limits.dispatch.wallMs}
  const engine=await run({change:(side,{requester})=>side==='engine' && requester==='app'?stopped:{}})
  assert.equal(engine.gate.passed,false)
  assert.equal(failed(engine,'incomplete').length,1)
  const today=await run({change:side=>side==='today'?{...stopped,runBytes:1}:{}})
  assert.equal(today.gate.passed,true)
  assert.equal(today.record.outcomes.find(o=>o.side==='today').limitMs,limits.dispatch.wallMs)
  assert.deepEqual(today.record.worse,[])
  await assert.rejects(run({change:side=>side==='today'?{completed:false}:{}}),/limit/)
})

test('a measure that this Mac can take is refused as missing',async()=>{
  for(const what of ['resume-ms','tool-places','duplicates'])
    await assert.rejects(run({missing:[{what,need:'no-path-today'}]}),new RegExp(what))
  const result=await run({missing:[{what:'container-run',need:'real-container'}]})
  assert.ok(result.record.missing.some(row=>row.what==='container-run'))
})

test('the seven faults each have a row for both sides or a reason',async()=>{
  assert.deepEqual(failed(await run(),'fault-row'),[])
  const short=await run({faults:faultRows().slice(1)})
  assert.deepEqual(failed(short,'fault-row').map(f=>f.fault),[FAULTS[0]])
  const twice=await run({faults:[...faultRows(),faultRows()[0]]})
  assert.equal(failed(twice,'fault-row').length,1)
  const bare=faultRows()
  bare[0].today={}
  await assert.rejects(run({faults:bare}),/faults/)
})

test('a draft edit is asked of today on the portal alone, and a connection has no unreviewed edit',async()=>{
  const names=['draft-edit','draft-edit-no-review']
  const result=await run({cases:names.map(synthetic),series:timed(names)})
  const asked=(name,side)=>result.asked.filter(a=>a.case===name && a.side===side).map(a=>a.requester)
  assert.deepEqual(asked('draft-edit','today'),['portal'])
  assert.deepEqual(asked('draft-edit-no-review','engine'),['app','portal'])
})

test('a fault run of the engine that does not complete fails the gate',async()=>{
  const stopped={completed:false,endedBy:'simulator',limitMs:limits.dispatch.wallMs}
  const faults=faultRows()
  Object.assign(faults[0].engine,stopped)
  const result=await run({faults})
  assert.equal(result.gate.passed,false)
  assert.deepEqual(failed(result,'incomplete').map(f=>f.fault),[FAULTS[0]])
  const swapped=faultRows()
  swapped[0].engine=outcome('today','greeting',{requester:'app',route:'agent-route'})
  await assert.rejects(run({faults:swapped}),/side/)
  const unnamed=faultRows()
  unnamed[0].today={outcome:outcome('today','greeting',{requester:'app',route:'agent-route'},{completed:false})}
  await assert.rejects(run({faults:unnamed}),/limit/)
  unnamed[0].today={outcome:outcome('today','greeting',{requester:'app',route:'agent-route'},stopped)}
  assert.equal((await run({faults:unnamed})).gate.passed,true)
})

test('series of two stores are not set against each other',async()=>{
  const on=(store,side,value)=>({...series('resume-ms',side,values(40,value)),
    conditions:{store,stateBytes:0,flush:'none'}})
  const given=[...timed().filter(s=>s.measure!=='resume-ms'),
    on('small','engine',20),on('small','today',20),on('large','engine',80),on('large','today',100)]
  const result=await run({series:given})
  assert.deepEqual(result.record.worse,[])
  assert.equal(result.gate.passed,true)
  assert.deepEqual(result.summaries.filter(s=>s.measure==='resume-ms').map(s=>s.side+' '+s.store).sort(),
    ['engine large','engine small','today large','today small'])
  const slower=await run({series:given.map(s=>s.measure==='resume-ms' && s.side==='engine' && s.conditions.store==='large'
    ?on('large','engine',120):s)})
  assert.deepEqual(slower.record.worse.map(r=>r.figure),['resume-ms:none:large:p95'])
})

test('a case and side with fewer attempts than Contract Z asks fails the gate',async()=>{
  for(const [measure,least] of [['cold-start-ms',10],['resume-ms',40],['luma-added-ms',40]]){
    const name=measure==='luma-added-ms'?'greeting':'none'
    const short={...series(measure,'engine',values(least-1,1),name),discarded:5}
    const given=timed().map(s=>s.measure===measure && s.side==='engine'?short:s)
    const result=await run({series:given})
    assert.deepEqual(failed(result,'few-attempts').map(f=>[f.measure,f.side,f.case,f.attempts]),
      [[measure,'engine',name,least-1]])
  }
  assert.deepEqual(failed(await run(),'few-attempts'),[])
})

test('compare prints the maintenance rows with how their lists were made, and the derived key openings',async()=>{
  const printed=[]
  const result=await run({print:text=>printed.push(text),change:(side,{requester})=>side==='engine' && requester==='app'
    ?{modelCalls:{luma:2,provider:9,retry:1,background:3}}:requester==='portal'
    ?{modelCalls:{luma:1,provider:0,retry:'unknown',background:0}}:{}})
  assert.equal(printed.length,1)
  const lines=printed[0].split('\n')
  assert.deepEqual(lines.slice(0,3),['maintenance | today | engine','product-lines | 20 | 10','product-files | 2 | 1'])
  assert.match(lines[6],/modules that the five cases load, named by hand/)
  assert.equal(lines[7],'openings of a saved key, derived: one for each call of luma, retry and background')
  assert.equal(lines.length,8+result.record.outcomes.length)
  assert.ok(lines.includes('greeting | engine | app | engine | 6'))
  assert.ok(lines.includes('greeting | engine | portal | engine | unknown'))
  assert.ok(lines.includes('greeting | today | app | direct-chat | 1'))
  assert.ok(!result.record.worse.some(row=>/opening/.test(row.figure)))
})

test('luma-added-ms is judged only where both sides give a number, and every other case is named',async()=>{
  const restarted='A case that restarts is timed by resume-ms.'
  const names=['greeting','lost-save-reply','machine-run-lost-claim','diagram-read']
  const one=(side,name,value)=>series('luma-added-ms',side,values(40,value),name)
  const given=[...timed([]),one('engine','greeting',5),one('today','greeting',5),
    series('luma-added-ms','engine',[],'lost-save-reply'),one('engine','machine-run-lost-claim',500),
    one('engine','diagram-read',500)]
  const change=(side,options,name)=>name==='lost-save-reply'?{not:[{what:'ms',why:restarted}]}
    :name==='machine-run-lost-claim' && side==='today'
      ?{completed:false,endedBy:'simulator',limitMs:limits.dispatch.wallMs}:{}
  const printed=[]
  const result=await run({cases:names.map(synthetic),series:given,change,print:text=>printed.push(text)})
  assert.deepEqual(result.untimed,[
    {case:'lost-save-reply',without:['engine','today'],why:{engine:restarted,today:restarted}},
    {case:'machine-run-lost-claim',without:['today'],why:{today:'The run did not complete.'}},
    {case:'diagram-read',without:['today'],why:{today:'No time was given.'}}])
  assert.deepEqual(result.record.worse,[])
  // only the completed case that says nothing about its time fails
  assert.deepEqual(result.gate.failures.map(f=>[f.check,f.case,f.side].join(' ')),['absent diagram-read today'])
  assert.ok(printed[0].includes('luma-added-ms not judged | machine-run-lost-claim | today: The run did not complete.'))
  assert.deepEqual((await run()).untimed,[])
})

test('the ending of a case name says nothing about its time',async()=>{
  const result=await run({cases:[synthetic('machine-run-restart')],series:timed([])})
  assert.deepEqual(failed(result,'absent').map(f=>f.side),['engine','today'])
})

// Every real case of both sides, asked once as compare asks them. The series are made up: one for each case and side,
// but for those that have no time by nature.
const RESTARTS={engine:['lost-turn-reply','lost-turn-restart','lost-save-reply','lost-commit-reply','machine-run-restart'],
  today:['lost-turn-restart','machine-run-restart']}
const NO_TIME={
  engine:[...RESTARTS.engine,'machine-run-card-expired'],
  today:[...RESTARTS.today,'machine-run-prompt-expired','machine-run-lost-claim','machine-run-lost-packet']}
let walked
const walk=()=>walked??=(async()=>{
  const [reading,change,machine,chat,todayMachine]=await Promise.all(['cases/read','cases/change','cases/machine',
    'today-chat','today-machine'].map(name=>import(`./simulator/${name}.js`)))
  const cases=[],engine=new Map(),today=new Map()
  for(const [module,other] of [[reading,chat],[change,chat],[machine,todayMachine]]) for(const made of module.cases){
    cases.push(made)
    engine.set(made.name,module.side)
    today.set(made.name,other.side)
  }
  const series_=['engine','today'].flatMap(side=>cases.filter(c=>!NO_TIME[side].includes(c.name)
    && (side==='engine' || c.today.possible.length))
    .map(c=>series('luma-added-ms',side,values(40,5),c.name)))
  return compare({cases,series:[...timed([]),...series_],counted,print:()=>{},...facts({faults:[]}),
    sides:{engine:(made,options)=>engine.get(made.name)(made,options),
      today:(made,options)=>today.get(made.name)(made,options)}})
})()

test('a restarting case of today\'s real sides is not absent and is named with its reason',{timeout:600000},async()=>{
  const result=await walk()
  for(const name of RESTARTS.today){
    assert.deepEqual(failed(result,'absent').filter(f=>f.case===name && f.side==='today'),[],name)
    assert.match(result.untimed.find(row=>row.case===name).why.today,/restart/i,name)
  }
})

test('no case of either side is absent when each is asked once as compare asks',{timeout:600000},async()=>{
  assert.deepEqual(failed(await walk(),'absent'),[])
})

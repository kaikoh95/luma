import assert from 'node:assert/strict'
import test from 'node:test'
import {createExecutor} from '../hub/engine-executor.js'
import {createPrograms} from '../hub/program-run.js'
import {createStore} from './simulator/store.js'
import {help,madeAdapter,madeWorld,quickClock} from './simulator/run-program.js'

// Plain data, copied from the contract.
const limits={clockSkewMs:60000,lostContactMs:35000,pollMs:1000}
const MACHINE='machine-1'
const route=(model,revision,permissions=['default','ask-first'])=>(
  {id:'route-'+model,provider:'codex',host:MACHINE,model,revision,permissions,holds:['machine-run']})

const launchOf=(fields={})=>({
  v:1, operation:'op-1', run:'run-1', step:'step-1', machine:MACHINE, provider:'codex', connection:'conn-1',
  action:'agents.run', version:1, target:{kind:'machine',id:MACHINE,revision:null}, digest:'digest-1',
  requester:{kind:'device',id:'d',account:'account-1',machine:MACHINE,grant:1,origin:'none'},
  actor:{kind:'device',id:'d',account:'account-1',machine:MACHINE,grant:1,origin:'none'},
  workspace:'workspace-1', goal:'canary-goal tidy the notes', continuity:null,
  inputs:[{id:'i1',revision:1,sha:'s',name:'one.txt',text:'canary-input-one'},{id:'i2',revision:1,sha:'s',name:'two.txt',text:'canary-input-two'}],
  model:'undisclosed', effort:null, mode:'default', permission:'default', routeRevision:'r1',
  budget:{calls:1,wallMs:1000,outputBytes:1000,hold:'none'}, epoch:4, deadline:Date.now()+3_600_000,
  lostContactMs:35000, needsApprover:false, approver:null, bridge:'none', resultTo:{chat:'c',turn:null}, ...fields
})

async function setup(t,scene,{routes=[route('undisclosed','r1')],sessions=null}={}){
  const world=await madeWorld()
  const clock=quickClock()
  const catalogue={routes:()=>routes,consented:()=>true,installed:()=>({ok:true,reason:null})}
  const programs=createPrograms({machine:MACHINE,catalogue,find:world.find,adapters:{codex:madeAdapter(scene,world.marker)},
    clock,home:world.home,spawn:world.spawn,sessions})
  t.after(async()=>{ await programs.close(); await world.remove() })
  return {world,clock,programs}
}

async function until(holds,what='it'){
  for(let n=0;n<1000;n++){
    if(await holds()) return
    await new Promise(done=>setTimeout(done,10))
  }
  assert.fail('Never came: '+what)
}
const pause=ms=>new Promise(done=>setTimeout(done,ms))

function begin(programs,fields,extra={}){
  const events=[], controller=new AbortController()
  const handle=programs.start(launchOf(fields),{emit:event=>events.push(event),signal:controller.signal,capability:null,...extra})
  return {events,handle,controller,
    has:type=>until(()=>events.some(one=>one.type===type),type),
    of:type=>events.filter(one=>one.type===type)}
}

const alive=pid=>{ try{ process.kill(pid,0); return true }catch(error){ return error.code!=='ESRCH' } }

function executorOver(programs,clock){
  return createExecutor({machine:MACHINE,store:createStore({clock}),clock,limits,perform:async()=>{},provider:programs,
    authority:{epoch:()=>4,may:()=>({ok:true})}})
}

test('one start for one launch. The goal and each input arrive once on the input and never among the arguments',async t=>{
  const {world,clock,programs}=await setup(t,'tell')
  const executor=executorOver(programs,clock)
  const launch=launchOf()
  assert.deepEqual(await executor.launch({launch}),{ok:true,state:'started'})
  assert.deepEqual(await executor.launch({launch}),{ok:true,state:'known'})
  let report
  await until(async()=>(report=(await executor.poll({operation:'op-1',after:0})).events.find(one=>one.type==='report')),'report')
  assert.equal(world.pids.length,1)
  const told=JSON.parse(report.text)
  const lines=told.lines.join('\n')
  for(const canary of ['canary-goal','canary-input-one','canary-input-two']){
    assert.equal(lines.split(canary).length-1,1,canary)
    assert.equal(told.argv.join(' ').includes(canary),false,canary)
  }
})

test('the environment holds no name that begins with LUMA_ and no canary of the parent. The folder is the home that was handed in',async t=>{
  const {world,programs}=await setup(t,'tell')
  // The closed list: what is made, and what is copied from the parent where the parent has it.
  const copied={USER:'made-user',LOGNAME:'made-logname',TMPDIR:'/made/tmp',SHELL:'/made/shell',LANG:'made_LANG',LC_ALL:'C',TZ:'Etc/GMT-3'}
  const parent={...copied,LUMA_RUN_CANARY:'luma-canary',PARENT_RUN_CANARY:'parent-canary'}
  const held=Object.fromEntries(Object.keys(parent).map(name=>[name,process.env[name]]))
  t.after(()=>{
    for(const [name,value] of Object.entries(held))
      if(value===undefined) delete process.env[name]
      else process.env[name]=value
  })
  Object.assign(process.env,parent)
  const before=await world.homeFiles()
  const run=begin(programs)
  await run.has('report')
  const told=JSON.parse(run.of('report')[0].text)
  // macOS adds this one inside the program itself.
  delete told.env.__CF_USER_TEXT_ENCODING
  const {PATH,...env}=told.env
  assert.deepEqual(env,{HOME:world.home,NO_COLOR:'1',...copied})
  assert.equal(PATH.split(':')[1],world.home+'/.local/bin')
  assert.equal(told.cwd,world.home)
  assert.deepEqual(told.argv,['tell',world.marker])
  assert.deepEqual(await world.homeFiles(),before)
})

test('a prompt reaches emit whole with an expiry no later than the deadline. A decline reaches the program, and the marker file of the refused act is not there',async t=>{
  const {world,programs}=await setup(t,'ask')
  const deadline=Date.now()+60_000
  const run=begin(programs,{deadline})
  await run.has('prompt')
  assert.deepEqual(run.of('prompt')[0],{type:'prompt',prompt:'prompt_1',text:'Run a command\n/tmp: touch marker',choices:[],expires:deadline})
  run.handle.answer({operation:'op-1',prompt:'prompt_1',decision:'decline',choice:null,expired:false})
  await run.has('report')
  assert.equal(run.of('report')[0].text,'decline')
  assert.equal(world.marked(),false)

  const before=Date.now()
  const far=begin(programs)
  await far.has('prompt')
  const {expires}=far.of('prompt')[0]
  assert.ok(expires>=before+600_000 && expires<=Date.now()+600_000)
  // An approval does make the marker, so its absence above means something.
  far.handle.answer({operation:'op-1',prompt:'prompt_1',decision:'approve',choice:null,expired:false})
  await far.has('report')
  assert.equal(world.marked(),true)
})

test('stop: a program that obeys, one that ignores the request and one that leaves a child behind each end with an empty group, and stopped comes only after that. A second stop does nothing',async t=>{
  for(const scene of ['obey','deaf','child']){
    const {world,clock,programs}=await setup(t,scene)
    const atStop=[]
    const events=[]
    const handle=programs.start(launchOf(),{signal:new AbortController().signal,capability:null,emit:event=>{
      events.push(event)
      if(event.type==='stopped') atStop.push(alive(-world.pids[0]))
    }})
    await until(()=>events.some(one=>one.type==='progress'),'progress')
    const child=scene==='child'?Number(events[0].text.split(' ')[1]):null
    if(child) assert.equal(alive(child),true)
    clock.asked.length=0
    handle.stop()
    handle.stop()
    await until(()=>events.some(one=>one.type==='stopped'),scene+' stopped')
    await pause(50)
    assert.deepEqual(events.map(one=>one.type),['progress','stopped'],scene)
    assert.deepEqual(atStop,[false],scene)
    assert.equal(clock.asked.filter(ms=>ms===2000).length,1,scene)
    if(scene!=='obey') assert.equal(clock.asked.filter(ms=>ms===5000).length,1,scene)
    if(child) assert.equal(alive(child),false)
  }
})

test('an end with no report, a line over the limit, three lines that are no JSON: one failed report each, and nothing of the error output in an event',async t=>{
  for(const scene of ['end','long','garbage']){
    const {world,programs}=await setup(t,scene)
    const run=begin(programs)
    await run.has('report')
    await until(()=>!alive(-world.pids[0]),scene+' gone')
    await pause(50)
    assert.equal(run.events.length,1,scene)
    assert.equal(run.events[0].outcome,'failed',scene)
    assert.ok(run.events[0].text.length<100,scene)
    assert.equal(JSON.stringify(run.events).includes('canary-error-output'),false,scene)
  }
})

test('Default gives no mode. A mode that modes does not list never reaches start (the executor refuses it, with the real createExecutor)',async t=>{
  const {world,clock,programs}=await setup(t,'tell',{routes:[route('undisclosed','r1',['default'])]})
  const executor=executorOver(programs,clock)
  assert.deepEqual(programs.modes('codex',null),['default'])
  assert.deepEqual(await executor.launch({launch:launchOf({mode:'full-auto',permission:'full-auto'})}),{ok:false,code:'unsupported'})
  assert.equal(world.finds(),0)
  assert.equal(world.pids.length,0)
  assert.deepEqual(await executor.launch({launch:launchOf({operation:'op-2'})}),{ok:true,state:'started'})
  let report
  await until(async()=>(report=(await executor.poll({operation:'op-2',after:0})).events.find(one=>one.type==='report')),'report')
  assert.equal(JSON.parse(report.text).argv.join(' ').includes('default'),false)
})

test('close leaves no process, by ID, and no timer',async t=>{
  const {world,clock,programs}=await setup(t,'child')
  const first=begin(programs), second=begin(programs,{operation:'op-2'})
  await first.has('progress')
  await second.has('progress')
  const ids=[...world.pids,...[first,second].map(run=>Number(run.events[0].text.split(' ')[1]))]
  assert.equal(ids.every(alive),true)
  world.answer=()=>new Promise(()=>{})
  const third=begin(programs,{operation:'op-3'})
  await programs.close()
  assert.deepEqual(ids.filter(alive),[])
  assert.equal(clock.live(),0)
  for(const run of [first,second,third]) assert.equal(run.events.at(-1).type,'stopped')
})

test('revision and modes by provider and model over three routes with three revisions: each model gets its own, null gets undisclosed, one that is not listed gets null and []',async t=>{
  const {programs}=await setup(t,'tell',{routes:[
    route('made-1','r-one',['default','plan']), route('made-2','r-two',['default']), route('undisclosed','r-none',['default','auto']),
    {...route('made-3','r-reasoning'),holds:['reasoning-only']}
  ]})
  assert.deepEqual([programs.revision('codex','made-1'),programs.modes('codex','made-1')],['r-one',['default','plan']])
  assert.deepEqual([programs.revision('codex','made-2'),programs.modes('codex','made-2')],['r-two',['default']])
  assert.deepEqual([programs.revision('codex',null),programs.modes('codex',null)],['r-none',['default','auto']])
  assert.deepEqual([programs.revision('codex','made-3'),programs.modes('codex','made-3')],[null,[]])
  assert.deepEqual([programs.revision('claude','made-1'),programs.modes('claude','made-1')],[null,[]])
  assert.equal(programs.installed('claude').ok,false)
  assert.equal(programs.installed('codex').ok,true)
  assert.equal(programs.consented('codex'),true)
})

test('find: it is asked at each start. null, a rejection and signed false each give one failed report with no process. A stop while find is out gives stopped with no process',async t=>{
  const {world,programs}=await setup(t,'tell')
  const good=world.answer
  const answers=[async()=>null,async()=>{ throw new Error('canary-find') },async()=>({...await good(),signed:false})]
  let asked=0
  for(const answer of answers){
    world.answer=answer
    const run=begin(programs)
    await run.has('report')
    await pause(20)
    assert.equal(run.events.length,1)
    assert.equal(run.events[0].outcome,'failed')
    assert.equal(JSON.stringify(run.events).includes('canary-find'),false)
    assert.equal(world.finds(),++asked)
  }
  let release
  world.answer=()=>new Promise(done=>{ release=done })
  const run=begin(programs)
  await until(()=>release,'find')
  run.handle.answer({operation:'op-1',prompt:'prompt_1',decision:'approve',choice:null,expired:false})
  run.handle.stop()
  await run.has('stopped')
  release(await good())
  await pause(50)
  assert.deepEqual(run.events,[{type:'stopped'}])
  assert.equal(world.pids.length,0)

  world.answer=good
  const signalled=begin(programs)
  signalled.controller.abort()
  await signalled.has('stopped')
  assert.equal(world.pids.length,0)
})

test('asks is null, then what learn found. With a version that cannot ask, a mode of asking is not among modes',async t=>{
  const {world,programs}=await setup(t,'tell')
  assert.equal(programs.asks('codex'),null)
  assert.deepEqual(programs.modes('codex',null),['default','ask-first'])
  await programs.learn('codex')
  assert.equal(programs.asks('codex'),true)
  assert.deepEqual(programs.modes('codex',null),['default','ask-first'])
  const good=world.answer
  world.answer=async()=>({...await good(),help:help.replace('--ask','--other')})
  await programs.learn('codex')
  assert.equal(programs.asks('codex'),false)
  assert.deepEqual(programs.modes('codex',null),['default'])

  const refused=begin(programs,{mode:'ask-first',permission:'ask-first'})
  await refused.has('report')
  assert.equal(refused.events[0].outcome,'failed')
  assert.equal(world.pids.length,0)
  // In its Default mode the same version still runs.
  const run=begin(programs)
  await run.has('report')
  assert.equal(run.events[0].outcome,'reported')
})

test('a program that stays after its report is ended without a second event',async t=>{
  const {world,clock,programs}=await setup(t,'linger')
  const run=begin(programs)
  await run.has('report')
  await until(()=>!alive(-world.pids[0]),'gone')
  await pause(50)
  assert.equal(run.events.length,1)
  assert.equal(clock.asked.includes(5000),true)
})

test('a session of kind program follows the run and ends with the last event',async t=>{
  const told=[]
  const sessions={begin:what=>{
    told.push(['begin',what])
    return {say:text=>told.push(['say',text]),end:outcome=>told.push(['end',outcome])}
  }}
  const {programs}=await setup(t,'obey',{sessions})
  const run=begin(programs)
  await run.has('progress')
  run.handle.stop()
  await run.has('stopped')
  const [[,what],...rest]=told
  assert.deepEqual(what,{operation:'op-1',run:'run-1',step:'step-1',account:'account-1',workspace:'workspace-1',kind:'program',
    target:{machine:MACHINE,title:'Codex CLI',place:null,profile:null},count:1,asks:true,
    hooks:{takeover:null,handback:null,frame:null,input:null,private:null,allowed:null}})
  assert.deepEqual(rest,[['say','at work'],['end','stopped']])
})

test('a run whose adapter does not ask gets its input ended after first, and a run whose adapter asks keeps it open',async t=>{
  for(const [told,ended] of [['Usage: made [options]\n',true],[help,false]]){
    const world=await madeWorld()
    const found=await world.answer('codex')
    world.answer=async()=>({...found,help:told})
    const children=[]
    const programs=createPrograms({machine:MACHINE,clock:quickClock(),home:world.home,find:world.find,
      catalogue:{routes:()=>[route('undisclosed','r1')],consented:()=>true,installed:()=>({ok:true,reason:null})},
      adapters:{codex:madeAdapter('deaf',world.marker)},
      spawn:(...args)=>{ const child=world.spawn(...args); children.push(child); return child }})
    t.after(async()=>{ await programs.close(); await world.remove() })
    const run=begin(programs)
    await run.has('progress')
    assert.equal(children[0].stdin.writableEnded,ended,told)
  }
})

// A made adapter whose one line from the program gives several events at once.
const telling=(world,events,opened=[])=>{
  const made=madeAdapter('deaf',world.marker)
  return {...made,open(given){
    opened.push(given)
    return {...made.open(given),line:()=>({events,write:[],done:false})}
  }}
}
const step=text=>({type:'progress',text})

async function tellingPrograms(t,events){
  const world=await madeWorld()
  const clock=quickClock()
  const opened=[]
  const programs=createPrograms({machine:MACHINE,clock,home:world.home,find:world.find,spawn:world.spawn,
    catalogue:{routes:()=>[route('undisclosed','r1')],consented:()=>true,installed:()=>({ok:true,reason:null})},
    adapters:{codex:telling(world,events,opened)}})
  t.after(async()=>{ await programs.close(); await world.remove() })
  return {world,clock,programs,opened}
}

test('open gets the folder in which the program starts',async t=>{
  const {world,programs,opened}=await tellingPrograms(t,[step('one')])
  await begin(programs).has('progress')
  assert.equal(opened[0].home,world.home)
})

test('three progress within a second give two tellings, the first and the newest',async t=>{
  const {programs}=await tellingPrograms(t,[step('one'),step('two'),step('three')])
  const run=begin(programs)
  await run.has('progress')
  assert.deepEqual(run.of('progress').map(one=>one.text),['one'])
  await until(()=>run.of('progress').length===2,'the kept progress')
  await pause(250)
  assert.deepEqual(run.of('progress').map(one=>one.text),['one','three'])
})

test('a run that ends within the second tells one progress and leaves no timer',async t=>{
  const {clock,programs}=await tellingPrograms(t,[step('one'),step('two'),{type:'report',text:'done',outcome:'reported',files:[]}])
  const run=begin(programs)
  await run.has('report')
  await programs.close()
  await pause(250)
  assert.deepEqual(run.events.map(one=>one.type),['progress','report'])
  assert.equal(clock.live(),0)
})

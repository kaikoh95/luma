// The end of step 2: the exit list checked one by one, and the run that is recorded. Synthetic fixtures only.
//
//   node --test --test-timeout=120000 tests/engine-exit.test.js tests/connector.test.js
//
// The recorded run takes a quiet Mac on mains power. It writes proof.json and exit.json. timed.js runs first and
// alone, then the cases run in lanes, each a process of its own that runs this file with LUMA_EXIT_LANE. It also
// writes step.json, the list of what step 2 added, so that no title needs the history of the repository:
//
//   LUMA_EXIT=record node --test --test-force-exit tests/engine-exit.test.js
//
// (A replayed coordinator leaves handles open, so the runner is told to end.)
//
// LUMA_EXIT=smoke runs the same way, lanes included, with one attempt and writes only into LUMA_EXIT_OUT (a temporary folder).
// The measured series are kept there as raw.json, and LUMA_EXIT_RAW=<that file> composes again without measuring, at
// the commit that measured or at a later one that changed this file alone.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {builtinModules} from 'node:module'
import {loadavg,tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {compare,writeRecord} from './simulator/compare.js'
import {FAULTS,MEASURES,NAMES,problems} from './simulator/outcome.js'
import {paths} from './simulator/paths.js'
import {behaviours} from './simulator/behaviours.js'
import {fixture} from './simulator/fixture.js'
import {forEngine,fixtureSha} from './simulator/fixture-scripts.js'
import {createWorld} from './simulator/world.js'
import {createStore} from './simulator/store.js'
import {realClock} from './simulator/clock.js'

const ROOT=fileURLToPath(new URL('..',import.meta.url))
const RESULTS=join(ROOT,'tests/baseline/results/step-2')
const MODE=process.env.LUMA_EXIT
const PROOF=process.env.LUMA_EXIT_PROOF??join(RESULTS,'proof.json')
const STEP=process.env.LUMA_EXIT_STEP??join(RESULTS,'step.json')
const EXITED=process.env.LUMA_EXIT_EXITED??join(RESULTS,'exit.json')
// What the record run writes into the results folder. Nothing else there is left out of the clean tree.
const WRITTEN=['proof.json','exit.json','step.json'].map(name=>'tests/baseline/results/step-2/'+name)
const HOUR=3600000
const SELF=fileURLToPath(import.meta.url)
const LANES=6
// One pass of 40 ranked attempts for each case and side.
const ATTEMPTS=40
// What the record costs beside the lanes, in seconds: timed.js alone, then the comparison and the exit tests.
const BESIDE={timed:200,composing:250}

// The commit that the step was cut from. What is new since then is what the step added. Only the record run reads it.
const CUT='a0a9ac2783b08a5788f8a643af7d07da6c772463'

// Why a measure that is worse than today's is worse, under 'case:field' or 'measure:stat' (compare.js). A figure
// with no line here stops the record from being written, so that each new one is looked at.
const JOURNAL='The journal keeps every entry of a run: the intent, the reservation, the call, the receipt, each state '+
  'and the activity row. Today keeps a short turn or job record.'
const FIELDS={
  'writes.flushes':'The engine flushes its journal before it acts or answers. Today writes its files with no flush.',
  'writes.appends':'The engine appends each change of a run to its journal as it happens, and today writes less often.',
  'write-bytes':JOURNAL,
  'run-bytes':JOURNAL,
  cards:'The engine asks on a card before it saves or starts, and between two branches that fit. Today acts or asks '+
    'in words on the same path.'}
// The requests in words: the engine finds what it needs by tool, where today has the note in the prompt (Contract Y).
const IN_WORDS='The engine\'s script looks up the entry and the tool, reads and queries, and then answers, one call '+
  'each. Today answers in one call with the note in its prompt.'
const WORDS=Object.fromEntries(['diagram-read-in-words','diagram-read-two-fit-in-words'].flatMap(name=>
  ['modelCalls.luma','reads','input.transportBytes'].map(field=>[`${name}:${field}`,IN_WORDS])))
const TIMED='The engine waits for each flush of its journal, given the time of flush.json, and today writes with '+
  'none. Times end at the stored entry.'
const POLLED=TIMED+' A machine run also waits for the engine\'s poll, once a second, while today\'s scripted host '+
  'polls every 10 ms, which favours today.'
const CAUSES={
  ...Object.fromEntries(NAMES.flatMap(name=>Object.entries(FIELDS).map(([field,why])=>[`${name}:${field}`,why]))),
  ...WORDS,
  'product-files:p50':'The engine is one module for each part, so that each has one owner.',
  'product-lines:p50':'The engine brings its own journal, gate, cards, limits, connections and doors, which today\'s '+
    'paths do not have. Both lists of files are named by hand (compare.js).',
  // Split by a probe of 40 attempts on 24 December 2026: the time is not the reading of the journal.
  'resume-ms:none:small:p95':'Recovery makes one flushed write, the end of the run that was open: 5.0 of 6.7 ms at '+
    'p50, with the flush of flush.json. Opening the store takes 0.1 ms, building the view 0.1 ms and the rest 1.6 ms. '+
    'Today restarts in 2.1 ms and writes with no flush. On the large store the engine was the faster.'
}
// Where the step falls short and it is known. Each goes into exit.json.
const LIMITS=[{name:'composed-address',limit:'Once a turn of the owner holds text from outside, a web.read to an '+
  'address that the model composed itself should wait for a press, and in step 2 it does not; an address that stands '+
  'literally in the owner\'s words, in a page, in a search result or in a saved source goes on without one; it comes '+
  'with the real web reading in step 5.'},
  {name:'machine-poll',limit:'A machine run is noticed by the engine\'s poll, once a second, so a scripted machine run '+
    'ends later than on today\'s path, where the scripted host polls every 10 ms; the figures stand under luma-added-ms '+
    'for machine-run-workflow; step 5 makes the end of a machine run an event.'},
  {name:'calls-for-a-read',limit:'A question about a note or a diagram takes several scripted model calls on the engine '+
    '(look up, read, answer), where today answers in one call with the note in its prompt; what a real provider needs is '+
    'measured in step 5.'},
  {name:'size',limit:'The engine with its journal, gate, cards, limits, connections and doors is larger than the paths '+
    'it will replace, and nothing is removed before the cutover; the files of both sides are named by hand in compare.js.'},
  {name:'journal-grows',limit:'The journal keeps every entry of a run and step 2 drops none, so a run\'s record is many '+
    'times today\'s in bytes; pruning comes with step 5.'},
  {name:'flush-wait',limit:'The engine waits for each flush of its journal before it acts or answers and today flushes '+
    'nothing, so each flushed write costs the time that flush.json records for this Mac; Windows is not measured.'},
  {name:'journal-gate',limit:'Luma-v1/05-Storage.md:24: the exit check takes the time of a flush from flush.json for its '+
    'simulated store and judges neither the 50 ms allowance for a greeting\'s two flushed writes nor the choice of the journal\'s container, whose crash-point '+
    'tests are in step 4; Windows is not measured.'},
  {name:'capability-and-crash-gates',limit:'Luma-v1/03-Execution.md:88-90: the exit check passes no provider and host '+
    'pair through the capability gate, and it does not read crash.json, the record of the crash gate.'},
  {name:'expiry-gate-open',limit:'The expiry gate of Luma-v1/03-Execution.md:89 is open: step 2 shows the rule with a '+
    'fake provider only, and no real provider has been shown to take an expired or failed prompt as a denial.'},
  {name:'first-points',limit:'Luma-v1/03-Execution.md:150-154: the exit check does not test that each of the five points '+
    'marked First has its answer or its owner in the plans.'}]
// compare.js looks a series up by its whole name, 'luma-added-ms:<case>:<store>:<stat>'.
for(const name of NAMES) for(const store of ['small','large']) for(const stat of ['p50','p95'])
  CAUSES[`luma-added-ms:${name}:${store}:${stat}`]=name.startsWith('machine-')?POLLED:TIMED

const read=file=>readFileSync(join(ROOT,file),'utf8')
const git=(...args)=>execFileSync('git',args,{cwd:ROOT,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()

// The list from git, which only the record run can make: a clone of depth 1 does not hold the cut. It throws rather
// than answer a list that it could not compute.
function computeStep(cut=CUT){
  const files=git('diff','--name-only','--diff-filter=A',cut,'HEAD').split('\n').filter(Boolean)
  if(!files.includes('hub/engine.js')) throw new Error('the list of the files that step 2 added could not be computed')
  return {version:1,cut,added:files,dependencies:JSON.parse(git('show',cut+':package.json')).dependencies??{}}
}
const step=()=>JSON.parse(readFileSync(STEP,'utf8'))
// The files of the step that still stand. A later step's files are not on the list and are not judged.
const added=()=>step().added.filter(file=>existsSync(join(ROOT,file)))

// The titles of a file's tests: written in the call, or named there by a constant of the file that holds the string.
const QUOTED=String.raw`(['"\x60])((?:\\.|(?!\1)[^\\])*)\1`
function titlesIn(file){
  if(!existsSync(join(ROOT,file))) return new Set()
  const text=read(file)
  const constants=new Map([...text.matchAll(new RegExp(String.raw`^const ([A-Za-z_]\w*)\s*=\s*`
    .concat(QUOTED.replaceAll('\\1','\\2')),'gm'))].map(match=>[match[1],match[3]]))
  const call=String.raw`^[ \t]*(?:await )?(?:test|it)\(\s*(?:`+QUOTED+String.raw`|([A-Za-z_]\w*)\s*,)`
  return new Set([...text.matchAll(new RegExp(call,'gm'))]
    .map(match=>match[2]??constants.get(match[3]))
    .filter(title=>title!==undefined).map(title=>title.replace(/\\(.)/g,'$1')))
}
const stands=ref=>!!ref?.file && titlesIn(ref.file).has(ref.title)

// Runs node's own test runner on some files and answers {title: 'pass'|'fail'|'skip'}.
function tap(files,titles=[],env={},cwd=ROOT){
  const given={...process.env,...env}
  delete given.NODE_TEST_CONTEXT
  delete given.LUMA_EXIT
  const escaped=title=>'^'+title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$'
  const ran=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-timeout=120000',
    ...titles.map(title=>'--test-name-pattern='+escaped(title)),...files],
    {cwd,env:given,encoding:'utf8',timeout:HOUR/4,maxBuffer:1<<26})
  const results={}
  for(const [,not,title,mark] of ran.stdout.matchAll(/^\s*(not )?ok \d+ - (.*?)(?: # (SKIP|TODO).*)?$/gm)){
    const name=title.replace(/\\([#\\])/g,'$1')
    const result=mark?'skip':not?'fail':'pass'
    if(results[name]!=='fail') results[name]=result
  }
  return results
}

// ---- the recorded run

const owners=name=>name.startsWith('draft-edit')?'portal':'app'
const routes=name=>name.startsWith('greeting')?['direct-chat','agent-route']:['agent-route']

async function caseModules(){
  const [reading,change,machine,chat,todayMachine]=await Promise.all(['cases/read','cases/change','cases/machine',
    'today-chat','today-machine'].map(name=>import(`./simulator/${name}.js`)))
  const engine=new Map(), today=new Map(), cases=[]
  for(const [module,other] of [[reading,chat],[change,chat],[machine,todayMachine]]) for(const made of module.cases){
    cases.push(made)
    engine.set(made.name,module.side)
    today.set(made.name,other.side)
  }
  return {cases,sides:{engine:(made,options)=>engine.get(made.name)(made,options),
    today:(made,options)=>today.get(made.name)(made,options)}}
}

// What is asked for one case: the engine, then today's runtime on each of its routes.
const askedOf=made=>[['engine','app','engine'],
  ...made.today.possible.length?routes(made.name).map(route=>['today',owners(made.name),route]):[]]

// What Luma adds to some cases, on the real clock. The sides take turns, attempt by attempt, so that a change of the
// Mac's load falls on both alike. The first round is thrown away, and a side that has no time by nature is not asked
// again. The greeting is timed by timed.js, on both of its stores.
async function caseSeries({cases,sides},names,attempts,held){
  const figures=[]
  for(const name of names){
    const made=cases.find(one=>one.name===name)
    let asked=askedOf(made).map(([side,requester,route])=>
      ({side,requester,route,samples:[],stateBytes:held.today?.stateBytes}))
    for(let i=0;i<=attempts;i++) for(const one of [...asked]){
      const clock=realClock()
      const store=one.side==='engine'?createStore({clock,flushMs:held.engine?.flush.ms??0}):undefined
      const outcome=await sides[one.side](made,{requester:one.requester,route:one.route,clock:'real',store})
      if(store) one.stateBytes=store.bytes().length
      if(outcome.ms==='not-timed') asked=asked.filter(other=>other!==one)
      else if(i) one.samples.push(outcome.ms.added)
    }
    for(const {side,samples,stateBytes} of asked) if(samples.length) figures.push({measure:'luma-added-ms',unit:'ms',
      side,case:name,clock:'real',attempts,discarded:1,samples,
      conditions:{store:'small',stateBytes,flush:{...held[side].flush,lanes:LANES}}})
  }
  return figures
}

// One attempt of each case and side, alone: what the lanes are shared out by, and what the estimate rests on.
async function weigh(modules){
  const costs=[]
  for(const {name} of modules.cases){
    if(name==='greeting') continue
    const from=performance.now()
    await caseSeries(modules,[name],0,{})
    costs.push({name,ms:performance.now()-from})
  }
  return costs
}

// Longest first, each to the lane with the least so far.
function share(costs){
  const lanes=Array.from({length:LANES},()=>({ms:0,names:[]}))
  for(const {name,ms} of [...costs].sort((a,b)=>b.ms-a.ms)){
    const least=lanes.reduce((a,b)=>b.ms<a.ms?b:a)
    least.names.push(name)
    least.ms+=ms
  }
  return lanes
}

// Waits for the processes of the lanes. When one fails, the others are ended by their process IDs, and it rejects
// only once all of them are gone, so that none is left without its parent.
async function together(children){
  let first
  await Promise.all(children.map(child=>new Promise(gone=>{
    let said=''
    child.stderr?.setEncoding('utf8').on('data',text=>{ said=(said+text).slice(-2000) })
    const failed=error=>{
      if(first) return
      first=error
      for(const other of children) if(other!==child && other.exitCode===null && other.signalCode===null)
        other.kill('SIGKILL')
    }
    child.on('error',error=>{ failed(error); if(!child.pid) gone() })
    child.on('close',(code,signal)=>{
      if(code!==0) failed(new Error(`the lane ${child.spawnargs.at(-1)} ended with ${code??signal}\n${said}`))
      gone()
    })
  })))
  if(first) throw first
}

function lane(job){
  const env={...process.env,LUMA_EXIT_LANE:job}
  delete env.NODE_TEST_CONTEXT
  delete env.LUMA_EXIT
  // the job stands last among the arguments so that a failure names it. The child reads it from the environment
  return spawn(process.execPath,[SELF,job],{cwd:ROOT,env,stdio:['ignore','ignore','pipe'],timeout:HOUR,
    killSignal:'SIGKILL'})
}

async function runLane(job){
  const {names,attempts,held,out}=JSON.parse(readFileSync(job,'utf8'))
  writeFileSync(out,JSON.stringify(await caseSeries(await caseModules(),names,attempts,held)))
  // a replayed coordinator leaves handles open
  process.exit(0)
}

async function measure(mode,modules,out){
  const {timed}=await import('./simulator/timed.js')
  const smoke=mode==='smoke'
  const lanes=share(await weigh(modules))
  const longest=Math.max(...lanes.map(one=>one.ms))/1000
  console.log(`estimate of the record: ${Math.round((BESIDE.timed+longest*(ATTEMPTS+1)+BESIDE.composing)/60)} `+
    `minutes (longest of ${LANES} lanes: ${longest.toFixed(1)} s an attempt)`)
  const times=smoke
    ?await timed({mode,attempts:{'cold-start-ms':1,'resume-ms':1,'luma-added-ms':1,load:40},stores:['small']})
    :await timed({mode})
  const conditions=side=>times.figures.find(s=>s.side===side && s.measure==='luma-added-ms').conditions
  const held={engine:conditions('engine'),today:conditions('today')}
  const jobs=lanes.map(({names},i)=>{
    const job=join(out,`lane-${i}.json`), result=join(out,`lane-${i}-series.json`)
    writeFileSync(job,JSON.stringify({names,attempts:smoke?1:ATTEMPTS,held,out:result}))
    return {job,result}
  })
  await together(jobs.map(({job})=>lane(job)))
  const figures=jobs.flatMap(({result})=>JSON.parse(readFileSync(result,'utf8')))
  return {figures:[...times.figures,...figures],ownerUnderLoad:times.ownerUnderLoad,load:times.load,burst:times.burst,
    largeStore:times.largeStore??null,lanes:LANES}
}

function hardware(){
  const ask=(file,...args)=>execFileSync(file,args,{encoding:'utf8'}).trim()
  const power=ask('/usr/bin/pmset','-g','batt')
  return {chip:ask('/usr/sbin/sysctl','-n','machdep.cpu.brand_string'),
    memoryGB:Number(ask('/usr/sbin/sysctl','-n','hw.memsize'))/2**30,
    os:'macOS '+ask('/usr/bin/sw_vers','-productVersion'),
    power:/'AC Power'/.test(power)?'mains':'battery',
    lowPower:ask('/usr/bin/osascript','-l','JavaScript','-e',
      'ObjC.import("Foundation"); $.NSProcessInfo.processInfo.isLowPowerModeEnabled')==='true'}
}

// A kept raw.json may be composed again at the commit that measured, or at a later one that changed this file alone.
function mayCompose(measured,head,git){
  if(measured===head) return true
  try{ git('merge-base','--is-ancestor',measured,head) }catch{ return false }
  return git('diff','--name-only',measured,head).split('\n').filter(Boolean)
    .every(file=>file==='tests/engine-exit.test.js')
}

// What stops a record from being written: each line of the exit list that does not pass, and each failure of the gate.
const refusals=(lines,gate)=>[
  ...lines.flatMap(({line,tests})=>tests.filter(one=>one.result!=='pass')
    .map(one=>`${line}: ${one.title}: ${one.result}`)),
  ...gate.failures.map(failure=>'the gate: '+JSON.stringify(failure))]

// exit.json names the commit that composed, and beside it the one that measured where the two differ.
const commits=(commit,measured)=>measured===commit?{commit}:{commit,measured}

async function record(mode){
  const smoke=mode==='smoke'
  const out=process.env.LUMA_EXIT_OUT??mkdtempSync(join(tmpdir(),'luma-exit-'))
  mkdirSync(out,{recursive:true})
  const commit=git('rev-parse','HEAD')
  const clean=git('status','--porcelain','--','.',...WRITTEN.map(file=>':!'+file))===''
  const machine=hardware()
  if(!smoke){
    assert.ok(clean,'the record names a commit, so the tree is committed first')
    assert.ok(machine.power==='mains' && !machine.lowPower,'mains power and no Low Power Mode')
  }
  // first of all, so that a clone without the cut ends here and not after the measuring
  const listed=join(out,'step.json')
  writeFileSync(listed,JSON.stringify(computeStep(),null,1)+'\n')
  const modules=await caseModules()
  const raw=process.env.LUMA_EXIT_RAW
  const measured=raw?JSON.parse(readFileSync(raw,'utf8')):{date:new Date().toISOString(),loadBefore:loadavg(),commit}
  if(!raw){
    Object.assign(measured,await measure(mode,modules,out))
    measured.loadAfter=loadavg()
    writeFileSync(join(out,'raw.json'),JSON.stringify(measured)+'\n')
    console.log('the series are kept in',join(out,'raw.json'))
  }
  assert.ok(mayCompose(measured.commit,commit,git),'the series were measured at a commit that differs in more than this file')
  const faults=[]
  const {faultRow}=await import('./simulator/faults.js')
  for(const fault of FAULTS) faults.push((await faultRow(fault)).row)
  const made=await compare({...modules,series:measured.figures,causes:CAUSES,faults,
    ownerUnderLoad:measured.ownerUnderLoad,build:{commit,clean},machine,runtime:{node:process.versions.node},
    run:{date:measured.date,passes:smoke?0:1,loadBefore:measured.loadBefore,loadAfter:measured.loadAfter}})
  writeFileSync(join(out,'gate.json'),JSON.stringify(made.gate,null,1)+'\n')
  writeFileSync(join(out,'draft-proof.json'),JSON.stringify(made.record,null,1)+'\n')
  const proof=join(out,'proof.json')
  await writeRecord(proof,made.record)
  const exit={lines:[],version:1,...commits(commit,measured.commit),passes:made.record.run.passes,lanes:measured.lanes,limits:LIMITS,
    gate:made.gate,expected:made.expected,untimed:made.untimed,load:measured.load,
    burst:measured.burst??null,largeStore:measured.largeStore??null}
  const composed=join(out,'exit.json')
  writeFileSync(composed,JSON.stringify(exit))
  exit.lines=exitLines(proof,listed,composed)
  writeFileSync(composed,JSON.stringify(exit,null,1)+'\n')
  console.log('the run is composed in',out)
  // into the results folder only what passes whole
  assert.deepEqual(refusals(exit.lines,made.gate),[],'nothing is written into the results folder')
  if(!smoke){
    for(const name of ['proof.json','step.json','exit.json']) copyFileSync(join(out,name),join(RESULTS,name))
    console.log('the record is in',RESULTS)
  }
}

// ---- the exit list (tasks/s2-decisions.md, what the whole step must show), each line with its tests

const OWNER_FIRST='on both stores the owner\'s greeting beside a burst of reads stays within twice its unloaded time'

const EXIT=[
  ['01:111 five cases, same facts on three surfaces',['same-engine-three-surfaces',
    'both sides ran all five cases with the same hashes, with no duplicate effect and no wrong target']],
  ['01:111 one run owner',['every model call site has a row']],
  ['01:111 retiring paths',['every retiring row has both tests','no row of the paths table and no kept behaviour is open']],
  ['01:111 and 12:644-691 all 45 checks',['none of the 45 checks is todo, skipped or missing']],
  ['02:138 greeting',['the greeting, the diagram read and the machine run carry the same trace fields, with Luma\'s own input alone against the target']],
  ['02:218-220 engine proof',['each of the seven faults has both sides or a reason']],
  ['02:220 kept behaviour',['each kept behaviour has a passing engine test or a reason main accepted']],
  ['02:220 measures',['the record names commit, hardware, fixture and what is missing',
    'cold start, resume time and the owner\'s time under load stand in the record with their attempts']],
  ['12:602 real parts',['every part that 12:604-630 calls built has its real file','no stand-in is loaded by the recorded run']],
  ['12:56 nothing not chosen',['nothing on the not-chosen list exists','every new product file is a flat hub/*.js file']],
  ['01:121 nothing live',['the coordinator starts without loading a step 2 file']],
  ['activity log',['activity-holds-no-content']],
  ['12:687 the owner goes first',[OWNER_FIRST]]
]

function exitLines(proof,listed,composed){
  const files=['tests/engine-exit.test.js','tests/connector.test.js','tests/engine-paths.test.js']
  const results=tap(files,[],{LUMA_EXIT_PROOF:proof,LUMA_EXIT_STEP:listed,LUMA_EXIT_EXITED:composed})
  return EXIT.map(([line,titles])=>({line,tests:titles.map(title=>({title,
    file:files.find(file=>titlesIn(file).has(title))??'tests/connector.test.js',result:results[title]??'missing'}))}))
}

// ---- the tests

const proof=()=>{
  assert.ok(existsSync(PROOF),'the recorded run is not there yet')
  return JSON.parse(readFileSync(PROOF,'utf8'))
}
const FIVE=['greeting','diagram-read','draft-edit','machine-run','lost-']

if(process.env.LUMA_EXIT_LANE){
  await runLane(process.env.LUMA_EXIT_LANE)
}else if(MODE==='record' || MODE==='smoke'){
  test('the recorded run',{timeout:8*HOUR},()=>record(MODE))
}else{

test('every part that 12:604-630 calls built has its real file',async()=>{
  const plan=read('Luma-v1/12-Connector.md')
  const table=plan.slice(plan.indexOf('### Step 2 in the simulator'),plan.indexOf('### Portal work'))
  const built={
    'The registry, its generator':['action-registry','scripts/action-tools.js','connector-tools'],
    'The requester, the neutral contract':['connector','engine-contract','connector-mcp'],
    'The gate, its checks':['engine-gate'],
    'Connections, grants and their states':['connections'],
    'Operation identity, repeats':['engine-identity','engine-operations','engine-limits','engine-activity'],
    'Isolation and the context rule':['engine-isolation','engine-context'],
    'Cards, handoff classes':['engine-cards','engine-handoffs'],
    'Presence at the press':['engine-gate'],
    'The Connections setting':['connections'],
    'The launcher, started with a label':['luma-mcp','connector-channel','engine-bridge']}
  const rows=table.split('\n').filter(line=>/^\|[^|]+\|\s*(The rule is )?[Bb]uilt/.test(line))
  assert.equal(rows.length,Object.keys(built).length,'a row of the table has no files here, or one too many')
  for(const row of rows){
    const key=Object.keys(built).find(start=>row.slice(2).startsWith(start))
    assert.ok(key,row.slice(0,60))
    for(const name of built[key]){
      const file=name.includes('/')?name:`hub/${name}.js`
      assert.ok(existsSync(join(ROOT,file)),file)
    }
  }
  const {engineParts}=await import('../hub/engine-parts.js')
  assert.deepEqual(Object.entries(engineParts).filter(([,part])=>!part).map(([name])=>name),[])
})

test('none of the 45 checks is todo, skipped or missing',{timeout:HOUR/4},()=>{
  const names=[...read('tests/connector.test.js').matchAll(/^ {2}'([a-z0-9-]+)':'[a-z]+',?$/gm)].map(([,name])=>name)
  assert.equal(names.length,45)
  const results=tap(['tests/connector.test.js'],[],{LUMA_CHECKS:''})
  assert.deepEqual(names.filter(name=>results[name]!=='pass').map(name=>`${name}: ${results[name]??'missing'}`),[])
})

test('every retiring row has both tests',()=>{
  const rows=paths.filter(row=>row.decision==='retires')
  assert.ok(rows.length)
  assert.deepEqual(rows.flatMap(row=>['pinnedBy','replacedBy'].filter(side=>!stands(row[side]))
    .map(side=>row.id+': '+side)),[])
})

test('no stand-in is loaded by the recorded run',async()=>{
  const {cases}=await caseModules()
  for(const {name} of cases){
    const world=await createWorld({fixture:forEngine(name,'app')})
    try{ assert.deepEqual(world.open(),[],name) }finally{ await world.close() }
  }
})

test('every new product file is a flat hub/*.js file',()=>{
  const product=added().filter(file=>/^(hub|web|site|beam|mac|windows|ios|android)\//.test(file))
  assert.ok(product.includes('hub/engine.js'),'the list of new files is empty')
  assert.deepEqual(product.filter(file=>!/^hub\/[^/]+\.js$/.test(file)),[])
})

const packagesOf=files=>[...new Set(files.flatMap(file=>[...read(file)
  .matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"./][^'"]*)['"]/g)]
  // only what has the shape of a package's name: the pattern also meets ordinary strings
  .map(([,name])=>name).filter(name=>/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(\/[\w.\/-]+)?$/.test(name))
  .filter(name=>!name.startsWith('node:') && !builtinModules.includes(name))
  .map(name=>name.split('/').slice(0,name.startsWith('@')?2:1).join('/'))))]

// 12:56. What of the list a file can show. The rest of it names behaviour that the 45 checks prove.
test('nothing on the not-chosen list exists',async()=>{
  const own=added()
  const files=own.filter(file=>file.startsWith('hub/'))
  const found=pattern=>files.filter(file=>pattern.test(read(file)))
  assert.deepEqual(found(/\bcreateServer\(|\.listen\(/),[],'a listener')
  assert.deepEqual(found(/elicitation|\btasks\/(get|result|cancel)\b|openapi|webhook/i),[],'an MCP or web form not chosen')
  assert.deepEqual(['hub/luma-mcp.js','hub/connector-mcp.js','hub/connector-channel.js']
    .filter(file=>/node:child_process|from ['"]child_process/.test(read(file))),[],'the door starts a program')
  // Every package that a file of the step imports was a dependency at the cut.
  const {dependencies}=step()
  assert.deepEqual(packagesOf(files).filter(name=>!(name in dependencies)),[],'a new runtime dependency')
  assert.deepEqual(own.filter(file=>file.startsWith('site/connector/') || file==='web/connected-agents.js'),[],
    'a part of a later step')
  const {tools}=await import('../hub/connector-tools.js')
  const names=(Array.isArray(tools)?tools:Object.values(tools)).map(tool=>tool.name)
  assert.ok(names.length>1,'one general tool')
  assert.equal(new Set(names).size,names.length)
})

const HISTORY_FREE=['every new product file is a flat hub/*.js file','nothing on the not-chosen list exists',
  'the coordinator starts without loading a step 2 file']

// GitHub's checks take a clone of depth 1 (.github/workflows/checks.yml).
test('the titles about the added files pass in a clone of depth 1',{timeout:300000},()=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-exit-shallow-'))
  try{
    execFileSync('git',['clone','--quiet','--depth','1',pathToFileURL(ROOT).href,dir],{timeout:120000})
    symlinkSync(join(ROOT,'node_modules'),join(dir,'node_modules'))
    assert.throws(()=>execFileSync('git',['cat-file','-e',CUT],{cwd:dir,stdio:'ignore',timeout:30000}),
      'the clone holds the cut, so it proves nothing')
    const results=tap(['tests/engine-exit.test.js'],HISTORY_FREE,{},dir)
    assert.deepEqual(HISTORY_FREE.map(title=>results[title]),HISTORY_FREE.map(()=>'pass'))
  }finally{ rmSync(dir,{recursive:true,force:true,maxRetries:5}) }
})

test('a failing lane stops the others before the run ends',{timeout:60000},async()=>{
  const node=code=>spawn(process.execPath,['-e',code],{stdio:['ignore','ignore','pipe'],timeout:30000})
  const children=[node('setInterval(()=>{},1000)'),node('process.exit(3)'),node('setInterval(()=>{},1000)')]
  await assert.rejects(together(children),/ended with 3/)
  for(const {pid} of children) assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
})

test('a kept series is composed again only where this file alone has changed since',()=>{
  const history=(ancestor,files)=>(command)=>{
    if(command==='merge-base'){ if(!ancestor) throw new Error('no ancestor'); return '' }
    return files.join('\n')
  }
  assert.equal(mayCompose('a','a',history(false,['hub/engine.js'])),true)
  assert.equal(mayCompose('a','b',history(true,['tests/engine-exit.test.js'])),true)
  assert.equal(mayCompose('a','b',history(true,['tests/engine-exit.test.js','hub/engine.js'])),false)
  assert.equal(mayCompose('a','b',history(false,['tests/engine-exit.test.js'])),false)
})

test('a record composed again names the commit that measured too',()=>{
  assert.deepEqual(commits('b','b'),{commit:'b'})
  assert.deepEqual(commits('b','a'),{commit:'b',measured:'a'})
})

test('a line that does not pass or a failure of the gate stops the record',()=>{
  const lines=result=>[{line:'01:111',tests:[{title:'t',result}]}]
  assert.deepEqual(refusals(lines('pass'),{failures:[]}),[])
  assert.deepEqual(refusals(lines('fail'),{failures:[]}),['01:111: t: fail'])
  assert.deepEqual(refusals(lines('pass'),{failures:[{check:'absent'}]}),['the gate: {"check":"absent"}'])
})

test('the committed exit.json passes every line and has no failure of the gate',()=>{
  assert.ok(existsSync(EXITED),'the recorded run is not there yet')
  const exit=JSON.parse(readFileSync(EXITED,'utf8'))
  assert.equal(exit.lines.length,EXIT.length)
  assert.deepEqual(refusals(exit.lines,exit.gate),[])
  assert.deepEqual(exit.limits,LIMITS)
  if(exit.measured===undefined) return
  assert.match(exit.measured,/^[0-9a-f]{40}$/)
  // a clone without history cannot say whose ancestor it is
  if(spawnSync('git',['cat-file','-e',exit.measured],{cwd:ROOT,timeout:30000}).status===0)
    git('merge-base','--is-ancestor',exit.measured,exit.commit)
})

// 12:687. The slowest round stands in the record beside the p95 and is not judged.
test(OWNER_FIRST,()=>{
  assert.ok(existsSync(EXITED),'the recorded run is not there yet')
  const {burst,largeStore}=JSON.parse(readFileSync(EXITED,'utf8'))
  const stores=[['small',proof().ownerUnderLoad,burst],['large',largeStore?.ownerUnderLoad,largeStore?.burst]]
  for(const [store,alone,beside] of stores){
    assert.ok(alone && beside,'no figures on the '+store+' store')
    assert.ok(beside.ownerP95<=2*alone.unloadedP95,
      `${store}: ${beside.ownerP95} ms beside a burst, ${alone.unloadedP95} ms alone`)
  }
})

test('a title passed as a constant is found in the file that holds it',()=>{
  assert.ok(titlesIn('tests/engine-exit.test.js').has(OWNER_FIRST))
})

test('the limits say what the exit check does not prove of the plan, and that the expiry gate is open',()=>{
  const {limits}=JSON.parse(readFileSync(EXITED,'utf8'))
  for(const [name,line] of [['journal-gate','Luma-v1/05-Storage.md:24'],['capability-and-crash-gates','Luma-v1/03-Execution.md:88-90'],
    ['first-points','Luma-v1/03-Execution.md:150-154'],['expiry-gate-open','Luma-v1/03-Execution.md:89']])
    assert.ok(limits.find(one=>one.name===name)?.limit.includes(line),name)
})

test('a list that cannot be computed is refused',()=>{
  assert.throws(()=>computeStep('0'.repeat(40)))
  assert.throws(()=>computeStep('HEAD'),/could not be computed/)
})

test('the coordinator starts without loading a step 2 file',()=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-exit-start-'))
  try{
    const code=`
      import {registerHooks} from 'node:module'
      const seen=[]
      registerHooks({load(url,context,next){ seen.push(url); return next(url,context) }})
      const {bootCoordinator}=await import('./tests/baseline/coordinator.js')
      const coordinator=await bootCoordinator({dir:process.env.DIR,store:'small',model:{times:[0],script:[]}})
      await coordinator.close()
      process.stdout.write('\\nLOADED '+JSON.stringify(seen)+'\\n',()=>process.exit(0))`
    const ran=spawnSync(process.execPath,['--input-type=module','-e',code],
      {cwd:ROOT,env:{...process.env,DIR:dir},encoding:'utf8',timeout:60000,maxBuffer:1<<24})
    const line=ran.stdout.split('\n').find(one=>one.startsWith('LOADED '))
    assert.ok(line,ran.stderr.slice(-2000))
    const loaded=JSON.parse(line.slice(7))
    const has=file=>loaded.some(url=>url.endsWith('/'+file))
    assert.ok(has('hub/server.js'),'the coordinator was not started')
    assert.deepEqual(added().filter(file=>file.startsWith('hub/') && has(file)),[])
  }finally{ rmSync(dir,{recursive:true,force:true}) }
})

test('the record names commit, hardware, fixture and what is missing',()=>{
  const record=proof()
  assert.deepEqual(problems(record,'RECORD'),[])
  assert.match(record.build.commit,/^[0-9a-f]{40}$/)
  assert.equal(record.build.clean,true)
  assert.ok(record.machine.chip && record.machine.memoryGB && record.machine.os)
  assert.equal(record.run.passes,1)
  assert.equal(record.fixtureSha,fixtureSha)
  const missing=record.missing.map(row=>row.what)
  for(const what of ['answer-quality','provider-tokens','windows-flush','the cost of opening a saved key'])
    assert.ok(missing.includes(what),what)
  assert.deepEqual(missing.filter(what=>MEASURES.includes(what)),[])
  assert.deepEqual(record.worse.filter(row=>!row.cause).map(row=>row.figure),[])
})

test('each kept behaviour has a passing engine test or a reason main accepted',{timeout:HOUR/4},()=>{
  // main has accepted no reason, so every row has its test
  assert.deepEqual(behaviours.filter(row=>!stands(row.engine)).map(row=>row.id),[])
  const results=tap([...new Set(behaviours.map(row=>row.engine.file))],behaviours.map(row=>row.engine.title))
  assert.deepEqual(behaviours.filter(row=>results[row.engine.title]!=='pass')
    .map(row=>`${row.id}: ${results[row.engine.title]??'missing'}`),[])
})

test('both sides ran all five cases with the same hashes, with no duplicate effect and no wrong target',()=>{
  const {outcomes}=proof()
  for(const family of FIVE) for(const side of ['engine','today'])
    assert.ok(outcomes.some(o=>o.side===side && o.case.startsWith(family)),side+' '+family)
  const hashes=new Map()
  for(const o of outcomes){
    const held=[o.fixtureSha,o.scriptSha,o.executorSha].join()
    assert.equal(hashes.get(o.case)??held,held,o.case+' '+o.side)
    hashes.set(o.case,held)
    assert.equal(o.duplicates,0,`${o.case} ${o.side} duplicates`)
    assert.equal(o.wrongTargets,0,`${o.case} ${o.side} wrong target`)
    if(o.side==='engine') assert.equal(o.completed,true,o.case+' incomplete')
  }
})

test('the greeting, the diagram read and the machine run carry the same trace fields, with Luma\'s own input alone against the target',()=>{
  const {outcomes}=proof()
  const fields=Object.keys(outcomes[0].input).sort()
  for(const name of ['greeting','diagram-read','machine-run']){
    const of=outcomes.filter(o=>o.case===name)
    for(const side of ['engine','today']) assert.ok(of.some(o=>o.side===side),side+' '+name)
    for(const o of of) assert.deepEqual(Object.keys(o.input).sort(),fields,name+' '+o.side)
  }
  // 02:138. The ten parts that Luma assembles: a provider's own context is not one of them.
  for(const o of outcomes.filter(o=>o.side==='engine' && o.case==='greeting')){
    assert.equal(Object.keys(o.input.parts).length,10)
    assert.ok(o.input.estimatedInput<1500,String(o.input.estimatedInput))
  }
})

test('no row of the paths table and no kept behaviour is open',()=>{
  const refs=[...paths.flatMap(row=>[[row.id,row.pinnedBy],[row.id,row.replacedBy]]),
    ...behaviours.flatMap(row=>[[row.id,row.today],[row.id,row.engine]])]
  assert.deepEqual(refs.filter(([,ref])=>ref.file && !stands(ref)).map(([id,ref])=>id+': '+ref.file),[])
  assert.deepEqual(behaviours.filter(row=>row.today.unread || row.engine.missing).map(row=>row.id),[])
})

test('each of the seven faults has both sides or a reason',()=>{
  const {faults}=proof()
  assert.deepEqual(faults.map(row=>row.fault).sort(),[...FAULTS].sort())
  for(const {fault,engine,today} of faults){
    assert.equal(engine.side,'engine',fault)
    assert.ok(today.outcome || today.notPossible || stands(today.pinnedBy),fault)
    assert.equal(engine.duplicates+engine.wrongTargets,0,fault)
    assert.equal(engine.completed,true,fault)
  }
})

test('cold start, resume time and the owner\'s time under load stand in the record with their attempts',()=>{
  const {figures,ownerUnderLoad}=proof()
  for(const [measure,least] of [['cold-start-ms',10],['resume-ms',40]]) for(const side of ['engine','today']){
    const held=figures.filter(s=>s.measure===measure && s.side===side)
    assert.ok(held.length,measure+' '+side)
    for(const s of held) assert.ok(s.attempts>=least && s.samples.length>=least,`${measure} ${side} ${s.samples.length}`)
  }
  assert.ok(ownerUnderLoad?.attempts>=40)
})

}

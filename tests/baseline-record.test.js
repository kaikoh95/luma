import test,{describe} from 'node:test'
import assert from 'node:assert/strict'
import * as record from './baseline/record.js'
import {after as afterAll} from 'node:test'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,
  renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {hostname,tmpdir,userInfo} from 'node:os'
import {basename,dirname,join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import * as run from './baseline/run.js'

// Contract A's lists, written out here from the contract's text. They are never taken from record.js: a test that
// shares a list with the code cannot notice an entry that both forgot.
const parts=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media','wrapper',
  'other','unsplit','provider-context']
const measures={
  'turn.js':{
    count:['calls','tool-steps','provider-processes','provider-tool-events','optional-reads','probes','state-writes','key-opens',
      'estimated-input','meter-fallback-input','estimated-output'],
    bytes:['assembled-bytes','transport-bytes','output-bytes','state-bytes'],
    ms:['turn-ms','model-ms','queue-ms','retry-wait-ms','state-write-ms']},
  'first-output.js':{
    ms:['progress-ms','first-output-ms','luma-added-ms'],
    count:['calls','meter-fallback-input','transcript-writes','sign-in-reads','requests-after-end']},
  'notes.js':{
    ms:['key-to-paint-ms','key-handler-ms','save-wait-ms','save-round-trip-ms','save-total-ms','state-write-ms'],
    bytes:['save-payload-bytes','save-up-bytes','save-down-bytes','state-bytes'],
    count:['state-writes','sign-in-reads','mounted-rows']}}
const cases={
  'turn.js':['greeting-native','greeting-in-text','greeting-desktop','greeting-direct','greeting-worker','greeting-long-history',
    'greeting-few-tools','greeting-all-tools','greeting-actions','greeting-universe-empty','greeting-universe-guided',
    'greeting-universe-always','greeting-connector-tools','greeting-feature-routes','greeting-tool-rounds',
    'greeting-agent-report','greeting-learning','greeting-busy-slot','greeting-rate-limited','greeting-invalid-decision',
    'diagram-reference-short','diagram-reference-long','diagram-picker','recording-accepted','recording-refused','machine-task',
    'delegated-chat','notes-writing','scheduled-greeting'],
  'first-output.js':['first-message'],
  'notes.js':['typing-start','typing-middle','typing-end','enter-middle','backspace-middle','typing-in-save','save-auto',
    'save-shortcut']}
const fixtures=['greeting','history-long','universe-always','diagram-short','diagram-long','recording','note-1k','note-133k',
  'note-266k','paragraph-100k','note-mixed']
const sizedCases=['greeting-universe-always','greeting-tool-rounds']
const phraseNames=['first-turn-cost','time-to-first-output','tool-calls','editor-input-latency','save-latency','named-conditions',
  'slow-networks','retries-and-background']
const fixedRows=[
  ['first-turn-cost','provider-tokens','paid-call'],['first-turn-cost','cache-tokens','paid-call'],
  ['first-turn-cost','reasoning-tokens','paid-call'],['first-turn-cost','price','paid-call'],
  ['first-turn-cost','agent-own-context','paid-call'],['time-to-first-output','model-time','paid-call'],
  ['time-to-first-output','credential-helper','mac-app'],['time-to-first-output','hosted-edge','live-portal'],
  ['tool-calls','provider-tool-count','paid-call'],['tool-calls','draft-edit-in-place','no-path'],
  ['named-conditions','mac-web-view','mac-app'],['named-conditions','windows-coordinator','windows-machine'],
  ['named-conditions','linux-coordinator','linux-machine'],['slow-networks','real-phone','phone']
].map(([phrase,part,need])=>({phrase,part,need}))
const plans={pass:{turns:50,cold:10,few:5,keys:200,saves:50},smoke:{turns:3,cold:1,few:1,keys:10,saves:3}}
const profiles={
  none:{rttMs:0,downKbps:0,upKbps:0,cpuSlowdown:1,viewport:[1220,870],touch:false},
  constrained:{rttMs:400,downKbps:400,upKbps:400,cpuSlowdown:1,viewport:[1220,870],touch:false},
  'slow-mobile':{rttMs:150,downKbps:1600,upKbps:750,cpuSlowdown:4,viewport:[390,844],touch:true}}

const moduleOf=name=>Object.keys(cases).find(module=>cases[module].includes(name))
const unitOf=(module,measure)=>Object.keys(measures[module]).find(unit=>measures[module][unit].includes(measure))

// The 226 required cells. A cell names only the fields it holds. Every other field of a series is free.
const requiredCells=[]
function ask(phrase,module,fields,wants={}){
  const outcome=fields.attempt?{}:{outcome:'complete'}
  requiredCells.push({phrase,module,fields:{attempt:'first',store:'small',...outcome,...fields},p95:false,delays:false,
    mayBeUnknown:false,...wants})
}
const phraseOn=(profile,phrase)=>profile==='none'?phrase:'slow-networks'

for(const name of ['greeting-native','greeting-in-text']) for(const state of ['cold','warm']){
  for(const measure of ['calls','transport-bytes','estimated-input','optional-reads','probes','state-writes','key-opens']){
    ask('first-turn-cost','turn.js',{measure,case:name,state})
  }
  for(const part of parts) ask('first-turn-cost','turn.js',{measure:'assembled-bytes',part,case:name,state},{mayBeUnknown:true})
}
const warmPages=[['desktop-web','none','scripted-0'],['desktop-web','none','scripted-spread'],['portal-web','none','scripted-0'],
  ['portal-web','none','scripted-spread'],['portal-web','constrained','scripted-spread'],
  ['portal-web','slow-mobile','scripted-spread']]
for(const [surface,profile,model] of warmPages) for(const measure of ['first-output-ms','luma-added-ms']){
  ask(phraseOn(profile,'time-to-first-output'),'first-output.js',
    {measure,case:'first-message',surface,profile,state:'warm',model},{p95:true,delays:true})
}
const coldPages=[['desktop-web','none'],['portal-web','none'],['portal-web','constrained'],['portal-web','slow-mobile']]
for(const [surface,profile] of coldPages){
  ask(phraseOn(profile,'time-to-first-output'),'first-output.js',
    {measure:'first-output-ms',case:'first-message',surface,profile,state:'cold'},{delays:true})
}
for(const name of ['greeting-native','diagram-reference-short','recording-accepted','machine-task','delegated-chat']){
  for(const measure of ['tool-steps','provider-processes','provider-tool-events']) ask('tool-calls','turn.js',{measure,case:name})
}
const typed=measure=>({measure,profile:'none'})
for(const name of ['typing-start','typing-middle','typing-end']) for(const fixture of ['note-1k','note-133k','note-266k']){
  for(const surface of ['desktop-web','portal-web']) for(const overlap of ['none','any']){
    ask('editor-input-latency','notes.js',{...typed('key-to-paint-ms'),case:name,surface,overlap,fixture},{p95:true})
  }
}
for(const fixture of ['note-1k','note-266k']){
  ask('slow-networks','notes.js',
    {measure:'key-to-paint-ms',case:'typing-middle',surface:'portal-web',profile:'slow-mobile',fixture},{p95:true})
}
ask('slow-networks','notes.js',
  {measure:'key-to-paint-ms',case:'typing-in-save',surface:'portal-web',profile:'constrained',overlap:'save',
    fixture:'note-266k'},{p95:true})
function askSaves(name,surface,profile){
  const list=[...(name==='save-auto'?['save-wait-ms']:[]),'save-round-trip-ms','save-total-ms','state-write-ms','save-up-bytes',
    'save-down-bytes',...(surface==='portal-web'?['sign-in-reads']:[])]
  for(const fixture of ['note-1k','note-266k']) for(const measure of list){
    ask(phraseOn(profile,'save-latency'),'notes.js',{measure,case:name,surface,profile,fixture})
  }
}
askSaves('save-auto','desktop-web','none')
askSaves('save-auto','portal-web','none')
askSaves('save-shortcut','desktop-web','none')
askSaves('save-shortcut','portal-web','none')
askSaves('save-shortcut','portal-web','constrained')
askSaves('save-shortcut','portal-web','slow-mobile')
const laterAttempts=[['greeting-rate-limited','retry'],['greeting-invalid-decision','retry'],['greeting-learning','background'],
  ['delegated-chat','child']]
for(const [name,attempt] of laterAttempts) ask('retries-and-background','turn.js',{measure:'calls',case:name,attempt})
for(const model of ['scripted-0','scripted-spread']) for(const measure of ['sign-in-reads','transcript-writes']){
  ask('time-to-first-output','first-output.js',
    {measure,case:'first-message',surface:'portal-web',profile:'none',state:'warm',model})
}
const cellsByPhrase={'first-turn-cost':76,'time-to-first-output':14,'tool-calls':15,'editor-input-latency':36,'save-latency':48,
  'named-conditions':0,'slow-networks':33,'retries-and-background':4}
const cellsByModule={'turn.js':95,'first-output.js':20,'notes.js':111}

// A cell's name as the plan fixes it: the measure with /part and #call, then these fields in this order.
const nameFields=['case','surface','route','profile','state','attempt','overlap','fixture','store','model','outcome']
const fieldOf=(s,key)=>key==='fixture'?s.fixture.name:key==='store'?s.fixture.store:s[key]
function nameFrom(read,fields=nameFields){
  const head=read('measure')+(read('part')?'/'+read('part'):'')+(read('call')?'#'+read('call'):'')
  return [head,...fields.map(read).filter(value=>value!==undefined)].join(' ')
}
const cellName=cell=>nameFrom(key=>cell.fields[key])
const seriesName=s=>nameFrom(key=>fieldOf(s,key))
// compare names a cell without its outcome, because the outcome is not part of a cell.
const rowName=s=>nameFrom(key=>fieldOf(s,key),nameFields.slice(0,-1))
const fills=(cell,s)=>s.call===undefined&&Object.entries(cell.fields).every(([key,value])=>fieldOf(s,key)===value)
function cellNamed(name){
  const cell=requiredCells.find(candidate=>cellName(candidate)===name)
  if(!cell) throw new Error('the test names a required cell that is not on its own list: '+name)
  return cell
}

// Nearest rank, the test's own. A product timeout or failure ranks after every finished sample.
function ranked(samples,overLimit){
  const sorted=[...samples].sort((a,b)=>a-b),n=sorted.length+overLimit
  const at=percent=>{
    const place=Math.ceil(n*percent/100)
    return place>sorted.length?'over-limit':sorted[place-1]
  }
  return {n,p50:n?at(50):null,p95:n>=40?at(95):null,max:n?at(100):null}
}
const rerank=s=>Object.assign(s,ranked(s.samples,s.overLimit))

// The made-up output of the three measuring modules. Fixed values only: no randomness, clock or machine reading.
const same=(n,value)=>Array.from({length:n},()=>value)
// n values from base upward that are not in rising order, so that ranking has something to sort.
const steps=(n,base,step)=>Array.from({length:n},(_,i)=>base+(i*7%10)*step)

const fixtureSizes={greeting:{},'history-long':{turns:40},'universe-always':{characters:36000},
  'diagram-short':{characters:9000},'diagram-long':{characters:12000},recording:{mediaBytes:480000},
  'note-1k':{characters:1000,lines:20},'note-133k':{characters:132911,lines:2659},
  'note-266k':{characters:265822,lines:5317},'paragraph-100k':{characters:100000,lines:1},
  'note-mixed':{characters:6200,lines:140,mediaBytes:48000}}
const stateBytes={small:{stateBytesStart:18000,stateBytesEnd:26000},large:{stateBytesStart:4200000,stateBytesEnd:4208000}}
const fixtureOf=(name,store)=>({name,store,sizes:{...fixtureSizes[name],...stateBytes[store]}})

function seriesOf(group,measure,samples,extra={}){
  return {measure,unit:unitOf(moduleOf(group.case),measure),surface:group.surface,route:group.route,profile:group.profile,
    state:group.state,attempt:group.attempt,overlap:'none',case:group.case,outcome:group.outcome,
    fixture:fixtureOf(group.fixture,group.store),model:group.model,discarded:group.discarded,attempts:samples.length,samples,
    overLimit:0,harnessDrops:0,refused:0,...extra}
}
const unknownOf=(group,measure,extra)=>seriesOf(group,measure,[],{...extra,discarded:0,unknown:true})

const turnCounts={calls:1,'tool-steps':0,'provider-processes':0,'provider-tool-events':0,'optional-reads':2,probes:4,
  'state-writes':3,'key-opens':1,'estimated-input':3341,'estimated-output':12}
// The meter-fallback-input of each case that has one. greeting-agent-report scripts a usage report, so it has none, and a
// retry has a series of its own. The two sized cases and machine-task stand above 12,500 and are not in the result.
const fallbackInputs={'greeting-native':3402,'greeting-in-text':3390,'greeting-desktop':3415,'greeting-direct':3398,
  'greeting-worker':3398,'greeting-long-history':9870,'greeting-few-tools':4105,'greeting-all-tools':11240,
  'greeting-actions':3620,'greeting-universe-empty':3431,'greeting-universe-guided':5260,'greeting-universe-always':14310,
  'greeting-connector-tools':8120,'greeting-feature-routes':3975,'greeting-tool-rounds':13480,'greeting-learning':3402,
  'greeting-busy-slot':3402,'machine-task':15100}
const turnGroup=(name,changes={})=>({case:name,surface:'coordinator',route:'portal-agent',profile:'none',state:'warm',
  attempt:'first',outcome:'complete',fixture:'greeting',store:'small',model:'scripted-0',discarded:3,...changes})
const turnSetups={'greeting-desktop':{route:'desktop-agent'},'greeting-direct':{route:'portal-direct'},
  'greeting-worker':{route:'portal-worker'},'greeting-long-history':{fixture:'history-long'},
  'greeting-universe-always':{fixture:'universe-always'},
  'diagram-reference-short':{fixture:'diagram-short'},'diagram-reference-long':{fixture:'diagram-long'},
  'diagram-picker':{fixture:'diagram-long',outcome:'failed'},'recording-accepted':{fixture:'recording'},
  'recording-refused':{fixture:'recording',outcome:'refused'},'notes-writing':{route:'notes-writing'}}
const partSeries=(group,n,extra={})=>parts.map((part,i)=>part==='provider-context'
  ?unknownOf(group,'assembled-bytes',{...extra,part}):seriesOf(group,'assembled-bytes',steps(n,900+100*i,3),{...extra,part}))
// The series of the whole attempt. A case that fails or is refused makes no call, so its counts are 0.
function turnSeries(group,n){
  const done=group.outcome==='complete',input=fallbackInputs[group.case]
  return [...Object.entries(turnCounts).map(([measure,value])=>seriesOf(group,measure,same(n,done?value:0))),
    ...(input?[seriesOf(group,'meter-fallback-input',same(n,input))]:[]),
    seriesOf(group,'transport-bytes',steps(n,14000,10)),seriesOf(group,'output-bytes',steps(n,300,1)),
    seriesOf(group,'state-bytes',steps(n,26000,8)),seriesOf(group,'turn-ms',steps(n,40,2)),
    seriesOf(group,'model-ms',steps(n,6,1)),seriesOf(group,'state-write-ms',steps(n,9,1)),...partSeries(group,n)]
}
const callSeries=(group,n,call)=>[...partSeries(group,n,{call}),seriesOf(group,'transport-bytes',steps(n,7000,10),{call}),
  seriesOf(group,'model-ms',steps(n,3,1),{call})]

function turnOutput(plan){
  const series=[]
  for(const name of ['greeting-native','greeting-in-text']){
    for(const [state,n,discarded] of [['cold',plan.cold,0],['warm',plan.turns,3]]){
      const group=turnGroup(name,{state,discarded})
      series.push(...turnSeries(group,n),...callSeries(group,n,1))
    }
  }
  for(const name of cases['turn.js'].slice(2)){
    if(name!=='scheduled-greeting') series.push(...turnSeries(turnGroup(name,turnSetups[name]),plan.few))
  }
  series.push(...callSeries(turnGroup('machine-task'),plan.few,1),...callSeries(turnGroup('machine-task'),plan.few,2))
  for(const [name,attempt] of laterAttempts){
    const group=turnGroup(name,{attempt,discarded:0})
    series.push(seriesOf(group,'calls',same(plan.few,1)),seriesOf(group,'model-ms',steps(plan.few,6,1)))
    if(attempt==='retry') series.push(seriesOf(group,'retry-wait-ms',steps(plan.few,1000,5)),
      seriesOf(group,'meter-fallback-input',same(plan.few,13900)))
  }
  return {series,
    missing:[{phrase:'first-turn-cost',part:'calls',need:'not-run',case:'scheduled-greeting'},
      {phrase:'first-turn-cost',part:'queue-ms',need:'harness-limit'}],
    findings:[{key:'greeting-13k',result:'not-reproduced',cases:cases['turn.js'].filter(name=>name.startsWith('greeting-')),
      largest:{case:'greeting-all-tools',input:11240},reached:[],
      sized:[{case:'greeting-universe-always',input:14310},{case:'greeting-tool-rounds',input:13480}],
      paths:['greeting-agent-report']}],
    stages:[]}
}

const browser={name:'chromium-headless-shell',version:'131.0.6778.33',headless:true}
function stageNote(surface,profile){
  const portal=surface==='portal-web',asked=profiles[profile]
  const link=expected=>expected?{expected,before:expected-4,after:expected+9}:{expected,before:null,after:null}
  const cpu=asked.cpuSlowdown>1?{expected:asked.cpuSlowdown,asked:4.4,before:3.9,after:4.1}
    :{expected:1,asked:null,before:null,after:null}
  return {surface,profile,standIn:portal?'google-sign-in':null,browser:{...browser},
    control:portal?{rttMs:link(asked.rttMs),downKbps:link(asked.downKbps),upKbps:link(asked.upKbps),cpu}:null,
    clockErrorMs:portal?3:2,page:{requests:240,refused:0},coordinator:{requests:310,refused:0}}
}

const pageGroup=(surface,profile,changes={})=>({case:'first-message',surface,
  route:surface==='desktop-web'?'desktop-agent':'portal-agent',profile,state:'warm',attempt:'first',outcome:'complete',
  fixture:'greeting',store:'small',model:'scripted-spread',discarded:3,...changes})
// scripted-0 answers inside the grace time, so it paints no progress label and has no progress-ms series.
function firstOutputSeries(group,n){
  const portal=group.surface==='portal-web',scripted0=group.model==='scripted-0'
  const delays=scripted0?same(n,0):steps(n,400,290),added=steps(n,group.profile==='none'?120:900,9)
  const timed=(measure,samples)=>seriesOf(group,measure,samples,{delays})
  return [timed('first-output-ms',added.map((value,i)=>value+delays[i])),timed('luma-added-ms',added),
    ...(scripted0?[]:[timed('progress-ms',steps(n,60,4))]),
    seriesOf(group,'calls',same(n,1)),seriesOf(group,'meter-fallback-input',same(n,3402)),
    seriesOf(group,'transcript-writes',same(n,2)),seriesOf(group,'sign-in-reads',same(n,portal?1:0)),
    seriesOf(group,'requests-after-end',same(n,portal?3:0))]
}
function firstOutputOutput(plan){
  const series=[],stages=[]
  const warm=[...warmPages.map(([surface,profile,model])=>pageGroup(surface,profile,{model})),
    pageGroup('desktop-web','none',{store:'large'}),pageGroup('portal-web','none',{store:'large'})]
  for(const group of warm){
    series.push(...firstOutputSeries(group,plan.turns))
    stages.push(stageNote(group.surface,group.profile))
  }
  // Every cold attempt opens the page again, so it has a stage note of its own.
  for(const [surface,profile] of coldPages){
    series.push(...firstOutputSeries(pageGroup(surface,profile,{state:'cold',discarded:0}),plan.cold))
    for(let i=0;i<plan.cold;i++) stages.push(stageNote(surface,profile))
  }
  return {series,missing:[],findings:[],stages}
}

const noteGroup=(name,surface,profile,fixture,changes={})=>({case:name,surface,route:'note-editor',profile,state:'warm',
  attempt:'first',outcome:'complete',fixture,store:'small',model:'none',discarded:20,...changes})
// met says how many keys met each overlap. A key is a sample of the overlap it met, and any is the combined figure.
const keySeries=(group,met)=>['key-to-paint-ms','key-handler-ms'].flatMap((measure,i)=>Object.keys(met)
  .map(overlap=>seriesOf(group,measure,steps(met[overlap],i?3:14,1),{overlap})))
const typingSeries=(group,keys)=>[...keySeries(group,{none:keys,poll:4,save:0,any:keys+4}),seriesOf(group,'mounted-rows',[60])]
function saveSeries(group,n){
  const portal=group.surface==='portal-web'
  const trip=steps(n,group.profile!=='none'?900:portal?180:40,6),wait=group.case==='save-auto'?steps(n,800,2):null
  return [...(wait?[seriesOf(group,'save-wait-ms',wait)]:[]),seriesOf(group,'save-round-trip-ms',trip),
    seriesOf(group,'save-total-ms',trip.map((value,i)=>value+(wait?wait[i]:0))),seriesOf(group,'state-write-ms',steps(n,9,1)),
    seriesOf(group,'save-payload-bytes',steps(n,2000,5)),seriesOf(group,'save-up-bytes',steps(n,2600,5)),
    seriesOf(group,'save-down-bytes',steps(n,420,2)),seriesOf(group,'state-bytes',steps(n,26000,8)),
    seriesOf(group,'state-writes',same(n,1)),seriesOf(group,'sign-in-reads',same(n,portal?1:0))]
}
function notesOutput(plan){
  const series=[],stages=[]
  const open=(group,list)=>{
    series.push(...list)
    stages.push(stageNote(group.surface,group.profile))
  }
  const typing=group=>open(group,typingSeries(group,plan.keys))
  const saves=group=>open(group,saveSeries(group,plan.saves))
  // On an unthrottled surface only some of the keys sent after Cmd+S fall inside the save.
  const sent=Math.min(40,plan.keys),inside=Math.floor(sent*3/4)
  for(const surface of ['desktop-web','portal-web']){
    for(const name of ['typing-start','typing-middle','typing-end']){
      for(const fixture of ['note-1k','note-133k','note-266k']) typing(noteGroup(name,surface,'none',fixture))
    }
    typing(noteGroup('typing-middle',surface,'none','note-mixed'))
    for(const name of ['enter-middle','backspace-middle']) typing(noteGroup(name,surface,'none','note-266k'))
    const inSave=noteGroup('typing-in-save',surface,'none','note-266k')
    open(inSave,keySeries(inSave,{none:sent-inside,poll:0,save:inside,any:sent}))
    for(const fixture of ['note-1k','note-266k']){
      for(const name of ['save-auto','save-shortcut']) saves(noteGroup(name,surface,'none',fixture,{discarded:2}))
      saves(noteGroup('save-shortcut',surface,'none',fixture,{discarded:2,store:'large'}))
    }
  }
  for(const fixture of ['note-1k','note-266k']) typing(noteGroup('typing-middle','portal-web','slow-mobile',fixture))
  const heldSave=noteGroup('typing-in-save','portal-web','constrained','note-266k')
  open(heldSave,keySeries(heldSave,{none:0,poll:0,save:plan.keys,any:plan.keys}))
  for(const profile of ['constrained','slow-mobile']) for(const fixture of ['note-1k','note-266k']){
    saves(noteGroup('save-shortcut','portal-web',profile,fixture,{discarded:2}))
  }
  return {series,stages,findings:[],missing:[
    {phrase:'editor-input-latency',part:'paragraph-100k',need:'not-run'},
    {phrase:'slow-networks',part:'key-to-paint-ms',need:'not-run',case:'typing-end',surface:'portal-web',profile:'slow-mobile'},
    {phrase:'save-latency',part:'save-total-ms',need:'harness-limit',case:'save-auto',store:'large'}]}
}

const withRanks=s=>({...s,...ranked(s.samples,s.overLimit)})
// A record around what the modules gave, with the fixed rows that run.js writes.
function recordOf(output,plan,pass){
  const paged=output.stages.length>0
  return {version:1,
    build:{commit:'1a'.repeat(20),clean:true,app:'0.9.2',assets:'2b'.repeat(8),harness:'3c'.repeat(32)},
    machine:{chip:'Apple M4 Pro',memoryGB:48,os:'macOS 26.2',power:'mains',lowPower:false},
    runtime:{node:'26.13.0',browser:paged?{...browser}:null},
    run:{date:'2026-12-24T03:10:22.000Z',pass,attempts:{...plan},loadBefore:[1.42,1.6,1.71],loadAfter:[2.05,1.88,1.75]},
    profiles:paged?structuredClone(profiles):null,
    series:output.series.map(withRanks),missing:output.missing,findings:output.findings,stages:output.stages}
}
const joined=outputs=>({series:outputs.flatMap(output=>output.series),
  missing:[...fixedRows,...outputs.flatMap(output=>output.missing)],
  findings:outputs.flatMap(output=>output.findings),stages:outputs.flatMap(output=>output.stages)})
const outputsFor=plan=>({'first-output.js':firstOutputOutput(plan),'notes.js':notesOutput(plan),'turn.js':turnOutput(plan)})

const passOutputs=outputsFor(plans.pass),smokeOutputs=outputsFor(plans.smoke)
const passRecord=recordOf(joined(Object.values(passOutputs)),plans.pass,1)
const smokeRecord=recordOf(joined(Object.values(smokeOutputs)),plans.smoke,0)
const moduleCuts=Object.values(passOutputs).flatMap(output=>output.missing)

// The small record of the planting tests: one series of each shape, one missing row of each kind, a finding and a
// stage note for each surface.
const [plainAt,partAt,callAt,delaysAt,unknownAt,noteAt,inputAt]=[0,1,2,3,4,5,6]
const smallSeries=[
  seriesOf(turnGroup('greeting-long-history',{fixture:'history-long'}),'calls',same(5,1)),
  seriesOf(turnGroup('greeting-native'),'assembled-bytes',steps(5,1000,3),{part:'guidance'}),
  seriesOf(turnGroup('machine-task'),'transport-bytes',steps(5,7000,10),{call:2}),
  seriesOf(pageGroup('portal-web','slow-mobile'),'first-output-ms',steps(5,1300,290),
    {delays:steps(5,400,290),attempts:8,overLimit:1,harnessDrops:1,refused:1}),
  unknownOf(turnGroup('greeting-native'),'assembled-bytes',{part:'provider-context'}),
  seriesOf(noteGroup('typing-middle','desktop-web','none','note-mixed',{store:'large'}),'key-to-paint-ms',steps(5,14,1),
    {overlap:'any'}),
  seriesOf(turnGroup('greeting-all-tools'),'meter-fallback-input',[12700,12900,12700,12700,12700]),
  seriesOf(turnGroup('greeting-universe-always',{fixture:'universe-always'}),'meter-fallback-input',same(5,14310))]
const fixedRow={phrase:'first-turn-cost',part:'price',need:'paid-call'}
const narrowCut={phrase:'slow-networks',part:'key-to-paint-ms',need:'harness-limit',case:'typing-end',surface:'portal-web',
  profile:'constrained',store:'large'}
const smallOutput={series:smallSeries,missing:[{phrase:'tool-calls',part:'tool-steps',need:'not-run'},narrowCut],
  findings:[{key:'greeting-13k',result:'named',cases:['greeting-native','greeting-all-tools','greeting-universe-always'],
    largest:{case:'greeting-all-tools',input:12900},reached:[{case:'greeting-all-tools',input:12900}],
    sized:[{case:'greeting-universe-always',input:14310}],paths:['greeting-native']}],
  stages:[stageNote('desktop-web','none'),stageNote('portal-web','none'),stageNote('portal-web','slow-mobile')]}
const [desktopNote,plainPortalNote,limitedPortalNote]=[0,1,2]
const small=recordOf({...smallOutput,missing:[fixedRow,...smallOutput.missing]},plans.pass,1)

const placeOf=path=>path.reduce((text,key)=>typeof key==='number'?text+'['+key+']':text?text+'.'+key:key,'')
const at=(root,path)=>path.reduce((value,key)=>value[key],root)
function put(root,path,value){
  if(!path.length) return value
  const copy=structuredClone(root)
  at(copy,path.slice(0,-1))[path.at(-1)]=value
  return copy
}
function drop(root,path){
  const copy=structuredClone(root)
  delete at(copy,path.slice(0,-1))[path.at(-1)]
  return copy
}
// The path of every leaf and of every object, arrays walked through.
function walk(value,path=[],found={leaves:[],objects:[]}){
  if(Array.isArray(value)) value.forEach((item,i)=>walk(item,[...path,i],found))
  else if(value&&typeof value==='object'){
    found.objects.push(path)
    for(const key of Object.keys(value)) walk(value[key],[...path,key],found)
  }else found.leaves.push(path)
  return found
}
function edited(base,edit){
  const copy=structuredClone(base)
  edit(copy)
  return copy
}
const smallWith=edit=>edited(small,edit)
// The small record changed and ranked again, so that only the change itself can be refused.
const smallReranked=edit=>edited(small,copy=>{
  edit(copy)
  copy.series.forEach(rerank)
})
const outputWith=edit=>edited(smallOutput,edit)
function setBrowser(target,change){
  Object.assign(target.runtime.browser,change)
  for(const note of target.stages) Object.assign(note.browser,change)
}

// Why a call was not refused the way the plan fixes, or null. A bare throw is never enough: against a module that
// lacks the function every call throws.
function notRefused(call,place,hidden=[]){
  let error=null
  try{call()}catch(caught){error=caught}
  if(!error) return 'was accepted'
  if(typeof record.FormatError!=='function'||!(error instanceof record.FormatError)){
    return 'threw '+(error?.name??'something')+', not a FormatError'
  }
  if(!error.message.includes(place)) return 'the message does not name '+place
  if(hidden.some(text=>error.message.includes(text))) return 'the message repeats what was refused'
  return null
}
function notAccepted(call){
  try{call()}catch(error){return 'threw '+(error?.name??'something')+': '+String(error?.message).split('\n')[0]}
  return null
}
function assertNone(problems){
  const shown=problems.slice(0,200).join('\n')+(problems.length>200?'\nand '+(problems.length-200)+' more':'')
  assert.equal(problems.length,0,problems.length+' not as planned:\n'+shown)
}
// Rows are [what, call, place, hidden]. Every row that is not refused is reported, in one assertion.
const assertAllRefused=rows=>assertNone(rows.flatMap(([what,call,place,hidden])=>{
  const why=notRefused(call,place,hidden)
  return why?[what+': '+why]:[]
}))
// Rows are [what, call].
const assertAllAccepted=rows=>assertNone(rows.flatMap(([what,call])=>{
  const why=notAccepted(call)
  return why?[what+': '+why]:[]
}))

describe('the made-up data',()=>{
  test('the test\'s own list holds the 226 required cells, counted by phrase and by module',()=>{
    const count=key=>Object.fromEntries(Object.entries(Object.groupBy(requiredCells,cell=>cell[key])).map(([k,v])=>[k,v.length]))
    assert.equal(requiredCells.length,226)
    assert.equal(new Set(requiredCells.map(cellName)).size,226)
    assert.deepEqual(count('phrase'),Object.fromEntries(Object.entries(cellsByPhrase).filter(([,n])=>n)))
    assert.deepEqual(count('module'),cellsByModule)
    assert.deepEqual(Object.values(cases).map(list=>list.length),[29,1,8])
    assert.deepEqual(Object.values(measures).map(units=>Object.values(units).flat().length),[20,8,13])
    assert.equal(parts.length,12)
    assert.equal(fixedRows.length,14)
  })

  test('the made-up outputs hold a series with the planned attempts for each required cell, in both plans',()=>{
    const kindOf=s=>s.case.startsWith('save-')?'saves':moduleOf(s.case)==='notes.js'?'keys'
      :['first-message','greeting-native','greeting-in-text'].includes(s.case)?(s.state==='cold'?'cold':'turns'):'few'
    const problems=[]
    for(const [plan,made] of [[plans.pass,passRecord],[plans.smoke,smokeRecord]]) for(const cell of requiredCells){
      const there=made.series.some(s=>fills(cell,s)&&moduleOf(s.case)===cell.module&&(cell.mayBeUnknown&&s.unknown||
        s.n>0&&s.attempts>=plan[kindOf(s)]&&(!cell.p95||plan[kindOf(s)]<40||s.p95!==null)&&(!cell.delays||s.delays)))
      if(!there) problems.push(cellName(cell))
    }
    assertNone(problems)
  })

  test('the small record holds every optional field and every null the contract allows beside stage notes',()=>{
    const has=(list,key)=>list.some(item=>item[key]!==undefined)
    for(const key of ['call','part','delays','unknown']) assert.ok(has(small.series,key),key)
    const sizes=small.series.map(s=>s.fixture.sizes)
    for(const key of ['characters','lines','turns','mediaBytes']) assert.ok(has(sizes,key),key)
    for(const key of ['case','surface','profile','store']) assert.ok(has(small.missing,key),key)
    assert.ok(small.missing.some(row=>Object.keys(row).length===3&&row.need==='paid-call'),'a fixed row')
    assert.ok(small.missing.some(row=>Object.keys(row).length===3&&row.need==='not-run'),'a cut for everywhere')
    for(const key of ['p50','p95','max']) assert.ok(small.series.some(s=>s[key]===null),key+' null')
    assert.ok(small.series.some(s=>s.max==='over-limit'),'a rank that reads over-limit')
    assert.deepEqual(small.stages.map(note=>note.surface+' '+note.profile),
      ['desktop-web none','portal-web none','portal-web slow-mobile'])
    assert.equal(small.stages[desktopNote].standIn,null)
    assert.equal(small.stages[desktopNote].control,null)
    const open=small.stages[plainPortalNote].control
    for(const key of ['rttMs','downKbps','upKbps','cpu']) assert.deepEqual([open[key].before,open[key].after],[null,null],key)
    assert.equal(open.cpu.asked,null)
    assert.equal(typeof small.stages[limitedPortalNote].control.cpu.asked,'number')
    // runtime.browser and profiles may be null only without stage notes, so a test of validate holds those two.
  })
})

describe('the lists',()=>{
  test('are those of Contract A, with the turn cases in its order',()=>{
    assert.deepEqual(Object.fromEntries(Object.entries(record.modules).map(([module,list])=>[module,list.cases])),cases)
    assert.deepEqual(record.fixtures,fixtures)
    assert.deepEqual(record.sizedCases,sizedCases)
  })

  for(const module of Object.keys(measures)) test('hold the measures of '+module+' with their units',()=>{
    const listed=Object.entries(measures[module]).flatMap(([unit,names])=>names.map(name=>[name,unit]))
    assert.deepEqual(record.modules[module].measures,Object.fromEntries(listed))
  })
})

describe('rank',()=>{
  test('sorts samples as numbers, not as text',()=>{
    assert.deepEqual(record.rank([9,100,10]),{n:3,p50:10,p95:null,max:100})
  })

  test('gives no p95 below 40 ranked values and one from 40',()=>{
    const upTo=n=>Array.from({length:n},(_,i)=>n-i)
    assert.deepEqual(record.rank(upTo(39)),{n:39,p50:20,p95:null,max:39})
    assert.deepEqual(record.rank(upTo(40)),{n:40,p50:20,p95:38,max:40})
  })

  test('takes the nearest rank in whole numbers for every size from 40 to 400',()=>{
    const wrong=[]
    for(let n=40;n<=400;n++){
      const got=record.rank(Array.from({length:n},(_,i)=>i+1))
      if(got.p50!==Math.ceil(n/2)||got.p95!==Math.ceil(n*95/100)||got.max!==n) wrong.push(n)
    }
    assert.deepEqual(wrong,[])
  })

  test('ranks a timeout after every finished sample and reads over-limit in max, p50 and p95',()=>{
    assert.deepEqual(record.rank([1,2,3],1),{n:4,p50:2,p95:null,max:'over-limit'})
    assert.deepEqual(record.rank([5],3),{n:4,p50:'over-limit',p95:null,max:'over-limit'})
    const upTo=n=>Array.from({length:n},(_,i)=>i+1)
    assert.deepEqual(record.rank(upTo(38),2),{n:40,p50:20,p95:38,max:'over-limit'})
    assert.deepEqual(record.rank(upTo(37),3),{n:40,p50:20,p95:'over-limit',max:'over-limit'})
  })

  test('gives null for all three figures when nothing was ranked',()=>{
    assert.deepEqual(record.rank([]),{n:0,p50:null,p95:null,max:null})
    assert.deepEqual(record.rank([],0),{n:0,p50:null,p95:null,max:null})
  })

  test('counts timeouts alone as ranked values',()=>{
    assert.deepEqual(record.rank([],2),{n:2,p50:'over-limit',p95:null,max:'over-limit'})
  })

  test('leaves the caller\'s samples in the order taken',()=>{
    const samples=[30,10,20]
    record.rank(samples,1)
    assert.deepEqual(samples,[30,10,20])
  })
})

describe('FormatError',()=>{
  test('is an Error that validation throws',()=>{
    assert.equal(notRefused(()=>record.validate(smallWith(r=>{r.version=2})),'version'),null)
    assert.ok(record.FormatError.prototype instanceof Error)
  })

  test('lists every problem of one call, one line each',()=>{
    const twice=smallWith(r=>{
      r.build.commit='XYZ'
      r.machine.chip='Intel Core'
    })
    assert.equal(notRefused(()=>record.validate(twice),'build.commit',['XYZ','Intel']),null)
    assert.equal(notRefused(()=>record.validate(twice),'machine.chip'),null)
    const lines=new Set()
    try{record.validate(twice)}catch(error){for(const line of error.message.split('\n')) lines.add(line)}
    assert.equal([...lines].filter(line=>line.includes('build.commit')&&line.includes('machine.chip')).length,0)
  })

  test('stops after 20 lines and counts the rest',()=>{
    const thirty=Array.from({length:30},()=>({...structuredClone(smallSeries[plainAt]),case:'nowhere'}))
    assert.equal(notRefused(()=>record.validateSeries(thirty),'series[0]',['nowhere']),null)
    let lines=[]
    try{record.validateSeries(thirty)}catch(error){lines=error.message.split('\n')}
    assert.equal(lines.length,21)
    assert.match(lines[20],/^and [1-9]\d* more$/)
    assert.ok(Number(lines[20].split(' ')[1])>=10)
  })

  test('counts exactly the lines it left out, and adds no count to 20 lines',()=>{
    const linesFor=n=>{
      const list=Array.from({length:n},()=>({...structuredClone(smallSeries[plainAt]),case:'nowhere'}))
      assert.equal(notRefused(()=>record.validateSeries(list),'series[0]',['nowhere']),null)
      try{record.validateSeries(list)}catch(error){return error.message.split('\n')}
    }
    assert.equal(linesFor(23).length,21)
    assert.equal(linesFor(23)[20],'and 3 more')
    assert.equal(linesFor(20).length,20)
    assert.deepEqual(linesFor(20).filter(line=>/^and \d+ more$/.test(line)),[])
  })
})

const oneSeries=(index,edit)=>()=>record.validateSeries([edited(smallSeries[index],edit)])
const seriesRefusals={
  'a measure of another module or the wrong unit (rule 1)':[
    ['a notes case with a measure of turn.js',oneSeries(noteAt,s=>Object.assign(s,{measure:'calls',unit:'count'})),'series[0]'],
    ['a count measure in ms',oneSeries(plainAt,s=>{s.unit='ms'}),'series[0]']],
  'a part outside assembled-bytes, and a measured provider-context (rule 2)':[
    ['a part on calls',oneSeries(plainAt,s=>{s.part='guidance'}),'series[0]'],
    ['provider-context with samples',oneSeries(partAt,s=>{s.part='provider-context'}),'series[0]']],
  'unknown that is not true, or that still counts something (rule 3)':[
    ['unknown false',oneSeries(unknownAt,s=>{s.unknown=false}),'series[0]'],
    ['unknown with a sample',oneSeries(unknownAt,s=>Object.assign(s,{samples:[1],attempts:1})),'series[0]'],
    ['unknown with delays',oneSeries(unknownAt,s=>{s.delays=[]}),'series[0]'],
    ['unknown with warm-up attempts',oneSeries(unknownAt,s=>{s.discarded=3}),'series[0]'],
    ['unknown beside samples',oneSeries(plainAt,s=>{s.unknown=true}),'series[0]'],
    ['unknown false on a series that is not provider-context',oneSeries(plainAt,s=>{s.unknown=false}),'series[0].unknown'],
    ['unknown with attempts',oneSeries(unknownAt,s=>{s.attempts=5}),'series[0]'],
    ['unknown with a timeout',oneSeries(unknownAt,s=>{s.overLimit=1}),'series[0]'],
    ['unknown with a dropped attempt',oneSeries(unknownAt,s=>{s.harnessDrops=1}),'series[0]'],
    ['unknown with a refused attempt',oneSeries(unknownAt,s=>{s.refused=1}),'series[0]']],
  'a series that does not add up (rule 4)':[
    ['one attempt too many',oneSeries(plainAt,s=>{s.attempts=6}),'series[0]'],
    ['a dropped attempt that is not counted',oneSeries(delaysAt,s=>{s.harnessDrops=2}),'series[0]'],
    ['a timeout that is not counted',oneSeries(delaysAt,s=>{s.overLimit=2}),'series[0]'],
    ['a refused attempt that is not counted',oneSeries(delaysAt,s=>{s.refused=2}),'series[0]']],
  'delays that are not one for each sample (rule 5)':[
    ['four delays for five samples',oneSeries(delaysAt,s=>{s.delays=s.delays.slice(1)}),'series[0]'],
    ['six delays for five samples',oneSeries(delaysAt,s=>{s.delays.push(1)}),'series[0].delays']],
  'a profile other than none away from portal-web (rule 6)':[
    ['constrained on desktop-web',oneSeries(noteAt,s=>{s.profile='constrained'}),'series[0]'],
    ['slow-mobile on the coordinator',oneSeries(plainAt,s=>{s.profile='slow-mobile'}),'series[0]']],
  'a number outside what a figure can be':[
    ['a clock reading as a sample',oneSeries(delaysAt,s=>{s.samples[0]=1766545822000}),'series[0].samples'],
    ['a sample below 0',oneSeries(partAt,s=>{s.samples[0]=-1}),'series[0].samples'],
    ['a sample that is not finite',oneSeries(delaysAt,s=>{s.samples[0]=Infinity}),'series[0].samples'],
    ['a count that is not whole',oneSeries(plainAt,s=>{s.samples[0]=1.5}),'series[0].samples'],
    ['bytes that are not whole',oneSeries(partAt,s=>{s.samples[0]=1000.5}),'series[0].samples'],
    ['call 0',oneSeries(callAt,s=>{s.call=0}),'series[0].call'],
    ['call 1.5',oneSeries(callAt,s=>{s.call=1.5}),'series[0].call'],
    ['warm-up attempts that are not whole',oneSeries(plainAt,s=>{s.discarded=1.5}),'series[0].discarded'],
    ['a delay below 0',oneSeries(delaysAt,s=>{s.delays[0]=-1}),'series[0].delays'],
    ['warm-up attempts above 1e9',oneSeries(plainAt,s=>{s.discarded=2e9}),'series[0].discarded'],
    ['refused attempts that are not whole',oneSeries(delaysAt,s=>{s.refused=1.5}),'series[0].refused'],
    ['a number of characters that is not whole',oneSeries(noteAt,s=>{s.fixture.sizes.characters=6200.5}),
      'series[0].fixture.sizes.characters']]}

describe('validateSeries',()=>{
  test('accepts one series of each shape',()=>{
    record.validateSeries(structuredClone(smallSeries))
  })

  for(const [behaviour,rows] of Object.entries(seriesRefusals)) test('refuses '+behaviour,()=>assertAllRefused(rows))

  test('names the place of each series by its number in the list',()=>{
    const list=structuredClone(smallSeries)
    list[callAt].call=0
    assert.equal(notRefused(()=>record.validateSeries(list),'series['+callAt+'].call'),null)
  })

  test('accepts what rules 3 to 6 allow',()=>assertAllAccepted([
    ['warm-up attempts outside the sum',oneSeries(plainAt,s=>{s.discarded=9})],
    ['a series with no attempts and no samples',oneSeries(noteAt,s=>Object.assign(s,{attempts:0,samples:[]}))],
    ['timeouts, drops and refusals inside the sum',oneSeries(delaysAt,()=>{})],
    ['a profile on portal-web',oneSeries(delaysAt,s=>{s.profile='constrained'})],
    ['an ms sample that is not whole',oneSeries(delaysAt,s=>{s.samples[0]=12.5})],
    ['an unknown part other than provider-context',oneSeries(unknownAt,s=>{s.part='media'})]]))

  test('accepts a sample of exactly 1e9',()=>assertAllAccepted([
    ['in ms',oneSeries(delaysAt,s=>{s.samples[0]=1e9})],
    ['in bytes',oneSeries(partAt,s=>{s.samples[0]=1e9})]]))
})

// Changes that both a module's output and a record are refused for. Each takes {series, missing, findings, stages}.
const again=(target,index,edit=()=>{})=>target.series.push(edited(target.series[index],edit))
const onFinding=edit=>o=>edit(o.findings[0])
const sharedRefusals={
  'a series that breaks a series rule':[['one attempt too many',o=>{o.series[plainAt].attempts=6},'series[0]']],
  'one cell twice, whatever its outcome (rule 8)':[
    ['the same series again',o=>again(o,plainAt),'series['],
    ['the same cell with another outcome',o=>again(o,plainAt,s=>{s.outcome='failed'}),'series[']],
  'one fixture and store with two values of a size (rule 9)':[
    ['two values of characters',o=>again(o,noteAt,s=>{
      s.overlap='none'
      s.fixture.sizes.characters=7000
    }),'series['],
    ['a size in one series only',o=>again(o,noteAt,s=>{
      s.overlap='none'
      delete s.fixture.sizes.lines
    }),'series['],
    ['two values of turns',o=>again(o,plainAt,s=>{
      s.state='cold'
      s.fixture.sizes.turns=41
    }),'series['],
    ['two values of mediaBytes',o=>again(o,noteAt,s=>{
      s.overlap='none'
      s.fixture.sizes.mediaBytes=64000
    }),'series[']],
  'a missing row that is neither a fixed row nor a cut, or that is there twice (rule 10)':[
    ['a row twice',o=>o.missing.push({...narrowCut}),'missing['],
    ['a cut whose part is on no list',o=>o.missing.push({phrase:'first-turn-cost',part:'price',need:'not-run'}),'missing['],
    ['a measure with the need of a fixed row',o=>o.missing.push({phrase:'tool-calls',part:'tool-steps',need:'paid-call'}),
      'missing['],
    ['a cut with a surface off the list',o=>o.missing.push({phrase:'tool-calls',part:'calls',need:'not-run',surface:'tablet'}),
      'missing[',['tablet']],
    ['a measure with the need no-path',o=>o.missing.push({phrase:'tool-calls',part:'tool-steps',need:'no-path'}),'missing['],
    ['a cut with a field of a series that a row does not take',
      o=>o.missing.push({phrase:'tool-calls',part:'calls',need:'not-run',route:'portal-web'}),'missing[']],
  'a second finding for one key, or cases that are not turn cases once each (rule 11)':[
    ['two findings',o=>o.findings.push(structuredClone(o.findings[0])),'findings'],
    ['no cases',o=>{o.findings[0].cases=[]},'findings[0].cases'],
    ['a case of notes.js',o=>{o.findings[0].cases=['typing-start']},'findings[0].cases'],
    ['a case twice',o=>{o.findings[0].cases=['greeting-native','greeting-native']},'findings[0].cases']],
  'a finding in the shape it had before it named inputs':[
    ['key, result and cases alone',o=>{
      const {key,result,cases}=o.findings[0]
      o.findings[0]={key,result,cases}
    },'findings[0]']],
  'a finding with a field, a case or an input the format does not take':[
    ['a field beside a largest input',onFinding(f=>{f.largest.surface='coordinator'}),'findings[0].largest'],
    ['a field beside a reached input',onFinding(f=>{f.reached[0].surface='coordinator'}),'findings[0].reached[0]'],
    ['a field beside a sized input',onFinding(f=>{f.sized[0].surface='coordinator'}),'findings[0].sized[0]'],
    ['a path that is a case of notes.js',onFinding(f=>{f.paths=['typing-start']}),'findings[0].paths[0]',['typing-start']],
    ['a largest input that is not whole',onFinding(f=>{f.largest.input=12900.5}),'findings[0].largest.input',['12900.5']],
    ['a reached input that is not whole',onFinding(f=>{f.reached[0].input=12900.5}),'findings[0].reached[0].input',['12900.5']],
    ['a sized input that is not whole',onFinding(f=>{f.sized[0].input=14310.5}),'findings[0].sized[0].input',['14310.5']]],
  'a finding whose result does not fit reached':[
    ['named with an empty reached',onFinding(f=>{f.reached=[]}),'findings[0].result',['named']],
    ['not-reproduced with a case in reached',onFinding(f=>{f.result='not-reproduced'}),'findings[0].result',['not-reproduced']]],
  'a reached input below 12,500':[
    ['12,499',onFinding(f=>{f.reached[0].input=12499}),'findings[0].reached[0].input',['12499']]],
  'a largest that does not fit reached':[
    ['null while reached holds a case',onFinding(f=>{f.largest=null}),'findings[0].largest'],
    ['an input below a reached one',onFinding(f=>{f.largest.input=12899}),'findings[0].largest',['12899','12900']],
    ['an input below the second reached one',onFinding(f=>f.reached.push({case:'greeting-learning',input:12950})),
      'findings[0].largest',['12900','12950']]],
  'a sized case in largest or reached, and a case in sized that is not a sized case':[
    ['a sized case in largest',onFinding(f=>{f.largest.case='greeting-tool-rounds'}),'findings[0].largest.case',
      ['greeting-tool-rounds']],
    ['a sized case in reached',onFinding(f=>{f.reached[0].case='greeting-tool-rounds'}),'findings[0].reached[0].case',
      ['greeting-tool-rounds']],
    ['another greeting case in sized',onFinding(f=>{f.sized[0].case='greeting-native'}),'findings[0].sized[0].case',
      ['greeting-native']]],
  'a case in largest, reached or sized whose name does not begin greeting-':[
    ['in largest',onFinding(f=>{f.largest.case='scheduled-greeting'}),'findings[0].largest.case',['scheduled-greeting']],
    ['in reached',onFinding(f=>{f.reached[0].case='machine-task'}),'findings[0].reached[0].case',['machine-task']],
    ['in sized',onFinding(f=>{f.sized[0].case='machine-task'}),'findings[0].sized[0].case',['machine-task']]],
  'a stage note that does not fit its surface (rule 12)':[
    ['a desktop note with a profile',o=>{o.stages[desktopNote].profile='constrained'},'stages[0]'],
    ['a desktop note with a stand-in',o=>{o.stages[desktopNote].standIn='google-sign-in'},'stages[0]'],
    ['a desktop note with a control',o=>{o.stages[desktopNote].control=structuredClone(o.stages[plainPortalNote].control)},
      'stages[0]'],
    ['a portal note with no stand-in',o=>{o.stages[plainPortalNote].standIn=null},'stages[1]'],
    ['a portal note with a stand-in off the list',o=>{o.stages[plainPortalNote].standIn='proxy'},'stages[1]',['proxy']],
    ['a portal note with no control',o=>{o.stages[plainPortalNote].control=null},'stages[1]'],
    ['two browsers',o=>{o.stages[limitedPortalNote].browser.version='131.0.6778.34'},'stages['],
    ['two browsers that differ in headless only',o=>{o.stages[limitedPortalNote].browser.headless=false},'stages['],
    ['a note for the coordinator',o=>{o.stages[plainPortalNote].surface='coordinator'},'stages[1].surface']],
  'a control whose figures do not fit what was expected (rule 12)':[
    ['asked on rttMs',o=>{o.stages[plainPortalNote].control.rttMs.asked=null},'stages[1].control.rttMs'],
    ['a cpu above 1 with no asked rate',o=>{o.stages[limitedPortalNote].control.cpu.asked=null},'stages[2].control.cpu'],
    ['a cpu above 1 with an asked rate below 1',o=>{o.stages[limitedPortalNote].control.cpu.asked=0.5},'stages[2].control.cpu'],
    ['a cpu of 1 with an asked rate of 2',o=>{o.stages[plainPortalNote].control.cpu.asked=2},'stages[1].control.cpu'],
    ['a round trip of 150 with no measurement',o=>{o.stages[limitedPortalNote].control.rttMs.before=null},
      'stages[2].control.rttMs'],
    ['a cpu of 4 with no measurement',o=>{o.stages[limitedPortalNote].control.cpu.after=null},'stages[2].control.cpu'],
    ['a cpu expected below 1',o=>{o.stages[plainPortalNote].control.cpu.expected=0.5},'stages[1].control.cpu'],
    ['a cpu expected below 1 beside its measurements',
      o=>Object.assign(o.stages[plainPortalNote].control.cpu,{expected:0.5,before:0.5,after:0.5}),'stages[1].control.cpu']]}
const sharedAccepted=[
  ['warm-up attempts outside the sum',o=>{o.series[plainAt].discarded=9}],
  ['a cut whose part is a fixture',o=>o.missing.push({phrase:'named-conditions',part:'recording',need:'not-run'})],
  ['a cut whose part is a part of assembled-bytes',
    o=>o.missing.push({phrase:'first-turn-cost',part:'media',need:'harness-limit'})],
  ['a reached input of exactly 12,500',onFinding(f=>{f.largest.input=f.reached[0].input=12500})],
  ['a sized input above 12,500 beside not-reproduced',
    onFinding(f=>Object.assign(f,{result:'not-reproduced',largest:{case:'greeting-native',input:12499},reached:[]}))],
  ['a finding with no input at all',
    onFinding(f=>Object.assign(f,{result:'not-reproduced',largest:null,reached:[],sized:[],paths:[]}))],
  ['a cpu of 1 with an asked rate of exactly 1',o=>{o.stages[plainPortalNote].control.cpu.asked=1}],
  ['a cpu above 1 with an asked rate of exactly 1',o=>{o.stages[limitedPortalNote].control.cpu.asked=1}],
  ...Object.entries({phrase:'editor-input-latency',need:'not-run',surface:'desktop-web',profile:'slow-mobile',store:'small'})
    .map(([field,value])=>['a cut beside one that differs in its '+field+' only',o=>o.missing.push({...narrowCut,[field]:value})]),
  ['a measurement where nothing was expected',o=>{
    o.stages[plainPortalNote].control.rttMs.before=0.4
    o.stages[plainPortalNote].control.cpu.before=1.02
  }],
  ['one fixture name in two stores with two values of a size',o=>again(o,noteAt,s=>{
    s.fixture.store='small'
    s.fixture.sizes.characters=7000
  })],
  ['state bytes that differ within one fixture',o=>again(o,noteAt,s=>{
    s.overlap='none'
    s.fixture.sizes.stateBytesEnd+=512
  })]]
// The fixture greeting is used by turn.js and by first-output.js. Here the two give it different characters.
function greetingSizedByModule(target){
  for(const index of [partAt,callAt,unknownAt,inputAt]) target.series[index].fixture.sizes.characters=100
  target.series[delaysAt].fixture.sizes.characters=200
}

describe('validateOutput',()=>{
  const onOutput=edit=>()=>record.validateOutput(outputWith(edit))

  test('accepts the made-up output of each module, for the pass plan and for the smoke plan',()=>{
    for(const outputs of [passOutputs,smokeOutputs]) for(const output of Object.values(outputs)) record.validateOutput(output)
  })

  for(const [behaviour,rows] of Object.entries(sharedRefusals)){
    test('refuses '+behaviour,()=>assertAllRefused(rows.map(([what,edit,place,hidden])=>[what,onOutput(edit),place,hidden])))
  }

  test('accepts what rules 4 and 9 to 12 allow',()=>assertAllAccepted(sharedAccepted.map(([what,edit])=>[what,onOutput(edit)])))

  test('refuses a fixed row, which only run.js writes',()=>{
    assert.equal(notRefused(onOutput(o=>o.missing.push({...fixedRow})),'missing[2]'),null)
  })

  test('refuses a cut whose part is a case, at its part',()=>{
    const row={phrase:'first-turn-cost',part:'greeting-desktop',need:'not-run'}
    assert.equal(notRefused(onOutput(o=>o.missing.push(row)),'missing[2].part'),null)
  })

  test('refuses a series that already holds ranked figures',()=>{
    assert.equal(notRefused(onOutput(o=>{o.series[plainAt]=withRanks(o.series[plainAt])}),'series[0]'),null)
  })

  test('holds one fixture to one size over the whole output, across modules',()=>{
    assert.equal(notRefused(onOutput(greetingSizedByModule),'series['),null)
  })

  test('refuses an output that lacks one of its four lists',()=>assertAllRefused(['series','missing','findings','stages']
    .map(key=>['without '+key,onOutput(o=>{delete o[key]}),key])))
})

const planted={'a home path':'/Users/example/Documents/plan.txt','a Windows path':'C:\\Users\\example\\plan.txt',
  'an email address':'person@example.com','a web address':'https://example.com/a?b=1','an IPv4 address':'192.0.2.17',
  'a MAC address':'02:00:5e:10:00:01','a host name':'studio.example.net','a serial number':'ZX81QWERTY12',
  'a dotted telephone number':'555.010.0199','a plain word':'banana','a word that looks like a slug':'made-up-slug'}
const optionalKeys=[[/^series\[\d+\]$/,['call','part','delays','unknown']],
  [/^series\[\d+\]\.fixture\.sizes$/,['characters','lines','turns','mediaBytes']],
  [/^missing\[\d+\]$/,['case','surface','profile','store']]]
const isOptional=(owner,key)=>optionalKeys.some(([pattern,keys])=>pattern.test(placeOf(owner))&&keys.includes(key))

describe('validate',()=>{
  const onRecord=edit=>()=>record.validate(smallReranked(edit))
  const asIs=edit=>()=>record.validate(smallWith(edit))

  test('accepts the small record',()=>{
    record.validate(small)
  })

  test('accepts the made-up record of a pass and of a smoke run',()=>{
    record.validate(passRecord)
    record.validate(smokeRecord)
  })

  test('refuses every planted string in place of every leaf, as text, in an array and in an object, and never repeats it',()=>{
    assert.equal(typeof record.validate,'function')
    const problems=[]
    for(const path of walk(small).leaves){
      // A leaf inside a list of numbers may be named by the list or by its own number in it.
      const place=placeOf(typeof path.at(-1)==='number'?path.slice(0,-1):path)
      const texts={...planted,'its own value and a newline':String(at(small,path))+'\n'}
      for(const [kind,text] of Object.entries(texts)){
        // The value before the newline is an allowed one, so a message may hold it in some other line.
        const hidden=kind==='its own value and a newline'?[]:[text]
        for(const [form,value] of [['',text],[' in an array',[text]],[' in an object',{note:text}]]){
          const why=notRefused(()=>record.validate(put(small,path,value)),place,hidden)
          if(why) problems.push(placeOf(path)+' replaced by '+kind+form+': '+why)
        }
      }
    }
    assertNone(problems)
  })

  test('refuses a field the format does not list in every object, constructor and __proto__ too, and never repeats its name',()=>{
    assert.equal(typeof record.validate,'function')
    const problems=[]
    for(const path of walk(small).objects) for(const name of ['plantedField','constructor','__proto__']){
      // JSON.parse makes __proto__ a field of its own. An assignment would set the prototype and add no field.
      const marked=JSON.stringify(put(small,path,{...at(small,path),plantedField:1}))
      const changed=JSON.parse(marked.replace('"plantedField"',JSON.stringify(name)))
      assert.ok(Object.hasOwn(at(changed,path),name),'the test did not add the field')
      const why=notRefused(()=>record.validate(changed),placeOf(path),[name])
      if(why) problems.push((placeOf(path)||'the record')+' with '+name+': '+why)
    }
    assertNone(problems)
  })

  test('refuses every required field that is absent',()=>{
    assert.equal(typeof record.validate,'function')
    const problems=[]
    for(const owner of walk(small).objects) for(const key of Object.keys(at(small,owner))){
      if(isOptional(owner,key)) continue
      const why=notRefused(()=>record.validate(drop(small,[...owner,key])),placeOf(owner))
      if(why) problems.push(placeOf([...owner,key])+' removed: '+why)
    }
    assertNone(problems)
  })

  test('refuses a required field that the object only inherits',()=>{
    assert.equal(notRefused(()=>record.validate({...small,build:Object.create(small.build)}),'build'),null)
  })

  test('refuses a list that carries the fields of an object',()=>{
    assert.equal(notRefused(()=>record.validate({...small,build:Object.assign([],small.build)}),'build'),null)
  })

  // A hole in the samples ranks last, so rank gives undefined for max.
  test('counts a ranked figure whose value is undefined as absent',()=>{
    assert.equal(notRefused(()=>record.validate(smallReranked(r=>{delete r.series[plainAt].samples[4]})),'series[0]'),null)
  })

  test('counts an optional field whose value is undefined as absent',()=>{
    record.validate(smallWith(r=>{
      r.series[plainAt].delays=undefined
      r.missing[1].store=undefined
    }))
  })

  for(const [behaviour,rows] of Object.entries(sharedRefusals)){
    test('refuses '+behaviour,()=>assertAllRefused(rows.map(([what,edit,place,hidden])=>[what,onRecord(edit),place,hidden])))
  }

  test('accepts what rules 4 and 9 to 12 allow',()=>assertAllAccepted(sharedAccepted.map(([what,edit])=>[what,onRecord(edit)])))

  test('refuses a ranked figure that is not what rank gives (rule 7)',()=>assertAllRefused([
    ['a p50 changed by hand',asIs(r=>{r.series[plainAt].p50=2}),'series[0]'],
    ['a max changed by hand',asIs(r=>{r.series[partAt].max+=1}),'series[1]'],
    ['an n changed by hand',asIs(r=>{r.series[plainAt].n=6}),'series[0]'],
    ['a p95 below 40 ranked values',asIs(r=>{r.series[plainAt].p95=1}),'series[0]'],
    ['over-limit where a sample ranks',asIs(r=>{r.series[plainAt].max='over-limit'}),'series[0]']]))

  test('holds one fixture to one size within each module only (rule 9)',()=>{
    record.validate(smallReranked(greetingSizedByModule))
  })

  test('refuses a fixed row that is not exactly the one on the list (rule 10)',()=>assertAllRefused([
    ['with a surface',asIs(r=>{r.missing[0].surface='portal-web'}),'missing[0]'],
    ['with another need',asIs(r=>{r.missing[0].need='mac-app'}),'missing[0]'],
    ['under another phrase',asIs(r=>{r.missing[0].phrase='tool-calls'}),'missing[0]']]))

  test('accepts each of the 14 fixed rows',()=>{
    record.validate(smallWith(r=>{r.missing=structuredClone(fixedRows)}))
  })

  test('ties runtime.browser and profiles to the stage notes (rule 13)',()=>assertAllRefused([
    ['no browser beside stage notes',asIs(r=>{r.runtime.browser=null}),'runtime.browser'],
    ['a browser the stage notes do not name',asIs(r=>{r.runtime.browser.name='chromium'}),'runtime.browser'],
    ['a browser with no stage notes',asIs(r=>{r.stages=[]}),'runtime.browser'],
    ['no profiles beside stage notes',asIs(r=>{r.profiles=null}),'profiles'],
    ['a profile left out',asIs(r=>{delete r.profiles.constrained}),'profiles'],
    ['a fourth profile',asIs(r=>{r.profiles.tablet=structuredClone(r.profiles.none)}),'profiles',['tablet']],
    ['a profile with no touch',asIs(r=>{delete r.profiles.none.touch}),'profiles.none'],
    ['a viewport of one number',asIs(r=>{r.profiles.none.viewport=[1220]}),'profiles.none.viewport']]))

  test('holds the expected values of a portal stage note to its profile in the record (rule 13)',()=>assertAllRefused([
    ['a slow-mobile note with the expected values of none',asIs(r=>{
      r.stages[limitedPortalNote].control=structuredClone(r.stages[plainPortalNote].control)
    }),'stages[2]'],
    ['a profile whose round trip is not the note\'s',asIs(r=>{r.profiles['slow-mobile'].rttMs=200}),'stages[2]'],
    ['a profile whose cpu is not the note\'s',asIs(r=>{r.profiles['slow-mobile'].cpuSlowdown=6}),'stages[2]'],
    ['a profile none whose round trip is not the note\'s',asIs(r=>{r.profiles.none.rttMs=5}),'stages[1].control.rttMs'],
    ['a profile whose rate down is not the note\'s',asIs(r=>{r.profiles['slow-mobile'].downKbps=1700}),
      'stages[2].control.downKbps'],
    ['a profile whose rate up is not the note\'s',asIs(r=>{r.profiles['slow-mobile'].upKbps=800}),'stages[2].control.upKbps']]))

  test('accepts a record with no stage notes, with profiles or without',()=>assertAllAccepted([
    ['browser and profiles null',asIs(r=>Object.assign(r,{stages:[],profiles:null,runtime:{...r.runtime,browser:null}}))],
    ['browser null and profiles kept',asIs(r=>Object.assign(r,{stages:[],runtime:{...r.runtime,browser:null}}))]]))

  test('refuses text that is close to a pattern but not it',()=>assertAllRefused([
    ['a commit in upper case',asIs(r=>{r.build.commit='1A'.repeat(20)}),'build.commit'],
    ['a commit of 39 digits',asIs(r=>{r.build.commit='1a'.repeat(20).slice(1)}),'build.commit'],
    ['assets of 15 digits',asIs(r=>{r.build.assets='2b'.repeat(8).slice(1)}),'build.assets'],
    ['a harness hash of 63 digits',asIs(r=>{r.build.harness='3c'.repeat(32).slice(1)}),'build.harness'],
    ['an app version with a leading zero',asIs(r=>{r.build.app='01.2.3'}),'build.app'],
    ['an app version of two groups',asIs(r=>{r.build.app='1.2'}),'build.app'],
    ['an app version whose first group has three digits',asIs(r=>{r.build.app='100.1.1'}),'build.app'],
    ['a Node version of two groups',asIs(r=>{r.runtime.node='26.13'}),'runtime.node'],
    ['a browser version whose second group is not 0',asIs(r=>setBrowser(r,{version:'131.1.6778.33'})),'runtime.browser.version'],
    ['a browser version of three groups',asIs(r=>setBrowser(r,{version:'131.0.6778'})),'runtime.browser.version'],
    ['a browser off the list',asIs(r=>setBrowser(r,{name:'firefox'})),'runtime.browser.name',['firefox']],
    ['a chip with another ending',asIs(r=>{r.machine.chip='Apple M4 Mega'}),'machine.chip',['Mega']],
    ['a chip number of three digits',asIs(r=>{r.machine.chip='Apple M123'}),'machine.chip'],
    ['an os of one group',asIs(r=>{r.machine.os='macOS 26'}),'machine.os'],
    ['an os of four groups',asIs(r=>{r.machine.os='macOS 26.2.1.1'}),'machine.os'],
    ['a power source off the list',asIs(r=>{r.machine.power='ups'}),'machine.power'],
    ['memory that is not whole',asIs(r=>{r.machine.memoryGB=48.5}),'machine.memoryGB'],
    ['a pass below 0',asIs(r=>{r.run.pass=-1}),'run.pass'],
    ['a pass that is not whole',asIs(r=>{r.run.pass=1.5}),'run.pass'],
    ['a load of two figures',asIs(r=>{r.run.loadBefore=[1.42,1.6]}),'run.loadBefore'],
    ['30 February',asIs(r=>{r.run.date='2026-02-30T03:10:22.000Z'}),'run.date'],
    ['a date without milliseconds',asIs(r=>{r.run.date='2026-12-24T03:10:22Z'}),'run.date'],
    ['a date with an offset',asIs(r=>{r.run.date='2026-12-24T03:10:22.000+00:00'}),'run.date'],
    ['another version of the format',asIs(r=>{r.version=2}),'version'],
    ['a clock reading as a clock error',asIs(r=>{r.stages[desktopNote].clockErrorMs=1766545822000}),'stages[0].clockErrorMs'],
    ['a request count that is not whole',asIs(r=>{r.stages[desktopNote].page.requests=1.5}),'stages[0].page.requests'],
    ['a commit of 41 digits',asIs(r=>{r.build.commit='1a'.repeat(20)+'1'}),'build.commit'],
    ['assets of 17 digits',asIs(r=>{r.build.assets='2b'.repeat(8)+'2'}),'build.assets'],
    ['a harness hash of 65 digits',asIs(r=>{r.build.harness='3c'.repeat(32)+'3'}),'build.harness'],
    ['an app version whose last group has four digits',asIs(r=>{r.build.app='0.9.1234'}),'build.app'],
    ['an app version with a leading zero in a later group',asIs(r=>{r.build.app='0.09.2'}),'build.app'],
    ['an os with no space',asIs(r=>{r.machine.os='macOS26.2'}),'machine.os'],
    ['a chip number of 0',asIs(r=>{r.machine.chip='Apple M0'}),'machine.chip'],
    ['a chip in a list',asIs(r=>{r.machine.chip=['Apple M4']}),'machine.chip'],
    ['a browser version whose first group has one digit',asIs(r=>setBrowser(r,{version:'1.0.6778.33'})),
      'runtime.browser.version'],
    ['a browser version whose third group has three digits',asIs(r=>setBrowser(r,{version:'131.0.677.33'})),
      'runtime.browser.version'],
    ['a browser version whose third group has six digits',asIs(r=>setBrowser(r,{version:'131.0.677800.33'})),
      'runtime.browser.version'],
    ['a browser version whose last group has four digits',asIs(r=>setBrowser(r,{version:'131.0.6778.3333'})),
      'runtime.browser.version'],
    ['0 for a flag',asIs(r=>{r.machine.lowPower=0}),'machine.lowPower'],
    ['1 for a flag',asIs(r=>{r.build.clean=1}),'build.clean'],
    ['a load of four figures',asIs(r=>{r.run.loadBefore=[1.42,1.6,1.71,1.8]}),'run.loadBefore'],
    ['a year of six digits',asIs(r=>{r.run.date='+012026-12-24T03:10:22.000Z'}),'run.date'],
    ['a viewport that is not whole',asIs(r=>{r.profiles.none.viewport=[1220.5,870]}),'profiles.none.viewport']]))

  test('accepts every form a pattern allows',()=>assertAllAccepted([
    ['a chip with no ending',asIs(r=>{r.machine.chip='Apple M2'})],
    ['a chip of two digits with Max',asIs(r=>{r.machine.chip='Apple M10 Max'})],
    ['an Ultra chip',asIs(r=>{r.machine.chip='Apple M3 Ultra'})],
    ['an os of three groups',asIs(r=>{r.machine.os='macOS 15.7.3'})],
    ['an app version with three digits in a later group',asIs(r=>{r.build.app='10.0.999'})],
    ['battery power',asIs(r=>{r.machine.power='battery'})],
    ['the browser chromium',asIs(r=>setBrowser(r,{name:'chromium',headless:false}))],
    ['pass 0',asIs(r=>{r.run.pass=0})],
    ['a clock error that is not whole',asIs(r=>{r.stages[desktopNote].clockErrorMs=2.5})]]))
})

// A changed copy of a record that shares every series it does not change, so the full record is not copied each time.
function without(base,gone){
  const series=base.series.filter(s=>!gone(s))
  if(series.length===base.series.length) throw new Error('the made-up record has no such series to remove')
  return {...base,series}
}
function replacing(base,pick,edit){
  let touched=0
  const series=base.series.map(s=>{
    if(!pick(s)) return s
    touched++
    return rerank(edited(s,edit))
  })
  if(!touched) throw new Error('the made-up record has no such series to change')
  return {...base,series}
}
const withRow=(base,row)=>({...base,missing:[...base.missing,row]})
// The record with one more series: a changed copy of one it holds.
const withSeries=(base,s,edit)=>({...base,series:[...base.series,rerank(edited(s,edit))]})
const entryOf=(result,phrase)=>result.phrases.find(entry=>entry.phrase===phrase)
const shortOf=(result,phrase)=>entryOf(result,phrase).short
const emptied=s=>{
  Object.assign(s,{samples:[],attempts:0})
  delete s.delays
}
const madeUnknown=s=>{
  emptied(s)
  Object.assign(s,{discarded:0,unknown:true})
}
// The attempts stay as they are: the samples that go are counted as dropped or refused.
const leftOut=(samples,harnessDrops,refused)=>s=>{
  Object.assign(s,{samples:s.samples.slice(0,samples),harnessDrops,refused})
  if(s.delays) s.delays=s.delays.slice(0,samples)
}
const allOverLimit=s=>Object.assign(s,{samples:[],delays:[],overLimit:s.attempts})
// At most 39 samples stay, so the series has no p95. A series of fewer than 40 attempts is left as it is.
const fewRanked=s=>{
  if(s.attempts>=40) leftOut(39,s.attempts-39,0)(s)
}
const noDelays=s=>{delete s.delays}
// The first n samples stay and the series has n attempts.
const cutTo=n=>s=>{
  leftOut(n,0,0)(s)
  s.attempts=n
}
const rowKey=row=>['phrase','part','need','case','surface','profile','store'].map(key=>row[key]??'').join(' | ')
const rowKeys=rows=>rows.map(rowKey).sort()
const wholeKeys=list=>list.map(item=>[item.kind,item.name,item.module??''].join(' | ')).sort()
const inModule=(module,test)=>s=>moduleOf(s.case)===module&&test(s)

describe('check',()=>{
  test('finds all 226 required cells of the made-up pass record, counted by phrase, and passes it',()=>{
    const result=record.check(passRecord)
    assert.deepEqual(result.phrases.map(entry=>[entry.phrase,entry.needed,entry.found,entry.short]),
      phraseNames.map(phrase=>[phrase,cellsByPhrase[phrase],cellsByPhrase[phrase],[]]))
    assert.equal(result.phrases.reduce((sum,entry)=>sum+entry.found,0),226)
    assert.equal(result.passed,true)
  })

  test('finds all 226 required cells of the made-up smoke record, which is short only for being a smoke run',()=>{
    const result=record.check(smokeRecord)
    assert.deepEqual(result.phrases.map(entry=>[entry.phrase,entry.needed,entry.found]),
      phraseNames.map(phrase=>[phrase,cellsByPhrase[phrase],cellsByPhrase[phrase]]))
    assert.deepEqual(result.phrases.filter(entry=>entry.short.length).map(entry=>entry.phrase),['named-conditions'])
    assert.deepEqual([...shortOf(result,'named-conditions')].sort(),
      ['a smoke run is never a full record','the attempts are not those of a full pass'])
    assert.equal(result.passed,false)
  })

  test('gives each phrase words of its own',()=>{
    const words=record.check(passRecord).phrases.map(entry=>entry.words)
    assert.ok(words.every(text=>typeof text==='string'&&text.length>0))
    assert.equal(new Set(words).size,8)
  })

  test('lists the cut rows, the fixed rows and each listed thing that has no series and that a cut names',()=>{
    const result=record.check(passRecord)
    assert.deepEqual(rowKeys(result.cuts),rowKeys(moduleCuts))
    assert.deepEqual(rowKeys(result.fixed),rowKeys(fixedRows))
    assert.deepEqual(wholeKeys(result.whole),
      ['case | scheduled-greeting | ','fixture | paragraph-100k | ','measure | queue-ms | turn.js'])
    assert.deepEqual(result.standIns,[])
  })

  test('throws a FormatError for a record the format refuses',()=>{
    assert.equal(notRefused(()=>record.check(smallWith(r=>{r.version=2})),'version'),null)
  })

  test('names the phrase and the cell of each of the 226 required cells when that cell alone has no series',()=>{
    assert.equal(typeof record.check,'function')
    const problems=[]
    for(const cell of requiredCells){
      const name=cellName(cell),result=record.check(without(passRecord,s=>fills(cell,s)))
      const entry=entryOf(result,cell.phrase)
      if(result.passed!==false) problems.push(name+': the record passed')
      else if(!entry.short.includes('no series: '+name)) problems.push(name+': no line for it under '+cell.phrase)
      else if(entry.found!==entry.needed-1) problems.push(name+': '+entry.found+' cells found of '+entry.needed)
    }
    assertNone(problems)
  })

  test('does not take the series of one model call for the required cell of the whole attempt',()=>{
    const cell=cellNamed('transport-bytes greeting-native warm first small complete')
    assert.ok(passRecord.series.some(s=>s.call===1&&fills(cell,{...s,call:undefined})),'the made-up record holds the call series')
    const result=record.check(without(passRecord,s=>fills(cell,s)))
    assert.ok(shortOf(result,'first-turn-cost').includes('no series: transport-bytes greeting-native warm first small complete'))
    assert.equal(entryOf(result,'first-turn-cost').found,75)
  })

  test('does not take a cut row for a required cell of editor input',()=>{
    const row={phrase:'editor-input-latency',part:'key-to-paint-ms',need:'not-run',case:'typing-start'}
    const result=record.check(withRow(without(passRecord,s=>s.case==='typing-start'),row))
    assert.equal(result.passed,false)
    assert.equal(entryOf(result,'editor-input-latency').found,24)
    assert.ok(shortOf(result,'editor-input-latency')
      .includes('no series: key-to-paint-ms typing-start desktop-web none first none note-1k small complete'))
  })

  test('does not take a cut row for a required cell of time to first output',()=>{
    const row={phrase:'time-to-first-output',part:'first-output-ms',need:'harness-limit'}
    const result=record.check(withRow(without(passRecord,s=>s.measure==='first-output-ms'),row))
    assert.equal(result.passed,false)
    assert.equal(entryOf(result,'time-to-first-output').found,8)
    assert.ok(shortOf(result,'time-to-first-output')
      .includes('no series: first-output-ms first-message desktop-web none warm first small scripted-0 complete'))
  })

  test('says once for each phrase that a module gave no series, in place of a line for each cell',()=>{
    const noNotes=record.check(without(passRecord,inModule('notes.js',()=>true)))
    assert.deepEqual(shortOf(noNotes,'editor-input-latency'),['notes.js gave no series, so 36 cells are not there'])
    assert.deepEqual(shortOf(noNotes,'save-latency'),['notes.js gave no series, so 48 cells are not there'])
    assert.ok(shortOf(noNotes,'slow-networks').includes('notes.js gave no series, so 27 cells are not there'))
    assert.equal(entryOf(noNotes,'editor-input-latency').found,0)
    assert.equal(noNotes.passed,false)
    const noTurn=record.check(without(passRecord,inModule('turn.js',()=>true)))
    assert.deepEqual(shortOf(noTurn,'retries-and-background'),['turn.js gave no series, so 4 cells are not there'])
    assert.ok(shortOf(noTurn,'first-turn-cost').includes('turn.js gave no series, so 76 cells are not there'))
    assert.ok(shortOf(noTurn,'tool-calls').includes('turn.js gave no series, so 15 cells are not there'))
  })

  // Each row: the reason the plan fixes, what the one series of the cell is like, the cell, the change and the phrase.
  const warmAdded='luma-added-ms first-message portal-web none warm first small scripted-0 complete'
  const warmFirst='first-output-ms first-message desktop-web none warm first small scripted-0 complete'
  const typedKeys='key-to-paint-ms typing-middle desktop-web none first none note-1k small complete'
  const reasons=[
    ['an empty series','has no ranked value','tool-steps machine-task first small complete',emptied,'tool-calls'],
    ['no finished sample','ran over the limit in every attempt',warmFirst,allOverLimit,'time-to-first-output'],
    ['no finished sample','is a part that is not marked unknown and ran over the limit in every attempt',
      'assembled-bytes/guidance greeting-native warm first small complete',allOverLimit,'first-turn-cost'],
    ['12 attempts of 50','has 12 attempts of the 50 planned',warmAdded,cutTo(12),'time-to-first-output'],
    ['no p95','has 50 attempts, 11 of them dropped',warmAdded,leftOut(39,11,0),'time-to-first-output'],
    ['no model times','has no delays','first-output-ms first-message desktop-web none cold first small complete',
      s=>{delete s.delays},'time-to-first-output'],
    ['an empty series','is marked unknown and is not a part','calls greeting-native warm first small complete',madeUnknown,
      'first-turn-cost'],
    ['199 attempts of 200','has 199 keys of the 200 planned',typedKeys,cutTo(199),'editor-input-latency'],
    ['49 attempts of 50','is of greeting-in-text and has 49 attempts of the 50 planned',
      'calls greeting-in-text warm first small complete',cutTo(49),'first-turn-cost'],
    ['49 attempts of 50','has 49 saves of the 50 planned','save-total-ms save-auto desktop-web none first note-1k small complete',
      cutTo(49),'save-latency'],
    ['9 attempts of 10','is cold and has 9 attempts of the 10 planned',
      'first-output-ms first-message desktop-web none cold first small complete',cutTo(9),'time-to-first-output'],
    ['4 attempts of 5','has 4 attempts of the 5 planned','tool-steps machine-task first small complete',cutTo(4),'tool-calls'],
    ['no p95','of keys has 39 ranked values',typedKeys,fewRanked,'editor-input-latency'],
    ['no p95','of keys on slow-mobile has 39 ranked values',
      'key-to-paint-ms typing-middle portal-web slow-mobile first note-1k small complete',fewRanked,'slow-networks'],
    ['no p95','of keys inside a save has 39 ranked values',
      'key-to-paint-ms typing-in-save portal-web constrained first save note-266k small complete',fewRanked,'slow-networks'],
    ['an empty series','is of typing-in-save and has no key in a save, whatever the other keys show',
      'key-to-paint-ms typing-in-save portal-web constrained first save note-266k small complete',emptied,'slow-networks'],
    ['no p95','on a constrained portal has 39 ranked values',
      'luma-added-ms first-message portal-web constrained warm first small scripted-spread complete',fewRanked,'slow-networks'],
    ['no model times','is warm and has no delays',warmFirst,noDelays,'time-to-first-output'],
    ['no model times','is warm on a constrained portal and has no delays',
      'first-output-ms first-message portal-web constrained warm first small scripted-spread complete',noDelays,'slow-networks'],
    ['no model times','is cold on slow-mobile and has no delays',
      'first-output-ms first-message portal-web slow-mobile cold first small complete',noDelays,'slow-networks']]
  for(const [reason,how,name,change,phrase] of reasons){
    test('gives the reason "'+reason+'" for a required cell whose series '+how,()=>{
      const cell=cellNamed(name)
      const result=record.check(replacing(passRecord,s=>fills(cell,s),change))
      assert.ok(shortOf(result,phrase).includes(reason+': '+name),shortOf(result,phrase).join('\n'))
      assert.equal(entryOf(result,phrase).found,cellsByPhrase[phrase]-1)
      assert.equal(result.passed,false)
    })
  }

  test('takes a p95 that reads over-limit beside finished samples for its required cell',()=>{
    const result=record.check(replacing(passRecord,s=>fills(cellNamed(warmFirst),s),s=>{
      leftOut(47,0,0)(s)
      s.overLimit=3
    }))
    assert.equal(entryOf(result,'time-to-first-output').found,14)
    assert.equal(result.passed,true)
  })

  test('takes a case of the few kind in the cold state with the attempts planned for few',()=>{
    const cell=cellNamed('tool-steps machine-task first small complete')
    const result=record.check(replacing(passRecord,s=>fills(cell,s),s=>{s.state='cold'}))
    assert.equal(entryOf(result,'tool-calls').found,15)
    assert.equal(result.passed,true)
  })

  test('asks for a p95 where the plan of the kind is exactly 40',()=>{
    const planned={...passRecord,run:{...passRecord.run,attempts:{...plans.pass,turns:40}}}
    const result=record.check(replacing(planned,s=>fills(cellNamed(warmAdded),s),s=>{
      cutTo(40)(s)
      leftOut(38,2,0)(s)
    }))
    assert.ok(shortOf(result,'time-to-first-output').includes('no p95: '+warmAdded),shortOf(result,'time-to-first-output').join('\n'))
  })

  test('asks no p95 of a required cell that names none',()=>{
    const cell=cellNamed('sign-in-reads first-message portal-web none warm first small scripted-0 complete')
    const held=passRecord.series.find(s=>fills(cell,s))
    const result=record.check(replacing(passRecord,s=>s===held,leftOut(39,11,0)))
    assert.deepEqual(shortOf(result,'time-to-first-output'),['11 of 50 attempts left out: '+seriesName(held)])
    assert.equal(entryOf(result,'time-to-first-output').found,14)
  })

  test('gives a required cell the reason of its series with the most attempts',()=>{
    const held=passRecord.series.find(s=>fills(cellNamed(warmAdded),s))
    const result=record.check(withSeries(replacing(passRecord,s=>s===held,cutTo(12)),held,s=>{
      s.route='portal-direct'
      cutTo(30)(s)
    }))
    const lines=shortOf(result,'time-to-first-output').filter(line=>line.endsWith(': '+warmAdded))
    assert.deepEqual(lines,['30 attempts of 50: '+warmAdded])
  })

  test('keeps a required cell that one series fills beside a series with more attempts that does not',()=>{
    const held=passRecord.series.find(s=>fills(cellNamed(warmAdded),s))
    const result=record.check(withSeries(passRecord,held,s=>{
      s.route='portal-direct'
      s.samples.push(...s.samples.slice(0,10))
      s.attempts=60
      delete s.delays
    }))
    assert.equal(entryOf(result,'time-to-first-output').found,14)
    assert.equal(result.passed,true)
  })

  test('takes an unknown part of assembled-bytes for its required cell',()=>{
    const cell=cellNamed('assembled-bytes/media greeting-native warm first small complete')
    const result=record.check(replacing(passRecord,s=>fills(cell,s),madeUnknown))
    assert.equal(entryOf(result,'first-turn-cost').found,76)
    assert.equal(result.passed,true)
  })

  const savedTotal=s=>s.case==='save-shortcut'&&s.surface==='desktop-web'&&s.fixture.name==='note-1k'&&s.fixture.store==='small'
  const leftOutCells=[['a required cell','save-total-ms'],['a cell that is not required','save-payload-bytes']]
  for(const [which,measure] of leftOutCells){
    const pick=s=>savedTotal(s)&&s.measure===measure
    test('fails '+which+' with 6 of 50 attempts left out',()=>{
      const result=record.check(replacing(passRecord,pick,leftOut(44,4,2)))
      const line='6 of 50 attempts left out: '+measure+
        ' save-shortcut desktop-web note-editor none warm first none note-1k small none complete'
      assert.ok(shortOf(result,'save-latency').includes(line),shortOf(result,'save-latency').join('\n'))
      assert.equal(result.passed,false)
    })

    test('passes '+which+' with 5 of 50 attempts left out, exactly a tenth',()=>{
      const result=record.check(replacing(passRecord,pick,leftOut(45,3,2)))
      assert.deepEqual(shortOf(result,'save-latency'),[])
      assert.equal(result.passed,true)
    })
  }

  const portalCalls=s=>s.case==='first-message'&&s.measure==='calls'&&s.surface==='portal-web'&&s.model==='scripted-0'
  test('refuses a record in which first-message on the portal and greeting-native differ in calls',()=>{
    const result=record.check(replacing(passRecord,portalCalls,s=>{s.samples=s.samples.map(()=>2)}))
    assert.ok(shortOf(result,'time-to-first-output').includes('first-message on the portal and greeting-native differ in calls'))
    assert.equal(result.passed,false)
  })

  test('does not hold first-message on the desktop page to the calls of greeting-native',()=>{
    const desktopCalls=s=>s.case==='first-message'&&s.measure==='calls'&&s.surface==='desktop-web'
    assert.equal(record.check(replacing(passRecord,desktopCalls,s=>{s.samples=s.samples.map(()=>2)})).passed,true)
  })

  const callsDiffer='first-message on the portal and greeting-native differ in calls'
  const nativeCalls=s=>s.case==='greeting-native'&&s.measure==='calls'&&s.state==='warm'
  test('refuses a record in which greeting-native holds a number of calls that first-message on the portal lacks',()=>{
    const result=record.check(replacing(passRecord,nativeCalls,s=>{s.samples[0]=2}))
    assert.ok(shortOf(result,'time-to-first-output').includes(callsDiffer))
    assert.equal(result.passed,false)
  })

  test('refuses a record in which the two hold as many numbers of calls and not the same ones',()=>{
    const everyPortal=s=>s.case==='first-message'&&s.measure==='calls'&&s.surface==='portal-web'
    const result=record.check(replacing(passRecord,everyPortal,s=>{s.samples=s.samples.map(()=>2)}))
    assert.ok(shortOf(result,'time-to-first-output').includes(callsDiffer))
    assert.equal(result.passed,false)
  })

  const besideFirst=[['a retry',{attempt:'retry'}],['a failed attempt',{route:'portal-direct',outcome:'failed'}]]
  for(const [what,change] of besideFirst) test('does not hold the calls of '+what+' of greeting-native to first-message',()=>{
    const more=s=>Object.assign(s,change,{samples:s.samples.map(()=>2)})
    const result=record.check(withSeries(passRecord,passRecord.series.find(nativeCalls),more))
    assert.deepEqual(shortOf(result,'time-to-first-output'),[])
    assert.equal(result.passed,true)
  })

  test('does not compare the calls when only one of turn.js and first-output.js gave series',()=>{
    const noPages=record.check(without(passRecord,inModule('first-output.js',()=>true)))
    assert.deepEqual(shortOf(noPages,'time-to-first-output'),['first-output.js gave no series, so 14 cells are not there'])
    const noTurn=record.check(without(passRecord,inModule('turn.js',()=>true)))
    assert.deepEqual(shortOf(noTurn,'time-to-first-output'),[])
  })

  const finding=(edit,base=passRecord)=>({...base,findings:[edited(base.findings[0],edit)]})
  const leaveOut=name=>f=>{f.cases=f.cases.filter(other=>other!==name)}
  const firstInput=name=>s=>s.case===name&&s.measure==='meter-fallback-input'&&s.attempt==='first'
  const assertPasses=given=>{
    const result=record.check(given)
    assert.deepEqual(result.phrases.flatMap(entry=>entry.short),[])
    assert.equal(result.passed,true)
  }

  test('refuses a record with no greeting-13k finding',()=>{
    const result=record.check({...passRecord,findings:[]})
    assert.ok(shortOf(result,'first-turn-cost').includes('no greeting-13k finding'))
    assert.equal(result.passed,false)
  })

  test('refuses a greeting-13k finding that names a case with no series',()=>{
    const result=record.check(finding(f=>f.cases.push('scheduled-greeting')))
    assert.deepEqual(shortOf(result,'first-turn-cost'),
      ['the greeting-13k finding names a case with no series: scheduled-greeting'])
    assert.equal(result.passed,false)
  })

  const outside=[
    ['largest','greeting-all-tools',()=>{}],
    ['reached','greeting-learning',f=>Object.assign(f,{result:'named',largest:{case:'greeting-all-tools',input:13000},
      reached:[{case:'greeting-learning',input:13000}]})],
    ['sized','greeting-tool-rounds',()=>{}],
    ['paths','greeting-agent-report',()=>{}]]
  for(const [field,name,change] of outside) test('refuses a finding that names a case outside its own cases in '+field,()=>{
    const result=record.check(finding(f=>{
      change(f)
      leaveOut(name)(f)
    }))
    assert.ok(shortOf(result,'first-turn-cost').includes('the greeting-13k finding names a case outside its cases: '+name),
      shortOf(result,'first-turn-cost').join('\n'))
    assert.equal(result.passed,false)
  })

  const untried=[['a greeting case','greeting-native',()=>{}],['a sized case','greeting-tool-rounds',f=>f.sized.pop()]]
  for(const [what,name,change] of untried) test('refuses a finding whose cases leaves out '+what+' that has an input',()=>{
    const result=record.check(finding(f=>{
      change(f)
      leaveOut(name)(f)
    }))
    assert.deepEqual(shortOf(result,'first-turn-cost'),['the greeting-13k finding leaves out a case that has an input: '+name])
    assert.equal(result.passed,false)
  })

  test('lets a finding leave out a greeting case that has no input, and name a case that is no greeting case',()=>{
    assertPasses(finding(f=>{
      leaveOut('greeting-rate-limited')(f)
      f.cases.push('machine-task')
    }))
  })

  const differs=field=>'the greeting-13k finding differs from the series of the record in '+field
  const inputsOf=(base,name,samples)=>replacing(base,firstInput(name),s=>{s.samples=samples})
  const reachedTwice=inputsOf(inputsOf(passRecord,'greeting-all-tools',same(5,12900)),'greeting-few-tools',same(5,12500))
  const twoReached=[{case:'greeting-few-tools',input:12500},{case:'greeting-all-tools',input:12900}]
  const nameTwo=f=>Object.assign(f,{result:'named',largest:{case:'greeting-all-tools',input:12900},reached:twoReached})
  const unlikeSeries=[
    ['a largest input of another figure','largest',finding(f=>{f.largest.input=11241})],
    ['another case as the largest','largest',finding(f=>{f.largest.case='greeting-long-history'})],
    ['an empty reached beside a case that reached 12,500','reached',
      finding(f=>Object.assign(f,{result:'not-reproduced',reached:[]}),finding(nameTwo,reachedTwice))],
    ['one of two reached cases','reached',finding(f=>f.reached.shift(),finding(nameTwo,reachedTwice))],
    ['its reached cases in another order','reached',finding(f=>f.reached.reverse(),finding(nameTwo,reachedTwice))],
    ['a sized input of another figure','sized',finding(f=>{f.sized[0].input=14311})],
    ['a sized case left out','sized',finding(f=>f.sized.pop())],
    ['its sized cases in another order','sized',finding(f=>f.sized.reverse())]]
  for(const [what,field,changed] of unlikeSeries) test('refuses a finding with '+what,()=>{
    const result=record.check(changed)
    assert.deepEqual(shortOf(result,'first-turn-cost'),[differs(field)])
    assert.equal(result.passed,false)
  })

  test('takes a finding that names every case from 12,500 upward in the order of the turn cases',()=>{
    assertPasses(finding(nameTwo,reachedTwice))
  })

  test('takes a finding for the series it names, whatever the order of its cases and of the fields of an input',()=>{
    assertPasses(finding(f=>{
      f.cases.reverse()
      f.largest={input:11240,case:'greeting-all-tools'}
    }))
  })

  test('takes 12,499 for a case that did not reach the figure',()=>{
    assertPasses(finding(f=>{f.largest.input=12499},inputsOf(passRecord,'greeting-all-tools',same(5,12499))))
  })

  test('refuses a record in which largest is null, also when no case that counts has an input',()=>{
    const noLargest='the greeting-13k finding has no largest case',setNull=finding(f=>{f.largest=null})
    assert.deepEqual(shortOf(record.check(setNull),'first-turn-cost'),[noLargest,differs('largest')])
    const bare=without(setNull,s=>firstInput(s.case)(s)&&s.case.startsWith('greeting-')&&!sizedCases.includes(s.case))
    const result=record.check(bare)
    assert.deepEqual(shortOf(result,'first-turn-cost'),[noLargest])
    assert.equal(result.passed,false)
  })

  test('names the case that comes first on the list of turn cases when two share the largest input',()=>{
    const tied=inputsOf(passRecord,'greeting-few-tools',same(5,11240))
    assertPasses(finding(f=>{f.largest.case='greeting-few-tools'},tied))
    assert.deepEqual(shortOf(record.check(tied),'first-turn-cost'),[differs('largest')])
  })

  test('never lets a sized case change the result or be the largest, whatever its input',()=>{
    assertPasses(finding(f=>{f.sized[0].input=90000},inputsOf(passRecord,'greeting-universe-always',same(5,90000))))
  })

  const fewTools=passRecord.series.find(firstInput('greeting-few-tools'))
  const anywhere={
    'another surface and profile':{surface:'portal-web',profile:'slow-mobile'},'another state':{state:'cold'},
    'another model':{model:'scripted-spread'},'another fixture':{fixture:fixtureOf('history-long','large')},
    'another outcome':{route:'portal-direct',outcome:'failed'}}
  for(const [what,change] of Object.entries(anywhere)) test('takes the largest sample of a case from a series of '+what,()=>{
    const more=withSeries(passRecord,fewTools,s=>Object.assign(s,change,{samples:[4105,11900,4105,4105,4105]}))
    assertPasses(finding(f=>{f.largest={case:'greeting-few-tools',input:11900}},more))
  })

  const elsewhere={'a retry':{attempt:'retry'},'a background attempt':{attempt:'background'},'a child':{attempt:'child'},
    'one model call':{call:1},'the measure estimated-input':{measure:'estimated-input',route:'portal-direct'}}
  for(const [what,change] of Object.entries(elsewhere)) test('takes no input from '+what,()=>{
    assertPasses(withSeries(passRecord,fewTools,s=>Object.assign(s,change,{samples:same(5,13900)})))
  })

  test('takes no input from a series with no sample',()=>{
    assertPasses(finding(leaveOut('greeting-learning'),replacing(passRecord,firstInput('greeting-learning'),madeUnknown)))
  })

  test('takes the finding of the small record, which is named, for the series it holds',()=>{
    const lines=shortOf(record.check(small),'first-turn-cost')
    assert.deepEqual(lines.filter(line=>line.includes('greeting-13k')),[])
  })

  // Each row: what nothing names any more, the series to remove, the phrase and the line.
  const gaps=[
    ['a case of turn.js',s=>s.case==='greeting-desktop','first-turn-cost','nothing names the case greeting-desktop'],
    ['a measure of turn.js',inModule('turn.js',s=>s.measure==='estimated-output'),'first-turn-cost',
      'nothing names the measure estimated-output of turn.js'],
    ['a tool measure of turn.js',s=>s.measure==='provider-processes','tool-calls',
      'nothing names the measure provider-processes of turn.js'],
    ['a save measure of notes.js',s=>s.measure==='save-payload-bytes','save-latency',
      'nothing names the measure save-payload-bytes of notes.js'],
    ['another measure of notes.js',s=>s.measure==='key-handler-ms','editor-input-latency',
      'nothing names the measure key-handler-ms of notes.js'],
    ['a measure of first-output.js',s=>s.measure==='requests-after-end','time-to-first-output',
      'nothing names the measure requests-after-end of first-output.js'],
    ['a fixture',s=>s.fixture.name==='note-mixed','named-conditions','nothing names the fixture note-mixed'],
    ['a measure that turn.js names and notes.js does not',inModule('notes.js',s=>s.measure==='state-writes'),
      'editor-input-latency','nothing names the measure state-writes of notes.js']]
  for(const [what,gone,phrase,line] of gaps) test('refuses a record in which nothing names '+what,()=>{
    const result=record.check(without(passRecord,gone))
    assert.ok(shortOf(result,phrase).includes(line),shortOf(result,phrase).join('\n'))
    assert.equal(result.passed,false)
  })

  const mountedRows=s=>s.measure==='mounted-rows'
  test('does not let a series with no attempts name its measure',()=>{
    const result=record.check(replacing(passRecord,mountedRows,emptied))
    assert.ok(shortOf(result,'editor-input-latency').includes('nothing names the measure mounted-rows of notes.js'))
    assert.equal(result.passed,false)
  })

  test('does not let a cut row limited to a surface stand for a whole measure, and still lists the row',()=>{
    const row={phrase:'editor-input-latency',part:'mounted-rows',need:'not-run',surface:'portal-web'}
    const result=record.check(withRow(without(passRecord,mountedRows),row))
    assert.ok(shortOf(result,'editor-input-latency').includes('nothing names the measure mounted-rows of notes.js'))
    assert.ok(rowKeys(result.cuts).includes(rowKey(row)))
    assert.equal(result.passed,false)
  })

  for(const [field,value] of [['profile','none'],['store','small']]){
    test('does not let a cut row limited to a '+field+' stand for a whole measure',()=>{
      const row={phrase:'editor-input-latency',part:'mounted-rows',need:'not-run',[field]:value}
      const result=record.check(withRow(without(passRecord,mountedRows),row))
      assert.ok(shortOf(result,'editor-input-latency').includes('nothing names the measure mounted-rows of notes.js'))
      assert.deepEqual(wholeKeys(result.whole).filter(key=>key.includes('mounted-rows')),[])
      assert.equal(result.passed,false)
    })
  }

  test('lets a cut row with a case stand for its measure in the module of that case only',()=>{
    const row={phrase:'first-turn-cost',part:'state-writes',need:'not-run',case:'greeting-desktop'}
    const result=record.check(withRow(without(passRecord,inModule('notes.js',s=>s.measure==='state-writes')),row))
    assert.ok(shortOf(result,'editor-input-latency').includes('nothing names the measure state-writes of notes.js'))
    assert.equal(result.passed,false)
  })

  test('lets a series marked unknown name its measure',()=>{
    const result=record.check(replacing(passRecord,inModule('turn.js',s=>s.measure==='estimated-output'),madeUnknown))
    assert.deepEqual(shortOf(result,'first-turn-cost'),[])
    assert.equal(result.passed,true)
  })

  test('passes a measure with no series that a cut row names, and lists the row and the measure',()=>{
    const row={phrase:'first-turn-cost',part:'estimated-output',need:'not-run'}
    const result=record.check(withRow(without(passRecord,inModule('turn.js',s=>s.measure==='estimated-output')),row))
    assert.equal(result.passed,true)
    assert.ok(rowKeys(result.cuts).includes(rowKey(row)))
    assert.ok(wholeKeys(result.whole).includes('measure | estimated-output | turn.js'))
  })

  test('passes a case with no series that a cut row names, and lists the case in whole',()=>{
    const row={phrase:'first-turn-cost',part:'calls',need:'not-run',case:'notes-writing'}
    const result=record.check(withRow(without(passRecord,s=>s.case==='notes-writing'),row))
    assert.equal(result.passed,true)
    assert.ok(wholeKeys(result.whole).includes('case | notes-writing | '))
  })

  const sizeGaps=[['note-1k','characters'],['note-mixed','lines'],['history-long','turns'],['universe-always','characters'],
    ['diagram-short','characters'],['diagram-long','characters'],['recording','mediaBytes']]
  for(const [fixture,size] of sizeGaps) test('refuses a series of '+fixture+' whose fixture has no '+size,()=>{
    const result=record.check(replacing(passRecord,s=>s.fixture.name===fixture,s=>{delete s.fixture.sizes[size]}))
    assert.ok(shortOf(result,'named-conditions').includes(fixture+' has no '+size),shortOf(result,'named-conditions').join('\n'))
    assert.equal(result.passed,false)
  })

  test('lists a stage note that hosted-identity served, by its place counted from 1, and still passes',()=>{
    const place=passRecord.stages.findIndex(note=>note.profile==='constrained')
    const stages=passRecord.stages.map((note,i)=>i===place?{...note,standIn:'hosted-identity'}:note)
    const result=record.check({...passRecord,stages})
    assert.deepEqual(result.standIns,[{note:place+1,surface:'portal-web',profile:'constrained',standIn:'hosted-identity'}])
    assert.equal(result.passed,true)
  })

  const conditions=[
    ['a changed checkout',r=>({...r,build:{...r.build,clean:false}}),'the checkout was changed'],
    ['battery power',r=>({...r,machine:{...r.machine,power:'battery'}}),'on battery power'],
    ['Low Power Mode',r=>({...r,machine:{...r.machine,lowPower:true}}),'Low Power Mode was on'],
    ['pass 0',r=>({...r,run:{...r.run,pass:0}}),'a smoke run is never a full record'],
    ['the attempts of a smoke run',r=>({...r,run:{...r.run,attempts:{...plans.smoke}}}),
      'the attempts are not those of a full pass'],
    ['more attempts than a full pass plans',r=>({...r,run:{...r.run,attempts:{...plans.pass,few:6}}}),
      'the attempts are not those of a full pass']]
  for(const [what,change,line] of conditions) test('refuses a record with '+what+', under named-conditions',()=>{
    const result=record.check(change(passRecord))
    assert.deepEqual(shortOf(result,'named-conditions'),[line])
    assert.equal(result.passed,false)
  })

  test('refuses a record that names no browser and has no stage note for its page series',()=>{
    const result=record.check({...passRecord,stages:[],profiles:null,runtime:{...passRecord.runtime,browser:null}})
    assert.ok(shortOf(result,'named-conditions').includes('no browser is named'))
    for(const where of ['portal-web constrained','portal-web slow-mobile','portal-web none','desktop-web none']){
      assert.ok(shortOf(result,'slow-networks').includes('no stage note for '+where),where)
    }
    assert.equal(result.passed,false)
  })

  test('refuses a record with no stage note for portal-web slow-mobile',()=>{
    const stages=passRecord.stages.filter(note=>note.profile!=='slow-mobile')
    const result=record.check({...passRecord,stages})
    assert.ok(shortOf(result,'slow-networks').includes('no stage note for portal-web slow-mobile'))
    assert.equal(result.passed,false)
  })

  test('refuses a record with no series and no stage note for portal-web constrained',()=>{
    const base=without(passRecord,s=>s.profile==='constrained')
    const result=record.check({...base,stages:base.stages.filter(note=>note.profile!=='constrained')})
    assert.ok(shortOf(result,'slow-networks').includes('no stage note for portal-web constrained'))
    assert.equal(result.passed,false)
  })

  test('refuses a record that lacks a fixed row, under the row\'s own phrase',()=>{
    const result=record.check({...passRecord,missing:passRecord.missing.filter(row=>row.part!=='real-phone')})
    assert.deepEqual(shortOf(result,'slow-networks'),['the fixed row real-phone is not in the record'])
    assert.equal(result.fixed.length,13)
    assert.equal(result.passed,false)
  })
})

const pass=(number,edit=()=>{})=>smallReranked(r=>{
  r.run.pass=number
  r.run.date='2026-12-24T0'+number+':10:22.000Z'
  edit(r)
})
const nextBuild=(edit=()=>{})=>r=>{
  r.build.commit='4d'.repeat(20)
  edit(r)
}
const figureCell=rowName(small.series[partAt]),timedCell=rowName(small.series[delaysAt])
const setFigure=value=>r=>{r.series[partAt].samples=same(5,value)}
const forty=r=>Object.assign(r.series[partAt],{samples:Array.from({length:40},(_,i)=>1000+i),attempts:40})
const allFinished=r=>Object.assign(r.series[delaysAt],{overLimit:0,attempts:7})
const rowOf=(result,cell,figure)=>result.rows.find(row=>row.cell===cell&&row.figure===figure)
const figuresOf=(result,cell)=>result.rows.filter(row=>row.cell===cell).map(row=>row.figure).sort()
const valuesOf=row=>row&&{before:row.before,after:row.after,spread:row.spread,change:row.change,within:row.within}

describe('compare',()=>{
  test('gives one row for each figure of a cell, with its unit and one value for each pass',()=>{
    const result=record.compare([pass(1,setFigure(100)),pass(2,setFigure(110))],[pass(3,nextBuild(setFigure(104)))])
    assert.deepEqual(rowOf(result,figureCell,'p50'),
      {cell:figureCell,unit:'bytes',figure:'p50',before:[100,110],after:[104],spread:10,change:4,within:true})
    assert.deepEqual(result.oneSided,[])
  })

  const unlike={
    'the chip':r=>{r.machine.chip='Apple M4 Max'},'the memory':r=>{r.machine.memoryGB=64},
    'the macOS version':r=>{r.machine.os='macOS 26.3'},
    'the power source':r=>{r.machine.power='battery'},'Low Power Mode':r=>{r.machine.lowPower=true},
    'the Node major version':r=>{r.runtime.node='27.0.0'},'the browser name':r=>setBrowser(r,{name:'chromium'}),
    'the browser version':r=>setBrowser(r,{version:'132.0.6800.10'}),
    'the browser headless flag':r=>setBrowser(r,{headless:false}),
    'the network profiles':r=>{r.profiles.none.viewport=[1280,800]},'the attempts':r=>{r.run.attempts={...plans.smoke}},
    'the harness hash':r=>{r.build.harness='5e'.repeat(32)}}
  for(const [what,change] of Object.entries(unlike)) test('refuses two builds that differ in '+what,()=>{
    assert.equal(notRefused(()=>record.compare([pass(1)],[pass(2,nextBuild(change))]),''),null)
  })

  test('compares two builds that differ in the Node minor version only',()=>{
    const result=record.compare([pass(1)],[pass(2,nextBuild(r=>{r.runtime.node='26.14.1'}))])
    assert.ok(result.rows.length>0)
  })

  test('refuses more than one commit on one side',()=>{
    assert.equal(notRefused(()=>record.compare([pass(1),pass(2,nextBuild())]),''),null)
  })

  test('gives each commit of one side with its own number of passes',()=>{
    const [first,second]=['1a'.repeat(20),'4d'.repeat(20)],side=[pass(1),pass(2),pass(3,nextBuild())]
    assert.equal(notRefused(()=>record.compare(side),first),null)
    let lines=[]
    try{record.compare(side)}catch(error){lines=error.message.split('\n')}
    const numbersBeside=commit=>lines.filter(line=>line.includes(commit)).map(line=>line.replace(commit,'').match(/\d+/g))
    assert.deepEqual(numbersBeside(first),[['2']])
    assert.deepEqual(numbersBeside(second),[['1']])
  })

  test('refuses the same pass twice on one side',()=>{
    assert.equal(notRefused(()=>record.compare([pass(1),pass(1,r=>{r.run.pass=2})]),''),null)
  })

  test('throws a FormatError for a record the format refuses',()=>{
    assert.equal(notRefused(()=>record.compare([pass(1,r=>{r.version=2})]),'version'),null)
  })

  test('compares records that differ only in the state bytes of a fixture',()=>{
    const result=record.compare([pass(1)],[pass(2,nextBuild(r=>{r.series[noteAt].fixture.sizes.stateBytesEnd+=512}))])
    assert.ok(rowOf(result,rowName(small.series[noteAt]),'p50'))
  })

  test('refuses records whose fixture differs in characters',()=>{
    const longer=nextBuild(r=>{r.series[noteAt].fixture.sizes.characters=7000})
    assert.equal(notRefused(()=>record.compare([pass(1)],[pass(2,longer)]),''),null)
  })

  test('refuses records in which the model of one cell changed',()=>{
    const otherModel=nextBuild(r=>{r.series[delaysAt].model='scripted-0'})
    assert.equal(notRefused(()=>record.compare([pass(1)],[pass(2,otherModel)]),''),null)
  })

  // The series of the second build differs in its model and in one more field, so it is no variant of the first.
  const reshaped={case:'greeting-desktop',surface:'desktop-web',route:'portal-direct',state:'cold',attempt:'retry',overlap:'any'}
  test('compares records whose series differ in the model and in one more field of the cell',()=>{
    assertAllAccepted(Object.entries(reshaped).map(([field,value])=>['the model and the '+field,()=>record.compare([pass(1)],
      [pass(2,nextBuild(r=>Object.assign(r.series[plainAt],{[field]:value,model:'scripted-spread'})))])]))
  })

  test('compares records that hold the same attempts and profiles with their fields in another order',()=>{
    const reversed=value=>Object.fromEntries(Object.entries(value).reverse())
    const result=record.compare([pass(1)],[pass(2,nextBuild(r=>{
      r.run.attempts=reversed(r.run.attempts)
      r.profiles=reversed(r.profiles)
      r.profiles.none=reversed(r.profiles.none)
    }))])
    assert.ok(result.rows.length>0)
  })

  test('accepts a pass that lacks a cell and shows null for it',()=>{
    const result=record.compare([pass(1),pass(2,r=>r.series.splice(noteAt,1))])
    assert.deepEqual(rowOf(result,rowName(small.series[noteAt]),'p50').before,[small.series[noteAt].p50,null])
  })

  // before is 100 and 110: its middle is the smaller value, 100, and its spread is 10.
  const changes=[['within the spread, upward',104,106,4,true],['equal to the spread, upward',110,112,10,true],
    ['beyond the spread, upward',111,113,11,false],['within the spread, downward',96,98,-4,true],
    ['equal to the spread, downward',90,92,-10,true],['beyond the spread, downward',89,91,-11,false]]
  for(const [what,first,second,change,within] of changes) test('says whether a change is within the spread: '+what,()=>{
    const result=record.compare([pass(1,setFigure(100)),pass(2,setFigure(110))],
      [pass(3,nextBuild(setFigure(first))),pass(4,nextBuild(setFigure(second)))])
    assert.deepEqual(valuesOf(rowOf(result,figureCell,'p50')),{before:[100,110],after:[first,second],spread:10,change,within})
  })

  test('takes the larger spread of the two sides',()=>{
    const result=record.compare([pass(1,setFigure(100)),pass(2,setFigure(102))],
      [pass(3,nextBuild(setFigure(100))),pass(4,nextBuild(setFigure(120)))])
    assert.deepEqual(valuesOf(rowOf(result,figureCell,'p50')),{before:[100,102],after:[100,120],spread:20,change:0,within:true})
  })

  test('takes the second of three passes as the middle',()=>{
    const result=record.compare([pass(1,setFigure(100)),pass(2,setFigure(130)),pass(3,setFigure(110))],
      [pass(4,nextBuild(setFigure(115)))])
    assert.deepEqual(valuesOf(rowOf(result,figureCell,'p50')),{before:[100,130,110],after:[115],spread:30,change:5,within:true})
  })

  test('orders the passes as numbers to find the middle',()=>{
    const result=record.compare([pass(1,setFigure(10))],
      [pass(2,nextBuild(setFigure(9))),pass(3,nextBuild(setFigure(100))),pass(4,nextBuild(setFigure(10)))])
    assert.deepEqual(valuesOf(rowOf(result,figureCell,'p50')),{before:[10],after:[9,100,10],spread:91,change:0,within:true})
  })

  test('shows one side alone beside its spread, with no change and nothing one-sided',()=>{
    const result=record.compare([pass(1,setFigure(100)),pass(2,setFigure(110))])
    assert.deepEqual(valuesOf(rowOf(result,figureCell,'p50')),{before:[100,110],after:[],spread:10,change:null,within:null})
    assert.deepEqual(result.rows.filter(row=>row.change!==null||row.within!==null),[])
    assert.deepEqual(result.oneSided,[])
  })

  test('gives a change and no spread for one pass on each side',()=>{
    const result=record.compare([pass(1,setFigure(100))],[pass(2,nextBuild(setFigure(107)))])
    assert.deepEqual(valuesOf(rowOf(result,figureCell,'p50')),{before:[100],after:[107],spread:null,change:7,within:null})
  })

  test('counts over-limit as infinite, and over-limit minus over-limit as 0',()=>{
    const both=record.compare([pass(1),pass(2)],[pass(3,nextBuild()),pass(4,nextBuild())])
    assert.deepEqual(valuesOf(rowOf(both,timedCell,'max')),
      {before:['over-limit','over-limit'],after:['over-limit','over-limit'],spread:0,change:0,within:true})
    const into=record.compare([pass(1,allFinished)],[pass(2,nextBuild())])
    assert.equal(rowOf(into,timedCell,'max').change,Infinity)
    const outOf=record.compare([pass(1)],[pass(2,nextBuild(allFinished))])
    assert.equal(rowOf(outOf,timedCell,'max').change,-Infinity)
    const beside=record.compare([pass(1,allFinished),pass(2)])
    assert.equal(rowOf(beside,timedCell,'max').spread,Infinity)
  })

  test('puts a cell that one whole side lacks in oneSided and gives it no row',()=>{
    const cell=rowName(small.series[noteAt])
    const result=record.compare([pass(1)],[pass(2,nextBuild(r=>r.series.splice(noteAt,1)))])
    assert.deepEqual(figuresOf(result,cell),[])
    assert.ok(result.oneSided.length>0)
    assert.ok(JSON.stringify(result.oneSided).includes(cell))
  })

  test('says which side holds a cell that the other whole side lacks',()=>{
    const cell=rowName(small.series[noteAt]),lacking=r=>r.series.splice(noteAt,1)
    assert.deepEqual(record.compare([pass(1)],[pass(2,nextBuild(lacking))]).oneSided,[{cell,only:'before'}])
    assert.deepEqual(record.compare([pass(1,lacking)],[pass(2,nextBuild())]).oneSided,[{cell,only:'after'}])
  })

  test('gives a row, and counts nothing in empty, for a cell with no value in one pass and a value in another',()=>{
    const cell=rowName(small.series[noteAt])
    const result=record.compare([pass(1),pass(2,r=>emptied(r.series[noteAt]))])
    assert.deepEqual(rowOf(result,cell,'p50').before,[small.series[noteAt].p50,null])
    assert.equal(result.empty,1)
  })

  test('shows the outcomes of a row only when its passes do not all hold the same one',()=>{
    const result=record.compare([pass(1),pass(2,r=>{r.series[plainAt].outcome='failed'})])
    assert.deepEqual(rowOf(result,rowName(small.series[plainAt]),'p50').outcome,{before:['complete','failed'],after:[]})
    assert.equal(Object.hasOwn(rowOf(result,figureCell,'p50'),'outcome'),false)
  })

  test('counts a cell with no value in any pass in empty and gives it no row',()=>{
    const result=record.compare([pass(1),pass(2)])
    assert.equal(result.empty,1)
    assert.deepEqual(figuresOf(result,rowName(small.series[unknownAt])),[])
  })

  test('shows p50 always, p95 when a pass has one and max when a pass lacks a p95',()=>{
    assert.deepEqual(figuresOf(record.compare([pass(1),pass(2)]),figureCell),['max','p50'])
    assert.deepEqual(figuresOf(record.compare([pass(1,forty),pass(2,forty)]),figureCell),['p50','p95'])
    const mixed=record.compare([pass(1,forty),pass(2)])
    assert.deepEqual(figuresOf(mixed,figureCell),['max','p50','p95'])
    assert.deepEqual(rowOf(mixed,figureCell,'p95').before,[1037,null])
  })
})

describe('serialise',()=>{
  test('gives JSON text that reads back as the same record and ends with a newline',()=>{
    const text=record.serialise(small)
    assert.deepEqual(JSON.parse(text),small)
    assert.ok(text.endsWith('}\n'))
  })

  test('puts each series, missing row, finding and stage note on a line of its own',()=>{
    const lines=record.serialise(small).split('\n')
    const count=key=>lines.filter(line=>line.includes('"'+key+'":')).length
    assert.equal(count('samples'),small.series.length)
    assert.equal(count('need'),small.missing.length)
    assert.equal(count('result'),small.findings.length)
    assert.equal(count('standIn'),small.stages.length)
    assert.equal(lines.filter(line=>line.includes('"samples":')&&line.includes('"fixture":')).length,small.series.length)
  })

  test('refuses what is not a record the way validate does',()=>{
    assert.equal(notRefused(()=>record.serialise({version:1}),'the top level'),null)
  })

  test('refuses to write a samples list whose own toJSON gives other text',()=>{
    const text=planted['a home path'],changed=smallWith(r=>{r.series[plainAt].samples.toJSON=()=>text})
    assert.equal(notRefused(()=>record.serialise(changed),'series['+plainAt+'].samples',[text]),null)
  })

  test('refuses to write a samples list with a hole',()=>{
    const changed=smallReranked(r=>{delete r.series[delaysAt].samples[1]})
    assert.equal(notRefused(()=>record.serialise(changed),'series['+delaysAt+'].samples'),null)
  })
})

// From here on: run.js, the command line. Each test gives main a world of its own: a temp folder as the checkout, with
// made-up measuring modules written into it as real files, a made-up exec for the Mac's tools and the real git.
const moduleNames=['first-output.js','notes.js','turn.js']
const startDate='2026-12-24T03:10:22.000Z'
const madeCommit='1a'.repeat(20),madeAssets='2b'.repeat(8)
const madeMachine={chip:'Apple M4 Pro',memoryGB:48,os:'macOS 26.2',power:'mains',lowPower:false}
const loadsGiven=[[1.42,1.6,1.71],[2.05,1.88,1.75]]
const mainsText='Now drawing from \'AC Power\'\n -InternalBattery-0 (id=1234567)\t100%; charged; 0:00 remaining present: true\n'
const batteryText=mainsText.replace('AC Power','Battery Power')
const macAnswers={chip:'Apple M4 Pro\n',memory:48*2**30+'\n',os:'26.2\n',power:mainsText,lowPower:'false\n'}
const stampFields={commit:'build.commit',status:'build.clean',chip:'machine.chip',memory:'machine.memoryGB',os:'machine.os',
  power:'machine.power',lowPower:'machine.lowPower'}
const toolNames={commit:'git',status:'git',chip:'sysctl',memory:'sysctl',os:'sw_vers',power:'pmset',lowPower:'osascript'}
const usageLines=['node tests/baseline/run.js <command>',
  'record [folder] take one full pass and write it to <folder>/<commit>-<pass>.json. Default folder: tmp/baseline',
  'check <file> say, phrase by phrase of step 1, whether a record covers it',
  'compare <passes> [-- <passes>] show the passes of one build, or the change between two builds beside their spread',
  'smoke take a few samples of everything and estimate a full pass',
  '<passes> is a folder of records, or the record files themselves.']
const absentLine=name=>name+' is not in this checkout. Its figures are left out.'
const noProfilesLine='profiles.js is not in this checkout, so first-output.js and notes.js are left out.'
const estimateLine=/about \d[\d,]* \w+, at most \d[\d,]*/

const once=make=>{
  let made
  return ()=>made??=make()
}
const tempFolders=[]
afterAll(()=>{
  for(const folder of tempFolders) rmSync(folder,{recursive:true,force:true})
})
function tempFolder(){
  const folder=realpathSync(mkdtempSync(join(tmpdir(),'luma-baseline-')))
  tempFolders.push(folder)
  return folder
}
function writeTree(folder,files){
  for(const [path,text] of Object.entries(files)){
    mkdirSync(dirname(join(folder,path)),{recursive:true})
    writeFileSync(join(folder,path),text)
  }
}
// The checks may run inside a git hook, whose GIT_ variables would point this git at the real repository.
const gitEnv={...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}
const git=(root,args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:gitEnv})
const headOf=root=>git(root,['rev-parse','HEAD']).trim()

// A made-up measuring module. It gives the output the test wrote beside it for the plan it is asked for, or the
// output planted for it under tmp/made-up, and it notes that it ran. The notes lie under tmp/, which git ignores,
// so that a run does not change the checkout.
function moduleSource(name,{imports='',first='',body}={}){
  const file=JSON.stringify(name)
  return `import {appendFileSync,existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
${imports}
const made=new URL('../../tmp/made-up/',import.meta.url),planted=new URL(${file}+'.json',made)
export const cases=${JSON.stringify(cases[name])}
export async function measure({attempts}){
  mkdirSync(made,{recursive:true})
  appendFileSync(new URL('ran.txt',made),${file}+' '+JSON.stringify(attempts)+'\\n')
  ${first}
  ${body??`const given=existsSync(planted)?planted:new URL(${file}+(attempts.turns===50?'.pass':'.smoke')+'.json',import.meta.url)
  return JSON.parse(readFileSync(given,'utf8'))`}
}
`
}
const profilesSource='export const profiles='+JSON.stringify(profiles)+'\nexport const pace={turnMs:5000,saveMs:1500,keyMs:100}\n'
const serverSource=version=>'export const assets=supabase=>({version:supabase?\''+'f'.repeat(16)+'\':'
  +JSON.stringify(version)+'})\n'
const packageSource=version=>JSON.stringify({name:'made-up-checkout',version,type:'module'})+'\n'
const outputsHeld={pass:passOutputs,smoke:smokeOutputs}
const identity=['-c','user.name=Test','-c','user.email=test@example.com','-c','commit.gpgsign=false',
  '-c','core.hooksPath=/dev/null']
function madeRoot({modules=moduleNames,sources={},withProfiles=true,held=['smoke'],files={},repository=true}={}){
  const root=tempFolder()
  const tree={'package.json':packageSource('0.9.2'),'.gitignore':'tmp/\n','notes.txt':'a tracked file\n',
    'site/server.js':serverSource(madeAssets),...(withProfiles?{'tests/baseline/profiles.js':profilesSource}:{})}
  for(const name of modules){
    tree['tests/baseline/'+name]=sources[name]??moduleSource(name)
    for(const plan of held) tree['tests/baseline/'+name+'.'+plan+'.json']=JSON.stringify(outputsHeld[plan][name])
  }
  writeTree(root,{...tree,...files})
  if(repository){
    git(root,['init','-q'])
    git(root,['add','-A'])
    git(root,[...identity,'commit','-q','-m','a made-up checkout'])
  }
  return root
}
// Every test that runs a command starts from a checkout with no tmp folder: no pass, no notes, nothing planted.
function fresh(root){
  rmSync(join(root,'tmp'),{recursive:true,force:true})
  return root
}
const plant=(root,name,output)=>writeTree(root,{['tmp/made-up/'+name+'.json']:JSON.stringify(output)})
function ran(root){
  const file=join(root,'tmp','made-up','ran.txt')
  if(!existsSync(file)) return []
  return readFileSync(file,'utf8').trim().split('\n')
    .map(line=>[line.slice(0,line.indexOf(' ')),JSON.parse(line.slice(line.indexOf(' ')+1))])
}
const ranNames=root=>ran(root).map(([name])=>name)
const passFiles=(root,folder=join(root,'tmp','baseline'))=>existsSync(folder)
  ?readdirSync(folder).filter(name=>name.endsWith('.json')).sort():[]
const smokeFile=root=>join(root,'tmp','baseline','smoke.json')
const lastError=root=>join(root,'tmp','baseline','last-error.txt')

function toolOf(file,args){
  const tool=basename(file)
  if(tool==='git') return args.includes('rev-parse')?'commit':args.includes('status')?'status':'git'
  if(tool==='sysctl') return args.includes('hw.memsize')?'memory':args.includes('machdep.cpu.brand_string')?'chip':'none'
  return {sw_vers:'os',pmset:'power',osascript:'lowPower'}[tool]??'none'
}
// The made-up exec. An answer is a text or a function. git goes to the real git in the root unless it has an answer.
const execOf=(root,answers)=>(file,args=[])=>{
  const key=toolOf(file,args),answer=Object.hasOwn(answers,key)?answers[key]:undefined
  if(typeof answer==='function') return answer(file,args)
  if(answer!==undefined) return answer
  if(basename(file)==='git') return git(root,args)
  if(Object.hasOwn(macAnswers,key)) return macAnswers[key]
  throw Object.assign(new Error('the made-up exec has no answer for '+basename(file)),{status:127})
}
function worldOf(root,answers={}){
  const lines=[]
  let asked=0
  return {lines,world:{root,exec:execOf(root,answers),loads:()=>[...loadsGiven[Math.min(asked++,1)]],
    print:text=>{lines.push(...String(text).split('\n'))},now:()=>new Date(startDate)}}
}
async function runIn(root,args,answers){
  const {lines,world}=worldOf(root,answers)
  const code=await run.main(args,world)
  return {code,lines,trimmed:lines.map(line=>line.trim())}
}
const stampWorld=(root,answers={})=>worldOf(root,{commit:madeCommit+'\n',status:'',...answers}).world
// Why a stamp was not refused the way the plan fixes, or null.
async function stampNotRefused(world,field,tool,hidden){
  let error=null
  try{await run.stamp(world)}catch(caught){error=caught}
  if(!error) return 'was accepted'
  const message=String(error?.message)
  if(!message.includes(field)) return 'the message does not name '+field
  if(tool&&!message.includes(tool)) return 'the message does not name '+tool
  if(hidden.some(text=>message.includes(text))) return 'the message repeats what was planted'
  return null
}
// Rows are [what, text]. The result names the kind of each text that a line holds and never the text.
const shown=(lines,hidden)=>hidden.filter(([,text])=>lines.some(line=>line.includes(text))).map(([what])=>what)
const holdsNumber=(line,n)=>new RegExp('(?<![\\d.,])'+n+'(?![\\d,]|\\.\\d)').test(line)

const canon=value=>JSON.stringify(value,(key,inner)=>inner&&typeof inner==='object'&&!Array.isArray(inner)
  ?Object.fromEntries(Object.entries(inner).sort(([a],[b])=>a<b?-1:1)):inner)
const sameEntries=(a,b)=>a.length===b.length&&a.map(canon).sort().join('\n')===b.map(canon).sort().join('\n')
// Reads a record that run.js wrote and holds it against what the made-up modules gave. want is {commit, modules, outputs,
// plan, pass} with clean, machine and profiles where they are not the usual ones.
function readWritten(file,want){
  const text=readFileSync(file,'utf8'),written=JSON.parse(text)
  assert.equal(notAccepted(()=>record.validate(written)),null)
  assert.ok(text===record.serialise(written),'the file is not the serialised record')
  const {series,missing,findings,stages,...head}=written,gave=joined(want.modules.map(name=>want.outputs[name]))
  assert.match(String(head.build.harness),/^[0-9a-f]{64}$/)
  assert.deepEqual(head,{version:1,
    build:{commit:want.commit,clean:want.clean??true,app:'0.9.2',assets:madeAssets,harness:head.build.harness},
    machine:want.machine??madeMachine,runtime:{node:process.versions.node,browser:gave.stages.length?browser:null},
    run:{date:startDate,pass:want.pass,attempts:want.plan,loadBefore:loadsGiven[0],loadAfter:loadsGiven[1]},
    profiles:Object.hasOwn(want,'profiles')?want.profiles:profiles})
  const lists={series:[series,gave.series.map(withRanks)],missing:[missing,gave.missing],findings:[findings,gave.findings],
    stages:[stages,gave.stages]}
  for(const [key,[held,given]] of Object.entries(lists)){
    assert.ok(sameEntries(held,given),'the '+key+' written are not those the modules gave')
  }
  return written
}
const smokeWant=(root,modules,changes={})=>({commit:headOf(root),modules,outputs:smokeOutputs,plan:plans.smoke,pass:0,...changes})
const passWant=(root,modules,pass,changes={})=>({commit:headOf(root),modules,outputs:passOutputs,plan:plans.pass,pass,...changes})

const emptyOutput={series:[],missing:[],findings:[],stages:[]}
const homePath=planted['a home path'],emailText=planted['an email address'],serialText=planted['a serial number']
const throwers={
  'first-output.js':moduleSource('first-output.js',{imports:'import assert from \'node:assert/strict\'',
    body:'assert.equal('+JSON.stringify(homePath)+',\'what the stage expected\')'}),
  'notes.js':moduleSource('notes.js',{body:'readFileSync(\'/made-up-private-folder/plan.txt\')'}),
  'turn.js':moduleSource('turn.js',
    {body:'throw new TypeError(\'the turn went wrong\',{cause:new Error('+JSON.stringify(serialText)+')})'})}
const roots={
  full:once(()=>madeRoot({held:['smoke','pass']})),
  plain:once(()=>madeRoot({repository:false})),
  changed:once(()=>{
    const root=madeRoot()
    writeTree(root,{'private-plan-a.txt':'new\n','private-plan-b.txt':'new\n','notes.txt':'a tracked file, changed\n'})
    return root
  }),
  noTurn:once(()=>madeRoot({modules:['first-output.js','notes.js'],held:['pass']})),
  failingFirst:once(()=>madeRoot({held:['smoke','pass'],sources:{'first-output.js':throwers['first-output.js']}})),
  throwing:once(()=>madeRoot({held:[],sources:throwers})),
  nothing:once(()=>madeRoot({modules:[],withProfiles:false})),
  profilesOnly:once(()=>madeRoot({modules:[]})),
  turnAlone:once(()=>madeRoot({modules:['turn.js'],withProfiles:false})),
  noProfiles:once(()=>madeRoot({withProfiles:false})),
  noMeasure:once(()=>madeRoot({sources:{'notes.js':'export const cases='+JSON.stringify(cases['notes.js'])+'\n',
    'turn.js':moduleSource('turn.js').replace('"greeting-native"','"first-message"')}})),
  unloadable:once(()=>madeRoot({held:[],files:{'site/made-up-helper.js':'import \'made-up-site-package\'\n'},sources:{
    'first-output.js':moduleSource('first-output.js',{imports:'import \'../../site/made-up-helper.js\''}),
    'notes.js':moduleSource('notes.js',{imports:'import \'made-up-package\''}),
    'turn.js':moduleSource('turn.js',{imports:'import \'./stage.js\''})}})),
  notInstalled:once(()=>madeRoot({held:[],sources:{
    'first-output.js':moduleSource('first-output.js',
      {imports:'readFileSync(new URL(\'../../site/node_modules/made-up-package/index.js\',import.meta.url))'}),
    'notes.js':moduleSource('notes.js',{body:'readFileSync(new URL(\'../../site/public/auth-client.js\',import.meta.url))'}),
    'turn.js':moduleSource('turn.js',{body:'throw new Error(\'browserType.launch: Executable doesn\\\'t exist at '
      +'/made-up-cache/ms-playwright/chromium-1140/chrome\\nLooks like Playwright was just installed\')'})}})),
  changing:once(()=>madeRoot({held:['smoke','pass'],sources:{'first-output.js':moduleSource('first-output.js',
    {first:'writeFileSync(new URL(\'../../private-plan-during.txt\',import.meta.url),\'new\')'})}})),
  wrongProfiles:once(()=>madeRoot({modules:['turn.js'],files:{'tests/baseline/profiles.js':profilesSource
    .replace('"rttMs":0','"rttMs":'+JSON.stringify(emailText))}}))}

// The records of the command tests. Hours stand in for passes, so that every pass has a date of its own.
const passAt=(number,edit=()=>{})=>smallReranked(r=>{
  r.run.pass=number
  r.run.date='2026-12-24T'+String(number).padStart(2,'0')+':10:22.000Z'
  edit(r)
})
const passLine=(number,commit=madeCommit)=>'Pass '+number+' of '+commit.slice(0,7)+', 2026-12-24T'+String(number).padStart(2,'0')
  +':10:22.000Z'
function passFile(folder,r){
  const file=join(folder,r.build.commit+'-'+r.run.pass+'.json')
  writeTree(folder,{[basename(file)]:record.serialise(r)})
  return file
}
const plainCell=rowName(small.series[plainAt])
const failedFigure=r=>{r.series[partAt].outcome='failed'}
const lacksPlain=r=>{r.series.splice(plainAt,1)}
// Each scenario is [before, after], as lists of passes.
const scenarios={
  within:()=>[[passAt(1,setFigure(100)),passAt(2,setFigure(110))],[passAt(3,nextBuild(setFigure(104)))]],
  same:()=>[[passAt(1,setFigure(100)),passAt(2,setFigure(110))],[passAt(3,nextBuild(setFigure(100)))]],
  beyond:()=>[[passAt(1,setFigure(100)),passAt(2,setFigure(110))],[passAt(3,nextBuild(setFigure(163)))]],
  toOverLimit:()=>[[passAt(1,allFinished)],[passAt(2,nextBuild())]],
  fromOverLimit:()=>[[passAt(1)],[passAt(2,nextBuild(allFinished))]],
  oneSided:()=>[[passAt(1)],[passAt(2,nextBuild(lacksPlain))]],
  outcomes:()=>[[passAt(1)],[passAt(2,nextBuild(failedFigure))]],
  unlike:()=>[[passAt(1)],[passAt(2,nextBuild(r=>{r.machine.power='battery'}))]]}
async function comparing([before,after]){
  const folder=tempFolder(),files=side=>side.map(r=>passFile(folder,r))
  const result=await runIn(roots.plain(),['compare',...files(before),'--',...files(after)])
  return {...result,folder}
}
const figureLine=(lines,cell,figure)=>lines.find(line=>line.includes(cell)&&line.includes(figure))??''

const coldDesktop=cellNamed('first-output-ms first-message desktop-web none cold first small complete')
const standInAt=passRecord.stages.findIndex(note=>note.surface==='portal-web'&&note.profile==='constrained')
const greetingPart=s=>s.call===undefined&&s.measure==='assembled-bytes'&&s.case==='greeting-native'
const greetingParts=passRecord.series.filter(greetingPart)
const checkRecords=once(()=>({pass:passRecord,smoke:smokeRecord,small,
  short:without(passRecord,s=>fills(coldDesktop,s)),
  long:without(passRecord,greetingPart),
  twenty:without(passRecord,s=>greetingPart(s)&&greetingParts.indexOf(s)<20),
  threeLeft:smallReranked(({series})=>{
    Object.assign(series[plainAt],{attempts:6,harnessDrops:1})
    Object.assign(series[callAt],{attempts:6,refused:1})
    Object.assign(series[delaysAt],{attempts:6,harnessDrops:0,refused:0})
  }),
  standIn:edited(passRecord,r=>{r.stages[standInAt].standIn='hosted-identity'}),
  noInput:edited(passRecord,r=>{Object.assign(r.findings[0],{largest:null,reached:[],sized:[],paths:[]})}),
  refused:{...passRecord,machine:{...passRecord.machine,chip:serialText}}}))
const checkFiles=once(()=>{
  const folder=tempFolder(),text=record.serialise(passRecord),{refused,...sound}=checkRecords()
  // serialise takes no record that the format refuses, so the refused text is made from a sound one.
  writeTree(folder,{...Object.fromEntries(Object.entries(sound).map(([name,r])=>[name+'.json',record.serialise(r)])),
    'refused.json':text.replace(JSON.stringify(passRecord.machine.chip),JSON.stringify(refused.machine.chip)),
    'not-json.json':'{"version":1,'+JSON.stringify(homePath),'spread-out.json':JSON.stringify(passRecord,null,2)+'\n',
    'twice.json':text.replace('"version":1,','"version":1,\n"version":1,'),
    'twice-planted.json':text.replace('"version":1,','"version":'+JSON.stringify(emailText)+',\n"version":1,')})
  return folder
})
const checking=name=>runIn(roots.plain(),['check',join(checkFiles(),name+'.json')])
const checkedPass=once(()=>checking('pass'))
const openings=(surface,profile)=>passRecord.stages.filter(note=>note.surface===surface&&note.profile===profile).length
const phraseLines=phraseNames.map(phrase=>cellsByPhrase[phrase]
  ?phrase+': covered, '+cellsByPhrase[phrase]+' of '+cellsByPhrase[phrase]+' cells':phrase+': covered')
const fixedByNeed=Object.entries(Object.groupBy(fixedRows,row=>row.need))
  .map(([need,rows])=>[need,rows.map(row=>row.part).sort()])

// The made-up cost model of the estimate tests. A run opens a page for each warm group and for each cold attempt, and
// each attempt, warm-up included, takes its figure or the pace when that is longer, and work that no series reports.
const madePace={turnMs:5000,saveMs:1500,keyMs:100}
const costs={opening:2500,unreported:35,groups:[
  [pageGroup('portal-web','none',{state:'cold',discarded:0}),'cold','first-output-ms',900,0,['calls',1]],
  [pageGroup('portal-web','none'),'turns','first-output-ms',700,5000,['meter-fallback-input',3402]],
  [pageGroup('desktop-web','none'),'turns','first-output-ms',300,0,['meter-fallback-input',3402]],
  [noteGroup('typing-middle','desktop-web','none','note-1k'),'keys','key-to-paint-ms',14,100,['mounted-rows',60]],
  [noteGroup('save-shortcut','portal-web','none','note-1k',{discarded:2}),'saves','save-total-ms',180,1500,
    ['save-up-bytes',2600]],
  [turnGroup('machine-task'),'few','turn-ms',40,0,['calls',1]]]}
function costOf(plan){
  let time=0
  for(const [group,kind,,figure,paced] of costs.groups){
    time+=(kind==='cold'?plan[kind]:1)*costs.opening+(group.discarded+plan[kind])*(Math.max(figure,paced)+costs.unreported)
  }
  return time
}
const costSeries=plan=>costs.groups.flatMap(([group,kind,measure,figure,,[other,value]])=>
  [seriesOf(group,measure,same(plan[kind],figure)),seriesOf(group,other,same(plan[kind],value))]).map(withRanks)
const timed=(group,measure,n,figure,extra)=>withRanks(seriesOf(group,measure,same(n,figure),extra))
const near=(value,expected)=>typeof value==='number'&&Math.abs(value-expected)<=1
const estimated=(series,took,pace)=>{
  const {least,most}=run.estimate(series,took,pace)
  return [least,most]
}
const nearBoth=([least,most],[wantedLeast,wantedMost])=>near(least,wantedLeast)&&near(most,wantedMost)

const runUrl=new URL('./baseline/run.js',import.meta.url)
// script listens on the process, so its tests start one of their own. The driver lies outside the made-up checkout and gives
// script a world that answers as the one above does, on any system.
function scriptDriver(root){
  const driver=join(tempFolder(),'driver.mjs')
  const tools={'machdep.cpu.brand_string':macAnswers.chip,'hw.memsize':macAnswers.memory,'-productVersion':macAnswers.os,
    batt:macAnswers.power}
  writeFileSync(driver,`import {execFileSync} from 'node:child_process'
import {script} from ${JSON.stringify(runUrl.href)}
const root=${JSON.stringify(root)},tools=${JSON.stringify(tools)},loads=${JSON.stringify(loadsGiven)}
const exec=(file,args)=>file==='git'?execFileSync(file,args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']})
  :tools[args.at(-1)]??${JSON.stringify(macAnswers.lowPower)}
await script(process.argv.slice(2),{root,exec,loads:()=>loads.length>1?loads.shift():loads[0],
  now:()=>new Date(${JSON.stringify(startDate)})})
`)
  return driver
}
const startScript=(root,args)=>spawnSync(process.execPath,[scriptDriver(root),...args],
  {encoding:'utf8',timeout:30000,env:gitEnv})
const settlesLater='await new Promise(done=>setTimeout(done,50))'
const leftOpenScript=open=>`import {createServer} from 'node:net'
const run=await import(process.argv[1])
${open?'const server=createServer().listen(0,\'127.0.0.1\')\nsetTimeout(()=>server.close(()=>console.log(\'the server closed\')),600)':''}
run.leftOpen(line=>console.log(line),50)
`
const leftOpenRun=open=>spawnSync(process.execPath,['--input-type=module','-e',leftOpenScript(open),runUrl.href],
  {encoding:'utf8',timeout:30000})
const leftOpenLine='The run is over, but something a module started is still open: '

describe('the made-up checkout',()=>{
  test('holds modules that give their output and note their run, and an exec that answers',async()=>{
    const root=fresh(roots.full()),{world}=worldOf(root)
    const notes=await import(pathToFileURL(join(root,'tests','baseline','notes.js')).href)
    assert.deepEqual(notes.cases,cases['notes.js'])
    assert.deepEqual(await notes.measure({attempts:plans.smoke}),JSON.parse(JSON.stringify(smokeOutputs['notes.js'])))
    const forPass=await notes.measure({attempts:plans.pass})
    assert.equal(notAccepted(()=>record.validateOutput(forPass)),null)
    assert.equal(forPass.series.length,passOutputs['notes.js'].series.length)
    plant(root,'notes.js',emptyOutput)
    assert.deepEqual(await notes.measure({attempts:plans.smoke}),emptyOutput)
    assert.deepEqual(ran(root),[['notes.js',plans.smoke],['notes.js',plans.pass],['notes.js',plans.smoke]])
    assert.equal(world.exec('/usr/sbin/sysctl',['-n','machdep.cpu.brand_string']),'Apple M4 Pro\n')
    assert.match(world.exec('git',['rev-parse','HEAD']),/^[0-9a-f]{40}\n$/)
    assert.equal(world.exec('git',['status','--porcelain','--untracked-files=normal']),'')
    assert.equal(world.exec('git',['check-ignore','-q','tmp/baseline']),'')
    assert.throws(()=>world.exec('git',['check-ignore','-q','results']),error=>error.status===1)
    assert.throws(()=>world.exec('/usr/bin/made-up-tool',[]),error=>error.status===127)
    assert.equal(git(roots.changed(),['status','--porcelain','--untracked-files=normal']).trim().split('\n').length,3)
  })

  test('holds modules that fail the way Node and a module fail',async()=>{
    const failure=async(root,name,act=module=>module)=>{
      try{await act(await import(pathToFileURL(join(root,'tests','baseline',name)).href))}catch(error){return error}
      return {}
    }
    const measured=module=>module.measure({attempts:plans.smoke})
    const unloadable=roots.unloadable(),notInstalled=fresh(roots.notInstalled()),throwing=fresh(roots.throwing())
    for(const name of moduleNames) assert.equal((await failure(unloadable,name)).code,'ERR_MODULE_NOT_FOUND')
    assert.match((await failure(unloadable,'notes.js')).message,/^Cannot find package 'made-up-package' imported from /)
    assert.ok(String((await failure(unloadable,'turn.js')).url).endsWith('/tests/baseline/stage.js'))
    assert.equal((await failure(notInstalled,'first-output.js')).code,'ENOENT')
    assert.ok((await failure(notInstalled,'notes.js',measured)).path.endsWith('/site/public/auth-client.js'))
    assert.match((await failure(notInstalled,'turn.js',measured)).message,/Executable doesn't exist/)
    assert.equal((await failure(throwing,'first-output.js',measured)).code,'ERR_ASSERTION')
    assert.ok((await failure(throwing,'first-output.js',measured)).message.includes(homePath))
    assert.equal((await failure(throwing,'notes.js',measured)).code,'ENOENT')
    assert.equal((await failure(throwing,'turn.js',measured)).cause.message,serialText)
  })

  test('holds records that record.js takes the way the command tests expect',()=>{
    const records=checkRecords()
    assert.deepEqual(shortOf(record.check(records.short),'time-to-first-output'),['no series: '+cellName(coldDesktop)])
    assert.equal(shortOf(record.check(records.long),'first-turn-cost').length,24)
    assert.equal(record.check(records.standIn).passed,true)
    assert.equal(notRefused(()=>record.check(records.refused),'machine.chip',[serialText]),null)
    const compared=name=>record.compare(...scenarios[name]())
    const change=(name,cell,figure)=>rowOf(compared(name),cell,figure)?.change
    assert.deepEqual(['within','same','beyond'].map(name=>change(name,figureCell,'p50')),[4,0,63])
    assert.deepEqual([change('toOverLimit',timedCell,'max'),change('fromOverLimit',timedCell,'max')],[Infinity,-Infinity])
    assert.deepEqual(compared('oneSided').oneSided,[{cell:plainCell,only:'before'}])
    assert.deepEqual(rowOf(compared('outcomes'),figureCell,'p50').outcome,{before:['complete'],after:['failed']})
    assert.equal(notRefused(()=>compared('unlike'),'machine.power'),null)
    const oneSide=[passAt(1,setFigure(100)),passAt(2,setFigure(110)),passAt(10,setFigure(104))]
    assert.equal(notAccepted(()=>record.compare(oneSide)),null)
  })
})

describe('main',()=>{
  for(const [what,args] of [['no command',[]],['a command it does not know',['made-up-command']],
    ['check and no file',['check']],['compare and no pass',['compare']],['check and two files',['check','a.json','b.json']],
    ['an option for check',['check','--help']],['an option for compare',['compare','a.json','--all']],
    ['an option for smoke',['smoke','--help']],['an option of one letter',['smoke','-h']],
    ['a -- for a command that has no sides',['smoke','--']],['the name of a method every object has',['toString']]]){
    test('prints the usage and returns 1 with '+what,async()=>{
      const {code,trimmed}=await runIn(fresh(roots.plain()),args)
      assert.equal(code,1)
      assert.deepEqual(trimmed.filter(line=>line).map(line=>line.replace(/\s+/g,' ')),usageLines)
    })
  }

  test('run as a script it prints the usage, sets the exit code to 1 and ends by itself',()=>{
    const started=spawnSync(process.execPath,[fileURLToPath(runUrl)],{encoding:'utf8',timeout:30000})
    assert.equal(started.status,1)
    assert.ok(started.stdout.includes(usageLines[0]))
  })

  test('takes --help for record as a question: it prints the usage, runs no module and makes no folder',async()=>{
    const root=fresh(roots.full()),{code,lines}=await runIn(root,['record','--help'])
    assert.equal(code,1)
    assert.ok(lines.includes(usageLines[0]))
    assert.deepEqual([ranNames(root),existsSync('--help')],[[],false])
  })

  test('runs smoke with further arguments, which it ignores',async()=>{
    const root=fresh(roots.full()),{code}=await runIn(root,['smoke','one','two'])
    assert.deepEqual([code,ranNames(root)],[0,moduleNames])
  })

  // The product ends a process that loads it while the process has two or more arguments, and prints nothing
  // (hub/beam-host.js:33-35). The made-up files here refuse to load while the process has any.
  for(const command of ['record','smoke']){
    test('takes the arguments out of the process before '+command+' loads any file of the checkout',async()=>{
      const refuse='if(process.argv.length>2) throw new Error(\'loaded with arguments\')\n'
      const root=madeRoot({held:['smoke','pass'],
        sources:Object.fromEntries(moduleNames.map(name=>[name,moduleSource(name,{imports:refuse})])),
        files:{'site/server.js':refuse+serverSource(madeAssets),'tests/baseline/profiles.js':refuse+profilesSource}})
      const kept=[...process.argv]
      process.argv.push(command,'made-up-folder')
      try{
        const {code}=await runIn(root,[command])
        assert.deepEqual(ranNames(root),moduleNames)
        assert.equal(code,0)
        assert.equal(passFiles(root).length,1)
      }finally{
        process.argv.splice(0,process.argv.length,...kept)
      }
    })
  }

  test('loads no measuring module, no profiles.js and no site/server.js for check and compare',async()=>{
    const mark=(name,folder)=>`{
  const {mkdirSync,writeFileSync}=process.getBuiltinModule('node:fs'),marks=new URL('${folder}',import.meta.url)
  mkdirSync(marks,{recursive:true})
  writeFileSync(new URL('${name}.loaded',marks),'')
}
`
    const root=madeRoot({sources:Object.fromEntries(moduleNames.map(name=>
      [name,moduleSource(name,{imports:mark(name,'../../tmp/made-up/')})])),
    files:{'site/server.js':mark('server.js','../tmp/made-up/')+serverSource(madeAssets),
      'tests/baseline/profiles.js':mark('profiles.js','../../tmp/made-up/')+profilesSource}})
    const marks=()=>existsSync(join(root,'tmp','made-up'))
      ?readdirSync(join(root,'tmp','made-up')).filter(name=>name.endsWith('.loaded')).sort():[]
    const folder=tempFolder(),file=passFile(folder,passRecord)
    assert.deepEqual([(await runIn(root,['check',file])).code,(await runIn(root,['compare',folder])).code],[0,0])
    assert.deepEqual(marks(),[])
    await runIn(root,['smoke'])
    assert.deepEqual(marks(),['first-output.js','notes.js','profiles.js','server.js','turn.js'].map(name=>name+'.loaded'))
  })

  test('returns 1 and repeats nothing when a tool gives more than its value',async()=>{
    const root=fresh(roots.full())
    const {code,lines}=await runIn(root,['smoke'],{chip:'Apple M4 Pro '+homePath+'\n'})
    assert.equal(code,1)
    assert.deepEqual(shown(lines,[['the planted text',homePath],['the root',root]]),[])
    assert.equal(existsSync(smokeFile(root)),false)
  })

  test('keeps the error behind a stamp that is refused in last-error.txt, and prints the field and the tool',async()=>{
    const fails=()=>{throw new Error('Command failed: '+homePath)}
    const root=fresh(roots.full()),{code,lines,trimmed}=await runIn(root,['smoke'],{chip:fails})
    const kept=readFileSync(lastError(root),'utf8')
    assert.equal(code,1)
    assert.ok(trimmed.includes('machine.chip cannot be read from sysctl'))
    assert.deepEqual(shown(lines,[['the planted text',homePath]]),[])
    assert.ok(kept.startsWith('smoke\n')&&kept.includes(homePath),'last-error.txt does not hold the error')
  })

  test('says what to run when site/server.js needs a package that is not installed',async()=>{
    const root=madeRoot({files:{'site/server.js':'import \'made-up-site-package\'\n'}})
    const {code,lines,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,1)
    assert.ok(trimmed.includes('site/server.js needs the package made-up-site-package, which is not installed. '
      +'Run npm ci --prefix site.'))
    assert.deepEqual(shown(lines,[['the root',root]]),[])
  })
})

describe('stamp',()=>{
  test('reads the build, the machine and the Node version',async()=>{
    const stamp=await run.stamp(stampWorld(roots.plain()))
    assert.match(String(stamp.build.harness),/^[0-9a-f]{64}$/)
    assert.deepEqual(stamp,{build:{commit:madeCommit,clean:true,app:'0.9.2',assets:madeAssets,harness:stamp.build.harness},
      machine:madeMachine,node:process.versions.node})
  })

  test('reads the commit and the state of the checkout from git',async()=>{
    const root=roots.changed(),stamp=await run.stamp(worldOf(root).world)
    assert.equal(stamp.build.commit,headOf(root))
    assert.equal(stamp.build.clean,false)
    assert.equal((await run.stamp(worldOf(roots.full()).world)).build.clean,true)
  })

  test('calls a checkout changed when git status prints anything, and keeps what it printed',async()=>{
    const stamp=await run.stamp(stampWorld(roots.plain(),{status:' M notes.txt\n?? private-plan.txt\n'}))
    assert.equal(stamp.build.clean,false)
    assert.ok(!JSON.stringify(stamp).includes('private-plan'),'the stamp holds a path that git named')
  })

  const around={commit:madeCommit,chip:'Apple M4 Pro',memory:String(48*2**30),os:'26.2',lowPower:'false'}
  for(const [key,value] of Object.entries(around)){
    test('refuses '+stampFields[key]+' when '+toolNames[key]+' prints more than the value, and names both',async()=>{
      const problems=[]
      for(const [what,text] of Object.entries(planted)){
        for(const [where,output] of [['after',value+' '+text+'\n'],['on a line before',text+'\n'+value+'\n'],
          ['on a line after',value+'\n'+text+'\n']]){
          const why=await stampNotRefused(stampWorld(roots.plain(),{[key]:output}),stampFields[key],toolNames[key],[text])
          if(why) problems.push(what+' '+where+' the value: '+why)
        }
      }
      assertNone(problems)
    })
  }

  for(const key of Object.keys(stampFields)){
    test('refuses '+stampFields[key]+' when '+toolNames[key]+' fails, and repeats nothing of the error',async()=>{
      const fails=()=>{throw Object.assign(new Error('Command failed: '+homePath),{status:1,stderr:homePath})}
      assert.equal(await stampNotRefused(stampWorld(roots.plain(),{[key]:fails}),stampFields[key],toolNames[key],[homePath]),null)
    })
  }

  test('finds the power source in the line pmset gives and ignores what else it prints',async()=>{
    const problems=[]
    for(const [what,text] of Object.entries(planted)){
      const stamp=await run.stamp(stampWorld(roots.plain(),{power:mainsText+' '+text+'\n'}))
      if(stamp.machine.power!=='mains') problems.push(what+': the power is not mains')
      if(JSON.stringify(stamp).includes(text)) problems.push(what+': the stamp holds it')
    }
    assertNone(problems)
  })

  test('reads Battery Power and UPS Power as battery',async()=>{
    const powerWith=async source=>
      (await run.stamp(stampWorld(roots.plain(),{power:mainsText.replace('AC Power',source)}))).machine.power
    assert.deepEqual([await powerWith('AC Power'),await powerWith('Battery Power'),await powerWith('UPS Power')],
      ['mains','battery','battery'])
  })

  test('refuses a power source that is not on its list, by field and tool',async()=>{
    const rows=[['another source','Now drawing from \'Wall Power\'\n'],['no output',''],['no such line','No adapter attached\n'],
      ['text before it on the line','On 24 December '+mainsText],
      ['text after it on the line',mainsText.replace('\'AC Power\'','\'AC Power\' and more')],
      ['a second source further on in a line',mainsText+' and Now drawing from \'Battery Power\'\n'],
      ['mains and then battery',mainsText+batteryText],['battery and then mains',batteryText+mainsText],
      ...Object.entries(planted).map(([what,text])=>[what+' as the source','Now drawing from \''+text+'\'\n'])]
    const problems=[]
    for(const [what,output] of rows){
      const why=await stampNotRefused(stampWorld(roots.plain(),{power:output}),'machine.power','pmset',Object.values(planted))
      if(why) problems.push(what+': '+why)
    }
    assertNone(problems)
  })

  test('refuses a memory size that is not a whole number of GB in digits alone',async()=>{
    const problems=[]
    for(const output of ['','0x1000\n','4.8e10\n','-51539607552\n',48*2**30+1+'\n']){
      const why=await stampNotRefused(stampWorld(roots.plain(),{memory:output}),'machine.memoryGB','sysctl',[])
      if(why) problems.push(JSON.stringify(output)+': '+why)
    }
    assertNone(problems)
  })

  test('refuses a version in package.json that is not a version, by field',async()=>{
    const problems=[]
    for(const version of [homePath,'0.9','0.9.2.1',['0.9.2']]){
      const root=madeRoot({repository:false,held:[],files:{'package.json':packageSource(version)}})
      const why=await stampNotRefused(stampWorld(root),'build.app',null,[homePath])
      if(why) problems.push(JSON.stringify(version)+': '+why)
    }
    assertNone(problems)
  })

  test('refuses an assets version that is not 16 hex digits, by field',async()=>{
    const root=madeRoot({repository:false,held:[],files:{'site/server.js':serverSource(homePath)}})
    assert.equal(await stampNotRefused(stampWorld(root),'build.assets',null,[homePath]),null)
  })

  test('gives a harness hash that changes with any .js file of tests/baseline and with nothing else',async()=>{
    const root=madeRoot({repository:false}),folder=join(root,'tests','baseline'),turn=join(folder,'turn.js')
    const hash=async()=>(await run.stamp(stampWorld(root))).build.harness
    const first=await hash(),text=readFileSync(turn,'utf8')
    assert.match(String(first),/^[0-9a-f]{64}$/)
    writeTree(root,{'tests/baseline/README.md':'words\n','tests/baseline/result.json':'{}\n','tests/other.js':'export {}\n',
      'tmp/baseline/smoke.json':'{}\n','site/added.js':'export {}\n'})
    assert.equal(await hash(),first,'a file that is not a .js file of the folder changed the hash')
    writeFileSync(turn,text+'\n')
    assert.notEqual(await hash(),first,'the changed content of a .js file left the hash as it was')
    writeFileSync(turn,text)
    assert.equal(await hash(),first,'the same files gave another hash')
    renameSync(turn,join(folder,'turn-renamed.js'))
    assert.notEqual(await hash(),first,'the changed name of a .js file left the hash as it was')
    renameSync(join(folder,'turn-renamed.js'),turn)
    writeFileSync(join(folder,'added.js'),'export {}\n')
    assert.notEqual(await hash(),first,'a new .js file left the hash as it was')
  })

  test('gives another harness hash when the end of a name moves into the content of the file',async()=>{
    const hashWith=async files=>{
      const root=madeRoot({modules:[],withProfiles:false,repository:false,files})
      return (await run.stamp(stampWorld(root))).build.harness
    }
    assert.notEqual(await hashWith({'tests/baseline/one.js':'two.js'}),await hashWith({'tests/baseline/one.jstwo.js':''}))
  })

  test('on a real Mac holds neither the host name, the user name, the serial number nor the checkout\'s path, and validates',
    {skip:process.platform!=='darwin'&&'reads the Mac it runs on'},async()=>{
      const stamp=await run.stamp({}),text=JSON.stringify(stamp)
      const read=(file,args)=>{
        try{return execFileSync(file,args,{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()}catch{return ''}
      }
      const device=read('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'])
      const serial=/"IOPlatformSerialNumber" = "([^"]+)"/.exec(device)?.[1]??''
      const kept=[['the host name',hostname()],['the first label of the host name',hostname().split('.')[0]],
        ['the computer name',read('/usr/sbin/scutil',['--get','ComputerName'])],['the user name',userInfo().username],
        ['the serial number',serial],['the checkout\'s path',fileURLToPath(new URL('..',import.meta.url)).replace(/\/$/,'')]]
      assert.deepEqual(kept.filter(([,value])=>value.length>2&&text.includes(value)).map(([what])=>what),[])
      const stamped={...small,build:stamp.build,machine:stamp.machine,runtime:{...small.runtime,node:stamp.node}}
      assert.equal(notAccepted(()=>record.validate(stamped)),null)
    })
})

describe('the record command',()=>{
  const firstPass=once(async()=>{
    const root=fresh(roots.full()),result=await runIn(root,['record'])
    return {...result,root,ranList:ran(root),files:passFiles(root),file:join(root,'tmp','baseline',headOf(root)+'-1.json')}
  })

  test('refuses a changed checkout, battery power and Low Power Mode at once, before any module runs',async()=>{
    const root=fresh(roots.changed())
    const {code,lines,trimmed}=await runIn(root,['record'],{power:batteryText,lowPower:'true\n'})
    assert.equal(code,1)
    assert.ok(trimmed.includes('git names 3 changed or new paths. See them with git status --short.'))
    assert.ok(lines.some(line=>/battery/i.test(line)),'no line names battery power')
    assert.ok(lines.some(line=>/low power/i.test(line)),'no line names Low Power Mode')
    assert.deepEqual([ranNames(root),passFiles(root)],[[],[]])
    assert.deepEqual(shown(lines,[['a changed path','private-plan'],['a changed path','notes.txt'],['the root',root]]),[])
  })

  const refusedAlone=[['battery power',{power:batteryText},/battery/i],['Low Power Mode',{lowPower:'true\n'},/low power/i]]
  for(const [what,answers,named] of refusedAlone){
    test('refuses '+what+' alone',async()=>{
      const root=fresh(roots.full()),{code,lines}=await runIn(root,['record'],answers)
      assert.equal(code,1)
      assert.ok(lines.some(line=>named.test(line)),'no line names '+what)
      assert.deepEqual([ranNames(root),passFiles(root)],[[],[]])
    })
  }

  test('refuses a folder inside the checkout that git does not ignore',async()=>{
    const root=fresh(roots.full()),folder=join(root,'results')
    const {code,trimmed}=await runIn(root,['record',folder])
    assert.equal(code,1)
    assert.ok(trimmed.includes('Write passes to tmp/baseline and copy them in after the last one, because a new file there would '
      +'make the next pass a changed checkout.'))
    assert.deepEqual([ranNames(root),passFiles(root,folder),passFiles(root)],[[],[],[]])
  })

  test('writes to a folder inside the checkout that git ignores, and names the file from the checkout',async()=>{
    const root=fresh(roots.full()),folder=join(root,'tmp','kept'),name=headOf(root)+'-1.json'
    const {code,lines}=await runIn(root,['record',folder])
    assert.equal(code,0)
    assert.deepEqual([passFiles(root,folder),passFiles(root)],[[name],[]])
    assert.ok(lines.some(line=>line.includes('tmp/kept/'+name)),'no line names the file')
    assert.deepEqual(shown(lines,[['the root',root]]),[])
  })

  test('writes to a folder outside the checkout and prints the bare file name',async()=>{
    const root=fresh(roots.full()),folder=tempFolder(),name=headOf(root)+'-1.json'
    const {code,lines}=await runIn(root,['record',folder])
    assert.equal(code,0)
    readWritten(join(folder,name),passWant(root,moduleNames,1))
    assert.deepEqual(passFiles(root),[])
    assert.ok(lines.some(line=>line.includes(name)),'no line names the file')
    assert.deepEqual(shown(lines,[['the folder',folder],['the root',root],['the temp folder',dirname(folder)]]),[])
  })

  test('writes to the folder that holds the checkout',async()=>{
    const above=tempFolder(),root=join(above,'checkout')
    renameSync(madeRoot({held:['pass']}),root)
    const {code}=await runIn(root,['record',above])
    assert.deepEqual([code,passFiles(root,above)],[0,[headOf(root)+'-1.json']])
  })

  test('reads a relative folder from the current folder and not from the checkout',async()=>{
    const root=fresh(roots.full()),folder=tempFolder(),current=process.cwd()
    process.chdir(folder)
    try{
      assert.equal((await runIn(root,['record','passes'])).code,0)
    }finally{
      process.chdir(current)
    }
    assert.deepEqual(passFiles(root,join(folder,'passes')),[headOf(root)+'-1.json'])
  })

  test('asks git about the file of a pass, so a rule that names files and not their folder is enough',async()=>{
    const root=madeRoot({held:['pass'],files:{'.gitignore':'tmp/\nresults/*-1.json\n'}}),folder=join(root,'results')
    const {code}=await runIn(root,['record',folder])
    assert.deepEqual([code,passFiles(root,folder)],[0,[headOf(root)+'-1.json']])
  })

  test('gives each module the attempts of the plan, also after a module changed what it was given',async()=>{
    const source=moduleSource('first-output.js',{first:'attempts.keys=1'})
    const root=madeRoot({held:['pass'],sources:{'first-output.js':source}}),{code}=await runIn(root,['record'])
    assert.equal(code,0)
    assert.deepEqual(ran(root),moduleNames.map(name=>[name,plans.pass]))
    readWritten(join(root,'tmp','baseline',headOf(root)+'-1.json'),passWant(root,moduleNames,1))
  })

  test('runs first-output.js, notes.js and turn.js in that order, each once with the attempts of a full pass',async()=>{
    const {ranList}=await firstPass()
    assert.deepEqual(ranList,moduleNames.map(name=>[name,plans.pass]))
  })

  test('writes <commit>-1.json to tmp/baseline: the stamp, the start, the loads, the profiles and what the modules gave',
    async()=>{
      const {code,root,files,file}=await firstPass()
      assert.equal(code,0)
      assert.deepEqual(files,[basename(file)])
      const written=readWritten(file,passWant(root,moduleNames,1))
      assert.equal(record.check(written).passed,true)
    })

  test('prints a line before and a line after each module, the file and how to take the pass again',async()=>{
    const {root,lines,trimmed}=await firstPass()
    for(const name of moduleNames) assert.ok(lines.filter(line=>line.includes(name)).length>=2,'fewer than two lines name '+name)
    assert.ok(lines.some(line=>line.includes('tmp/baseline/'+headOf(root)+'-1.json')),'no line names the file')
    assert.ok(trimmed.includes('To take this pass again, delete this file first. Its number is then used again.'))
  })

  test('prints the summary and what check says, and no line holds the root',async()=>{
    const {root,lines,trimmed}=await firstPass(),count=passRecord.series.length.toLocaleString('en-US')
    assert.ok(trimmed.includes('Pass 1 of '+headOf(root).slice(0,7)+', '+startDate))
    assert.ok(trimmed.includes('Load 1.42 1.60 1.71 before, 2.05 1.88 1.75 after'))
    assert.ok(trimmed.some(line=>line.startsWith('Left out: 0 dropped, 0 refused, 0 over-limit, in 0 of '+count+' series.')))
    assert.deepEqual(phraseLines.filter(line=>!trimmed.includes(line)),[])
    assert.ok(trimmed.includes('This record covers step 1.'))
    assert.deepEqual(shown(lines,[['the root',root],['the name of the root',basename(root)]]),[])
  })

  test('writes a file that the check command passes',async()=>{
    const {root,file}=await firstPass()
    const {code,trimmed}=await runIn(root,['check',file])
    assert.equal(code,0)
    assert.ok(trimmed.includes('This record covers step 1.'))
  })

  test('takes the first number from 1 that is free and never overwrites a pass',async()=>{
    const root=fresh(roots.full()),commit=headOf(root),folder=join(root,'tmp','baseline')
    writeTree(folder,{[commit+'-1.json']:'the first pass\n',[commit+'-3.json']:'the third pass\n'})
    const {code,lines}=await runIn(root,['record'])
    assert.equal(code,0)
    assert.deepEqual(passFiles(root),[1,2,3].map(n=>commit+'-'+n+'.json'))
    readWritten(join(folder,commit+'-2.json'),passWant(root,moduleNames,2))
    assert.deepEqual([1,3].map(n=>readFileSync(join(folder,commit+'-'+n+'.json'),'utf8')),['the first pass\n','the third pass\n'])
    assert.ok(lines.some(line=>line.trim()==='Pass 2 of '+commit.slice(0,7)+', '+startDate))
  })

  // The loads are read once more between the choice of a number and the write, so a pass that another run writes at each
  // reading takes the number that was chosen.
  test('does not overwrite a pass that another run wrote under the chosen number, and keeps its own',async()=>{
    const root=fresh(roots.full()),folder=tempFolder(),{world}=worldOf(root),commit=headOf(root)
    let taken=0
    const loads=()=>{
      writeFileSync(join(folder,commit+'-'+(++taken)+'.json'),'another pass\n')
      return world.loads()
    }
    assert.equal(await run.main(['record',folder],{...world,loads}),1)
    assert.deepEqual([...new Set(passFiles(root,folder).map(name=>readFileSync(join(folder,name),'utf8')))],['another pass\n'])
    readWritten(join(root,'tmp','baseline',commit+'-1.json'),passWant(root,moduleNames,1))
  })

  test('names a module that is not in the checkout, runs the others and writes their record',async()=>{
    const root=fresh(roots.noTurn()),{code,trimmed}=await runIn(root,['record'])
    assert.equal(code,0)
    assert.ok(trimmed.includes(absentLine('turn.js')))
    assert.deepEqual(ranNames(root),['first-output.js','notes.js'])
    readWritten(join(root,'tmp','baseline',headOf(root)+'-1.json'),passWant(root,['first-output.js','notes.js'],1))
    assert.ok(trimmed.includes('first-turn-cost: short, 0 of 76 cells'))
    assert.ok(trimmed.includes('turn.js gave no series, so 76 cells are not there'))
  })

  const noModuleLine='No measuring module can run in this checkout.'
  test('refuses a checkout with no measuring module',async()=>{
    const root=fresh(roots.profilesOnly()),{code,trimmed}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual(moduleNames.filter(name=>!trimmed.includes(absentLine(name))),[])
    assert.ok(trimmed.includes(noModuleLine))
    assert.deepEqual(passFiles(root),[])
  })

  test('refuses before any module runs when the state of the folder in git cannot be read',async()=>{
    const fails=()=>{throw Object.assign(new Error('fatal: '+homePath),{status:128})}
    const root=fresh(roots.full()),{code,lines}=await runIn(root,['record'],{git:fails})
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[[],[]])
    assert.deepEqual(shown(lines,[['the advice','Write passes to tmp/baseline'],['the planted text',homePath]]),[])
  })

  test('refuses a folder that a link leads to inside the checkout, where git does not ignore it',async()=>{
    const root=madeRoot({held:['pass']}),link=join(tempFolder(),'link')
    symlinkSync(root,link)
    for(const [checkout,folder] of [[root,join(link,'results')],[link,join(root,'results')]]){
      const {code,lines}=await runIn(checkout,['record',folder])
      assert.equal(code,1)
      assert.ok(lines.some(line=>line.startsWith('Write passes to tmp/baseline')),'the advice is not printed')
      assert.deepEqual([ranNames(root),existsSync(join(root,'results'))],[[],false])
    }
  })

  const cannotBeWritten='The folder for the pass cannot be written.'
  test('refuses a folder that cannot be made, beside the other reasons and before any module runs',async()=>{
    const root=fresh(roots.full()),file=join(tempFolder(),'a-file')
    writeFileSync(file,'words\n')
    const {code,lines}=await runIn(root,['record',join(file,'passes')],{power:batteryText})
    assert.equal(code,1)
    assert.ok(lines.includes(cannotBeWritten))
    assert.ok(lines.some(line=>/battery/i.test(line)),'no line names battery power')
    assert.deepEqual(ranNames(root),[])
  })

  test('refuses a file in the place of the folder',async()=>{
    const root=fresh(roots.full()),file=join(tempFolder(),'a-file')
    writeFileSync(file,'words\n')
    chmodSync(file,0o755)
    const {code,lines}=await runIn(root,['record',file])
    assert.deepEqual([code,lines.includes(cannotBeWritten),ranNames(root)],[1,true,[]])
  })

  test('makes no folder when it refuses',async()=>{
    const root=fresh(roots.full()),folder=join(tempFolder(),'passes')
    const {code}=await runIn(root,['record',folder],{power:batteryText})
    assert.deepEqual([code,existsSync(folder),ranNames(root)],[1,false,[]])
  })

  const noModes={skip:process.getuid?.()===0&&'file modes do not bind a user with every right'}
  test('refuses a folder that is there and cannot be written, before any module runs',noModes,async()=>{
    const root=fresh(roots.full()),folder=tempFolder()
    // A file can be made in a folder only by a user who may write to it and enter it.
    for(const mode of [0o555,0o600]){
      chmodSync(folder,mode)
      const {code,lines}=await runIn(root,['record',folder])
      assert.equal(code,1)
      assert.ok(lines.includes(cannotBeWritten))
      assert.deepEqual(ranNames(root),[])
    }
  })

  test('refuses a folder that is not there yet when the one above it cannot be written',noModes,async()=>{
    const root=fresh(roots.full()),above=tempFolder()
    chmodSync(above,0o555)
    const {code,lines}=await runIn(root,['record',join(above,'more','passes')])
    assert.deepEqual([code,lines.includes(cannotBeWritten),ranNames(root)],[1,true,[]])
  })

  test('leaves nothing but the pass in its folder, and makes the folder again when a module removed it',async()=>{
    const folder=tempFolder(),source=moduleSource('turn.js',{imports:'import {rmSync} from \'node:fs\'',
      first:'rmSync('+JSON.stringify(folder)+',{recursive:true})'})
    const root=madeRoot({held:['pass'],sources:{'turn.js':source}}),{code}=await runIn(root,['record',folder])
    assert.equal(code,0)
    assert.deepEqual(readdirSync(folder),[headOf(root)+'-1.json'])
    readWritten(join(folder,headOf(root)+'-1.json'),passWant(root,moduleNames,1))
  })

  test('writes the pass to tmp/baseline and returns 1 when its folder can no longer be written',noModes,async()=>{
    const folder=tempFolder(),source=moduleSource('turn.js',{imports:'import {chmodSync} from \'node:fs\'',
      first:'chmodSync('+JSON.stringify(folder)+',0o555)'})
    const root=madeRoot({held:['pass'],sources:{'turn.js':source}}),commit=headOf(root)
    writeTree(root,{['tmp/baseline/'+commit+'-1.json']:'the first pass\n'})
    const {code,lines,trimmed}=await runIn(root,['record',folder])
    assert.equal(code,1)
    assert.ok(lines.includes('The pass could not be written to '+basename(folder)+'. It is in tmp/baseline/'+commit+'-2.json.'))
    assert.ok(trimmed.includes('This record covers step 1.'))
    assert.deepEqual(readdirSync(folder),[])
    readWritten(join(root,'tmp','baseline',commit+'-2.json'),passWant(root,moduleNames,2))
    assert.ok(readFileSync(lastError(root),'utf8').includes('EACCES'),'last-error.txt does not hold the error')
  })

  test('refuses before measuring when modules cannot be loaded, and names every one in plain words',async()=>{
    const root=fresh(roots.unloadable()),{code,lines,trimmed}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.ok(trimmed.includes('notes.js needs the package made-up-package, which is not installed. Run npm ci.'))
    assert.ok(trimmed.includes('turn.js needs tests/baseline/stage.js, which is not in this checkout.'))
    assert.ok(trimmed.includes('first-output.js needs the package made-up-site-package, which is not installed. '
      +'Run npm ci --prefix site.'))
    assert.ok(!trimmed.includes(noModuleLine),'modules that are there are said not to be')
    assert.deepEqual([ranNames(root),passFiles(root)],[[],[]])
    assert.deepEqual(shown(lines,[['the root',root]]),[])
  })

  test('stops at a module that fails: the next does not start and nothing is written',async()=>{
    const root=fresh(roots.failingFirst()),{code,lines}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js'],[]])
    assert.ok(lines.some(line=>line.includes('first-output.js')&&line.includes('AssertionError')),
      'no line names the module and the error')
    assert.deepEqual(shown(lines,[['the planted text',homePath],['the root',root]]),[])
  })

  test('stops at a module whose output the format refuses, and prints each place and never the value',async()=>{
    const root=fresh(roots.full())
    plant(root,'notes.js',edited(passOutputs['notes.js'],output=>{
      for(const n of [3,5]) output.series[n].surface=emailText
    }))
    const {code,lines}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js','notes.js'],[]])
    for(const n of [3,5]) assert.ok(lines.some(line=>line.includes('series['+n+'].surface')),'no line names place '+n)
    assert.ok(lines.filter(line=>line.includes('notes.js')).length>=2,'the refusal does not name the module')
    assert.deepEqual(shown(lines,[['the planted text',emailText]]),[])
  })

  test('refuses profiles the format refuses before any module runs, by place and never by value',async()=>{
    const root=fresh(roots.wrongProfiles()),{code,lines}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[[],[]])
    assert.ok(lines.some(line=>line.includes('profiles.none.rttMs')),'no line names the place')
    assert.deepEqual(shown(lines,[['the planted text',emailText]]),[])
  })

  test('stops at a module that returns one cell twice',async()=>{
    const root=fresh(roots.full())
    plant(root,'first-output.js',
      edited(passOutputs['first-output.js'],output=>{output.series.push(structuredClone(output.series[0]))}))
    const {code}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js'],[]])
  })

  test('stops at a module that returns a series whose case another module owns',async()=>{
    const root=fresh(roots.full())
    const borrowed=passOutputs['turn.js'].series.find(s=>s.measure==='calls'&&s.case==='greeting-desktop')
    const output=edited(passOutputs['first-output.js'],given=>{given.series.push(structuredClone(borrowed))})
    assert.equal(notAccepted(()=>record.validateOutput(output)),null)
    plant(root,'first-output.js',output)
    const {code,lines}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js'],[]])
    assert.ok(lines.filter(line=>line.includes('first-output.js')).length>=2,'the refusal does not name the module')
  })

  test('stops at a module whose output does not fit what the modules before it gave',async()=>{
    const root=fresh(roots.full()),output=edited(passOutputs['notes.js'],given=>{
      for(const note of given.stages) note.browser={...note.browser,version:'131.0.6778.34'}
    })
    assert.equal(notAccepted(()=>record.validateOutput(output)),null)
    plant(root,'notes.js',output)
    const {code,lines}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js','notes.js'],[]])
    assert.ok(lines.includes('notes.js: refused'),'the refusal does not name the module')
    assert.ok(lines.some(line=>/stages\[\d+\]\.browser/.test(line)),'no line names the place')
  })

  test('says so when the whole error of a module cannot be kept',async()=>{
    const source=moduleSource('first-output.js',{imports:'import {rmSync} from \'node:fs\'',
      first:'rmSync(new URL(\'../../tmp/baseline/\',import.meta.url),{recursive:true})\n  throw new Error(\'made up\')'})
    const root=madeRoot({held:['pass'],sources:{'first-output.js':source}}),{code,lines}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.ok(lines.some(line=>line.startsWith('first-output.js failed: Error at ')
      &&line.endsWith('The whole error could not be written to tmp/baseline/last-error.txt')),'no line says it')
  })

  test('voids the pass when the power source changes while a module runs',async()=>{
    const root=fresh(roots.full())
    const {code,lines}=await runIn(root,['record'],{power:()=>ranNames(root).length?batteryText:mainsText})
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js'],[]])
    assert.ok(lines.some(line=>/machine|power|\bmac\b/i.test(line)),'no line says that the machine differs')
  })

  test('voids the pass when the checkout changes while a module runs',async()=>{
    const root=fresh(roots.changing())
    rmSync(join(root,'private-plan-during.txt'),{force:true})
    const {code,lines}=await runIn(root,['record'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js'],[]])
    assert.ok(lines.some(line=>/build|checkout/i.test(line)),'no line says that the build differs')
    assert.deepEqual(shown(lines,[['the new path','private-plan-during']]),[])
  })
})

describe('the stamp after a module',()=>{
  // The stamp is read before the first module and after each of the three, so the fourth reading follows the last module.
  const failingAt=fails=>{
    let asked=0
    return {lowPower:()=>{
      if(fails(++asked)) throw Object.assign(new Error('Command failed'),{status:1})
      return macAnswers.lowPower
    }}
  }
  test('is read once more when it cannot be read, and the pass is written',async()=>{
    const root=fresh(roots.full()),{code}=await runIn(root,['record'],failingAt(asked=>asked===4))
    assert.equal(code,0)
    readWritten(join(root,'tmp','baseline',headOf(root)+'-1.json'),passWant(root,moduleNames,1))
  })

  test('ends the pass when it cannot be read twice, and names the field and the tool',async()=>{
    const root=fresh(roots.full()),{code,lines}=await runIn(root,['record'],failingAt(asked=>asked>=4))
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[moduleNames,[]])
    assert.ok(lines.some(line=>line.includes('machine.lowPower')&&line.includes('osascript')),'no line names both')
  })
})

describe('script',()=>{
  // What a module of this kind leaves of a run: the exit code, what is written, the modules that ran and what was printed.
  const ending=(root,command)=>{
    const {status,stdout,stderr}=startScript(fresh(root),[command]),printed=(stdout+stderr).split('\n')
    assert.deepEqual(shown(printed,[['the root',root],['a file URL','file://'],['the planted text',homePath]]),[])
    return {status,printed,files:passFiles(root),ranList:ranNames(root)}
  }
  const endings=[['calls process.exit(0) while it measures',{first:'process.exit(0)'},['first-output.js']],
    ['calls process.exit(0) while it is imported',{imports:'process.exit(0)'},[]],
    ['never settles',{first:'await new Promise(()=>{})'},['first-output.js']]]
  for(const [what,source,ranBefore] of endings){
    test('returns 1 and names the module when the process ends because it '+what,()=>{
      const root=madeRoot({held:['smoke','pass'],sources:{'first-output.js':moduleSource('first-output.js',source)}})
      for(const command of ['record','smoke']){
        const {status,printed,files,ranList}=ending(root,command)
        assert.ok(printed.includes('The process ended while first-output.js ran. Nothing was written.'),'no line names it')
        assert.deepEqual([status,files,ranList],[1,[],ranBefore])
      }
    })
  }

  // A module stands in for a browser library, which takes these signals itself and lets the process go on. The signal
  // is sent to this one process, by its own ID.
  for(const signal of ['SIGTERM','SIGHUP']){
    test('ends with 1 on '+signal+' while a module measures, whatever else listens for it',async()=>{
      const first="process.on('"+signal+"',()=>{});setInterval(()=>{},1000);console.log('measuring');await new Promise(()=>{})"
      const root=fresh(madeRoot({held:['smoke'],sources:{'first-output.js':moduleSource('first-output.js',{first})}}))
      const child=spawn(process.execPath,[scriptDriver(root),'smoke'],{env:gitEnv,stdio:['ignore','pipe','pipe']})
      const stuck=setTimeout(()=>child.kill('SIGKILL'),15000)
      let printed=''
      child.stdout.on('data',data=>{
        const before=printed.includes('measuring\n')
        printed+=data
        if(!before&&printed.includes('measuring\n')) child.kill(signal)
      })
      const [status,killedBy]=await new Promise(done=>child.on('close',(...ended)=>done(ended)))
      clearTimeout(stuck)
      assert.deepEqual([status,killedBy],[1,null])
      assert.ok(printed.includes('The process ended while first-output.js ran. Nothing was written.'),'no line names it')
      assert.deepEqual(passFiles(root),[])
    })
  }

  test('says that the run was not over when the process ends and no module is at work',()=>{
    const root=madeRoot({files:{'site/server.js':'process.exit(0)\n'}}),{status,printed}=ending(root,'smoke')
    assert.ok(printed.includes('The process ended before the run was over. Nothing was written.'))
    assert.equal(status,1)
  })

  const rejects='Promise.reject(new Error('+JSON.stringify(homePath)+'))\n'
  const strays=[['leaves a rejected promise that nobody awaits',{first:rejects+settlesLater}],
    ['throws in a timer',{first:'setTimeout(()=>{throw new Error('+JSON.stringify(homePath)+')},0)\n'+settlesLater}],
    ['leaves a rejected promise and settles at once',{first:rejects}],
    ['leaves a rejected promise while it is imported',{imports:rejects}]]
  for(const [what,source] of strays){
    test('fails a module that '+what+', and keeps the error out of what is printed',()=>{
      const root=madeRoot({held:['smoke','pass'],sources:{'first-output.js':moduleSource('first-output.js',source)}})
      for(const command of ['record','smoke']){
        const {status,printed,files,ranList}=ending(root,command),kept=readFileSync(lastError(root),'utf8')
        assert.equal(status,1)
        assert.ok(kept.startsWith('first-output.js\n')&&kept.includes(homePath),'last-error.txt does not hold the error')
        assert.ok(printed.some(line=>line.startsWith('first-output.js failed: Error at tests/baseline/first-output.js:')))
        assert.ok(printed.includes('first-output.js: an error that nothing caught was thrown while it ran.'))
        const measured=source.imports?[]:['first-output.js']
        assert.deepEqual(ranList,command==='record'?measured:[...measured,'notes.js','turn.js'])
        if(command==='record') assert.deepEqual(files,[])
        else readWritten(smokeFile(root),smokeWant(root,['notes.js','turn.js']))
      }
    })
  }

  // What a module left behind acts once the file of the run is there: after the last module, when main has returned.
  const reads='import {readdirSync} from \'node:fs\''
  const whenWritten=act=>`const folder=new URL('../../tmp/baseline/',import.meta.url)
  const waiting=setInterval(()=>{
    if(!readdirSync(folder).some(name=>name.endsWith('.json'))) return
    clearInterval(waiting)
    ${act}
  },5)`
  test('returns 1 when an error that nothing caught arrives after the last module, and keeps it out of what is printed',()=>{
    const first=whenWritten('throw new Error('+JSON.stringify(homePath)+')')
    const root=madeRoot({held:['smoke','pass'],sources:{'turn.js':moduleSource('turn.js',{imports:reads,first})}})
    for(const command of ['record','smoke']){
      const {status,printed,ranList}=ending(root,command),kept=readFileSync(lastError(root),'utf8')
      assert.deepEqual([status,ranList],[1,moduleNames])
      assert.ok(kept.startsWith(command+'\n')&&kept.includes(homePath),'last-error.txt does not hold the error')
      assert.ok(printed.some(line=>line.startsWith(command+' failed: Error at tests/baseline/turn.js:')),'no line says it')
      assert.ok(printed.some(line=>line.startsWith('Written: ')),'the run was not written')
    }
  })

  test('returns what main returned when something a module left ends the process with code 0 afterwards',()=>{
    const first=whenWritten('process.exit(0)')+'\n  throw new Error(\'made up\')'
    const root=madeRoot({held:['smoke'],sources:{'first-output.js':moduleSource('first-output.js',{imports:reads,first})}})
    const {status,printed}=ending(root,'smoke')
    assert.equal(status,1)
    assert.deepEqual(printed.filter(line=>line.startsWith('The process ended')),[])
    readWritten(smokeFile(root),smokeWant(root,['notes.js','turn.js']))
  })

  // The module shortens the wait and closes its server only when the line is there, so the process ends by the line alone.
  test('names what a module left open when the run is over, and leaves the process to end by itself',()=>{
    const imports=`import {createServer} from 'node:net'
const wait=globalThis.setTimeout,log=console.log
globalThis.setTimeout=(act,length,...rest)=>wait(act,Math.min(length,50),...rest)
const server=createServer().listen(0,'127.0.0.1')
console.log=line=>{
  log(line)
  if(line.startsWith(${JSON.stringify(leftOpenLine)})) server.close()
}`
    const root=madeRoot({modules:['turn.js'],withProfiles:false,sources:{'turn.js':moduleSource('turn.js',{imports})}})
    const {status,printed}=ending(root,'smoke')
    assert.equal(status,0)
    assert.ok(printed.some(line=>line.startsWith(leftOpenLine)&&line.includes('TCPServerWrap')),'no line names the server')
  })

  // The real file, because the made-up ones cannot show that it lets the run go on. It ends a process that imports it
  // with two or more arguments (hub/beam-host.js:33-35).
  test('started with two arguments records a pass with a module that imports hub/beam-host.js',()=>{
    const product=new URL('../hub/beam-host.js',import.meta.url).href,folder=tempFolder()
    const root=madeRoot({held:['pass'],
      sources:{'turn.js':moduleSource('turn.js',{imports:'import '+JSON.stringify(product)})}})
    const {status}=startScript(root,['record',folder])
    assert.equal(status,0)
    assert.deepEqual(passFiles(root,folder),[headOf(root)+'-1.json'])
    assert.ok(ranNames(root).includes('turn.js'))
  })
})

describe('the smoke command',()=>{
  const firstSmoke=once(async()=>{
    const root=fresh(roots.full())
    writeTree(root,{'tmp/baseline/smoke.json':'an old smoke run\n'})
    const result=await runIn(root,['smoke'])
    return {...result,root,ranList:ran(root)}
  })

  test('runs every module once with the smoke attempts and writes tmp/baseline/smoke.json as pass 0',async()=>{
    const {code,root,ranList}=await firstSmoke()
    assert.equal(code,0)
    assert.deepEqual(ranList,moduleNames.map(name=>[name,plans.smoke]))
    assert.deepEqual(passFiles(root),['smoke.json'])
    readWritten(smokeFile(root),smokeWant(root,moduleNames))
  })

  test('prints the summary, what check says, and an estimate for each module and in total',async()=>{
    const {root,lines,trimmed}=await firstSmoke()
    assert.ok(trimmed.includes('Smoke run of '+headOf(root).slice(0,7)+', '+startDate))
    assert.ok(trimmed.includes('named-conditions: short'))
    assert.ok(trimmed.includes('a smoke run is never a full record'))
    assert.ok(lines.filter(line=>estimateLine.test(line)).length>=moduleNames.length+1,'fewer estimates than modules and a total')
    assert.deepEqual(shown(lines,[['the root',root]]),[])
  })

  test('does not refuse a changed checkout, battery power or Low Power Mode, and writes them down',async()=>{
    const root=fresh(roots.changed())
    const {code}=await runIn(root,['smoke'],{power:batteryText,lowPower:'true\n'})
    assert.equal(code,0)
    assert.deepEqual(ranNames(root),moduleNames)
    readWritten(smokeFile(root),smokeWant(root,moduleNames,{clean:false,machine:{...madeMachine,power:'battery',lowPower:true}}))
  })

  test('runs the rest when a module fails, leaves it out, writes the others and returns 1',async()=>{
    const root=fresh(roots.failingFirst()),{code,lines}=await runIn(root,['smoke'])
    assert.equal(code,1)
    assert.deepEqual(ranNames(root),moduleNames)
    readWritten(smokeFile(root),smokeWant(root,['notes.js','turn.js']))
    assert.ok(lines.some(line=>line.includes('first-output.js')&&line.includes('AssertionError')),
      'no line names the module and the error')
  })

  test('ends at a module during which the checkout changed, writes nothing and returns 1',async()=>{
    const root=fresh(roots.changing())
    rmSync(join(root,'private-plan-during.txt'),{force:true})
    const {code}=await runIn(root,['smoke'])
    assert.equal(code,1)
    assert.deepEqual([ranNames(root),passFiles(root)],[['first-output.js'],[]])
  })

  test('says that profiles.js could not be loaded: record runs nothing, smoke runs turn.js, and both return 1',async()=>{
    const root=madeRoot({files:{'tests/baseline/profiles.js':'throw new Error(\'made-up\')\n'}})
    const line='profiles.js could not be loaded, so first-output.js and notes.js are left out.'
    for(const [command,names] of [['record',[]],['smoke',['turn.js']]]){
      const {code,lines}=await runIn(fresh(root),[command])
      assert.equal(code,1)
      assert.ok(lines.includes(line),'no line says it for '+command)
      assert.deepEqual(ranNames(root),names)
    }
  })

  // A module that gives no series is estimated at the time it took: one tick here, by a clock that moves on by a tick
  // each time it is read.
  const linesByClock=async tick=>{
    const root=fresh(roots.full()),{lines,world}=worldOf(root)
    for(const name of moduleNames) plant(root,name,emptyOutput)
    let ticks=0
    await run.main(['smoke'],{...world,now:()=>new Date(Date.parse(startDate)+tick*ticks++)})
    return lines
  }
  test('estimates three passes as three times the total',async()=>{
    assert.deepEqual((await linesByClock(60000)).filter(line=>/^ {2}(In total|Three passes)/.test(line)),
      ['  In total: about 3 minutes, at most 3','  Three passes: about 9 minutes, at most 9'])
  })

  test('gives a time below two minutes in seconds and a longer one in minutes',async()=>{
    const below=await linesByClock(90000),above=await linesByClock(120000)
    assert.ok(below.includes('turn.js is done: 0 series in 90 seconds'))
    assert.ok(below.includes('  turn.js: about 90 seconds, at most 90'))
    assert.ok(above.includes('turn.js is done: 0 series in 2 minutes'))
  })

  test('leaves out a module whose output the format refuses, prints the place and never the value, and returns 1',async()=>{
    const root=fresh(roots.full())
    plant(root,'notes.js',edited(smokeOutputs['notes.js'],output=>{output.series[3].surface=emailText}))
    const {code,lines}=await runIn(root,['smoke'])
    assert.equal(code,1)
    assert.deepEqual(ranNames(root),moduleNames)
    assert.ok(lines.some(line=>line.includes('series[3].surface')),'no line names the place')
    assert.deepEqual(shown(lines,[['the planted text',emailText]]),[])
    readWritten(smokeFile(root),smokeWant(root,['first-output.js','turn.js']))
  })

  test('keeps once a cut row that two modules both return, whatever the order of its fields',async()=>{
    const root=fresh(roots.full()),cut=smokeOutputs['turn.js'].missing[1]
    plant(root,'notes.js',edited(smokeOutputs['notes.js'],output=>{
      output.missing.push(Object.fromEntries(Object.entries(cut).reverse()))
    }))
    const {code}=await runIn(root,['smoke'])
    assert.equal(code,0)
    const written=readWritten(smokeFile(root),smokeWant(root,moduleNames))
    assert.equal(written.missing.filter(row=>rowKey(row)===rowKey(cut)).length,1)
  })

  test('holds what a module gave to the format as it would be written, so a field with no value counts as left out',async()=>{
    const root=madeRoot({modules:['turn.js'],withProfiles:false,sources:{'turn.js':moduleSource('turn.js',
      {body:`const given=JSON.parse(readFileSync(new URL('turn.js.smoke.json',import.meta.url),'utf8'))
  for(const s of given.series) s.call??=undefined
  return given`})}})
    const {code}=await runIn(root,['smoke'])
    assert.equal(code,0)
    readWritten(smokeFile(root),smokeWant(root,['turn.js'],{profiles:null}))
  })

  test('writes nothing, prints the places and returns 1 when the record itself is refused, and the old smoke.json is gone',
    async()=>{
      const root=fresh(roots.wrongProfiles())
      writeTree(root,{'tmp/baseline/smoke.json':'an old smoke run\n'})
      const {code,lines}=await runIn(root,['smoke'])
      assert.equal(code,1)
      assert.equal(existsSync(smokeFile(root)),false)
      assert.ok(lines.some(line=>line.includes('profiles.none.rttMs')),'no line names the place')
      assert.deepEqual(shown(lines,[['the planted text',emailText]]),[])
      assert.deepEqual(ranNames(root),[],'a module ran before the record was held to the format')
    })

  test('with no module and no profiles.js names all three, writes a valid record and returns 0',async()=>{
    const root=fresh(roots.nothing()),{code,lines,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,0)
    assert.ok(trimmed.includes(noProfilesLine))
    assert.ok(trimmed.includes(absentLine('turn.js')))
    assert.deepEqual(moduleNames.filter(name=>!lines.some(line=>line.includes(name))),[])
    readWritten(smokeFile(root),smokeWant(root,[],{profiles:null}))
  })

  test('with profiles.js and no module names all three, writes a valid record with the profiles and returns 0',async()=>{
    const root=fresh(roots.profilesOnly()),{code,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,0)
    assert.deepEqual(moduleNames.filter(name=>!trimmed.includes(absentLine(name))),[])
    const written=readWritten(smokeFile(root),smokeWant(root,[]))
    assert.equal(rowKeys(written.missing).join('\n'),rowKeys(fixedRows).join('\n'))
  })

  test('with turn.js alone and no profiles.js writes its figures with no browser and no profiles, and prints an estimate',
    async()=>{
      const root=fresh(roots.turnAlone()),{code,lines,trimmed}=await runIn(root,['smoke'])
      assert.equal(code,0)
      assert.ok(trimmed.includes(noProfilesLine))
      const written=readWritten(smokeFile(root),smokeWant(root,['turn.js'],{profiles:null}))
      assert.deepEqual([written.runtime.browser,written.profiles],[null,null])
      assert.ok(lines.some(line=>estimateLine.test(line)),'no estimate is printed')
    })

  test('does not run first-output.js and notes.js when profiles.js is not in the checkout',async()=>{
    const root=fresh(roots.noProfiles()),{trimmed}=await runIn(root,['smoke'])
    assert.ok(trimmed.includes(noProfilesLine))
    assert.deepEqual(ranNames(root),['turn.js'])
    readWritten(smokeFile(root),smokeWant(root,['turn.js'],{profiles:null}))
  })

  test('returns 1 when a module ran and gave no series',async()=>{
    const root=fresh(roots.full())
    plant(root,'turn.js',emptyOutput)
    const {code,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,1)
    readWritten(smokeFile(root),smokeWant(root,moduleNames,{outputs:{...smokeOutputs,'turn.js':emptyOutput}}))
    assert.ok(trimmed.includes('turn.js gave no series, so 76 cells are not there'))
  })

  const typedCell=cellNamed('key-to-paint-ms typing-start desktop-web none first none note-1k small complete')
  test('returns 1 when a module leaves a required cell of its own without a series',async()=>{
    const root=fresh(roots.full()),output=without(smokeOutputs['notes.js'],s=>fills(typedCell,s))
    plant(root,'notes.js',output)
    const {code,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,1)
    readWritten(smokeFile(root),smokeWant(root,moduleNames,{outputs:{...smokeOutputs,'notes.js':output}}))
    assert.ok(trimmed.includes('no series: '+cellName(typedCell)))
  })

  test('returns 0 when a required cell has a series with too few attempts: that stays information',async()=>{
    const root=fresh(roots.full())
    const output={...smokeOutputs['notes.js'],
      series:smokeOutputs['notes.js'].series.map(s=>fills(typedCell,s)?edited(s,cutTo(5)):s)}
    plant(root,'notes.js',output)
    const {code,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,0)
    readWritten(smokeFile(root),smokeWant(root,moduleNames,{outputs:{...smokeOutputs,'notes.js':output}}))
    assert.ok(trimmed.includes('5 attempts of 10: '+cellName(typedCell)))
  })

  test('says in a plain line that a module exports no measure or cases that are not its own, leaves it out and returns 1',
    async()=>{
      const root=fresh(roots.noMeasure()),{code,trimmed}=await runIn(root,['smoke'])
      assert.equal(code,1)
      assert.ok(trimmed.includes('notes.js does not export measure.'))
      assert.ok(trimmed.includes('turn.js exports cases the contract does not list for it.'))
      assert.deepEqual(ranNames(root),['first-output.js'])
      readWritten(smokeFile(root),smokeWant(root,['first-output.js']))
    })

  test('says in a plain line that a module exports no cases, leaves it out and returns 1',async()=>{
    const source=moduleSource('turn.js').replace('export const cases=','const cases=')
    const root=madeRoot({modules:['turn.js'],withProfiles:false,sources:{'turn.js':source}})
    const {code,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,1)
    assert.ok(trimmed.includes('turn.js does not export cases.'))
    assert.deepEqual(ranNames(root),[])
  })

  test('says in plain words which package or file a module needs, with no path, leaves the module out and returns 1',
    async()=>{
      const root=fresh(roots.unloadable()),{code,lines,trimmed}=await runIn(root,['smoke'])
      assert.equal(code,1)
      assert.ok(trimmed.includes('notes.js needs the package made-up-package, which is not installed. Run npm ci.'))
      assert.ok(trimmed.includes('turn.js needs tests/baseline/stage.js, which is not in this checkout.'))
      assert.ok(trimmed.includes('first-output.js needs the package made-up-site-package, which is not installed. '
        +'Run npm ci --prefix site.'))
      assert.deepEqual(shown(lines,[['the root',root],['the temp folder',dirname(root)]]),[])
      readWritten(smokeFile(root),smokeWant(root,[]))
    })

  test('says what to run when the site\'s packages, its build or the pinned Chromium are not there',async()=>{
    const root=fresh(roots.notInstalled()),{code,lines}=await runIn(root,['smoke'])
    assert.equal(code,1)
    const said=(name,words)=>lines.some(line=>line.includes(words))&&lines.some(line=>line.includes(name))
    assert.ok(said('first-output.js','Run npm ci --prefix site.'),'nothing says to install the site\'s packages')
    assert.ok(said('notes.js','Run npm --prefix site run build.'),'nothing says to build the site')
    assert.ok(said('turn.js','The pinned Chromium is not installed. Run npx playwright install chromium.'),
      'nothing says to install Chromium')
    assert.deepEqual(shown(lines,[['the root',root],['the path Playwright named','/made-up-cache']]),[])
  })

  test('names no package that Node gives by words that are no package name',async()=>{
    const root=madeRoot({modules:['turn.js'],withProfiles:false,held:[],
      sources:{'turn.js':moduleSource('turn.js',{imports:'import \'studio example\''})}})
    const {lines,trimmed}=await runIn(root,['smoke'])
    assert.ok(trimmed.includes('turn.js needs a package that is not installed. Run npm ci.'))
    assert.deepEqual(shown(lines,[['the words','studio example']]),[])
  })

  test('names a package that is installed by half, and never the path Node looked for',async()=>{
    const importing=specifier=>({imports:'import '+JSON.stringify(specifier)})
    const root=madeRoot({held:[],sources:{
      'first-output.js':moduleSource('first-output.js',importing('made-up-half')),
      'notes.js':moduleSource('notes.js',importing('@made-up/half')),
      'turn.js':moduleSource('turn.js',importing('Studio.example'))},
    files:Object.fromEntries(['made-up-half','@made-up/half'].map(name=>
      ['node_modules/'+name+'/package.json',JSON.stringify({name})]))})
    const {code,lines,trimmed}=await runIn(root,['smoke'])
    assert.equal(code,1)
    assert.deepEqual(shown(lines,[['the root',root],['a name that is no package name','Studio.example']]),[])
    assert.ok(trimmed.includes('first-output.js needs the package made-up-half, which is not installed. Run npm ci.'))
    assert.ok(trimmed.includes('notes.js needs the package @made-up/half, which is not installed. Run npm ci.'))
    assert.ok(trimmed.includes('turn.js needs a package that is not installed. Run npm ci.'))
  })

  test('names a package that another package holds in a node_modules folder of its own',async()=>{
    const root=madeRoot({modules:['turn.js'],withProfiles:false,held:[],
      sources:{'turn.js':moduleSource('turn.js',{imports:'import \'made-up-outer\''})},
      files:{'node_modules/made-up-outer/package.json':JSON.stringify({name:'made-up-outer',type:'module',main:'index.js'}),
        'node_modules/made-up-outer/index.js':'import \'made-up-inner\'\n',
        'node_modules/made-up-outer/node_modules/made-up-inner/package.json':JSON.stringify({name:'made-up-inner'})}})
    const {trimmed}=await runIn(root,['smoke'])
    assert.ok(trimmed.includes('turn.js needs the package made-up-inner, which is not installed. Run npm ci.'))
  })

  // What turn.js, alone in its checkout, makes smoke print when measure does this.
  const failingWith=async body=>{
    const root=madeRoot({modules:['turn.js'],withProfiles:false,held:[],sources:{'turn.js':moduleSource('turn.js',{body})}})
    return (await runIn(root,['smoke'])).lines
  }
  const oddErrors=[['a name with digits','name',serialText],['a name that does not end in Error','name','Studio'],
    ['a code with digits','code',serialText],['a code with a path behind it','code','ENOENT '+homePath]]
  for(const [what,key,value] of oddErrors){
    test('prints Error and nothing of '+what,async()=>{
      const lines=await failingWith('throw Object.assign(new Error(\'made up\'),{'+key+':'+JSON.stringify(value)+'})')
      assert.deepEqual(shown(lines,[['the planted '+key,value]]),[])
      assert.ok(lines.some(line=>line.startsWith('turn.js failed: Error at ')),'no line says that turn.js failed')
    })
  }

  for(const [code,path] of [['ENOENT','private-plan.txt'],['EACCES','site/public/auth-client.js']]){
    test('says '+code+' and no advice when a file error is none that a command mends',async()=>{
      const lines=await failingWith('throw Object.assign(new Error(\'made up\'),{code:'+JSON.stringify(code)
        +',path:new URL('+JSON.stringify('../../'+path)+',import.meta.url).pathname})')
      assert.ok(lines.some(line=>line.startsWith('turn.js failed: Error '+code+' at tests/baseline/turn.js:')),'no line says it')
      assert.deepEqual(shown(lines,[['the file',basename(path)]]),[])
    })
  }

  // The stack of an error starts with the message it was made with. Each message here looks like a place in the checkout.
  const named='new URL(\'../../private-plan.txt\',import.meta.url).href+\':12\''
  for(const [what,body] of [['a message with a line like a frame','throw new Error(\'made up\\n    at \'+'+named+')'],
    ['a message that was changed later',
      'const error=new Error(\'read \'+'+named+')\n  error.message=\'made up\'\n  throw error']]){
    test('takes no place from '+what,async()=>{
      const lines=await failingWith(body)
      assert.ok(lines.some(line=>line.startsWith('turn.js failed: Error at tests/baseline/turn.js:')),'no line says it')
      assert.deepEqual(shown(lines,[['the file the message names','private-plan']]),[])
    })
  }

  const throwingSmoke=once(async()=>{
    const root=fresh(roots.throwing()),result=await runIn(root,['smoke'])
    return {...result,root,kept:existsSync(lastError(root))?readFileSync(lastError(root),'utf8'):''}
  })
  const thrown=[['the asserted text',homePath],['the path outside the checkout','/made-up-private-folder'],
    ['the cause',serialText],['the message','the turn went wrong'],['the words of the assertion','what the stage expected']]

  test('prints an error\'s name, its code and its frames inside the checkout, and never its message, a path or a cause',
    async()=>{
      const {code,lines,root}=await throwingSmoke(),text=lines.join('\n')
      assert.equal(code,1)
      assert.deepEqual(ranNames(root),moduleNames)
      const errors=[['first-output.js','AssertionError','ERR_ASSERTION'],['notes.js','ENOENT'],['turn.js','TypeError']]
      for(const [name,...facts] of errors){
        const line=lines.find(entry=>entry.includes(name)&&facts.every(fact=>entry.includes(fact)))??''
        assert.ok(line,'no line holds '+name+' with '+facts.join(' and '))
        assert.match(line,new RegExp('tests/baseline/'+name.replace('.','\\.')+':\\d+'))
        assert.ok(line.includes('tmp/baseline/last-error.txt'),'the line for '+name+' does not name last-error.txt')
      }
      assert.deepEqual(shown(lines,[...thrown,['the root',root]]),[])
      assert.ok(!text.includes('file://'),'a printed frame holds a file URL')
    })

  test('keeps each error whole in tmp/baseline/last-error.txt under its module\'s name',async()=>{
    const {kept}=await throwingSmoke()
    assert.deepEqual(thrown.filter(([,text])=>!kept.includes(text)).map(([what])=>what),[])
    const places=[['first-output.js',homePath],['notes.js','/made-up-private-folder'],['turn.js',serialText]]
      .map(([name,text])=>[kept.indexOf(name),kept.indexOf(text)])
    assert.ok(places.every(([name,text])=>name>=0&&name<text),'an error does not stand under its module\'s name')
    assert.ok(places.every(([name],i)=>i===0||places[i-1][1]<name),'the errors are not in the order the modules ran')
  })

  test('empties last-error.txt when the next command starts',async()=>{
    const {root}=await throwingSmoke()
    writeTree(root,{'tmp/made-up-pass.json':record.serialise(passRecord)})
    const {code}=await runIn(root,['check',join(root,'tmp','made-up-pass.json')])
    assert.equal(code,0)
    assert.equal(readFileSync(lastError(root),'utf8'),'')
  })
})

describe('the check command',()=>{
  test('prints the summary of a pass',async()=>{
    const {code,trimmed}=await checkedPass(),count=passRecord.series.length.toLocaleString('en-US')
    assert.equal(code,0)
    assert.deepEqual(trimmed.slice(0,2),['Pass 1 of 1a1a1a1, '+startDate,'Load 1.42 1.60 1.71 before, 2.05 1.88 1.75 after'])
    // Every series of one run of attempts reports the same warm-up attempts, so they count once for the run.
    const runOf=s=>[s.case,s.surface,s.profile,s.state,s.fixture.name,s.fixture.store,s.model].join(' ')
    const warmUps=new Map()
    for(const s of passRecord.series) warmUps.set(runOf(s),Math.max(warmUps.get(runOf(s))??0,s.discarded))
    const made=[...warmUps.values()].reduce((sum,n)=>sum+n,0)
    assert.ok(made<passRecord.series.reduce((sum,s)=>sum+s.discarded,0))
    assert.equal(trimmed[2],'Left out: 0 dropped, 0 refused, 0 over-limit, in 0 of '+count+' series. '
      +made.toLocaleString('en-US')+' warm-up attempts')
    assert.ok(trimmed.includes('greeting-13k: not-reproduced, 20 cases'))
  })

  test('prints a line for each surface and profile that was opened, with what the link was measured to be',async()=>{
    const {trimmed}=await checkedPass()
    assert.ok(trimmed.includes('desktop-web none, '+openings('desktop-web','none')+' openings. Clock error at most 2 ms'))
    assert.ok(trimmed.includes('portal-web none, '+openings('portal-web','none')+' openings. '
      +'Round trip not slowed. Down not slowed. Up not slowed. CPU 1. Clock error at most 3 ms'))
    assert.ok(trimmed.includes('portal-web constrained, '+openings('portal-web','constrained')+' openings. '
      +'Round trip 400 expected, 396 to 409 measured. Down 400, 396 to 409. Up 400, 396 to 409. CPU 1. Clock error at most 3 ms'))
    const start='portal-web slow-mobile, '+openings('portal-web','slow-mobile')+' openings. '
    const mobile=trimmed.find(line=>line.startsWith(start))??''
    assert.ok(mobile.includes('Round trip 150 expected, 146 to 159 measured. Down 1,600, 1,596 to 1,609. Up 750, 746 to 759. '
      +'CPU 4 expected, 3.9 to 4.1 measured, asked 4.4'))
  })

  test('prints each phrase of step 1 in order, with its cells, and that the record covers step 1',async()=>{
    const {trimmed}=await checkedPass()
    assert.deepEqual(trimmed.filter(line=>phraseNames.some(phrase=>line.startsWith(phrase+': '))),phraseLines)
    assert.equal(trimmed.filter(line=>line).at(-1),'This record covers step 1.')
  })

  test('prints the cuts by name, what has no series at all and the fixed rows by need',async()=>{
    const {trimmed}=await checkedPass()
    const cutLines=['not-run: calls scheduled-greeting','harness-limit: queue-ms','not-run: paragraph-100k',
      'not-run: key-to-paint-ms typing-end portal-web slow-mobile','harness-limit: save-total-ms save-auto large']
    assert.ok(trimmed.includes('Cut by a module: 5'))
    assert.deepEqual(cutLines.filter(line=>!trimmed.includes(line)),[])
    assert.ok(trimmed.includes('With no series at all: the case scheduled-greeting, the measure queue-ms of turn.js, '
      +'the fixture paragraph-100k'))
    assert.ok(trimmed.includes('Not measured in step 1: 14'))
    const printed=need=>(trimmed.find(line=>line.startsWith(need+': '))??'').slice(need.length+2).split(', ').sort()
    assert.deepEqual(fixedByNeed.map(([need])=>[need,printed(need)]),fixedByNeed)
  })

  test('says which phrase is short and why, cell by cell, and returns 1',async()=>{
    const {code,trimmed}=await checking('short')
    assert.equal(code,1)
    const at=trimmed.indexOf('time-to-first-output: short, 13 of 14 cells')
    assert.ok(at>=0,'no line says that the phrase is short')
    assert.equal(trimmed[at+1],'no series: first-output-ms first-message desktop-web none cold first small complete')
    assert.equal(trimmed.filter(line=>line).at(-1),'This record is short in 1 phrase of 8.')
  })

  test('ends more than 20 lines under one phrase with and N more',async()=>{
    const {code,trimmed}=await checking('long')
    assert.equal(code,1)
    assert.ok(trimmed.includes('first-turn-cost: short, 52 of 76 cells'))
    assert.equal(trimmed.filter(line=>line.startsWith('no series: assembled-bytes/')).length,20)
    assert.ok(trimmed.includes('and 4 more'))
  })

  test('prints 20 lines under one phrase with nothing after them',async()=>{
    const {trimmed}=await checking('twenty')
    assert.equal(trimmed.filter(line=>line.startsWith('no series: assembled-bytes/')).length,20)
    assert.ok(!trimmed.some(line=>/^and \d+ more$/.test(line)),'a line counts what is not there')
  })

  test('counts what was left out and the warm-up attempts',async()=>{
    const {code,trimmed}=await checking('small')
    assert.equal(code,1)
    assert.ok(trimmed.includes('Left out: 1 dropped, 1 refused, 1 over-limit, in 1 of 8 series. 38 warm-up attempts'))
    assert.ok(trimmed.includes('greeting-13k: named, 3 cases'))
  })

  test('counts a series that lacks a value once, whether it was dropped, refused or over the limit',async()=>{
    const {trimmed}=await checking('threeLeft')
    assert.ok(trimmed.some(line=>line.startsWith('Left out: 1 dropped, 1 refused, 1 over-limit, in 3 of 8 series.')))
  })

  // Under a finding: its largest input, then the cases that reached 12,500, the sized cases and the cases in which a usage
  // report reached the input, each only when it holds a case.
  const findingAt=(lines,first)=>lines.slice(lines.indexOf(first),lines.indexOf(first)+5)
  test('prints what the 13k finding of a pass holds: the largest input, the sized cases and the paths',async()=>{
    const {lines}=await checkedPass()
    assert.deepEqual(findingAt(lines,'greeting-13k: not-reproduced, 20 cases').slice(0,4),
      ['greeting-13k: not-reproduced, 20 cases','  largest meter-fallback-input: greeting-all-tools 11,240',
        '  sized, never counted: greeting-universe-always 14,310, greeting-tool-rounds 13,480',
        '  usage report reached the run\'s input: greeting-agent-report'])
  })

  test('prints the cases of a finding that reached 12,500',async()=>{
    const {lines}=await checking('small')
    assert.deepEqual(findingAt(lines,'greeting-13k: named, 3 cases'),['greeting-13k: named, 3 cases',
      '  largest meter-fallback-input: greeting-all-tools 12,900','  reached 12,500: greeting-all-tools 12,900',
      '  sized, never counted: greeting-universe-always 14,310','  usage report reached the run\'s input: greeting-native'])
  })

  test('prints none for a finding with no largest case, and no line for a list that holds no case',async()=>{
    const {code,lines}=await checking('noInput'),[,largest,next]=findingAt(lines,'greeting-13k: not-reproduced, 20 cases')
    assert.equal(code,1)
    assert.equal(largest,'  largest meter-fallback-input: none')
    assert.ok(!next.startsWith('  '),'a line for an empty list: '+next)
  })

  test('reads a smoke record as a smoke run, which is short',async()=>{
    const {code,trimmed}=await checking('smoke')
    assert.equal(code,1)
    assert.equal(trimmed[0],'Smoke run of 1a1a1a1, '+startDate)
    const at=trimmed.indexOf('named-conditions: short')
    assert.ok(at>=0,'no line says that the phrase is short')
    assert.deepEqual(trimmed.slice(at+1,at+3).sort(),
      ['a smoke run is never a full record','the attempts are not those of a full pass'])
    assert.equal(trimmed.filter(line=>line).at(-1),'This record is short in 1 phrase of 8.')
  })

  test('prints a line for a stage note that another stand-in served, and the record still passes',async()=>{
    const {code,trimmed}=await checking('standIn')
    assert.equal(code,0)
    assert.ok(trimmed.includes('Stage note '+(standInAt+1)+' of '+passRecord.stages.length
      +': portal-web constrained was served by hosted-identity'))
    assert.ok(!(await checkedPass()).trimmed.some(line=>line.startsWith('Stage note ')),
      'a pass with no stand-in prints such a line')
  })

  test('prints the place of what the format refuses, never the value, and returns 1',async()=>{
    const {code,lines}=await checking('refused')
    assert.equal(code,1)
    assert.ok(lines.some(line=>line.includes('machine.chip')),'no line names the place')
    assert.deepEqual(shown(lines,[['the planted text',serialText]]),[])
  })

  test('says that a file cannot be read, with no path',async()=>{
    const {code,lines,trimmed}=await checking('not-there')
    assert.equal(code,1)
    assert.ok(trimmed.includes('That file cannot be read.'))
    assert.deepEqual(shown(lines,[['the folder',checkFiles()]]),[])
  })

  test('says that a file is not JSON, with no piece of its text',async()=>{
    const {code,lines,trimmed}=await checking('not-json')
    assert.equal(code,1)
    assert.ok(trimmed.includes('That file is not JSON.'))
    const hidden=[['the planted text',homePath],['the start of the text','"version"'],['the folder',checkFiles()]]
    assert.deepEqual(shown(lines,hidden),[])
  })

  for(const [what,name] of [['a repeated key','twice'],['a repeated key whose first copy holds planted text','twice-planted'],
    ['text that is laid out another way','spread-out']]){
    test('refuses '+what+', because the text is not the serialised record',async()=>{
      const {code,lines,trimmed}=await checking(name)
      assert.equal(code,1)
      assert.ok(lines.some(line=>line.trim()),'nothing says why')
      assert.ok(!trimmed.some(line=>line.startsWith('Pass ')||line==='This record covers step 1.'),'the record was summed up')
      assert.deepEqual(shown(lines,[['the planted text',emailText]]),[])
    })
  }
})

describe('the compare command',()=>{
  const oneFolder=once(async()=>{
    const folder=tempFolder()
    for(const [number,value] of [[1,100],[2,110],[10,104]]) passFile(folder,passAt(number,setFigure(value)))
    writeTree(folder,{'smoke.json':'not a pass\n','notes.txt':'words\n',[madeCommit+'-x.json']:'not a pass\n',
      [madeCommit+'-4.json.bak']:'not a pass\n'})
    return {...await runIn(roots.plain(),['compare',folder]),folder}
  })

  test('takes a folder for its files named <commit>-<number>.json, in the order of the number',async()=>{
    const {code,trimmed,lines,folder}=await oneFolder()
    assert.equal(code,0)
    assert.deepEqual(trimmed.filter(line=>line.startsWith('Pass ')),[1,2,10].map(number=>passLine(number)))
    assert.deepEqual(shown(lines,[['the folder',folder]]),[])
  })

  test('prints the first three lines of the summary for each pass and no more of it',async()=>{
    const {trimmed}=await oneFolder()
    const starting=start=>trimmed.filter(line=>line.startsWith(start)).length
    assert.deepEqual([starting('Load '),starting('Left out: '),starting('greeting-13k: ')],[3,3,0])
  })

  test('prints a line for each figure with the value of each pass, and says how the middle of two passes is taken',async()=>{
    const {lines}=await oneFolder(),line=figureLine(lines,figureCell,'p50')
    assert.deepEqual([100,110,104].filter(value=>!holdsNumber(line,value)),[])
    assert.ok(figureLine(lines,figureCell,'max'),'no line for the largest value')
    assert.ok(lines.some(entry=>/middle/i.test(entry)&&/smaller/i.test(entry)),
      'no line says that the middle of two is the smaller')
  })

  test('compares two folders, one for each build',async()=>{
    const [before,after]=scenarios.within(),folders=[tempFolder(),tempFolder()]
    before.forEach(r=>passFile(folders[0],r))
    after.forEach(r=>passFile(folders[1],r))
    const {code,lines,trimmed}=await runIn(roots.plain(),['compare',folders[0],'--',folders[1]])
    assert.equal(code,0)
    assert.deepEqual(trimmed.filter(line=>line.startsWith('Pass ')),[passLine(1),passLine(2),passLine(3,'4d'.repeat(20))])
    const line=figureLine(lines,figureCell,'p50')
    assert.deepEqual([100,110,104].filter(value=>!holdsNumber(line,value)),[])
    assert.ok(line.includes('no larger than the spread'))
  })

  test('compares files on both sides and says when a change is no larger than the spread',async()=>{
    const {code,lines,trimmed}=await comparing(scenarios.within())
    assert.equal(code,0)
    assert.equal(trimmed.filter(line=>line.startsWith('Pass ')).length,3)
    assert.ok(figureLine(lines,figureCell,'p50').includes('no larger than the spread'))
  })

  test('prints same for a change of 0',async()=>{
    const {lines}=await comparing(scenarios.same()),line=figureLine(lines,figureCell,'p50')
    assert.ok(line.includes('same'))
    assert.ok(!line.includes('no larger than the spread'))
  })

  test('prints a change that is larger than the spread as a figure, beside the spread',async()=>{
    const {lines}=await comparing(scenarios.beyond()),line=figureLine(lines,figureCell,'p50')
    assert.deepEqual([63,10].filter(value=>!holdsNumber(line,value)),[])
    assert.ok(line.includes('change +63'),'the change has no sign')
    assert.ok(!line.includes('no larger than the spread')&&!line.includes('same'))
  })

  test('prints an infinite change as to over-limit or from over-limit',async()=>{
    const to=figureLine((await comparing(scenarios.toOverLimit())).lines,timedCell,'max')
    const from=figureLine((await comparing(scenarios.fromOverLimit())).lines,timedCell,'max')
    assert.ok(to.includes('to over-limit')&&!to.includes('from over-limit'))
    assert.ok(from.includes('from over-limit'))
  })

  test('prints the outcomes of a cell when they differ between passes, and only then',async()=>{
    const differs=figureLine((await comparing(scenarios.outcomes())).lines,figureCell,'p50')
    assert.ok(differs.includes('complete')&&differs.includes('failed'))
    assert.ok(!figureLine((await comparing(scenarios.within())).lines,figureCell,'p50').includes('complete'))
  })

  test('names a cell that only one side holds, and the side',async()=>{
    const {code,lines}=await comparing(scenarios.oneSided())
    assert.equal(code,0)
    assert.ok(lines.includes('Only before: '+plainCell),'no line names the cell and its side')
  })

  test('counts the cells with no value in any pass',async()=>{
    const empty=small.series.filter(s=>s.p50===null).length
    assert.ok(empty>0)
    assert.ok((await comparing(scenarios.within())).lines.includes('Cells with no value in any pass: '+empty))
  })

  test('refuses a side with no pass',async()=>{
    const {folder}=await oneFolder(),empty=tempFolder()
    for(const args of [[folder,'--'],[empty,'--',folder],[empty]]){
      const {code,trimmed}=await runIn(roots.plain(),['compare',...args])
      assert.equal(code,1)
      assert.ok(trimmed.includes('There is no pass to compare on one side.'))
    }
  })

  test('prints the lines of a refusal and returns 1',async()=>{
    const {code,lines}=await comparing(scenarios.unlike())
    assert.equal(code,1)
    assert.ok(lines.some(line=>line.includes('machine.power')),'no line names what differs')
  })

  test('refuses a folder that holds two commits and shows how to compare them',async()=>{
    const root=fresh(roots.plain()),folder=join(root,'tmp','two'),next='4d'.repeat(20)
    passFile(folder,passAt(1))
    passFile(folder,passAt(2,nextBuild()))
    const {code,lines,trimmed}=await runIn(root,['compare',folder])
    assert.equal(code,1)
    assert.deepEqual([madeCommit,next].filter(commit=>!lines.some(line=>line.includes(commit))),[])
    const shownWay=([a,b])=>'compare tmp/two/'+a+'-*.json -- tmp/two/'+b+'-*.json'
    assert.ok(trimmed.some(line=>line.endsWith(shownWay([madeCommit,next]))||line.endsWith(shownWay([next,madeCommit]))),
      'no line shows the command')
    assert.deepEqual(shown(lines,[['the root',root]]),[])
  })

  test('shows a command for each further commit of a folder that holds three',async()=>{
    const folder=tempFolder(),commits=[madeCommit,'4d'.repeat(20),'5e'.repeat(20)]
    commits.forEach((commit,i)=>passFile(folder,passAt(i+1,r=>{r.build.commit=commit})))
    const {trimmed}=await runIn(roots.plain(),['compare',folder])
    const commands=trimmed.filter(line=>line.startsWith('Compare two builds with: '))
    assert.equal(commands.length,2)
    assert.deepEqual(commits.filter(commit=>!commands.some(line=>line.includes(commit))),[])
  })
})

describe('estimate',()=>{
  test('gives took for both when there is no series',()=>{
    assert.deepEqual(run.estimate([],4200,madePace),{least:4200,most:4200})
  })

  test('skips a group that made no attempt',()=>{
    const idle=timed(noteGroup('typing-middle','desktop-web','none','note-1k'),'key-to-paint-ms',0,14,{overlap:'poll'})
    assert.deepEqual(run.estimate([idle],4200,madePace),{least:4200,most:4200})
  })

  // 3 warm turns after 3 warm-ups, 300 ms each, in a run of 10,000 ms: 6 attempts explain 1,800 ms and 8,200 are left.
  // A full pass makes 50, so 47 more: 10,000 + 47 x 300. At most 53 x 300 + 8,200 x 53/6.
  const desktopTurns=[timed(pageGroup('desktop-web','none'),'first-output-ms',3,300),
    timed(pageGroup('desktop-web','none'),'meter-fallback-input',3,3402)]
  test('grows the attempts by the plan of their kind, takes each from the ms series alone and spreads the rest',()=>{
    assert.ok(nearBoth(estimated(desktopTurns,10000,madePace),[24100,15900+8200*53/6]))
  })

  const portalTurns=[timed(pageGroup('portal-web','none'),'first-output-ms',3,300)]
  test('raises a warm portal turn to the pace, and to none when no pace is given',()=>{
    assert.ok(nearBoth(estimated(portalTurns,10000,madePace),[245000,265000]),'with a pace')
    assert.ok(nearBoth(estimated(portalTurns,10000),[24100,15900+8200*53/6]),'with no pace')
  })

  // One cold attempt of 900 ms in a run of 3,000 ms: the 2,100 left are its opening, and each of the 9 more opens again.
  const coldTurn=[timed(pageGroup('portal-web','none',{state:'cold',discarded:0}),'first-output-ms',1,900)]
  test('opens again for every added cold attempt and does not raise a cold group to a pace',()=>{
    assert.ok(nearBoth(estimated(coldTurn,3000,madePace),[30000,30000]))
  })

  // Three cold saves of 180 ms in a run of 9,000 ms: 8,460 are left, so 2,820 for each opening, and 47 more open again.
  test('does not raise a cold save on the portal to the pace of saves',()=>{
    const cold=timed(noteGroup('save-shortcut','portal-web','none','note-1k',{state:'cold',discarded:0}),'save-total-ms',3,180)
    assert.ok(nearBoth(estimated([cold],9000,madePace),[9000+47*180+47*2820,50*180+8460*50/3]))
  })

  test('takes no opening for a group that made no attempt',()=>{
    const idle=timed({...noteGroup('typing-middle','desktop-web','none','note-1k'),discarded:0},'key-to-paint-ms',0,14)
    assert.ok(nearBoth(estimated([...coldTurn,idle],3000,madePace),[30000,30000]))
  })

  // A discarded cold attempt keeps the growth of the attempts below that of the openings: 11/2 beside 10.
  test('never gives a most below least',()=>{
    const cold=timed(pageGroup('portal-web','none',{state:'cold',discarded:1}),'first-output-ms',1,900)
    assert.ok(nearBoth(estimated([cold],3000,madePace),[3000+9*900+9*1200,3000+9*900+9*1200]))
  })

  test('takes no time for an attempt from a figure that is over the limit',()=>{
    const over=withRanks(seriesOf(pageGroup('desktop-web','none'),'first-output-ms',[],{attempts:3,overLimit:3}))
    assert.equal(over.p50,'over-limit')
    assert.ok(nearBoth(estimated([over],10000,madePace),[10000,10000*53/6]))
  })

  const keys=noteGroup('typing-middle','desktop-web','none','note-1k')
  test('raises keys to the pace of keys, and uses the pace alone where a group has no ms series',()=>{
    const wanted=[24000,22000+2000*220/30]
    assert.ok(nearBoth(estimated([timed(keys,'key-to-paint-ms',10,14)],5000,madePace),wanted),'with an ms series')
    assert.ok(nearBoth(estimated([timed(keys,'mounted-rows',10,60)],5000,madePace),wanted),'with a count series alone')
    assert.ok(nearBoth(estimated([timed(keys,'mounted-rows',10,60)],5000),[5000,5000*220/30]),'with neither')
  })

  test('raises a portal save to the pace of saves and leaves a desktop save as it is',()=>{
    const save=surface=>[timed(noteGroup('save-shortcut',surface,'none','note-1k',{discarded:2}),'save-total-ms',3,180)]
    assert.ok(nearBoth(estimated(save('portal-web'),9000,madePace),[9000+47*1500,52*1500+1500*52/5]),'on the portal')
    assert.ok(nearBoth(estimated(save('desktop-web'),9000,madePace),[9000+47*180,52*180+8100*52/5]),'on the desktop')
  })

  test('grows the rest by the largest growth among the groups that are not keys',()=>{
    const unwarmed=timed({...keys,discarded:0},'key-to-paint-ms',10,14)
    assert.ok(nearBoth(estimated([unwarmed,...desktopTurns],20000,madePace),[20000+19000+14100,20000+15900+17200*53/6]))
  })

  test('takes the largest attempts and the largest discarded of a group',()=>{
    const fewer=timed({...pageGroup('desktop-web','none'),discarded:1},'luma-added-ms',2,120)
    for(const series of [[...desktopTurns,fewer],[fewer,...desktopTurns]]){
      assert.ok(nearBoth(estimated(series,10000,madePace),[24100,15900+8200*53/6]))
    }
  })

  test('holds the time of a full run of a made-up cost model between least and most',()=>{
    const took=costOf(plans.smoke),full=costOf(plans.pass),{least,most}=run.estimate(costSeries(plans.smoke),took,madePace)
    assert.ok(took<least,'least is not above the smoke run')
    assert.ok(least<=full,'the full run is below least')
    assert.ok(full<=most,'the full run is above most')
    assert.ok(most<full*4,'most is no estimate of this run')
  })
})

describe('leftOpen',()=>{
  test('prints the line and names a kind when something is still open after the wait, and never ends the process itself',()=>{
    const {status,stdout}=leftOpenRun(true),line=stdout.split('\n').find(entry=>entry.startsWith(leftOpenLine))??''
    assert.equal(status,0)
    assert.ok(line.includes('TCPServerWrap'),'the line does not name the open server')
    assert.ok(stdout.indexOf('the server closed')>stdout.indexOf(leftOpenLine),'the process ended before the server closed')
  })

  test('waits ten seconds when no wait is given',t=>{
    const lines=[]
    t.mock.timers.enable({apis:['setTimeout']})
    run.leftOpen(line=>lines.push(line))
    t.mock.timers.tick(9999)
    assert.equal(lines.length,0)
    t.mock.timers.tick(1)
    assert.equal(lines.length,1)
  })

  test('prints nothing and does not keep the process alive when nothing is open',()=>{
    const {status,stdout}=leftOpenRun(false)
    assert.equal(status,0)
    assert.equal(stdout,'')
  })
})

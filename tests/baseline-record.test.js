import test,{describe} from 'node:test'
import assert from 'node:assert/strict'
import * as record from './baseline/record.js'

// Contract A's lists, written out here from the contract's text. They are never taken from record.js: a test that
// shares a list with the code cannot notice an entry that both forgot.
const parts=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media','wrapper',
  'other','unsplit','provider-context']
const measures={
  'turn.js':{
    count:['calls','tool-steps','provider-processes','provider-tool-events','optional-reads','probes','state-writes','key-opens',
      'estimated-input','estimated-output'],
    bytes:['assembled-bytes','transport-bytes','output-bytes','state-bytes'],
    ms:['turn-ms','model-ms','queue-ms','retry-wait-ms','state-write-ms']},
  'first-output.js':{
    ms:['progress-ms','first-output-ms','luma-added-ms'],
    count:['calls','estimated-input','transcript-writes','sign-in-reads','requests-after-end']},
  'notes.js':{
    ms:['key-to-paint-ms','key-handler-ms','save-wait-ms','save-round-trip-ms','save-total-ms','state-write-ms'],
    bytes:['save-payload-bytes','save-up-bytes','save-down-bytes','state-bytes'],
    count:['state-writes','sign-in-reads','mounted-rows']}}
const cases={
  'turn.js':['greeting-native','greeting-in-text','greeting-desktop','greeting-direct','greeting-worker','greeting-long-history',
    'greeting-few-tools','greeting-all-tools','greeting-actions','greeting-universe-empty','greeting-universe-guided',
    'greeting-learning','greeting-busy-slot','greeting-rate-limited','greeting-invalid-decision','diagram-reference-short',
    'diagram-reference-long','diagram-picker','recording-accepted','recording-refused','machine-task','delegated-chat',
    'notes-writing','scheduled-greeting'],
  'first-output.js':['first-message'],
  'notes.js':['typing-start','typing-middle','typing-end','enter-middle','backspace-middle','typing-in-save','save-auto',
    'save-shortcut']}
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
  {measure:'key-to-paint-ms',case:'typing-in-save',surface:'portal-web',profile:'constrained',fixture:'note-266k'},{p95:true})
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

const fixtureSizes={greeting:{},'history-long':{turns:40},'diagram-short':{characters:9000},'diagram-long':{characters:12000},
  recording:{mediaBytes:480000},'note-1k':{characters:1000,lines:20},'note-133k':{characters:132911,lines:2659},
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
const turnGroup=(name,changes={})=>({case:name,surface:'coordinator',route:'portal-agent',profile:'none',state:'warm',
  attempt:'first',outcome:'complete',fixture:'greeting',store:'small',model:'scripted-0',discarded:3,...changes})
const turnSetups={'greeting-desktop':{route:'desktop-agent'},'greeting-direct':{route:'portal-direct'},
  'greeting-worker':{route:'portal-worker'},'greeting-long-history':{fixture:'history-long'},
  'diagram-reference-short':{fixture:'diagram-short'},'diagram-reference-long':{fixture:'diagram-long'},
  'diagram-picker':{fixture:'diagram-long',outcome:'failed'},'recording-accepted':{fixture:'recording'},
  'recording-refused':{fixture:'recording',outcome:'refused'},'notes-writing':{route:'notes-writing'}}
const partSeries=(group,n,extra={})=>parts.map((part,i)=>part==='provider-context'
  ?unknownOf(group,'assembled-bytes',{...extra,part}):seriesOf(group,'assembled-bytes',steps(n,900+100*i,3),{...extra,part}))
// The series of the whole attempt. A case that fails or is refused makes no call, so its counts are 0.
function turnSeries(group,n){
  const done=group.outcome==='complete'
  return [...Object.entries(turnCounts).map(([measure,value])=>seriesOf(group,measure,same(n,done?value:0))),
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
    if(attempt==='retry') series.push(seriesOf(group,'retry-wait-ms',steps(plan.few,1000,5)))
  }
  return {series,
    missing:[{phrase:'first-turn-cost',part:'calls',need:'not-run',case:'scheduled-greeting'},
      {phrase:'first-turn-cost',part:'queue-ms',need:'harness-limit'}],
    findings:[{key:'greeting-13k',result:'not-reproduced',cases:['greeting-native','greeting-in-text','greeting-all-tools']}],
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
    seriesOf(group,'calls',same(n,1)),seriesOf(group,'estimated-input',same(n,3341)),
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
const [plainAt,partAt,callAt,delaysAt,unknownAt,noteAt]=[0,1,2,3,4,5]
const smallSeries=[
  seriesOf(turnGroup('greeting-long-history',{fixture:'history-long'}),'calls',same(5,1)),
  seriesOf(turnGroup('greeting-native'),'assembled-bytes',steps(5,1000,3),{part:'guidance'}),
  seriesOf(turnGroup('machine-task'),'transport-bytes',steps(5,7000,10),{call:2}),
  seriesOf(pageGroup('portal-web','slow-mobile'),'first-output-ms',steps(5,1300,290),
    {delays:steps(5,400,290),attempts:8,overLimit:1,harnessDrops:1,refused:1}),
  unknownOf(turnGroup('greeting-native'),'assembled-bytes',{part:'provider-context'}),
  seriesOf(noteGroup('typing-middle','desktop-web','none','note-mixed',{store:'large'}),'key-to-paint-ms',steps(5,14,1),
    {overlap:'any'})]
const fixedRow={phrase:'first-turn-cost',part:'price',need:'paid-call'}
const narrowCut={phrase:'slow-networks',part:'key-to-paint-ms',need:'harness-limit',case:'typing-end',surface:'portal-web',
  profile:'constrained',store:'large'}
const smallOutput={series:smallSeries,missing:[{phrase:'tool-calls',part:'tool-steps',need:'not-run'},narrowCut],
  findings:[{key:'greeting-13k',result:'named',cases:['greeting-native','greeting-all-tools']}],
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
    assert.deepEqual(Object.values(cases).map(list=>list.length),[24,1,8])
    assert.deepEqual(Object.values(measures).map(units=>Object.values(units).flat().length),[19,8,13])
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
  for(const index of [partAt,callAt,unknownAt]) target.series[index].fixture.sizes.characters=100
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

  test('accepts what rules 4, 9, 10 and 12 allow',()=>assertAllAccepted(sharedAccepted.map(([what,edit])=>[what,onOutput(edit)])))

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

  test('accepts what rules 4, 9, 10 and 12 allow',()=>assertAllAccepted(sharedAccepted.map(([what,edit])=>[what,onRecord(edit)])))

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
      'key-to-paint-ms typing-in-save portal-web constrained first note-266k small complete',fewRanked,'slow-networks'],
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

  test('refuses a record with no greeting-13k finding',()=>{
    const result=record.check({...passRecord,findings:[]})
    assert.ok(shortOf(result,'first-turn-cost').includes('no greeting-13k finding'))
    assert.equal(result.passed,false)
  })

  test('refuses a greeting-13k finding that names a case with no series',()=>{
    const finding={...passRecord.findings[0],cases:['greeting-native','scheduled-greeting']}
    const result=record.check({...passRecord,findings:[finding]})
    assert.ok(shortOf(result,'first-turn-cost')
      .includes('the greeting-13k finding names a case with no series: scheduled-greeting'))
    assert.equal(result.passed,false)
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
    const row={phrase:'first-turn-cost',part:'calls',need:'not-run',case:'greeting-desktop'}
    const result=record.check(withRow(without(passRecord,s=>s.case==='greeting-desktop'),row))
    assert.equal(result.passed,true)
    assert.ok(wholeKeys(result.whole).includes('case | greeting-desktop | '))
  })

  const sizeGaps=[['note-1k','characters'],['note-mixed','lines'],['history-long','turns'],['diagram-short','characters'],
    ['diagram-long','characters'],['recording','mediaBytes']]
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

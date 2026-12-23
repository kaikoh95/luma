// The format of a baseline record (Contract A in the step 1 contracts): its lists, ranking, validation, coverage and
// comparison. Pure functions only: nothing here reads a file, a clock, the process or the network.

const byUnit=units=>Object.fromEntries(Object.entries(units).flatMap(([unit,names])=>names.map(name=>[name,unit])))

export const modules={
  'turn.js':{
    cases:['greeting-native','greeting-in-text','greeting-desktop','greeting-direct','greeting-worker',
      'greeting-long-history','greeting-few-tools','greeting-all-tools','greeting-actions','greeting-universe-empty',
      'greeting-universe-guided','greeting-universe-always','greeting-connector-tools','greeting-feature-routes',
      'greeting-tool-rounds','greeting-agent-report','greeting-learning','greeting-busy-slot','greeting-rate-limited',
      'greeting-invalid-decision','diagram-reference-short','diagram-reference-long','diagram-picker','recording-accepted',
      'recording-refused','machine-task','delegated-chat','notes-writing','scheduled-greeting'],
    measures:byUnit({
      count:['calls','tool-steps','provider-processes','provider-tool-events','optional-reads','probes','state-writes',
        'key-opens','estimated-input','meter-fallback-input','estimated-output'],
      bytes:['assembled-bytes','transport-bytes','output-bytes','state-bytes'],
      ms:['turn-ms','model-ms','queue-ms','retry-wait-ms','state-write-ms']}),
    fixtures:['greeting','history-long','universe-always','diagram-short','diagram-long','recording']},
  'first-output.js':{
    cases:['first-message'],
    measures:byUnit({
      ms:['progress-ms','first-output-ms','luma-added-ms'],
      count:['calls','meter-fallback-input','transcript-writes','sign-in-reads','requests-after-end']}),
    fixtures:[]},
  'notes.js':{
    cases:['typing-start','typing-middle','typing-end','enter-middle','backspace-middle','typing-in-save','save-auto',
      'save-shortcut'],
    measures:byUnit({
      ms:['key-to-paint-ms','key-handler-ms','save-wait-ms','save-round-trip-ms','save-total-ms','state-write-ms'],
      bytes:['save-payload-bytes','save-up-bytes','save-down-bytes','state-bytes'],
      count:['state-writes','sign-in-reads','mounted-rows']}),
    fixtures:['note-1k','note-133k','note-266k','paragraph-100k','note-mixed']}}

export const parts=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media',
  'wrapper','other','unsplit','provider-context']

export const fixtures=Object.values(modules).flatMap(module=>module.fixtures)

// Greeting cases made to reach the 13k figure, so they never count towards the result of the finding.
export const sizedCases=['greeting-universe-always','greeting-tool-rounds']

// The eight clauses of step 1 in Luma-v1/01-System.md, in its order and its words.
export const phrases={
  'first-turn-cost':'first-turn cost',
  'time-to-first-output':'p50/p95 time to first output',
  'tool-calls':'tool calls',
  'editor-input-latency':'editor input latency',
  'save-latency':'save latency',
  'named-conditions':'hardware, model, build, fixture size and cold or warm state',
  'slow-networks':'slow-mobile and constrained networks',
  'retries-and-background':'retries and background work'}

export const attempts={
  pass:{turns:50,cold:10,few:5,keys:200,saves:50},
  smoke:{turns:3,cold:1,few:1,keys:10,saves:3}}

const fixedRows=(phrase,need,names)=>names.map(part=>({phrase,part,need}))
export const fixedMissing=[
  ...fixedRows('first-turn-cost','paid-call',
    ['provider-tokens','cache-tokens','reasoning-tokens','price','agent-own-context']),
  ...fixedRows('time-to-first-output','paid-call',['model-time']),
  ...fixedRows('time-to-first-output','mac-app',['credential-helper']),
  ...fixedRows('time-to-first-output','live-portal',['hosted-edge']),
  ...fixedRows('tool-calls','paid-call',['provider-tool-count']),
  ...fixedRows('tool-calls','no-path',['draft-edit-in-place']),
  ...fixedRows('named-conditions','mac-app',['mac-web-view']),
  ...fixedRows('named-conditions','windows-machine',['windows-coordinator']),
  ...fixedRows('named-conditions','linux-machine',['linux-coordinator']),
  ...fixedRows('slow-networks','phone',['real-phone'])]

const moduleNames=Object.keys(modules)
const moduleOf=name=>moduleNames.find(module=>modules[module].cases.includes(name))
const allCases=moduleNames.flatMap(module=>modules[module].cases)
const turnCases=modules['turn.js'].cases
const allMeasures=[...new Set(moduleNames.flatMap(module=>Object.keys(modules[module].measures)))]
const phraseNames=Object.keys(phrases)
const profileNames=['none','constrained','slow-mobile']
const cutNeeds=['not-run','harness-limit']

// Nearest rank over the samples and the attempts that ran over the limit, which rank after every finished sample.
export function rank(samples,overLimit=0){
  const sorted=[...samples].sort((a,b)=>a-b),n=sorted.length+overLimit
  const at=percent=>{
    const place=Math.ceil(n*percent/100)
    return place>sorted.length?'over-limit':sorted[place-1]
  }
  return {n,p50:n?at(50):null,p95:n>=40?at(95):null,max:n?at(100):null}
}

// Its lines name places only, never a refused value or the name of an unknown field, so they can be printed in full.
export class FormatError extends Error{
  constructor(lines){
    super([...lines.slice(0,20),...(lines.length>20?['and '+(lines.length-20)+' more']:[])].join('\n'))
    this.name='FormatError'
  }
}
function refuse(problems){
  if(problems.length) throw new FormatError(problems)
}

// A checker takes a value, its place and the list of problems, and adds a line for each thing the format refuses.
const oneOf=allowed=>(value,place,out)=>{
  if(!allowed.includes(value)) out.push(place+' is not on its list')
}
// The type is tested first, because a pattern also matches an array that holds one fitting string.
const pattern=(shape,what)=>(value,place,out)=>{
  if(typeof value!=='string'||!shape.test(value)) out.push(place+' is not '+what)
}
// At most 1e9, so that a clock reading in place of a duration is refused.
const isAmount=value=>Number.isFinite(value)&&value>=0&&value<=1e9
const amount=(value,place,out)=>{
  if(!isAmount(value)) out.push(place+' is not a number from 0 to 1e9')
}
// Samples and delays are checked as one list, which is named whole: a record holds some hundred thousand of them.
const amounts=(value,place,out)=>{
  if(!Array.isArray(value)||!value.every(sample=>isAmount(sample))) out.push(place+' is not a list of numbers from 0 to 1e9')
}
const wholeFrom=least=>(value,place,out)=>{
  if(!Number.isSafeInteger(value)||value<least||value>1e9) out.push(place+' is not a whole number from '+least+' to 1e9')
}
const whole=wholeFrom(0)
const flag=(value,place,out)=>{
  if(typeof value!=='boolean') out.push(place+' is not true or false')
}
const orNull=checker=>(value,place,out)=>{
  if(value!==null) checker(value,place,out)
}
// A list checks the shape of each entry, then gives the entries that are sound, each with its place, to its rules.
const list=(entry,rules=()=>{})=>(value,place,out)=>{
  if(!Array.isArray(value)){
    out.push(place+' is not a list')
    return
  }
  rules(value.flatMap((item,i)=>{
    const before=out.length,itemPlace=place+'['+i+']'
    entry(item,itemPlace,out)
    return out.length===before?[[item,itemPlace]]:[]
  }),out,place)
}
const holds=length=>(entries,out,place)=>{
  if(entries.length!==length) out.push(place+' does not hold '+length+' sound entries')
}
// An absent field and a field the format does not list are reported at the place of the object that owns them.
// A required field counts only when it is the object's own: JSON.stringify leaves out a field that is inherited.
function closed(required,optional={}){
  const needed=Object.entries(required),allowed=Object.entries(optional)
  return (value,place,out)=>{
    const owner=place||'the top level'
    if(value===null||typeof value!=='object'||Array.isArray(value)){
      out.push(owner+' is not an object')
      return
    }
    const unlisted=Object.keys(value).filter(key=>!Object.hasOwn(required,key)&&!Object.hasOwn(optional,key)).length
    if(unlisted) out.push(owner+' has '+unlisted+(unlisted===1?' field':' fields')+' the format does not list')
    const check=(key,checker)=>checker(value[key],place?place+'.'+key:key,out)
    for(const [key,checker] of needed){
      if(!Object.hasOwn(value,key)||value[key]===undefined) out.push(owner+' has no field '+key)
      else check(key,checker)
    }
    for(const [key,checker] of allowed) if(value[key]!==undefined) check(key,checker)
  }
}

const hex=digits=>pattern(new RegExp('^[0-9a-f]{'+digits+'}$'),digits+' hex digits')
const firstGroup='(0|[1-9]\\d?)',laterGroup='(0|[1-9]\\d{0,2})'
const version=pattern(new RegExp('^'+firstGroup+'\\.'+laterGroup+'\\.'+laterGroup+'$'),'a version')
const macOS=pattern(new RegExp('^macOS '+firstGroup+'\\.'+laterGroup+'(\\.'+laterGroup+')?$'),'a macOS version')
const chip=pattern(/^Apple M[1-9]\d?( Pro| Max| Ultra)?$/,'an Apple chip name')
const browserVersion=pattern(/^[1-9]\d{1,2}\.0\.[1-9]\d{3,4}\.(0|[1-9]\d{0,2})$/,'a browser version')
// Read and written again the text must be the same, so that 30 February is refused.
function date(value,place,out){
  const fits=typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  if(!fits||Number.isNaN(Date.parse(value))||new Date(value).toISOString()!==value) out.push(place+' is not a date')
}

const surfaces=['coordinator','desktop-web','portal-web'],stores=['small','large']
const cutParts=[...allMeasures,...parts,...fixtures]
const madeSizes=['characters','lines','turns','mediaBytes']

const seriesFields={
  measure:oneOf(allMeasures),unit:oneOf(['ms','bytes','count']),surface:oneOf(surfaces),
  route:oneOf(['portal-agent','desktop-agent','portal-direct','portal-worker','schedule','notes-writing','note-editor']),
  profile:oneOf(profileNames),state:oneOf(['cold','warm']),attempt:oneOf(['first','retry','background','child']),
  overlap:oneOf(['none','poll','save','any']),case:oneOf(allCases),outcome:oneOf(['complete','failed','refused']),
  fixture:closed({name:oneOf(fixtures),store:oneOf(stores),
    sizes:closed({stateBytesStart:whole,stateBytesEnd:whole},{characters:whole,lines:whole,turns:whole,mediaBytes:whole})}),
  model:oneOf(['scripted-0','scripted-spread','none']),discarded:whole,attempts:whole,samples:amounts,overLimit:whole,
  harnessDrops:whole,refused:whole}
const seriesOptions={call:wholeFrom(1),part:oneOf(parts),delays:amounts,
  unknown:oneOf([true])}
const series=closed(seriesFields,seriesOptions)
// Rule 7 holds the four ranked fields to what rank gives, so they need no shape of their own.
const ranked=()=>{}
const rankedSeries=closed({...seriesFields,n:ranked,p50:ranked,p95:ranked,max:ranked},seriesOptions)

const missingRow=closed(
  {phrase:oneOf(phraseNames),part:oneOf([...fixedMissing.map(row=>row.part),...cutParts]),
    need:oneOf([...fixedMissing.map(row=>row.need),...cutNeeds])},
  {case:oneOf(allCases),surface:oneOf(surfaces),profile:oneOf(profileNames),store:oneOf(stores)})

// The cases that count towards the result. 12,500 is the smallest input that rounds to 13 thousand.
const countedCases=turnCases.filter(name=>name.startsWith('greeting-')&&!sizedCases.includes(name)),leastReached=12500
const inputOf=(names,least=0)=>closed({case:oneOf(names),input:wholeFrom(least)})
const finding=closed({key:oneOf(['greeting-13k']),result:oneOf(['named','not-reproduced']),cases:list(oneOf(turnCases)),
  largest:orNull(inputOf(countedCases)),reached:list(inputOf(countedCases,leastReached)),sized:list(inputOf(sizedCases)),
  paths:list(oneOf(turnCases))})

const browser=closed({name:oneOf(['chromium','chromium-headless-shell']),version:browserVersion,headless:flag})
const link=closed({expected:amount,before:orNull(amount),after:orNull(amount)})
const traffic=closed({requests:whole,refused:whole})
const stageNote=closed({surface:oneOf(['desktop-web','portal-web']),profile:oneOf(profileNames),
  standIn:orNull(oneOf(['google-sign-in','hosted-identity','intercepted'])),browser,
  control:orNull(closed({rttMs:link,downKbps:link,upKbps:link,
    cpu:closed({expected:amount,asked:orNull(amount),before:orNull(amount),after:orNull(amount)})})),
  clockErrorMs:amount,page:traffic,coordinator:traffic})

const profile=closed({rttMs:amount,downKbps:amount,upKbps:amount,cpuSlowdown:amount,viewport:list(whole,holds(2)),touch:flag})
const recordFields={
  version:oneOf([1]),
  build:closed({commit:hex(40),clean:flag,app:version,assets:hex(16),harness:hex(64)}),
  machine:closed({chip,memoryGB:whole,os:macOS,power:oneOf(['mains','battery']),lowPower:flag}),
  runtime:closed({node:version,browser:orNull(browser)}),
  run:closed({date,pass:whole,attempts:closed({turns:whole,cold:whole,few:whole,keys:whole,saves:whole}),
    loadBefore:list(amount,holds(3)),loadAfter:list(amount,holds(3))}),
  profiles:orNull(closed({none:profile,constrained:profile,'slow-mobile':profile}))}

// A cell's name: its measure with /part and #call, then its other fields in this order. A field it lacks is left out.
const cellFields=['case','surface','route','profile','state','attempt','overlap','fixture','store','model','outcome']
function nameOf(read,fields=cellFields){
  const head=read('measure')+(read('part')?'/'+read('part'):'')+(read('call')?'#'+read('call'):'')
  return [head,...fields.map(read).filter(value=>value!==undefined)].join(' ')
}
const fieldOf=s=>key=>key==='fixture'?s.fixture.name:key==='store'?s.fixture.store:s[key]
const seriesName=s=>nameOf(fieldOf(s))
// The outcome is not part of a cell, so one cell cannot be split into a finished and a failed series.
const cellOf=s=>nameOf(fieldOf(s),cellFields.slice(0,-1))

// Rules 1 to 6, for one series whose shape is sound.
function seriesRules(s,place,out){
  const measures=modules[moduleOf(s.case)].measures
  if(!Object.hasOwn(measures,s.measure)) out.push(place+'.measure is not a measure of the module that owns its case')
  else if(measures[s.measure]!==s.unit) out.push(place+'.unit is not the unit of its measure')
  if(s.unit!=='ms'&&!s.samples.every(sample=>Number.isSafeInteger(sample))){
    out.push(place+'.samples holds a count or a number of bytes that is not whole')
  }
  if(s.part!==undefined&&s.measure!=='assembled-bytes') out.push(place+'.part is given beside another measure')
  if(s.part==='provider-context'&&!s.unknown) out.push(place+' measures the part provider-context, which is always unknown')
  const counted=s.samples.length+s.overLimit+s.harnessDrops+s.refused
  if(s.unknown){
    if(counted||s.attempts||s.discarded||s.delays!==undefined){
      out.push(place+' is unknown and still holds a sample, delays or a count')
    }
  }else if(counted!==s.attempts) out.push(place+'.attempts is not its samples plus overLimit, harnessDrops and refused')
  if(s.delays!==undefined&&s.delays.length!==s.samples.length) out.push(place+'.delays is not one entry for each sample')
  if(s.profile!=='none'&&s.surface!=='portal-web') out.push(place+'.profile is not none away from portal-web')
}

// Rules 1 to 9. Only a record holds ranked figures (rule 7) and keeps rule 9 to the series of each module.
const seriesList=inRecord=>list(inRecord?rankedSeries:series,(entries,out)=>{
  const cells=new Map(),sizes=new Map()
  for(const [s,place] of entries){
    seriesRules(s,place,out)
    if(inRecord) for(const [key,value] of Object.entries(rank(s.samples,s.overLimit))){
      if(s[key]!==value) out.push(place+'.'+key+' is not what rank gives')
    }
    const cell=cellOf(s)
    if(cells.has(cell)) out.push(place+' describes the same cell as '+cells.get(cell))
    else cells.set(cell,place)
    const made=(inRecord?moduleOf(s.case):'')+' '+s.fixture.name+' '+s.fixture.store
    const size=madeSizes.map(key=>s.fixture.sizes[key]).join(' ')
    if(!sizes.has(made)) sizes.set(made,size)
    else if(sizes.get(made)!==size) out.push(place+'.fixture.sizes is not as in another series of this fixture and store')
  }
})

// Rule 10. A module returns cuts only: the fixed rows are written by run.js.
const rowFields=['phrase','part','need','case','surface','profile','store']
const isFixed=row=>fixedMissing.some(fixed=>rowFields.every(key=>fixed[key]===row[key]))
const isCut=row=>cutNeeds.includes(row.need)&&cutParts.includes(row.part)
const missingList=inRecord=>list(missingRow,(entries,out)=>{
  const seen=new Set()
  for(const [row,place] of entries){
    if(!isCut(row)&&!(inRecord&&isFixed(row))) out.push(place+(inRecord?' is neither a fixed row nor a cut':' is not a cut'))
    const key=rowFields.map(field=>row[field]??'').join(' ')
    if(seen.has(key)) out.push(place+' is there twice')
    seen.add(key)
  }
})

// Rule 11.
const findingList=list(finding,(entries,out)=>{
  const keys=new Set()
  for(const [found,place] of entries){
    if(keys.has(found.key)) out.push(place+' is a second finding for one key')
    keys.add(found.key)
    if(!found.cases.length) out.push(place+'.cases is empty')
    if(new Set(found.cases).size!==found.cases.length) out.push(place+'.cases holds a case twice')
    if((found.result==='named')!==found.reached.length>0) out.push(place+'.result does not fit reached')
    if(found.reached.some(({input})=>found.largest===null||found.largest.input<input)){
      out.push(place+'.largest is null or below an input in reached')
    }
  }
})

// Each row: the field of a control, the field of a profile that it is held to, and the value that means no limit.
const controls=[['rttMs','rttMs',0],['downKbps','downKbps',0],['upKbps','upKbps',0],['cpu','cpuSlowdown',1]]
const sameBrowser=(a,b)=>a.name===b.name&&a.version===b.version&&a.headless===b.headless

function controlRules(control,place,out){
  for(const [key,,noLimit] of controls){
    const {expected,before,after}=control[key]
    if(expected!==noLimit&&(before===null||after===null)) out.push(place+'.'+key+' has no measurement where one was expected')
  }
  const {expected,asked}=control.cpu
  if(expected<1) out.push(place+'.cpu.expected is below 1')
  if(expected>1?asked===null||asked<1:asked!==null&&asked!==1) out.push(place+'.cpu.asked does not fit what was expected')
}

// Rule 12.
const stageList=list(stageNote,(entries,out)=>{
  for(const [note,place] of entries){
    if(!sameBrowser(note.browser,entries[0][0].browser)) out.push(place+'.browser is not the browser of the first stage note')
    if(note.surface==='desktop-web'){
      if(note.profile!=='none') out.push(place+'.profile is not none on desktop-web')
      if(note.standIn!==null) out.push(place+'.standIn is not null on desktop-web')
      if(note.control!==null) out.push(place+'.control is not null on desktop-web')
    }else{
      if(note.standIn===null) out.push(place+'.standIn is null on portal-web')
      if(note.control===null) out.push(place+'.control is null on portal-web')
      else controlRules(note.control,place+'.control',out)
    }
  }
})

// Rule 13, for a record that is sound in every other way.
function stageTies({runtime,profiles,stages},out){
  if(!stages.length){
    if(runtime.browser!==null) out.push('runtime.browser is set with no stage notes')
    return
  }
  if(runtime.browser===null) out.push('runtime.browser is null beside stage notes')
  else if(!sameBrowser(runtime.browser,stages[0].browser)) out.push('runtime.browser is not the browser the stage notes name')
  if(profiles===null){
    out.push('profiles is null beside stage notes')
    return
  }
  stages.forEach((note,i)=>{
    if(note.surface!=='portal-web') return
    for(const [key,profileKey] of controls) if(note.control[key].expected!==profiles[note.profile][profileKey]){
      out.push('stages['+i+'].control.'+key+'.expected is not that of its profile in the record')
    }
  })
}

const outputLists=inRecord=>({series:seriesList(inRecord),missing:missingList(inRecord),findings:findingList,stages:stageList})
const outputShape=closed(outputLists(false))
const recordShape=closed({...recordFields,...outputLists(true)})

export function validateSeries(seriesGiven){
  const out=[]
  list(series,entries=>{
    for(const [s,place] of entries) seriesRules(s,place,out)
  })(seriesGiven,'series',out)
  refuse(out)
}

export function validateOutput(output){
  const out=[]
  outputShape(output,'',out)
  refuse(out)
}

export function validate(record){
  const out=[]
  recordShape(record,'',out)
  if(!out.length) stageTies(record,out)
  refuse(out)
}

const toolMeasures=['tool-steps','provider-processes','provider-tool-events']
const isNotesCase=name=>modules['notes.js'].cases.includes(name)

// The phrase a series or a required cell belongs to. A required cell may leave its profile out.
function phraseOf({attempt,profile,case:name,measure}){
  if(attempt!=='first') return 'retries-and-background'
  if(profile!==undefined&&profile!=='none') return 'slow-networks'
  if(name.startsWith('save-')) return 'save-latency'
  if(isNotesCase(name)) return 'editor-input-latency'
  if(name==='first-message') return 'time-to-first-output'
  return toolMeasures.includes(measure)?'tool-calls':'first-turn-cost'
}

// The entry of run.attempts that plans the attempts of a series.
export function kindOf({case:name,state}){
  if(name.startsWith('save-')) return 'saves'
  if(isNotesCase(name)) return 'keys'
  if(['first-message','greeting-native','greeting-in-text'].includes(name)) return state==='cold'?'cold':'turns'
  return 'few'
}

// Every combination of the listed values: {a:[1,2],b:[3]} gives {a:1,b:3} and {a:2,b:3}.
const cross=lists=>Object.entries(lists)
  .reduce((rows,[key,values])=>rows.flatMap(row=>values.map(value=>({...row,[key]:value}))),[{}])

// A required cell names only these fields, and every other field of a series is free. Each is store small, attempt
// first and outcome complete, except that a cell which names its own attempt leaves the outcome free.
function ask(lists,wants={}){
  return cross(lists).map(named=>{
    const fields={store:'small',...(named.attempt?{}:{attempt:'first',outcome:'complete'}),...named}
    return {fields,name:nameOf(key=>fields[key]),phrase:phraseOf(fields),module:moduleOf(fields.case),...wants}
  })
}
const greetings=['greeting-native','greeting-in-text'],bothStates=['cold','warm'],bothModels=['scripted-0','scripted-spread']
const pages=['desktop-web','portal-web'],portal=['portal-web'],limited=['constrained','slow-mobile']
const firstOutput=['first-output-ms','luma-added-ms'],firstMessage=['first-message']
const twoNotes=['note-1k','note-266k'],bothSaves=['save-auto','save-shortcut']
const saved=['save-round-trip-ms','save-total-ms','state-write-ms','save-up-bytes','save-down-bytes']
const timed={p95:true,delays:true}

// The numbers are those of REQUIRED CELLS in Contract A. Cell 8 is the greeting-13k finding, which check asks for.
const requiredCells=[
  // 1
  ...ask({measure:['calls','transport-bytes','estimated-input','optional-reads','probes','state-writes','key-opens'],
    case:greetings,state:bothStates}),
  ...ask({measure:['assembled-bytes'],part:parts,case:greetings,state:bothStates},{mayBeUnknown:true}),
  // 2
  ...ask({measure:firstOutput,case:firstMessage,state:['warm'],surface:pages,profile:['none'],model:bothModels},timed),
  ...ask({measure:firstOutput,case:firstMessage,state:['warm'],surface:portal,profile:limited,model:['scripted-spread']},
    timed),
  // 3
  ...ask({measure:['first-output-ms'],case:firstMessage,state:['cold'],surface:pages,profile:['none']},{delays:true}),
  ...ask({measure:['first-output-ms'],case:firstMessage,state:['cold'],surface:portal,profile:limited},{delays:true}),
  // 4
  ...ask({measure:toolMeasures,
    case:['greeting-native','diagram-reference-short','recording-accepted','machine-task','delegated-chat']}),
  // 5
  ...ask({measure:['key-to-paint-ms'],case:['typing-start','typing-middle','typing-end'],
    fixture:['note-1k','note-133k','note-266k'],surface:pages,profile:['none'],overlap:['none','any']},{p95:true}),
  ...ask({measure:['key-to-paint-ms'],case:['typing-middle'],fixture:twoNotes,surface:portal,profile:['slow-mobile']},
    {p95:true}),
  ...ask({measure:['key-to-paint-ms'],case:['typing-in-save'],fixture:['note-266k'],surface:portal,profile:['constrained'],
    overlap:['save']},{p95:true}),
  // 6
  ...ask({measure:saved,case:bothSaves,fixture:twoNotes,surface:pages,profile:['none']}),
  ...ask({measure:['save-wait-ms'],case:['save-auto'],fixture:twoNotes,surface:pages,profile:['none']}),
  ...ask({measure:['sign-in-reads'],case:bothSaves,fixture:twoNotes,surface:portal,profile:['none']}),
  ...ask({measure:[...saved,'sign-in-reads'],case:['save-shortcut'],fixture:twoNotes,surface:portal,profile:limited}),
  // 7
  ...ask({measure:['calls'],case:['greeting-rate-limited','greeting-invalid-decision'],attempt:['retry']}),
  ...ask({measure:['calls'],case:['greeting-learning'],attempt:['background']}),
  ...ask({measure:['calls'],case:['delegated-chat'],attempt:['child']}),
  // 9
  ...ask({measure:['sign-in-reads','transcript-writes'],case:firstMessage,state:['warm'],surface:portal,profile:['none'],
    model:bothModels})]

const cellsOf=Map.groupBy(requiredCells,cell=>cell.fields.measure+' '+cell.fields.case)
const cellCount=(phrase,module)=>requiredCells.filter(cell=>cell.phrase===phrase&&(!module||cell.module===module)).length

// Why a series that matches a required cell does not fill it, or null when it does.
function shortfall(cell,s,plan){
  if(s.unknown) return cell.mayBeUnknown?null:'an empty series'
  if(!s.n) return 'an empty series'
  if(!s.samples.length) return 'no finished sample'
  const planned=plan[kindOf(s)]
  if(s.attempts<planned) return s.attempts+' attempts of '+planned
  if(cell.p95&&planned>=40&&s.p95===null) return 'no p95'
  return cell.delays&&!s.delays?'no model times':null
}

// The phrase that a case or a measure which nothing names is short under.
function gapPhrase(module,name){
  if(module==='turn.js') return toolMeasures.includes(name)?'tool-calls':'first-turn-cost'
  if(module==='first-output.js') return 'time-to-first-output'
  return name.startsWith('save-')?'save-latency':'editor-input-latency'
}
// Every case, measure and fixture on the lists, with its owner, the words that name it and its entry for whole.
const listed=moduleNames.flatMap(module=>[
  ...modules[module].cases.map(name=>({module,phrase:gapPhrase(module,name),words:'the case '+name,entry:{kind:'case',name}})),
  ...Object.keys(modules[module].measures).map(name=>({module,phrase:gapPhrase(module,name),
    words:'the measure '+name+' of '+module,entry:{kind:'measure',name,module}})),
  ...modules[module].fixtures.map(name=>({module,phrase:'named-conditions',words:'the fixture '+name,
    entry:{kind:'fixture',name}}))])

// What a row of missing stands for as a whole. A row limited to a surface, a profile or a store names nothing.
function namedByRow(row){
  if(row.surface!==undefined||row.profile!==undefined||row.store!==undefined) return []
  const owners=(row.case===undefined?moduleNames:[moduleOf(row.case)])
    .filter(module=>Object.hasOwn(modules[module].measures,row.part))
  return [...(row.case===undefined?[]:['the case '+row.case]),...(fixtures.includes(row.part)?['the fixture '+row.part]:[]),
    ...owners.map(module=>'the measure '+row.part+' of '+module)]
}

// The sizes a series must carry for its fixture.
const carried=[[modules['notes.js'].fixtures,['characters','lines']],[['history-long'],['turns']],
  [['universe-always','diagram-short','diagram-long'],['characters']],[['recording'],['mediaBytes']]]

// The input of each case that has one: its largest sample of a whole first attempt.
function inputsFrom(series){
  const inputs=new Map()
  for(const s of series) if(s.measure==='meter-fallback-input'&&s.attempt==='first'&&s.call===undefined){
    for(const sample of s.samples) inputs.set(s.case,Math.max(inputs.get(s.case)??0,sample))
  }
  return inputs
}
// What Contract A gives for these three fields, in the order of the turn cases and with the first case of a tie.
function findingFrom(inputs,cases){
  const pick=names=>names.filter(name=>cases.includes(name)&&inputs.has(name)).map(name=>({case:name,input:inputs.get(name)}))
  const counted=pick(countedCases)
  return {largest:counted.reduce((top,entry)=>top===null||entry.input>top.input?entry:top,null),
    reached:counted.filter(entry=>entry.input>=leastReached),sized:pick(sizedCases)}
}
// What check refuses in a finding that validate accepts.
function findingGaps(finding,series){
  const {cases,largest,reached,sized,paths}=finding,inputs=inputsFrom(series),given=findingFrom(inputs,cases)
  const namedCases=[...(largest?[largest]:[]),...reached,...sized].map(entry=>entry.case).concat(paths)
  return [...namedCases.filter(name=>!cases.includes(name)).map(name=>'names a case outside its cases: '+name),
    ...[...countedCases,...sizedCases].filter(name=>inputs.has(name)&&!cases.includes(name))
      .map(name=>'leaves out a case that has an input: '+name),
    ...(largest===null?['has no largest case']:[]),
    ...Object.keys(given).filter(key=>textOf(finding[key])!==textOf(given[key]))
      .map(key=>'differs from the series of the record in '+key)]
}

export function check(record){
  validate(record)
  const short=new Map(phraseNames.map(phrase=>[phrase,new Set()]))
  const say=(phrase,line)=>short.get(phrase).add(line)
  const {build,machine,runtime,run,series,missing,findings,stages}=record
  const gave=new Set(),named=new Set(),held=new Map(),turnCalls=new Set(),portalCalls=new Set()
  const staged=new Set(stages.map(note=>note.surface+' '+note.profile))

  for(const s of series){
    const module=moduleOf(s.case),read=fieldOf(s),leftOut=s.harnessDrops+s.refused
    gave.add(module)
    // A series with no ranked value that is not marked unknown names nothing.
    if(s.n||s.unknown){
      named.add('the case '+s.case).add('the measure '+s.measure+' of '+module).add('the fixture '+s.fixture.name)
    }
    if(leftOut*10>s.attempts) say(phraseOf(s),leftOut+' of '+s.attempts+' attempts left out: '+seriesName(s))
    for(const [names,sizes] of carried) if(names.includes(s.fixture.name)) for(const size of sizes){
      if(s.fixture.sizes[size]===undefined) say('named-conditions',s.fixture.name+' has no '+size)
    }
    if(s.surface!=='coordinator'&&!staged.has(s.surface+' '+s.profile)){
      say('slow-networks','no stage note for '+s.surface+' '+s.profile)
    }
    // A series with call is the figure of one model call, never that of the whole attempt.
    if(s.call!==undefined) continue
    if(s.measure==='calls'&&s.attempt==='first'&&s.outcome==='complete'){
      if(s.case==='greeting-native') for(const sample of s.samples) turnCalls.add(sample)
      if(s.case==='first-message'&&s.surface==='portal-web') for(const sample of s.samples) portalCalls.add(sample)
    }
    for(const cell of cellsOf.get(s.measure+' '+s.case)??[]){
      if(!Object.entries(cell.fields).every(([key,value])=>read(key)===value)) continue
      const why=shortfall(cell,s,run.attempts),kept=held.get(cell)
      // The series that fills the cell, or else the one with the most attempts, gives the cell its reason.
      if(!kept||kept.why!==null&&(why===null||s.attempts>kept.attempts)) held.set(cell,{why,attempts:s.attempts})
    }
  }

  const found=new Map(phraseNames.map(phrase=>[phrase,0]))
  for(const cell of requiredCells){
    const kept=held.get(cell)
    if(kept?.why===null) found.set(cell.phrase,found.get(cell.phrase)+1)
    else if(gave.has(cell.module)) say(cell.phrase,(kept?kept.why:'no series')+': '+cell.name)
    else say(cell.phrase,cell.module+' gave no series, so '+cellCount(cell.phrase,cell.module)+' cells are not there')
  }

  const cut=new Set(missing.flatMap(namedByRow)),whole=[]
  for(const thing of listed){
    if(named.has(thing.words)) continue
    if(cut.has(thing.words)) whole.push(thing.entry)
    else if(gave.has(thing.module)) say(thing.phrase,'nothing names '+thing.words)
  }

  if(gave.has('turn.js')&&gave.has('first-output.js')){
    if(portalCalls.size!==turnCalls.size||[...portalCalls].some(value=>!turnCalls.has(value))){
      say('time-to-first-output','first-message on the portal and greeting-native differ in calls')
    }
  }
  if(gave.has('turn.js')){
    const finding=findings.find(entry=>entry.key==='greeting-13k')
    if(!finding) say('first-turn-cost','no greeting-13k finding')
    else{
      for(const name of finding.cases){
        if(!named.has('the case '+name)) say('first-turn-cost','the greeting-13k finding names a case with no series: '+name)
      }
      for(const gap of findingGaps(finding,series)) say('first-turn-cost','the greeting-13k finding '+gap)
    }
  }

  const fixed=missing.filter(isFixed),cuts=missing.filter(row=>!isFixed(row))
  for(const row of fixedMissing){
    if(!fixed.some(entry=>entry.part===row.part)) say(row.phrase,'the fixed row '+row.part+' is not in the record')
  }

  if(!build.clean) say('named-conditions','the checkout was changed')
  if(machine.power==='battery') say('named-conditions','on battery power')
  if(machine.lowPower) say('named-conditions','Low Power Mode was on')
  if(runtime.browser===null) say('named-conditions','no browser is named')
  if(run.pass===0) say('named-conditions','a smoke run is never a full record')
  if(Object.entries(attempts.pass).some(([kind,planned])=>run.attempts[kind]!==planned)){
    say('named-conditions','the attempts are not those of a full pass')
  }
  for(const name of limited){
    if(!staged.has('portal-web '+name)) say('slow-networks','no stage note for portal-web '+name)
  }

  const phraseList=phraseNames.map(phrase=>({phrase,words:phrases[phrase],needed:cellCount(phrase),found:found.get(phrase),
    short:[...short.get(phrase)]}))
  const standIns=stages.flatMap(({surface,profile,standIn},i)=>
    standIn!==null&&standIn!=='google-sign-in'?[{note:i+1,surface,profile,standIn}]:[])
  return {passed:phraseList.every(entry=>!entry.short.length),phrases:phraseList,cuts,fixed,whole,standIns}
}

// What the passes of a comparison must share. The text is the same for the same fields in any order.
const textOf=value=>JSON.stringify(value,(key,inner)=>inner&&typeof inner==='object'&&!Array.isArray(inner)
  ?Object.fromEntries(Object.entries(inner).sort(([a],[b])=>a<b?-1:1)):inner)
const shared=[['machine.chip',r=>r.machine.chip],['machine.memoryGB',r=>r.machine.memoryGB],['machine.os',r=>r.machine.os],
  ['machine.power',r=>r.machine.power],['machine.lowPower',r=>r.machine.lowPower],
  ['the major version of runtime.node',r=>r.runtime.node.split('.')[0]],['runtime.browser',r=>r.runtime.browser],
  ['profiles',r=>r.profiles],['run.attempts',r=>r.run.attempts],['build.harness',r=>r.build.harness]]

// A cell without its profile, fixture name, store and model. Two records that each hold a variant of one short cell
// which the other lacks did not measure the same thing.
const shortFields=['case','surface','route','state','attempt','overlap']
const shortCellOf=s=>nameOf(fieldOf(s),shortFields)

const amountOf=value=>value==='over-limit'?Infinity:value
// Infinity minus infinity is 0: two passes that both ran over the limit do not differ.
const minus=(a,b)=>a===b?0:a-b
const spreadOf=values=>values.length<2?null:minus(Math.max(...values),Math.min(...values))
// Nearest rank, so with two passes the middle is the smaller value.
const middleOf=values=>[...values].sort(minus)[Math.ceil(values.length/2)-1]

function judged(before,after){
  const [b,a]=[before,after].map(values=>values.filter(value=>value!==null).map(amountOf))
  const spreads=[spreadOf(b),spreadOf(a)].filter(spread=>spread!==null)
  const spread=spreads.length?Math.max(...spreads):null
  const change=b.length&&a.length?minus(middleOf(a),middleOf(b)):null
  return {before,after,spread,change,within:spread===null||change===null?null:Math.abs(change)<=spread}
}

export function compare(before,after=[]){
  const passes=[...before,...after],out=new Set()
  passes.forEach(validate)
  for(const [side,records] of [['before',before],['after',after]]){
    const commits=Map.groupBy(records,r=>r.build.commit)
    if(commits.size>1) for(const [commit,group] of commits){
      out.add(side+' holds '+group.length+' passes of the commit '+commit)
    }
    if(new Set(records.map(r=>r.run.date)).size<records.length) out.add(side+' holds the same pass twice')
  }
  for(const [what,read] of shared){
    if(new Set(passes.map(r=>textOf(read(r)))).size>1) out.add(what+' differs between the records')
  }
  const held=passes.map(r=>({cells:new Map(r.series.map(s=>[cellOf(s),s])),variants:Map.groupBy(r.series,shortCellOf)}))
  const first=new Map()
  for(const pass of held) for(const [cell,s] of pass.cells){
    if(!first.has(cell)) first.set(cell,s)
    else if(madeSizes.some(size=>first.get(cell).fixture.sizes[size]!==s.fixture.sizes[size])){
      out.add('the fixture of '+cell+' differs in a size it was made with')
    }
  }
  const lone=(mine,theirs,shortCell)=>(mine.variants.get(shortCell)??[]).map(cellOf).filter(cell=>!theirs.cells.has(cell))
  held.forEach((mine,i)=>{
    for(const theirs of held.slice(i+1)) for(const shortCell of mine.variants.keys()){
      const unpaired=[lone(mine,theirs,shortCell),lone(theirs,mine,shortCell)]
      if(unpaired.every(cells=>cells.length)) out.add(shortCell+' has variants with no partner: '+unpaired.flat().join(', '))
    }
  })
  refuse([...out])

  const rows=[],oneSided=[]
  let empty=0
  for(const [cell,{unit}] of first){
    const [b,a]=[held.slice(0,before.length),held.slice(before.length)].map(side=>side.map(pass=>pass.cells.get(cell)??null))
    const all=[...b,...a].filter(s=>s!==null)
    const read=key=>side=>side.map(s=>s===null?null:s[key])
    if(all.every(s=>s.p50===null)) empty++
    else if(after.length&&[b,a].some(side=>side.every(s=>s===null))){
      oneSided.push({cell,only:b.some(s=>s!==null)?'before':'after'})
    }else{
      const figures=['p50',...(all.some(s=>s.p95!==null)?['p95']:[]),...(all.some(s=>s.p95===null)?['max']:[])]
      const outcome=new Set(all.map(s=>s.outcome)).size>1?{outcome:{before:read('outcome')(b),after:read('outcome')(a)}}:{}
      for(const figure of figures) rows.push({cell,unit,figure,...judged(read(figure)(b),read(figure)(a)),...outcome})
    }
  }
  return {rows,oneSided,empty}
}

// One line for each series, missing row, finding and stage note, so that a committed record diffs by cell.
// JSON.stringify can write something else than the object validate saw: a toJSON function, or a hole in a list. So
// the text is read back and validated, and nothing is written that validate did not see.
export function serialise(record){
  validate(record)
  const lists=['series','missing','findings','stages']
  const head=Object.entries(record).filter(([key])=>!lists.includes(key))
    .map(([key,value])=>JSON.stringify(key)+':'+JSON.stringify(value))
  const lines=lists.map(key=>JSON.stringify(key)+':[\n'+record[key].map(entry=>JSON.stringify(entry)).join(',\n')+'\n]')
  const text='{\n'+[...head,...lines].join(',\n')+'\n}\n'
  validate(JSON.parse(text))
  return text
}

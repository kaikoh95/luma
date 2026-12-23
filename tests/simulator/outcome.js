// Contract Z: the fields and closed words of CASE, OUTCOME, FAULT ROW, SERIES and RECORD.
// problems(value, form) answers [{at, problem}], problem being 'missing', 'extra' or 'value'.

export const NAMES=Object.freeze([
  'greeting','greeting-guidance','greeting-local-only','greeting-cancelled',
  'diagram-read','diagram-read-two-fit','diagram-read-in-words','diagram-read-two-fit-in-words',
  'draft-edit','draft-edit-stale','draft-edit-no-review','draft-edit-in-words',
  'machine-run','machine-run-denied','machine-run-prompt-denied','machine-run-prompt-expired','machine-run-card-expired',
  'machine-run-lost-claim','machine-run-lost-packet','machine-run-dropped-result','machine-run-restart',
  'machine-run-bridge-draft','machine-run-workflow',
  'lost-turn-reply','lost-turn-restart','lost-save-reply','lost-commit-reply',
  'fault-partial-tool','fault-revoked-grant','fault-old-epoch'])
export const FAULTS=Object.freeze(['cancelled-stream','missing-receipt','expired-approval','offline-restart',
  'stale-coordinator','partial-tool-result','revoked-grant'])
export const MEASURES=Object.freeze(['luma-added-ms','cold-start-ms','resume-ms','assembled-bytes','estimated-input',
  'run-bytes','write-bytes','packages','unpacked-bytes','product-lines','product-files','tool-places'])
export const NEEDS=Object.freeze(['paid-call','windows-machine','real-provider','real-container','no-path-today'])
// the ten states, proofs and request kinds of Contract N, the targets of Contract R
const STATES=['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const PROOFS=['dispatched','accepted_by_os','confirmed_by_device','read_back','reported_by_provider']
const KINDS=['coordinator','web','device','schedule','run','connection']
const TARGETS=['none','machine','provider','note','draft','diagram','media','file','chat','automation','tab',
  'universe-entry','address','run','connection']
// the part names of Contract A. The engine's side has the first ten
const PARTS=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema','media',
  'wrapper','other','unsplit','provider-context']

// A check takes (value, at) and answers the problems.
const join=(at,key)=>at===''?String(key):at+'.'+key
const is=ok=>(value,at)=>ok(value)?[]:[{at,problem:'value'}]
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const any=()=>[]
const text=is(value=>typeof value==='string')
const flag=is(value=>typeof value==='boolean')
const number=is(Number.isFinite)
const count=is(value=>value==='unknown'||Number.isFinite(value))
const oneOf=(...words)=>is(value=>words.includes(value))
const matches=shape=>is(value=>typeof value==='string'&&shape.test(value))
const whole=is(value=>Number.isSafeInteger(value)&&value>=0)
const orNull=check=>(value,at)=>value===null?[]:check(value,at)
const list=check=>(value,at)=>Array.isArray(value)?value.flatMap((item,i)=>check(item,join(at,i))):[{at,problem:'value'}]
const fields=shape=>(value,at)=>{
  if(!isObject(value)) return [{at,problem:'value'}]
  return [
    ...Object.entries(shape).flatMap(([key,check])=>
      Object.hasOwn(value,key)?check(value[key],join(at,key)):[{at:join(at,key),problem:'missing'}]),
    ...Object.keys(value).filter(key=>!Object.hasOwn(shape,key)).map(key=>({at:join(at,key),problem:'extra'}))]
}

// RECEIPT of Contract S, with the REF of Contract J
const origin=fields({connection:text,grant:number})
const ref=fields({kind:oneOf(...KINDS),id:text,account:text,machine:text,
  grant:(value,at)=>value==='none'?[]:number(value,at),
  origin:(value,at)=>value==='none'?[]:origin(value,at)})
const receipt=fields({v:number,id:text,operation:text,action:text,version:number,
  target:fields({kind:oneOf(...TARGETS),id:text,revision:orNull(number)}),digest:text,run:orNull(text),
  step:orNull(whole),epoch:number,executor:fields({kind:oneOf('coordinator','machine','provider','phone'),machine:text}),
  attempt:number,outcome:oneOf(...STATES),proof:orNull(oneOf(...PROOFS)),revision:orNull(number),
  evidence:orNull(fields({kind:oneOf('revision','digest','observation','report'),ref:text,sha:text})),
  approver:orNull(fields({kind:oneOf(...KINDS),id:text,surface:oneOf('app','portal'),
    proofClass:oneOf('os-prompt','passport-session','none'),card:text,digest:text,at:number})),
  requester:ref,at:number})

// input.parts is 'unknown' as a whole or bytes by part name. The engine's side has the first ten, all and no other
const bytes=(value,at)=>value==='unknown'?[]:whole(value,at)
function inputParts(value,at){
  const parts=value?.input?.parts,place=join(join(at,'input'),'parts')
  if(parts===undefined) return []
  if(value.side==='engine') return fields(Object.fromEntries(PARTS.slice(0,10).map(name=>[name,bytes])))(parts,place)
  if(parts==='unknown') return []
  if(!isObject(parts)) return [{at:place,problem:'value'}]
  return Object.entries(parts).flatMap(([name,size])=>
    PARTS.includes(name)?bytes(size,join(place,name)):[{at:join(place,name),problem:'extra'}])
}

const side=oneOf('engine','today')
const caseName=oneOf(...NAMES)

const caseShape={name:caseName,fixtureSha:text,steps:is(value=>typeof value==='function'),expect:any,
  today:fields({possible:list(any),notPossible:list(any)})}

const times=fields({total:count,model:count,added:count})
const outcomeShape={side,case:caseName,requester:oneOf('app','portal','agent'),
  route:oneOf('engine','direct-chat','agent-route'),fixtureSha:text,scriptSha:text,executorSha:text,
  completed:flag,endedBy:oneOf('itself','simulator'),limitMs:orNull(number),states:list(oneOf(...STATES)),
  receipts:list(receipt),
  effects:count,wrongTargets:count,duplicates:count,
  modelCalls:fields({luma:count,provider:count,retry:count,background:count}),
  reads:count,probes:count,launches:count,cards:count,
  input:fields({parts:any,assembledBytes:count,transportBytes:count,estimatedInput:count}),
  writes:fields({appends:count,flushes:count,bytes:count}),runBytes:count,
  ms:(value,at)=>value==='not-timed'?[]:times(value,at),
  evidence:orNull(fields({revision:any,sha:text})),
  not:list(fields({what:text,why:text}))}
const outcome=(value,at)=>[...fields(outcomeShape)(value,at),...inputParts(value,at)]

// today is exactly one of the three answers.
const answers={outcome,pinnedBy:fields({file:text,title:text}),notPossible:text}
const today=(value,at)=>{
  const given=isObject(value)?Object.keys(answers).filter(key=>Object.hasOwn(value,key)):[]
  if(given.length!==1) return [{at,problem:'value'}]
  return fields({[given[0]]:answers[given[0]]})(value,at)
}
const faultShape={fault:oneOf(...FAULTS),engine:outcome,today}

// the machine of step 1's Record, with the forms of tests/baseline/record.js
const version='(0|[1-9]\\d?)\\.(0|[1-9]\\d{0,2})'
const machine=fields({chip:matches(/^Apple M[1-9]\d?( Pro| Max| Ultra)?$/),memoryGB:whole,
  os:matches(new RegExp('^macOS '+version+'(\\.(0|[1-9]\\d{0,2}))?$')),power:oneOf('mains','battery'),lowPower:flag})
const runtime=fields({node:matches(/^\d+(\.\d+)*$/)})
const date=is(value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&
  !Number.isNaN(Date.parse(value))&&new Date(value).toISOString()===value)
const load=is(value=>Array.isArray(value)&&value.length===3&&value.every(one=>Number.isFinite(one)&&one>=0))
const run=fields({date,passes:whole,loadBefore:load,loadAfter:load})

const seriesShape={measure:oneOf(...MEASURES),unit:oneOf('ms','bytes','count'),side,case:oneOf(...NAMES,'none'),
  clock:oneOf('real'),attempts:number,discarded:number,samples:list(number),
  conditions:fields({store:oneOf('small','large'),stateBytes:number,flush:any})}

const recordShape={version:oneOf(1),build:fields({commit:text,clean:flag}),machine,runtime,run,
  fixtureSha:text,outcomes:list(outcome),faults:list(fields(faultShape)),figures:list(fields(seriesShape)),
  ownerUnderLoad:orNull(fields({unloadedP95:number,loadedP95:number,attempts:number})),
  missing:list(fields({what:text,need:oneOf(...NEEDS)})),
  worse:list(fields({figure:text,today:any,engine:any,cause:text}))}

export const CASE=Object.freeze(Object.keys(caseShape))
export const OUTCOME=Object.freeze(Object.keys(outcomeShape))
export const FAULT_ROW=Object.freeze(Object.keys(faultShape))
export const SERIES=Object.freeze(Object.keys(seriesShape))
export const RECORD=Object.freeze(Object.keys(recordShape))

const forms=new Map([['CASE',fields(caseShape)],['OUTCOME',outcome],['FAULT ROW',fields(faultShape)],
  ['SERIES',fields(seriesShape)],['RECORD',fields(recordShape)]])

export function problems(value,form){
  if(!forms.has(form)) throw new Error('unknown form '+form)
  return forms.get(form)(value,'')
}

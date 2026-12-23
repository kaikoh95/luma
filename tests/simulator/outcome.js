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
const orNull=check=>(value,at)=>value===null?[]:check(value,at)
const list=check=>(value,at)=>Array.isArray(value)?value.flatMap((item,i)=>check(item,join(at,i))):[{at,problem:'value'}]
const fields=shape=>(value,at)=>{
  if(!isObject(value)) return [{at,problem:'value'}]
  return [
    ...Object.entries(shape).flatMap(([key,check])=>
      Object.hasOwn(value,key)?check(value[key],join(at,key)):[{at:join(at,key),problem:'missing'}]),
    ...Object.keys(value).filter(key=>!Object.hasOwn(shape,key)).map(key=>({at:join(at,key),problem:'extra'}))]
}

const side=oneOf('engine','today')
const caseName=oneOf(...NAMES)

const caseShape={name:caseName,fixtureSha:text,steps:is(value=>typeof value==='function'),expect:any,
  today:fields({possible:list(any),notPossible:list(any)})}

const times=fields({total:count,model:count,added:count})
const outcomeShape={side,case:caseName,requester:oneOf('app','portal','agent'),
  route:oneOf('engine','direct-chat','agent-route'),fixtureSha:text,scriptSha:text,executorSha:text,
  completed:flag,endedBy:oneOf('itself','simulator'),limitMs:orNull(number),states:list(text),receipts:list(any),
  effects:count,wrongTargets:count,duplicates:count,
  modelCalls:fields({luma:count,provider:count,retry:count,background:count}),
  reads:count,probes:count,launches:count,cards:count,
  input:fields({parts:any,assembledBytes:count,transportBytes:count,estimatedInput:count}),
  writes:fields({appends:count,flushes:count,bytes:count}),runBytes:count,
  ms:(value,at)=>value==='not-timed'?[]:times(value,at),
  evidence:orNull(fields({revision:any,sha:text})),
  not:list(fields({what:text,why:text}))}
const outcome=fields(outcomeShape)

// today is exactly one of the three answers.
const answers={outcome,pinnedBy:fields({file:text,title:text}),notPossible:text}
const today=(value,at)=>{
  const given=isObject(value)?Object.keys(answers).filter(key=>Object.hasOwn(value,key)):[]
  if(given.length!==1) return [{at,problem:'value'}]
  return fields({[given[0]]:answers[given[0]]})(value,at)
}
const faultShape={fault:oneOf(...FAULTS),engine:outcome,today}

const seriesShape={measure:oneOf(...MEASURES),unit:oneOf('ms','bytes','count'),side,case:oneOf(...NAMES,'none'),
  clock:oneOf('real'),attempts:number,discarded:number,samples:list(number),
  conditions:fields({store:oneOf('small','large'),stateBytes:number,flush:any})}

const recordShape={version:oneOf(1),build:fields({commit:text,clean:flag}),machine:any,runtime:any,run:any,
  fixtureSha:text,outcomes:list(outcome),faults:list(fields(faultShape)),figures:list(fields(seriesShape)),
  ownerUnderLoad:orNull(fields({unloadedP95:number,loadedP95:number,attempts:number})),
  missing:list(fields({what:text,need:oneOf(...NEEDS)})),
  worse:list(fields({figure:text,today:any,engine:any,cause:text}))}

export const CASE=Object.freeze(Object.keys(caseShape))
export const OUTCOME=Object.freeze(Object.keys(outcomeShape))
export const FAULT_ROW=Object.freeze(Object.keys(faultShape))
export const SERIES=Object.freeze(Object.keys(seriesShape))
export const RECORD=Object.freeze(Object.keys(recordShape))

const forms=new Map([['CASE',caseShape],['OUTCOME',outcomeShape],['FAULT ROW',faultShape],
  ['SERIES',seriesShape],['RECORD',recordShape]])

export function problems(value,form){
  if(!forms.has(form)) throw new Error('unknown form '+form)
  return fields(forms.get(form))(value,'')
}

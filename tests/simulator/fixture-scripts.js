// One set of scripts for both sides (Contract Y): the model's replies, the provider's events, the losses, and
// the lines that only today's runtime needs. forEngine and forToday give the same content in each side's forms.
import {fixture,freeze,sha} from './fixture.js'

const {at,canaries:c,rows}=fixture
const names=Object.keys(fixture.requests)
const [note]=rows.notes
const change=fixture.requests['draft-edit'].input
const query=fixture.requests['diagram-read'].input
const {diagram,...anyDiagram}=query

// ---- the model
const usage={input:900,cacheRead:0,cacheWrite:0,output:40,reasoning:0,source:'provider'}
const reply=(text,extra={})=>({answer:'reply',text,use:[],deltas:text?[text]:[],kept:false,usage,retryAfter:null,
  ms:400,...extra})
const uses=(...use)=>reply('',{use:use.map(([name,input])=>({name,input}))})
const hello=(extra)=>[reply('Hello. What would you like to do?',{deltas:['Hello. ','What would you like to do?'],...extra})]
const findNote=['look_up',{kind:'context',query:'Release plan'}]
const readTurn=[
  uses(findNote,['look_up',{kind:'tool',query:'read a note, query a diagram'}]),
  uses(['look_up',{kind:'tool',id:'notes.read'}],['look_up',{kind:'tool',id:'diagrams.query'}])
]
const readBoth=input=>uses(['notes_read',{note:note.id,revision:note.revision}],['diagrams_query',input])
const models={
  'greeting':hello(),'greeting-guidance':hello(),'greeting-local-only':hello(),
  'greeting-cancelled':hello({ms:5000}),
  'lost-turn-reply':hello(),'lost-turn-restart':hello({kept:true}),
  'diagram-read-in-words':[...readTurn,readBoth(query),
    reply('QA leads to Release when it passed. Security review would stand between them.')],
  'diagram-read-two-fit-in-words':[...readTurn,readBoth(anyDiagram)],
  'draft-edit-in-words':[
    uses(findNote,['look_up',{kind:'tool',id:'notes.draft.change'}]),
    uses(['notes_draft',change]),
    reply('The change is ready to review.')],
  // the reply is cut off in the middle of a tool use
  'fault-partial-tool':[readTurn[0],{...uses(['notes_read',{note:note.id}]),answer:'lost'}]
}

// ---- the provider of a machine run
const progress=(text,afterMs=500)=>({type:'progress',afterMs,text})
const spent={type:'usage',afterMs:100,input:1200,output:180,cached:0,source:'provider'}
const report=(text,outcome='reported')=>({type:'report',afterMs:500,text,outcome,files:[]})
const running=progress('Running the checks. '+c.progressLine)
const passed=[running,spent,report('The release checks passed.')]
const prompted=expires=>[running,{type:'prompt',afterMs:500,prompt:'p1',text:'May the checks write a build folder?',
  choices:[{id:'allow',label:'Allow'},{id:'deny',label:'Deny'}],expires},{type:'stopped',afterMs:500}]
const bridged=[running,{type:'tool',afterMs:200,tool:'notes_draft',input:change},spent,
  report('The release checks passed and the plan has a draft.')]
const one=(events,outcome='reported')=>[{events,outcome}]
const providers={
  'machine-run':one(passed),'machine-run-denied':one(passed),
  'machine-run-prompt-denied':one(prompted(at+3600000),'silent'),
  'machine-run-prompt-expired':one(prompted(at+1000),'silent'),
  'machine-run-card-expired':one(passed),'machine-run-lost-claim':one(passed),
  'machine-run-lost-packet':one(passed),'machine-run-dropped-result':one(passed),
  'machine-run-restart':one(passed),'machine-run-bridge-draft':one(bridged),
  'machine-run-workflow':[...one(passed),
    ...one([progress('Checking the hosting. '+c.progressLine),spent,report('The hosting is ready.')])],
  'fault-revoked-grant':one([progress('Running the checks.'),
    report('The provider stopped with an error. '+c.providerError,'failed')],'failed')
}

// ---- the losses
const loss=(hop,message,nth,what,who='all',holds=null)=>({hop,message,nth,what,ms:0,for:who,holds})
const faults={
  'lost-turn-reply':[loss('surface-hub','start',1,'drop-reply','owner'),
    loss('launcher-hub','start',1,'drop-reply','agent')],
  'lost-save-reply':[loss('surface-hub','answer',1,'drop-reply')],
  'lost-commit-reply':[loss('hub-store','append',1,'drop-reply','all','notes'),
    loss('launcher-hub','start',2,'drop-reply','agent')],
  'machine-run-lost-claim':[loss('hub-executor','launch',1,'drop-reply')],
  'machine-run-lost-packet':[loss('hub-executor','launch',1,'drop-request')],
  'machine-run-dropped-result':[loss('hub-executor','poll',1,'drop-reply')]
}

// ---- the lines that only today needs
const json=value=>({kind:'json',value})
const decision=(tool,answer='',input={})=>json({tool,input:JSON.stringify(input),answer})
// one chat turn on the agent route
const readLines=[decision('finish','QA leads to Release when it passed.')]
// the preview of the change. The person's client writes it
const preview=[json({text:'Security review now stands between QA and Release.'})]
// the planner calls around the run
const planner=[decision('native.run'),decision('finish','The release checks passed.')]
// the one review that today's agent route raises for the owner
const review=[decision('askUser','',{question:'Which release should this change?'}),
  decision('finish','The plan has the change.')]
const todays=name=>name.startsWith('diagram-read')?readLines
  :name.startsWith('draft-edit')?preview
  :name.startsWith('machine-run')?planner
  :name==='lost-save-reply'?review:[]

// What the two sides cannot share. A comparison says so beside its figures.
const notShared=[
  {what:'tool schema',why:'Today offers its own tool list and the engine the registry of step 2.'},
  {what:'prompt text',why:'Each side writes its own instructions around the same wish.'},
  {what:'number of planner calls of the machine case',why:'Today plans around a run and the engine does not.'},
  {what:'clock of the relay',why:'The relay reads a clock that the simulator cannot set.'},
  {what:'code of the executor host',why:'Today runs today-host.js and the engine hub/engine-executor.js.'},
  {what:"the store's flush",why:'Today writes real files with no flush and the engine a simulated store.'},
  {what:'pointers of a Universe entry',why:'Today keeps an entry as text, with no pointer to a note, diagram or workflow.'},
  {what:'limits of a Universe entry to machines',why:'Today keeps one machine on an entry and the engine a list.'},
  {what:'lines that only today needs',why:'Where today calls a model and the engine does not, the reply is today\'s alone.'},
  {what:'form of the workflow',why:'Today compiles a drawing with its own start, machine and result shapes.'}
]

export const scripts=freeze({
  ...Object.fromEntries(names.map(name=>[name,{
    model:(models[name]||[]).map((line,i)=>({for:{purpose:'reasoning-only',case:name,nth:i+1},...line})),
    today:todays(name),
    provider:(providers[name]||[]).map((run,i)=>
      ({for:{case:name,nth:i+1},events:run.events,keeps:true,outcome:run.outcome})),
    effects:[],
    faults:faults[name]||[]
  }])),
  notShared
})

function script(name){
  if(!names.includes(name)) throw new RangeError('No case has the name '+name+'.')
  return scripts[name]
}
export const fixtureSha=sha(fixture)
export const scriptSha=name=>{const {model,today,faults}=script(name);return sha({model,today,faults})}
export const executorSha=name=>{const {provider,effects}=script(name);return sha({provider,effects})}

// the world of one case: only greeting-guidance has the standing guidance
function world(name){
  const held=structuredClone(fixture)
  if(name!=='greeting-guidance') for(const row of held.rows.universes) if(row.kind==='universe') row.body.guidance=null
  return held
}

export function forEngine(name,requester){
  const {model,provider,effects,faults}=script(name)
  if(!['app','portal','agent'].includes(requester)) throw new RangeError('A requester is app, portal or agent.')
  const who=requester==='agent'?'agent':'owner'
  const {at,epoch,secret,accounts,constellation,workspaces,rows,machines,connections,pages,canaries,requests}=world(name)
  return {at,epoch,secret,accounts,constellation,workspaces,coordinator:machines[0].id,rows,machines,connections,pages,
    canaries,request:requests[name],...structuredClone({model,provider,effects,
      faults:faults.filter(row=>row.for==='all' || row.for===who)})}
}

// today's drawing of the first workflow: a start, Luma, then each machine with its phase, and the result
function drawing(flow){
  const nodes=[],edges=[]
  const add=(id,kind,text,extra={})=>{
    const last=nodes.at(-1)
    nodes.push({id,kind,x:nodes.length*180,y:0,text,...extra})
    if(last) edges.push({id:'to_'+id,from:last.id,to:id,label:''})
  }
  add('start','human','')
  add('luma','luma','')
  for(const step of flow.body.nodes){
    if(step.kind==='step'){
      add('on_'+step.id,'machine','Workshop',{machineId:step.machine,choice:{id:step.provider}})
      add(step.id,'phase',step.title,{instructions:step.instructions})
    }else if(step.kind==='human') add(step.id,'human',step.title,{instructions:step.instructions})
  }
  add('result','result','')
  return {name:flow.title,graph:{nodes,edges}}
}

// today's one graph of what the owner can read, in the form its Universe keeps
function graph(universes,created){
  const open=universes.filter(row=>row.kind==='universe' && row.status==='known')
  const held=universes.filter(row=>open.some(of=>of.id===row.universe))
  const entry=(id,title,text,extra={})=>({id,title,text,kind:'Note',tags:[],themes:[],design:'azure',use:'reference',
    apply:'relevant',scope:'',related:[],createdAt:created,...extra})
  return {schema:1,
    entries:[
      ...held.map(row=>entry(row.id,row.title,row.body.text,
        row.restrictedTo==='none'?{}:{machine:row.restrictedTo[0]})),
      ...open.filter(row=>row.body.guidance).map(row=>entry(row.id,'Standing guidance',row.body.guidance.text,
        {use:'instruction',apply:'always',global:true}))],
    themes:[],
    edges:held.flatMap(row=>row.body.next.map(to=>({from:row.id,to,kind:'arrow'}))),
    machines:[],proposals:[],reviewed:[],garbage:[],settings:{}}
}

export function forToday(name){
  const {model,today,provider,faults}=script(name)
  const held=world(name),[owner]=held.accounts
  const lines=model.filter(line=>line.answer==='reply')
  // where today needs no lines of its own, it gets the engine's replies, in the shape each of its two routes reads
  const made=today.length?today:lines.map(({text})=>
    json({tool:'finish',input:'{}',answer:text,action:'chat',value:'',reply:text}))
  return structuredClone({
    notes:held.rows.notes.filter(row=>row.account===owner.id && !row.withheld && row.author.kind!=='member')
      .map(row=>({text:row.body.text})),
    universe:graph(held.rows.universes,new Date(held.at).toISOString()),
    workflow:drawing(held.rows.automations[0]),
    prompt:held.requests[name].prompt,
    model:{times:lines.length?lines.map(line=>line.ms):[400],script:made},
    provider,
    faults:faults.filter(row=>row.for!=='agent')
  })
}

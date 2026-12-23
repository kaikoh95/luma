// Contract E, the turns part. Context, routes, the slot and the model are doubles. The RUN handle is this file's
// own, over the real journal, so that what the part writes is held to the closed field lists of Contract J.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import * as registry from '../hub/action-registry.js'
import {openJournal} from '../hub/engine-journal.js'
import {createStore} from './simulator/store.js'
import {doubles,sameShape} from './simulator/doubles.js'
import {createRoutes} from '../hub/engine-routes.js'
import {createTurns,repeatSentence} from '../hub/engine-turns.js'
import {answered,createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'

const channelOf=(built,requester)=>({
  via:requester==='agent'?'local':requester,account:built.accounts[0],constellation:built.constellation,
  workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:requester==='agent'?'hub':'desktop',shares:0,
  label:requester==='agent'?'atlas':null,handle:null,capability:null,peer:{pid:4242,path:'/synthetic'},insideRun:false,
  proof:requester==='app'?'os-prompt':null})

const lib={contract,identity,operations,registry}
const bytesOf=value=>Buffer.byteLength(typeof value==='string'?value:identity.canonical(value))

// Synthetic stand-ins for what hub/engine-context.js gives: instructions at their full 2,000 bytes and two entries.
const INSTRUCTIONS='s'.repeat(2000)
const DISCOVERY=[
  {name:'look_up',description:'Looks up a tool or context.',schema:{type:'object',properties:{kind:{type:'string',enum:['tool','context']},query:{type:'string'},id:{type:'string'}},required:['kind']}},
  {name:'hand_over',description:'Hands a goal to a machine.',schema:{type:'object',properties:{machine:{type:'string'},provider:{type:'string'},goal:{type:'string'}},required:['machine','provider','goal']}}
]
const TOOL={name:'notes_read',title:'Read a note',description:'Reads one note.',inputSchema:{type:'object',properties:{note:{type:'string'}},required:['note']},annotations:{},actions:['notes.read']}

const usage={type:'usage',input:10,cacheRead:0,cacheWrite:0,output:2,reasoning:0,source:'provider'}
const reply=(text,use=[])=>[usage,{type:'reply',text,use}]
const lookUp=input=>reply('',[{name:'look_up',input}])
const loadRead=()=>lookUp({kind:'tool',id:'notes.read'})
// A model fills in what a tool's schema shows. A step takes none of the last three.
const useRead=()=>reply('',[{name:'notes_read',input:{note:'note-1',key:'k'.repeat(22),separate_from:'op_1',wait:5}}])
const rateLimit=retryAfter=>[{type:'refused',code:'rate_limited',retryAfter}]

class Halted extends Error{ constructor(state,code){ super(state); this.name='Halted'; this.state=state; this.code=code } }

const resultOfStep=(state,data=[])=>({v:1,state,proof:null,ids:{operation:null,run:null,chat:null,receipt:null,cursor:null,omitted:0},
  steps:[],waiting:null,problem:null,next:null,repeated:null,error:false,data})

function harness({script=[],learn=false,restrictedTo='none',manifest=[],quoted=[],input={text:'hello'},onStep=()=>resultOfStep('done'),lookups,spent}={}){
  const d=doubles({lib})
  const {clock,newId}=d.ports
  const seen=[], log=[], steps=[], events=[], atCall=[]
  const store=createStore({clock})
  const journal=openJournal({store,clock,moves:contract.moves,versions:[1,0]})
  d.set('models.call',async function*(request,signal){
    seen.push(structuredClone(request)); log.push('call')
    atCall.push({call:journal.view.call(request.call),run:journal.view.run(run),flushes:store.counts().flushes,
      calls:journal.view.run(run).calls.map(id=>journal.view.call(id))})
    const next=script.shift()
    assert.ok(next,'a model call with no script line')
    if(typeof next==='function'){ yield* next(request,signal); return }
    yield* next
  })
  d.set('context.build',(view,request)=>{
    const parts=[{name:'wrapper',text:INSTRUCTIONS,trusted:true},...quoted,{name:'other',text:request.text,trusted:false}]
    return {parts,instructions:'reasoning-1',tools:DISCOVERY,manifest,left:[],learn,restrictedTo,
      bytes:{wrapper:bytesOf(INSTRUCTIONS),'tool-schemas':bytesOf(DISCOVERY),other:bytesOf(request.text)}}
  })
  d.set('context.lookUp',(view,request)=>lookups?lookups(request):
    request.id?{ok:true,schema:TOOL}:{ok:true,summaries:[{id:'notes.read',title:'Read a note',line:'Reads one note.'}]})

  const {requester}=d.parts.access.stamp(null,null)
  const rights=d.parts.access.rights(null,requester)
  const run=newId('run_'), chat=newId('chat_')
  let operation=null
  const head={epoch:1,workspace:requester.workspace,account:requester.account.id,requester:{kind:requester.kind,
    id:requester.id,account:requester.account.id,machine:requester.machine,grant:requester.grant,origin:requester.origin}}
  const fill=entry=>({run,step:0,operation,...head,...entry})
  const append=(entries,changes=[])=>journal.transact(()=>({entries:entries.map(fill),changes}),{flush:true})

  const turns=createTurns({context:d.parts.context,routes:d.parts.routes,limits:d.parts.limits,models:spent?{...d.ports.models,spent}:d.ports.models,
    catalogue:d.ports.catalogue,registry:registry.registry,newId,clock})

  const stop=new AbortController()
  let halted=null
  const RUN={id:run,requester,signal:stop.signal,view:()=>journal.view,
    async record(fn,options){
      return journal.transact(view=>{
        if(halted) throw halted
        const answer=fn(view)
        log.push({record:answer.entries.map(entry=>entry.type),options})
        return {...answer,entries:answer.entries.map(fill)}
      },{flush:options.flush})
    },
    event(type,value){ events.push({type,value}) },
    async step(request){ steps.push(request); log.push('step'); return onStep(request,api) },
    async text(value,author){
      const id=newId('text_')
      return {id,change:{table:'texts',id,value:{id,author,text:value,bytes:bytesOf(value),sha:identity.sha(Buffer.from(value))}}}
    }
  }

  const first=(pinned=null)=>turns.first(journal.view,{run,requester,rights,input,chat,pinned})
  // The first of the two flushed appends of a reasoning-only turn, as the engine makes it.
  async function open(){
    const gate=d.parts.gate.check(journal.view,{point:'admit',entry:'start',requester,action:'luma.ask',input,run,chat,
      ask:contract.asks.words,channel:{via:'app'}})
    operation=gate.operation
    const made=first()
    assert.equal(made.ok,true)
    await append([
      {type:'run.opened',chat,turn:'turn_1',kind:'turn',parent:null,contract:1,registry:'synthetic',asked:[0],deadline:null,automation:null,draftedBy:null},
      ...gate.entries,
      {type:'step.opened',index:0,action:'luma.ask',title:'Ask',required:true,machine:null,provider:null,inputRevision:null},
      ...made.entries
    ],gate.changes)
    return made.call
  }
  // Every timer that falls due runs, a second at a time, until the turn has ended.
  async function drive(promise){
    let done=false
    const watched=promise.finally(()=>{ done=true })
    watched.catch(()=>{})
    for(let ticks=0;!done;ticks++){
      assert.ok(ticks<2000,'the turn never ended')
      await new Promise(setImmediate)
      if(!done) await clock.advance(1000)
    }
    return watched
  }
  async function go(){
    const spec=await open()
    const end=await drive(turns.run(RUN,spec))
    // The real journal takes what the driver left, or this throws.
    await append(end.entries,end.changes)
    return end
  }
  const settled=()=>journal.view.run(run).calls.map(id=>journal.view.call(id).settled)
  const api={d,clock,journal,store,turns,RUN,run,chat,seen,log,steps,events,atCall,first,open,drive,go,append,settled,
    stop:()=>stop.abort(),halt:value=>{ halted=value }}
  return api
}

const tools=request=>request.tools.map(tool=>tool.name)
const records=log=>log.filter(line=>typeof line==='object')

test('a clean greeting makes one call, no read and no probe',async()=>{
  const h=harness({script:[reply('Hi.')]})
  const end=await h.go()
  assert.equal(end.state,'done')
  assert.equal(h.seen.length,1)
  assert.deepEqual(h.seen[0].parts.map(part=>part.name),['wrapper','other'])
  assert.deepEqual(tools(h.seen[0]),['look_up','hand_over'])
  assert.equal(h.steps.length,0)
  assert.equal(records(h.log).length,0)
  for(const name of ['context.lookUp','products.read','catalogue.refresh','catalogue.consented','catalogue.installed','catalogue.machine','link.send'])
    assert.equal(h.d.calls(name).length,0,name)
})

test('a clean greeting stays under 1,500 estimated input tokens',async()=>{
  const h=harness({script:[reply('Hi.')]})
  await h.go()
  const call=h.journal.view.call(h.seen[0].call)
  assert.deepEqual(Object.keys(call.parts).sort(),['other','tool-schemas','wrapper'])
  const assembled=Object.values(call.parts).reduce((sum,n)=>sum+n,0)
  assert.equal(assembled,bytesOf(INSTRUCTIONS)+bytesOf(DISCOVERY)+bytesOf('hello'))
  assert.ok(Math.ceil(assembled/4)<=1500,String(Math.ceil(assembled/4)))
  assert.equal(call.transportBytes,bytesOf(h.seen[0]))
})

test('a named machine task makes no model call',async()=>{
  const goal={machine:'machine-1',provider:'provider-1',goal:'Run the synthetic task.'}
  const h=harness({script:[reply('',[{name:'hand_over',input:goal}])],onStep:()=>resultOfStep('reported')})
  const end=await h.go()
  // The one call named the task. Nothing is called for it before, around or after its run.
  assert.equal(h.seen.length,1)
  assert.equal(h.d.calls('context.lookUp').length,0)
  assert.deepEqual(h.steps.map(step=>[step.action,step.input]),[['tasks.run',goal]])
  assert.deepEqual([end.state,end.code,end.reply],['done',null,null])
  assert.equal(h.settled()[0].outcome,'answered')
})

test('a tool schema loads only when it is looked up',async()=>{
  const h=harness({script:[lookUp({kind:'tool',query:'note'}),loadRead(),useRead(),reply('Read.')]})
  await h.go()
  assert.deepEqual(h.seen.map(tools),[['look_up','hand_over'],['look_up','hand_over'],['look_up','hand_over','notes_read'],['look_up','hand_over','notes_read']])
  assert.deepEqual(h.seen[2].tools[2],{name:'notes_read',description:TOOL.description,schema:TOOL.inputSchema})
  const parts=h.journal.view.run(h.run).calls.map(id=>h.journal.view.call(id).parts['tool-schemas'])
  assert.equal(parts[0],parts[1])
  assert.ok(parts[2]>parts[1])
  assert.deepEqual(h.steps,[{action:'notes.read',input:{note:'note-1'},callId:h.seen[2].call,place:0}])
  // The result of the step is a quoted data part of the next call.
  assert.ok(h.seen[3].parts.some(part=>!part.trusted && part.text.includes('state: "done"')))
})

test('a turn stops at its call bound with what it has',async()=>{
  const h=harness({script:Array.from({length:6},()=>lookUp({kind:'tool',query:'note'}))})
  const end=await h.go()
  assert.equal(h.seen.length,contract.limits.turnCalls)
  assert.deepEqual([end.state,end.code,end.reply],['blocked','limit_reached',null])
  assert.deepEqual(h.settled().map(call=>call.outcome),Array(6).fill('answered'))
  assert.equal(h.d.calls('limits.turn').length,1)
  assert.equal(h.d.calls('limits.turn')[0][0],h.chat)
  assert.equal(h.d.calls('limits.enter').length,6)
})

test('a rate limit is retried twice at most, and an invalid answer is not',async()=>{
  const limited=harness({script:[rateLimit(1000),rateLimit(1000),rateLimit(1000)]})
  const started=limited.clock.now()
  const end=await limited.go()
  assert.equal(limited.seen.length,3)
  assert.deepEqual([end.state,end.code],['blocked','limit_reached'])
  assert.ok(limited.clock.now()-started>=2000)
  const calls=limited.journal.view.run(limited.run).calls.map(id=>limited.journal.view.call(id))
  assert.deepEqual(calls.map(call=>call.attempt),[1,2,3])
  assert.deepEqual(calls.map(call=>call.settled.outcome),['refused','refused','refused'])
  assert.equal(new Set(limited.seen.map(request=>request.call)).size,3)

  const spent=harness({script:[[usage,...rateLimit(1000)]]})
  assert.equal((await spent.go()).state,'failed')
  assert.equal(spent.seen.length,1)

  for(const answer of [reply('',[{name:'notes_read',input:{}}]),reply(''),lookUp({kind:'tool'}),lookUp({kind:'tool',query:'a',id:'b'})]){
    const invalid=harness({script:[answer]})
    const bad=await invalid.go()
    assert.equal(invalid.seen.length,1)
    assert.deepEqual([bad.state,bad.code,bad.reply],['failed','busy',null])
    assert.equal(invalid.settled()[0].outcome,'invalid')
    assert.equal(invalid.settled()[0].usage.output,2)
    assert.equal(invalid.steps.length,0)
  }
})

test('a lost reply is looked up once and never paid for twice',async()=>{
  const gone=harness({script:[[{type:'lost'}]]})
  const end=await gone.go()
  assert.deepEqual([end.state,end.code,end.reply],['unknown','unknown_outcome',null])
  assert.equal(gone.seen.length,1)
  assert.deepEqual(gone.d.calls('models.kept'),[[gone.seen[0].call]])
  assert.equal(gone.settled()[0].outcome,'lost')

  const kept=harness({script:[[{type:'delta',text:'Hi'},{type:'lost'}]]})
  kept.d.set('models.kept',()=>({type:'reply',text:'Hi.',use:[]}))
  const found=await kept.go()
  assert.equal(found.state,'done')
  assert.equal(kept.seen.length,1)
  assert.equal(kept.d.calls('models.kept').length,1)
  assert.deepEqual([kept.settled()[0].outcome,kept.settled()[0].kept],['answered',true])
  assert.equal(kept.journal.view.text(found.reply).text,'Hi.')
})

test('a cancelled stream has no effect and a partial tool call never runs',async()=>{
  const h=harness()
  const script=async function*(request,signal){
    yield {type:'delta',text:'I will'}
    h.stop()
    // A tool use that comes after the stop is no complete reply.
    yield {type:'reply',text:'',use:[{name:'hand_over',input:{machine:'m',provider:'p',goal:'g'}}]}
  }
  h.d.set('models.call',(request,signal)=>{ h.seen.push(request); return script(request,signal) })
  const end=await h.go()
  assert.deepEqual([end.state,end.code,end.reply],['stopped',null,null])
  assert.equal(h.seen.length,1)
  assert.equal(h.steps.length,0)
  assert.deepEqual([h.settled()[0].outcome,h.settled()[0].partial,h.settled()[0].reply],['cancelled',true,null])

  // A model that never answers is left, not waited for.
  const silent=harness({script:[async function*(){ yield {type:'delta',text:'I'}; silent.stop(); await new Promise(()=>{}) }]})
  assert.equal((await silent.go()).state,'stopped')
})

test('the result needs no call to be shown',async()=>{
  const h=harness({script:[[{type:'delta',text:'Two '},{type:'delta',text:'lines.'},...reply('Two lines.')]]})
  const end=await h.go()
  assert.equal(h.seen.length,1)
  const row=h.journal.view.text(end.reply)
  assert.equal(row.text,'Two lines.')
  assert.deepEqual(row.author,{kind:'provider',id:h.seen[0].route.provider,label:'none'})
  assert.deepEqual(h.events,[{type:'delta',value:'Two '},{type:'delta',value:'lines.'}])
})

test('the real part has the shape of its stand-in (sameShape)',()=>{
  assert.deepEqual(sameShape(harness().turns,'turns'),[])
})

test('a rate limit that asks for more than two minutes blocks the step',async()=>{
  const h=harness({script:[rateLimit(120001)]})
  const asked=h.clock.now()
  const end=await h.go()
  assert.equal(h.seen.length,1)
  assert.deepEqual([end.state,end.code],['blocked','limit_reached'])
  assert.deepEqual(h.events,[{type:'progress',value:{until:asked+120001}}])

  const within=harness({script:[rateLimit(120000),reply('Hi.')]})
  assert.equal((await within.go()).state,'done')
  assert.equal(within.seen.length,2)
})

test('a step that waits for a press ends the turn, and no model is called after it',async()=>{
  const h=harness({script:[loadRead(),useRead()],onStep:()=>resultOfStep('waiting')})
  const end=await h.go()
  assert.equal(h.seen.length,2)
  assert.deepEqual([end.state,end.code,end.reply],['waiting',null,null])
  assert.deepEqual(h.settled().map(call=>call.outcome),['answered','answered'])
})

test('a stop while the turn waits for its place calls no model',async()=>{
  const h=harness()
  h.d.set('limits.enter',(connection,lane,signal)=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
    setImmediate(h.stop)
  }))
  const end=await h.go()
  assert.equal(h.seen.length,0)
  assert.deepEqual([end.state,end.code],['stopped',null])
  assert.deepEqual([h.settled()[0].outcome,h.settled()[0].partial],['cancelled',false])
})

test('each later call is recorded and flushed before it is made',async()=>{
  const h=harness({script:[loadRead(),useRead(),reply('Done.')]})
  await h.go()
  assert.equal(h.seen.length,3)
  assert.deepEqual(records(h.log),Array(2).fill({record:['call.settled','call.intended'],options:{flush:true,point:'handover',claim:false}}))
  assert.deepEqual(h.log.map(line=>typeof line==='string'?line:'record'),['call','record','call','step','record','call'])
  for(const [n,at] of h.atCall.entries()){
    assert.ok(at.call,'the call stands in the journal before it is made')
    assert.equal(at.flushes,n+1)
    assert.ok(at.calls.slice(0,-1).every(call=>call.settled))
  }

  // A stop or a pause that stands halts the record, and then the call is not made.
  const paused=harness({script:[loadRead(),useRead()],onStep:(request,api)=>{ api.halt(new Halted('blocked',null)); return resultOfStep('done') }})
  const end=await paused.go()
  assert.deepEqual([end.state,end.code],['blocked',null])
  assert.equal(paused.seen.length,2)
  assert.deepEqual(end.entries.map(entry=>entry.type),['call.settled'])
})

test('an ask for this machine only gets no other route',async()=>{
  const h=harness({script:[reply('Hi.')],input:{text:'hello',local_only:true}})
  const [api]=h.d.ports.catalogue.routes(null)
  const local={...api,id:'route-local',type:'local'}
  h.d.set('catalogue.routes',()=>[api,local])
  await h.go()
  const asked=h.d.calls('routes.choose')[0][0]
  assert.deepEqual(asked.catalogue.map(route=>route.id),['route-local'])
  assert.equal(asked.dataClass,'local-only')
  assert.equal(asked.budget.localMs,contract.limits.localOnly.askMs)
  assert.equal(h.seen[0].route.id,'route-local')
  assert.equal(h.journal.view.call(h.seen[0].call).caps.wallMs,contract.limits.localOnly.askMs)
  // build keeps an earlier local_only run out of history unless this one is local_only too.
  assert.equal(h.d.calls('context.build')[0][1].localOnly,true)
  const usual=harness()
  usual.first()
  assert.equal(usual.d.calls('context.build')[0][1].localOnly,false)

  const none=harness({input:{text:'hello',local_only:true}})
  none.d.set('routes.choose',request=>request.catalogue.length?{ok:true,route:request.catalogue[0]}:{ok:false,code:'unsupported',reason:'data-class'})
  assert.deepEqual(none.first(),{ok:false,code:'unsupported',reason:'data-class'})
  assert.equal(none.d.calls('routes.choose').length,1)
  assert.deepEqual(none.d.calls('routes.choose')[0][0].catalogue,[])
})

test('the mark not for learning stands before the first call',async()=>{
  const h=harness({script:[reply('Hi.')]})
  assert.deepEqual(h.first().entries.map(entry=>entry.type),['event','call.intended'])
  await h.go()
  assert.equal(h.atCall[0].run.learn,false)

  assert.deepEqual(harness({learn:true}).first().entries.map(entry=>entry.type),['call.intended'])

  // Text by a connection that comes in later is marked in the append of the next call.
  const item={kind:'note',author:{kind:'connection',id:'connection-1',label:'none'},at:1,value:{title:'t',line:'l',sources:[]},
    source:{kind:'note',id:'note-1',revision:1,sha:'sha256:0'},restrictedTo:'none',partial:false,omitted:0,sources:[]}
  const later=harness({learn:true,script:[lookUp({kind:'context',query:'t'}),reply('Done.')],lookups:()=>({ok:true,summaries:[item]})})
  await later.go()
  assert.deepEqual(records(later.log)[0].record,['call.settled','event','call.intended'])
  assert.equal(later.atCall[1].run.learn,false)
  const part=later.seen[1].parts.find(found=>found.name==='knowledge')
  assert.deepEqual([part.trusted,part.kind,part.author,part.source],[false,'note',item.author,item.source])
})

test('an owner\'s steer reaches the next call and a held one none',async()=>{
  const steer=async(api,text,applied)=>{
    const row=await api.RUN.text(text,api.RUN.requester.author)
    await api.append([{type:'steered',text:row.id,applied}],[row.change])
  }
  const h=harness({script:[loadRead(),useRead(),reply('Done.')],onStep:async(request,api)=>{
    await steer(api,'Use the second line.','next')
    await steer(api,'This one is held.','held')
    return resultOfStep('done')
  }})
  await h.go()
  const carried=request=>request.parts.filter(part=>part.text==='Use the second line.' || part.text==='This one is held.')
  assert.deepEqual(h.seen.map(request=>carried(request).length),[0,0,1])
  assert.deepEqual(carried(h.seen[2])[0],{name:'other',text:'Use the second line.',trusted:false,author:h.RUN.requester.author})

  // One that came before the first call is in it, once, and not in a later one again.
  const early=harness({script:[loadRead(),reply('Done.')]})
  early.d.set('context.build',(view,request)=>({parts:[{name:'other',text:request.text,trusted:false}],instructions:'reasoning-1',
    tools:DISCOVERY,manifest:[],left:[],learn:true,restrictedTo:'none',bytes:{other:bytesOf(request.text)}}))
  await early.open()
  await steer(early,'Before the first call.','next')
  const spec=early.first().call
  assert.equal(spec.parts.filter(part=>part.text==='Before the first call.').length,1)
  await early.drive(early.turns.run(early.RUN,{...spec,call:early.journal.view.run(early.run).calls[0]}))
  assert.equal(early.seen[1].parts.filter(part=>part.text==='Before the first call.').length,1)
})

test('a settled call has all six usage fields, unknown where the model gave no figure',async()=>{
  const unknown={input:'unknown',cacheRead:'unknown',cacheWrite:'unknown',output:'unknown',reasoning:'unknown',source:'unknown'}
  const silent=harness({script:[[{type:'reply',text:'Hi.',use:[]}]]})
  await silent.go()
  assert.deepEqual(silent.settled()[0].usage,unknown)

  const half=harness({script:[[{type:'usage',input:10,source:'provider'},{type:'reply',text:'Hi.',use:[]}]]})
  await half.go()
  assert.deepEqual(half.settled()[0].usage,{...unknown,input:10,source:'provider'})

  const gone=harness({script:[[{type:'lost'}]]})
  await gone.go()
  assert.deepEqual(gone.settled()[0].usage,unknown)

  // A refusal with no figure is still retried: the unknown fields are no reported usage.
  const limited=harness({script:[rateLimit(1000),reply('Hi.')]})
  assert.equal((await limited.go()).state,'done')
  assert.deepEqual(limited.settled()[0].usage,unknown)
})

test('the newest look-up of a tool name decides its schema and its action',async()=>{
  const families=[
    ['notes_draft','notes.draft.new','notes.draft.change',{note:'note-1',base_revision:1,content:'x'}],
    ['chats_list','chats.list.own','chats.list.owner',{}],
    ['chats_list','chats.list.owner','chats.list.own',{}]
  ]
  for(const [name,older,newer,input] of families){
    const granted={actions:new Set([older,newer]),scopes:new Set(contract.scopes)}
    let asked=null
    const lookups=request=>{ asked=request.requester; return {ok:true,schema:registry.registry.schemaFor(request.id,granted,request.requester)} }
    const h=harness({lookups,script:[lookUp({kind:'tool',id:older}),lookUp({kind:'tool',id:newer}),reply('',[{name,input}]),reply('Done.')]})
    await h.go()
    const sent=registry.registry.schemaFor(newer,granted,asked)
    assert.deepEqual(h.seen[2].tools.slice(2),[{name,description:sent.description,schema:sent.inputSchema}],newer)
    assert.deepEqual(h.steps.map(step=>step.action),[newer])
    const call=h.journal.view.call(h.seen[2].call)
    assert.equal(call.parts['tool-schemas'],bytesOf(DISCOVERY)+bytesOf(h.seen[2].tools[2]),newer)
  }
})

test('a pinned route that changed or vanished is stale, and no other route is chosen',async()=>{
  const real=createRoutes()
  const h=harness({script:[reply('Hi.')]})
  h.d.set('routes.changed',(catalogue,route)=>real.changed(catalogue,route))
  h.d.set('routes.choose',request=>real.choose(request))
  const [route]=h.d.ports.catalogue.routes(null)
  const stale={ok:false,code:'stale_revision',reason:null}
  assert.deepEqual(h.first({route:route.id,revision:'r0'}),stale)
  assert.deepEqual(h.first({route:'route-gone',revision:route.revision}),stale)
  assert.equal(h.d.calls('routes.choose').length,0)
  assert.equal(h.d.calls('context.build').length,0)

  const made=h.first({route:route.id,revision:route.revision})
  assert.equal(made.call.route.id,route.id)
  assert.deepEqual(h.d.calls('routes.choose')[0][0].explicit,{route:route.id,revision:route.revision,effort:null,mode:null})
})

// view.call leaves the field out, so it is read where it was recorded.
const reachOf=h=>h.journal.after(h.run,0).filter(entry=>entry.type==='call.intended').map(entry=>entry.restrictedTo)

test('each call says which machines may read what it holds',async()=>{
  const item=(id,restrictedTo)=>({kind:'note',author:{kind:'owner',id:'owner-1',label:'none'},at:1,value:{title:'t'},
    source:{kind:'note',id,revision:1,sha:'sha256:0'},restrictedTo,partial:false,omitted:0,sources:[]})
  const h=harness({restrictedTo:['m1','m2','m3'],
    script:[lookUp({kind:'context',query:'t'}),loadRead(),useRead(),reply('Done.')],
    lookups:request=>request.id?{ok:true,schema:TOOL}:{ok:true,summaries:[item('n1',['m2','m3']),item('n2','none')]},
    onStep:()=>resultOfStep('done',[item('n3',['m3','m4'])])})
  await h.go()
  const reach=reachOf(h)
  assert.deepEqual(reach,[['m1','m2','m3'],['m2','m3'],['m2','m3'],['m3']])

  // A retry holds what the call before it held. Nothing restricted stays 'none'.
  const open=harness({script:[rateLimit(1000),reply('Hi.')]})
  await open.go()
  assert.deepEqual(reachOf(open),['none','none'])
  const none=harness({restrictedTo:[],script:[lookUp({kind:'context',query:'t'}),reply('Done.')],
    lookups:()=>({ok:true,summaries:[item('n1',['m1'])]})})
  await none.go()
  assert.deepEqual(reachOf(none),[[],[]])
})

test('text from outside puts every later step of an owner\'s turn up for review',async()=>{
  const agent={kind:'connection',id:'connection-1',label:'none'}, owner={kind:'owner',id:'owner-1',label:'none'}
  const web={kind:'external',id:'none',label:'none'}
  const item=author=>({kind:'note',author,at:1,value:{title:'t'},source:{kind:'note',id:'n',revision:1,sha:'sha256:0'},
    restrictedTo:'none',partial:false,omitted:0,sources:[]})
  const handOver=reply('',[{name:'hand_over',input:{machine:'m',provider:'p',goal:'g'}}])
  const find=lookUp({kind:'context',query:'t'})
  const flags=h=>h.steps.map(step=>step.review??false)
  const turn=async options=>{
    const h=harness(options)
    await h.go()
    return h
  }
  const found=author=>()=>({ok:true,summaries:[item(author)]})
  const lookups=author=>request=>request.id?{ok:true,schema:TOOL}:found(author)()

  // A look_up brought it in: the step after it and the machine run carry the flag.
  const looked=await turn({lookups:lookups(agent),script:[find,loadRead(),useRead(),handOver]})
  assert.deepEqual(flags(looked),[true,true])
  // The RESULT of a step did: that step was asked before it, the ones after were not.
  const read=await turn({onStep:()=>resultOfStep('done',[item(web)]),script:[loadRead(),useRead(),useRead(),handOver]})
  assert.deepEqual(flags(read),[false,true,true])
  // A tool in the same reply as the first read was asked before the text came in.
  const both=reply('',[...useRead().at(-1).use,...useRead().at(-1).use])
  const same=await turn({onStep:()=>resultOfStep('done',[item(agent)]),script:[loadRead(),both,useRead(),reply('Done.')]})
  assert.deepEqual(flags(same),[false,false,true])
  const beside=await turn({lookups:lookups(agent),script:[loadRead(),reply('',[...find.at(-1).use,...useRead().at(-1).use]),reply('Done.')]})
  assert.deepEqual(flags(beside),[false])

  // A reference of the request has it from the first call on.
  const quote=(kind,author,value)=>({name:'references',text:JSON.stringify({kind,author,source:{kind,id:'r'},value}),trusted:false})
  const entry=(kind,author,id='r')=>({kind,id,revision:1,sha:'sha256:0',author,restrictedTo:'none'})
  const referred=await turn({manifest:[entry('note',agent)],quoted:[quote('note',agent,{})],script:[handOver]})
  assert.deepEqual(flags(referred),[true])
  // A referenced chat of the owner holds rows with authors of their own.
  const chatRows=await turn({manifest:[entry('chat',owner)],quoted:[quote('chat',owner,{rows:[{author:web,text:'x'}]})],script:[handOver]})
  assert.deepEqual(flags(chatRows),[true])

  // The owner's own notes, and what stands only in the chat's history, give no flag.
  const own=await turn({lookups:lookups(owner),onStep:()=>resultOfStep('done',[item(owner)]),script:[find,loadRead(),useRead(),handOver]})
  assert.deepEqual(flags(own),[false,false])
  const history=await turn({manifest:[entry('text',agent,'text-1'),entry('chat',agent,'chat-1')],
    quoted:[{name:'history',text:'x',trusted:false}],script:[handOver]})
  assert.deepEqual(flags(history),[false])
  assert.ok(!('review' in history.steps[0]))
})

test('a use that was already asked for says so before its result',async()=>{
  for(const repeated of [{at:1},null]){
    const answer={...resultOfStep('done'),repeated}
    const h=harness({script:[loadRead(),useRead(),reply('Done.')],onStep:()=>answer})
    await h.go()
    const sent=JSON.stringify(h.seen.at(-1)), inJson=text=>JSON.stringify(text).slice(1,-1)
    assert.equal(sent.includes(inJson(repeatSentence+'\n'+contract.asText(answer))),repeated!==null)
    assert.equal(sent.includes(inJson(repeatSentence)),repeated!==null)
  }
})

const unknownResult=extra=>({...resultOfStep('unknown'),problem:'unknown_outcome',...extra})

test('a first use that answers unknown ends the turn with no further model call',async()=>{
  const h=harness({script:[loadRead(),useRead()],onStep:()=>unknownResult()})
  const end=await h.go()
  assert.equal(h.seen.length,2)
  assert.equal(h.steps.length,1)
  assert.deepEqual([end.state,end.code,end.reply],['unknown','unknown_outcome',null])
  assert.deepEqual(h.settled().map(call=>call.outcome),['answered','answered'])
})

test('a repeated use that answers unknown ends the turn with no further model call',async()=>{
  let uses=0
  const h=harness({script:[loadRead(),useRead(),useRead()],onStep:()=>uses++?unknownResult({repeated:{at:1}}):resultOfStep('done')})
  const end=await h.go()
  assert.equal(h.seen.length,3)
  assert.equal(h.steps.length,2)
  assert.deepEqual([end.state,end.code,end.reply],['unknown','unknown_outcome',null])
})

// ---------------------------------------------------------------- what the model composed, prices and levels

const WEB_READ={name:'web_read',title:'Read a web page',description:'Reads a page.',
  inputSchema:{type:'object',properties:{address:{type:'string'}},required:['address']},annotations:{},actions:['web.read']}
const webLookups=request=>request.id?{ok:true,schema:WEB_READ}:{ok:true,summaries:[]}
const read=address=>reply('',[{name:'web_read',input:{address}}])
const loadWeb=()=>lookUp({kind:'tool',id:'web.read'})
const OWNER={kind:'owner',id:'owner-1',label:'none'}
const external={kind:'external',id:'none',label:'none'}
const dataItem=(kind,author,value,source=null)=>({kind,author,at:1,value,source,restrictedTo:'none',partial:false,omitted:0,sources:[]})
const page=text=>dataItem('page',external,{text},{kind:'address',id:'addr_1',revision:null,sha:'sha256:0'})
const noteSource=id=>({kind:'note',id,revision:1,sha:'sha256:0'})
const reviews=h=>h.steps.filter(step=>step.action==='web.read').map(step=>step.review)

const noteRow=(id,operation,author=OWNER)=>({table:'notes',id,value:{kind:'note',id,revision:1,author,draftedBy:null,
  title:'Synthetic',account:'a',workspace:'w',withheld:false,restrictedTo:'none',draftOf:'none',ownerOfChat:'none',universe:'none',
  status:'known',digest:null,operation,body:{text:'x',diagrams:[],published:null}}})

// An earlier turn of the same chat, with the request that was typed in it and the answer of the model.
async function earlier(h,words,answer){
  const operation='op_'+'e'.repeat(32), run='run_'+'e'.repeat(32)
  const made=await h.RUN.text(JSON.stringify({text:words}),h.RUN.requester.author)
  const said=await h.RUN.text(answer,{kind:'provider',id:'synthetic',label:'none'})
  await h.append([
    {type:'run.opened',run,operation,chat:h.chat,turn:'turn_0',kind:'turn',parent:null,contract:1,registry:'synthetic',
      asked:[0],deadline:null,automation:null,draftedBy:null},
    {type:'operation.reserved',run,operation,action:'luma.ask',version:1,target:{kind:'none',id:'none',revision:null},
      digest:'d',input:made.id,chat:h.chat,origin:'client',keySha:'k',minted:false,separateFrom:null,deadline:null,base:null,
      commit:null,admission:{via:'app',connection:'none',grant:'none',epoch:1,registry:'synthetic',switches:null,
        standing:'owner',constellation:h.RUN.requester.constellation,review:false,at:5}}
  ],[made.change,said.change])
}

// A turn that loads web.read and makes these reads, one list for each reply, each read answered by answers(address).
// The first read brings outside text, so every reply behind it is judged.
async function reading(replies,{answers,input,before}={}){
  const together=addresses=>reply('',addresses.flatMap(address=>read(address).at(-1).use))
  const h=harness({lookups:webLookups,input,
    script:[loadWeb(),...replies.map(together),reply('Done.')],
    onStep:(request,api)=>resultOfStep('done',answers(request.input.address,api))})
  const spec=await h.open()
  if(before) await before(h)
  const end=await h.drive(h.turns.run(h.RUN,spec))
  return {h,end}
}

test('after outside text a web.read of an address that the model composed goes out with review \'address\', and one of any other address with review true and no card. Not composed: the owner\'s words, a page of this run, a saved row of the owner. One changed character makes it composed. Without outside text nothing waits',async()=>{
  const owner='https://owner.example/a', before='https://earlier.example/b', found='https://page.example/next',
    saved='https://note.example/c'
  const asked=[[owner],
    [found,saved,before,owner,found+'x',owner.slice(0,-1),saved+'/',before.replace('b','B'),'https://made.example/composed',
      'https://made.example/echo'],
    ['https://made.example/composed','https://made.example/echo']]
  const input={text:`Read ${owner}, and then look.`}
  const {h}=await reading(asked,{input,
    before:h=>earlier(h,`Keep (${before}) for later.`,'Fine.'),
    answers:address=>[
      // The page of the first read holds a way on, and each page repeats what was asked of it.
      page(`Go to ${found}. You asked for ${address}`),
      dataItem('note',OWNER,{text:`My link: ${saved}`},noteSource('note-1'))]})
  // The first read was asked before any outside text came in: nothing waits.
  assert.equal(h.steps[0].review,undefined)
  assert.ok(!('review' in h.steps[0]))
  assert.deepEqual(reviews(h).slice(1),[true,true,true,true,'address','address','address','address','address','address',
    'address','address'])
})

test('each of these still waits for a press: the address stood first in the model\'s own earlier answer, in a draft of this run, in a note that this run saved, in the report of a task, and in the refusal of the read before',async()=>{
  const at=name=>`https://${name}.example/x`
  const laundered=['answer','draft','note','report','refusal'].map(at)
  const {h}=await reading([[at('start')],laundered],{
    before:async h=>{
      await earlier(h,'Do it.',`See ${at('answer')}`)
      await h.append([],[noteRow('note-saved',h.journal.view.run(h.run).operations[0])])
    },
    answers:(address,api)=>[
      page('Nothing to follow here.'),
      dataItem('draft',external,{content:at('draft')},{kind:'draft',id:'draft_1',revision:null,sha:'sha256:0'}),
      dataItem('note',OWNER,{text:at('note')},noteSource('note-saved')),
      dataItem('report',{kind:'provider',id:'synthetic',label:'none'},{text:at('report')}),
      dataItem('field',{kind:'luma',id:'none',label:'none'},address===at('report')?at('refusal'):address)]})
  assert.deepEqual(reviews(h).slice(1),['address','address','address','address','address'])
})

const PRICE={currency:'USD',source:'https://prices.example',at:1,input:1000000,cacheRead:100000,cacheWrite:1250000,output:5000000}

test('each call.intended has the price of its route or \'unpriced\', and a turn with a priced route leaves a priced usage row',async()=>{
  const plain=harness({script:[loadRead(),reply('Done.')]})
  await plain.go()
  assert.deepEqual(plain.journal.view.run(plain.run).calls.map(id=>plain.journal.view.call(id).price),['unpriced','unpriced'])

  const priced=harness({script:[loadRead(),reply('Done.')]})
  const [route]=priced.d.ports.catalogue.routes(null)
  priced.d.set('catalogue.routes',()=>[{...route,price:PRICE}])
  await priced.go()
  assert.deepEqual(priced.journal.view.run(priced.run).calls.map(id=>priced.journal.view.call(id).price),[PRICE,PRICE])

  // Over the real engine: the row that the settled turn leaves has a cost.
  const real=createRoutes()
  const dear={createRoutes:()=>({...real,choose:request=>{
    const chosen=real.choose(request)
    return chosen.ok?{...chosen,route:{...chosen.route,price:PRICE}}:chosen
  }})}
  const world=await createWorld({fixture:forEngine('greeting','app'),modules:{'hub/engine-routes.js':dear}})
  const signal=new AbortController().signal
  const channel=channelOf(forEngine('greeting','app'),'app')
  await world.contract.start({channel,requester:world.stamp(channel).requester,signal,input:{action:'luma.ask',
    input:{text:'hello'},key:'6b8f0d3c-1111-4222-8333-000000000004',separateFrom:null,wait:0,base:null,deadline:null,
    minted:false,review:false,tell:'client'}})
  for(let n=0;n<50;n++){ await new Promise(setImmediate); await world.clock.advance(100) }
  const rows=world.parts.journal.view.activity().filter(entry=>entry.kind==='usage').map(entry=>entry.row)
  assert.equal(rows.length,1)
  assert.equal(rows[0].price.basis,'estimate')
  assert.ok(rows[0].price.amount>0)
  await world.close()
})

test('usage with a cost that the provider reported stands with it in call.settled, and usage without one has no field cost there',async()=>{
  const cost={currency:'USD',amount:1234}
  const told=harness({script:[[{...usage,cost},{type:'reply',text:'Hi.',use:[]}]]})
  await told.go()
  assert.deepEqual(told.settled()[0].usage.cost,cost)
  const silent=harness({script:[reply('Hi.')]})
  await silent.go()
  assert.ok(!('cost' in silent.settled()[0].usage))
})

test('after a press the call has the effort and the mode that its card showed, also where a level and not the route gave them',async()=>{
  const fixture=forEngine('greeting','agent')
  const world=await createWorld({fixture})
  const signal=new AbortController().signal
  const channel=channelOf(fixture,'agent'), owner=channelOf(fixture,'app')
  const by=of=>world.stamp(of).requester
  const {journal}=world.parts
  const {view}=journal
  const head={epoch:1,workspace:by(owner).workspace,account:by(owner).account.id,requester:{kind:'coordinator',
    id:fixture.coordinator,account:by(owner).account.id,machine:fixture.coordinator,grant:'none',origin:'none'},
    run:null,step:null,operation:null}
  // A level, and not the route, names the effort: the route of the fixture has none.
  await journal.transact(()=>({entries:[{...head,type:'setting',name:'route.role.reasoning-only',
    value:{machine:fixture.machines[1].id,provider:'claude',model:null,effort:'high',mode:null}}],changes:[]}),{flush:true})
  const started=await world.contract.start({channel,requester:by(channel),signal,input:{action:'luma.ask',
    input:{text:'Do it.'},key:'6b8f0d3c-1111-4222-8333-000000000005',separateFrom:null,wait:0,base:null,deadline:null,
    minted:false,review:false,tell:'client'}})
  const run=started.ids.run
  const pass=async()=>{ for(let n=0;n<100;n++){ await new Promise(setImmediate); await world.clock.advance(100) } }
  await pass()
  const [card]=view.waiting({run})
  assert.equal(JSON.parse(view.text(card.card).text).effort,'high')
  await answered(world.clock,world.contract.answer({channel:owner,requester:by(owner),signal,
    input:{handoff:card.id,digest:card.digest,decision:'approve',choice:null,text:null,shown:[]}}))
  await pass()
  const [call]=view.run(run).calls.map(id=>view.call(id))
  assert.equal(call.route.effort,'high')
  await world.close()
})

const chatRow=(id,draftedBy=null)=>({table:'chats',id,value:{...noteRow(id,null).value,kind:'chat',draftedBy,body:{rows:[]}}})
const chatSource=id=>({kind:'chat',id,revision:1,sha:'sha256:0'})

test('an entry that chats.read brings counts by its own author, but not where its chat was drafted',async()=>{
  const at=name=>`https://${name}.example/y`
  const names=['mine','model','agent','drafted','titled']
  const agent={kind:'connection',id:'connection-1',label:'none'}, model={kind:'provider',id:'synthetic',label:'none'}
  const {h}=await reading([[at('start')],names.map(at)],{
    before:h=>h.append([],[chatRow('chat_read'),chatRow('chat_drafted',agent)]),
    // One ITEM for each entry, with the author of that entry and value {text}, and a title as chats.list gives it.
    answers:()=>[
      page('Nothing to follow here.'),
      dataItem('chat',OWNER,{text:`Mine: ${at('mine')}`},chatSource('chat_read')),
      dataItem('chat',model,{text:at('model')},chatSource('chat_read')),
      dataItem('chat',agent,{text:at('agent')},chatSource('chat_read')),
      dataItem('chat',OWNER,{text:at('drafted')},chatSource('chat_drafted')),
      dataItem('chat',OWNER,{title:at('titled')},chatSource('chat_read'))]})
  assert.deepEqual(reviews(h).slice(1),[true,'address','address','address','address'])
})

test('a stopped call is journalled cancelled with the usage that the model port had been told before the stop, and with unknown counts where it was told none or has no spent',async()=>{
  const unknown={input:'unknown',cacheRead:'unknown',cacheWrite:'unknown',output:'unknown',reasoning:'unknown',source:'unknown'}
  const {type,...told}={...usage,cost:{currency:'USD',amount:7}}
  // The stop comes while the model is silent: the port gives no event after it.
  const stopped=async({spent,first=[]}={})=>{
    const h=harness({spent,script:[async function*(){
      yield* first
      yield {type:'delta',text:'I'}
      h.stop()
      await new Promise(()=>{})
    }]})
    const end=await h.go()
    assert.equal(end.state,'stopped')
    const [settled]=h.settled()
    assert.deepEqual([settled.outcome,settled.partial],['cancelled',true])
    return {used:settled.usage,h}
  }
  const asked=[]
  const known=await stopped({spent:call=>{ asked.push(call); return told }})
  assert.deepEqual(known.used,told)
  assert.deepEqual(asked,[known.h.seen[0].call])
  assert.deepEqual((await stopped({spent:()=>null})).used,unknown)
  assert.deepEqual((await stopped()).used,unknown)
  assert.deepEqual((await stopped({spent:()=>{ throw new Error('gone') }})).used,unknown)
})

test('a stopped call whose port was told a newer usage than the turn had read is journalled with the newer one, and with the one that was read where the port has none',async()=>{
  const {type,...read}=usage
  const newer={...read,input:25,output:9}
  const used=async spent=>{
    const h=harness({spent,script:[async function*(){
      yield usage
      yield {type:'delta',text:'I'}
      h.stop()
      await new Promise(()=>{})
    }]})
    assert.equal((await h.go()).state,'stopped')
    return h.settled()[0].usage
  }
  assert.deepEqual(await used(()=>newer),newer)
  for(const spent of [()=>null,undefined,()=>{ throw new Error('gone') }]) assert.deepEqual(await used(spent),read)
})

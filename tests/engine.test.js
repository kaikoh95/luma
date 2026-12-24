// The run owner (Contract O) over the real journal, operations and registry form. Every other part is the
// stand-in of Contract D, and the gate's decisions that a test needs are set on it by testGate below.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import {openJournal} from '../hub/engine-journal.js'
import {createOperations} from '../hub/engine-operations.js'
import * as registry from '../hub/action-registry.js'
import {createEngine} from '../hub/engine.js'
import {createAccess} from '../hub/connections.js'
import {createHandoffs} from '../hub/engine-handoffs.js'
import {createReconcile} from '../hub/engine-reconcile.js'
import {createControl} from '../hub/engine-control.js'
import {answered as replied,createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {createGate} from '../hub/engine-gate.js'
import {createCards} from '../hub/engine-cards.js'
import {randomUUID} from 'node:crypto'
import {fixture} from './simulator/fixture.js'
import {createStore} from './simulator/store.js'
import {doubles, rows} from './simulator/doubles.js'

const lib={contract,identity,registry}
const {limits}=contract
const account='11111111-1111-4111-8111-111111111111', constellation='22222222-2222-4222-8222-222222222222',
  workspace='33333333-3333-4333-8333-333333333333', machine='44444444-4444-4444-8444-444444444444',
  noteId='55555555-5555-4555-8555-555555555555'

const requester=(kind,id,extra={})=>contract.requester({kind,id,account:{id:account,standing:'owner'},constellation,
  workspace,machine,grant:'none',origin:'none',author:{kind:'owner',id:account,label:'none'},...extra})
const app=requester('coordinator',machine)
const portal=requester('web','web-1')
const agent=requester('connection','conn-1',{grant:1,origin:{connection:'conn-1',grant:1},
  author:{kind:'connection',id:'conn-1',label:'none'}})
const channels={app:{via:'app',proof:'os-prompt'},portal:{via:'portal',proof:'passport-session'},agent:{via:'local',proof:null}}

const text={type:'string',maxLength:64}
const extraRow=(id,fields)=>({...rows[1],id,version:1,family:'none',freeText:[],...fields,
  input:{type:'object',properties:fields.input,required:Object.keys(fields.input),additionalProperties:false}})
const testRows=[...rows,
  extraRow('notes.rename',{title:'Rename a note',line:'Renames a note.',effect:'commit',scope:'notes:write',target:'note',
    input:{note:text,content:text},review:{connection:'press',owner:'none'}}),
  extraRow('luma.ask',{title:'Ask Luma',line:'Asks in words.',effect:'execute',scope:'ask',target:'none',
    input:{text},review:{connection:'press',owner:'none'}}),
  extraRow('tasks.run',{title:'Run a task',line:'Runs a task on a machine.',effect:'execute',scope:'tasks:run',target:'machine',
    executors:['provider'],input:{machine:text,provider:text,goal:text},review:{connection:'press',owner:'when-asked'}}),
  extraRow('devices.run.lock',{title:'Lock a machine',line:'Locks a machine.',effect:'execute',scope:'devices:propose',
    target:'machine',executors:['machine'],input:{machine:text},review:{connection:'press',owner:'none'}}),
  extraRow('web.read',{title:'Read a page',line:'Reads one page.',effect:'read',scope:'web:read',target:'address',
    input:{address:text},review:{connection:'press',owner:'none'}}),
  extraRow('automations.run',{title:'Run a workflow',line:'Runs a saved workflow.',effect:'execute',scope:'automation:run',
    target:'automation',input:{automation:text},review:{connection:'press',owner:'none'}}),
  extraRow('luma.stop',{title:'Stop',line:'Stops a run.',effect:'execute',scope:'status',target:'run',retry:'natural',
      input:{operation:text},review:{connection:'none',owner:'none'}}),
  ...['browser.read','beam.read','desktop.inspect'].map(id=>extraRow(id,{title:'Read through',line:'Reads one thing.',effect:'read',
    scope:'interactive:propose',target:'note',retry:'safe',input:{note:text},review:{connection:'press',owner:'none'}}))]
const book=registry.createRegistry(testRows)

const fromConnection=r=>contract.fromConnection(r)
const refused=(code,extra={})=>({ok:false,code,check:'4',at:null,operation:null,candidates:[],entries:[],raise:null,...extra})

// What the real gate decides and these tests need: the shape, the key lookup, whether a press is needed, the
// reservation and the press. It keeps no rule of any grant.
function testGate({d,operations,refuseAt,extra,choices}){
  let count=0
  const reserved=(actor,ask,operation)=>{
    const reservation='resv_test'+(++count)
    return {type:'limit.reserved',operation,actor,reservation,parent:null,...contract.asks.command,runs:0,...ask}
  }
  const admissionOf=(view,call)=>({via:call.channel?.via??'app',
    connection:call.requester.origin==='none'?'none':call.requester.origin.connection,grant:call.requester.grant,
    epoch:d.ports.authority.epoch(),registry:book.revision,switches:null,standing:call.requester.account.standing,
    constellation,review:!!call.review,at:d.ports.clock.now()})
  const cardRaise=(cls,target,operation,expires)=>({class:cls,reason:null,target,
    card:{title:'A card',operation},digest:identity.sha({operation,cls}),pinned:[],decline:null,prompt:null,
    expires:expires??d.ports.clock.now()+limits.cardMs,control:cls==='save'?'save-discard':'press',private:false,
    answerers:'owner',candidates:[]})

  const commitFor=(view,draft)=>operations.commitOf({draft:draft.draft,patchDigest:draft.patchDigest,note:draft.target.id,
    base:draft.base,version:book.action('notes.save').version})
  const draftOf=(view,operation)=>view.draft('draft_'+operation.slice(3))

  return function check(view,call){
    const from=call.requester
    const forced=refuseAt?.(call,view)
    if(forced) return refused(forced)
    const ok={ok:true,admission:null,rights:{},operation:call.operation,digest:null,keySha:null,target:null,
      needs:'none',needsApprover:false,raise:null,reservation:null,entries:extra?.(call,view)??[],changes:[]}
    if(call.point==='press') return press(view,call,ok)
    // A bridge call is admitted at 'arrive' (Contract W).
    if(call.point!=='admit' && call.point!=='arrive'){
      const known=view.operation(call.operation)
      if(!known) return ok
      const row=book.action(known.action)
      const drafted=known.action==='notes.save'?view.draft(JSON.parse(view.text(known.input).text).draft).operation:call.operation
      const staged=call.point==='effect' && row.effect==='draft' && (fromConnection(call.requester) || known.admission.review)
      return {...ok,admission:known.admission,digest:known.digest,target:known.target,
        needsApprover:!!view.answered(drafted,['start','approval','save']),
        raise:staged?cardRaise('save',known.target,call.operation):null}
    }
    if(call.entry!=='start') return ok
    const row=book.action(call.action)
    if(!row) return refused('invalid_input',{at:'action'})
    const shape=book.validate(row,call.input)
    if(!shape.ok) return refused('invalid_input',{at:shape.at})
    // A step takes review from the admission of its run, and from its own call.
    const own=call.origin?.[0]==='step'?view.operation(view.run(call.run).operation).admission:null
    const admission={...admissionOf(view,call),...(own?{review:own.review || !!call.review}:{})}
    let target=book.targetOf(row,call.input), commit=null
    if(call.base!==null) target={...target,revision:call.base}
    if(row.id==='notes.save'){
      const draft=view.draft(call.input.draft)
      if(!draft) return refused('not_found')
      const held=commitFor(view,draft)
      if(call.origin?.[0]==='commit'){
        const made=operations.reserve(view,{...held,action:row,input:call.input,chat:null,origin:call.origin,
          keySha:null,minted:false,separateFrom:null,deadline:null,base:draft.base,admission,requester:from,run:call.run,
          commit:null})
        if(call.ask) made.entries.push(reserved(contract.actorKey(from),call.ask,held.operation))
        return {...ok,admission,operation:held.operation,digest:held.digest,target:held.target,...made}
      }
      commit=held.operation
      target={kind:'draft',id:draft.draft,revision:null}
    }
    const origin=call.origin??(from.kind==='connection'?['connection',from.id,call.key]:['client',account,workspace,call.key])
    const known=operations.identify({requester:from,action:row,input:call.input,target,key:call.key,fresh:call.fresh,origin,minted:call.minted})
    if(!known.ok) return refused(known.code)
    const {operation,digest,keySha}=known
    const choice=choices?.(call)
    const pressedRead=fromConnection(from) && row.review.connection==='press'
    if(row.effect==='read' && row.retry!=='keyed' && !choice && !pressedRead) return {...ok,admission,operation,digest,target}
    const again=operations.repeatOf(view,{operation,digest,action:row,version:row.version,chat:call.chat})
    if(!again.ok) return refused(again.code)
    if(again.repeat) return {ok:true,repeat:again.repeat,at:again.at,entries:[]}
    const saves=commit!==null && fromConnection(from)
    // A step asked with a review waits for every row that does more than read (Contract W).
    const asked=call.origin?.[0]==='step' && !!call.review && row.effect!=='read'
    const needs=choice?'choice':!saves && row.effect!=='draft' && (asked || fromConnection(from) && row.review.connection==='press')?'press':'none'
    const made=operations.reserve(view,{operation,action:row,version:row.version,target,digest,input:call.input,
      chat:call.chat,origin,keySha,minted:call.minted,separateFrom:call.separateFrom,deadline:call.deadline,
      base:call.base,admission,requester:from,run:call.run,commit})
    let raise=null
    if(needs==='press') raise=cardRaise(row.id==='luma.ask' || row.id==='tasks.run'?'start':'approval',target,operation)
    if(choice) raise={...cardRaise('ambiguity',target,operation),reason:'ambiguous',control:'choose',answerers:'asker',candidates:choice}
    if(call.ask ?? choice) made.entries.push(reserved(contract.actorKey(from),needs!=='none' || saves?{...call.ask,runs:0}:call.ask,operation))
    return {...ok,admission,operation,digest,keySha,target,needs,raise,entries:[...ok.entries,...made.entries],changes:made.changes}
  }

  function press(view,call,ok){
    const handoff=view.handoff(call.handoff)
    if(!handoff) return refused('not_found',{check:'press'})
    const {decision,digest}=call.input
    if(handoff.state==='answered' && handoff.digest===digest){
      const commit=handoff.class==='save'?commitFor(view,draftOf(view,handoff.operation)).operation:null
      return {ok:true,repeat:commit && view.operation(commit)?commit:handoff.operation,at:handoff.answeredAt,entries:[]}
    }
    if(fromConnection(call.requester) && !(decision==='choose' && handoff.class==='ambiguity'))
      return refused('needs_person',{check:'press'})
    if(handoff.digest!==digest) return refused('card_changed',{check:'press'})
    if(handoff.expires<=d.ports.clock.now()) return refused('expired',{check:'press'})
    const op=view.operation(handoff.operation)
    const base={...ok,admission:op.admission,operation:handoff.operation,digest:op.digest,target:op.target,needsApprover:true}
    if(decision==='decline' || decision==='discard') return base
    const holds=view.running(null).some(held=>held.run===handoff.run)
    if(!holds && view.running(null).length>=limits.runs.all) return refused('limit_reached',{check:'press'})
    const place=holds?[]:[reserved(contract.actorKey(op.requester),{runs:1},handoff.operation)]
    // A choice that no longer finds two items has no card to raise.
    if(handoff.control==='choose' && choices && !choices({action:op.action})) return {...base,entries:[...base.entries,...place],raise:null}
    if(handoff.class!=='save')
      return {...base,entries:[...base.entries,...place],raise:cardRaise(handoff.class,handoff.target,handoff.operation,handoff.expires)}
    const draft=draftOf(view,handoff.operation)
    const note=view.row('notes',noteId)
    if(note && note.revision!==draft.base) return refused('stale_revision',{check:'press'})
    const held=commitFor(view,draft)
    const saver=view.saves(draft.draft)[0]
    const made=operations.reserve(view,{...held,action:book.action('notes.save'),input:{draft:draft.draft},chat:null,
      origin:['commit'],keySha:null,minted:false,separateFrom:null,deadline:null,base:draft.base,
      admission:saver?saver.admission:admissionOf(view,call),requester:saver?agent:call.requester,run:handoff.run,commit:null})
    return {...base,operation:held.operation,digest:held.digest,target:held.target,entries:[...base.entries,...made.entries,...place],
      changes:made.changes}
  }
}

// One engine over a store. A second call with the same store and doubles is the engine after a restart.
function world({d=doubles({lib}),store,refuseAt,extra,choices,parts={},lanes}={}){
  const clock=d.ports.clock
  store??=createStore({clock})
  const ports={...d.ports,store}
  const opened=openJournal({store,clock,moves:contract.moves,versions:[contract.contractVersion,contract.contractVersion-1]})
  // A test of the lanes reads which one each transaction asked for.
  const journal=lanes?{...opened,transact:(fn,options)=>{ lanes.push(options.lane); return opened.transact(fn,options) }}:opened
  const operations=createOperations({clock,secret:ports.secret,limits})
  d.set('gate.check',testGate({d,operations,refuseAt,extra,choices}))
  const all={...d.parts,journal,operations,registry:book,...parts}
  const engine=createEngine({ports,parts:all})
  const view=journal.view
  const who={app:[app,channels.app],portal:[portal,channels.portal],agent:[agent,channels.agent]}
  let keys=0
  const key=()=>'key-000000000000000000000-'+(++keys)
  return {d,store,clock,journal,operations,engine,parts:all,view,key,
    start(as,action,input,extra={}){
      const [by,channel]=who[as]
      return engine.start({channel,requester:by,input:{action,input,key:key(),...extra}})
    },
    press(handoff,decision,as='app',extra={}){
      const [by,channel]=who[as]
      const digest=view.handoff(handoff).digest
      return engine.answer({channel,requester:by,input:{handoff,digest,decision,choice:null,text:null,shown:[],...extra}})
    },
    note:()=>view.row('notes',noteId),
    restart({crash=true}={}){
      if(crash) store.crash()
      else store.close()
      return world({d,store,refuseAt,extra,choices,parts})
    }
  }
}

const change={note:noteId,content:'A second synthetic line.'}
const commitReceipt=(w,result)=>w.view.receipts(result.ids.run).find(receipt=>receipt.action==='notes.save')
const types=(w,run)=>w.journal.after(run,0).map(entry=>entry.type)

test('engine.js imports no other part and names a missing one at start',()=>{
  const source=readFileSync(new URL('../hub/engine.js',import.meta.url),'utf8')
  const imported=[...source.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map(match=>match[1])
  assert.deepEqual(imported.sort(),['./engine-contract.js','./engine-identity.js'])
  const d=doubles({lib})
  assert.throws(()=>createEngine({ports:d.ports,parts:{...d.parts}}),/journal/)
})

test('the coordinator loads none of these files',()=>{
  const seen=new Set()
  const walk=url=>{
    if(seen.has(url.href)) return
    seen.add(url.href)
    let source
    try{ source=readFileSync(url,'utf8') }catch{ return }
    for(const [,path] of source.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) walk(new URL(path,url))
  }
  walk(new URL('../hub/server.js',import.meta.url))
  const loaded=[...seen].map(href=>href.split('/').pop())
  assert.ok(loaded.length>5,'the walk found the imports of the server')
  assert.deepEqual(loaded.filter(name=>/^(engine|action-|connector|luma-mcp|connections)/.test(name)),[])
})

test('a typed command is a run of one step with no model',async()=>{
  const w=world()
  const result=await w.start('app','notes.rename',change)
  assert.equal(result.state,'done')
  assert.equal(result.proof,'read_back')
  assert.equal(result.steps.length,1)
  assert.equal(w.d.calls('turns.first').length,0)
  assert.equal(w.d.calls('models.call').length,0)
  assert.equal(w.view.run(result.ids.run).kind,'command')
  assert.equal(w.note().revision,2)
  assert.deepEqual(w.view.running(null),[])
  assert.equal(w.view.operation(result.ids.operation).delivered,true)
})

test('a typed read opens no run',async()=>{
  const w=world()
  const result=await w.start('app','notes.read',{note:noteId},{key:null})
  assert.equal(result.state,'done')
  assert.equal(result.ids.run,null)
  assert.equal(result.ids.operation,null)
  assert.ok(result.ids.receipt)
  assert.equal(result.data[0].kind,'note')
  assert.deepEqual(w.view.recent(null,0),[])
  assert.equal(w.view.receipt(result.ids.receipt).proof,'read_back')
  assert.equal(w.view.reservations(result.ids.receipt).length,0)
})

// the entries, bridge calls, close, epoch and expiry
const gateCalls=w=>w.d.calls('gate.check').map(([,call])=>call)
const closes=w=>w.d.calls('bridge.close')
// A machine run whose provider is still at work: its launch is open, so a call can come back over the bridge.
async function providing(as='app'){
  const w=launching(()=>new Promise(()=>{}))
  const started=await w.start(as,'tasks.run',task,{wait:0})
  if(as==='agent') w.press(started.waiting.handoff,'approve').catch(()=>{})
  await idle()
  const run=started.ids.run
  const by=contract.bridgeOf(as==='app'?app:agent,run,'synthetic')
  // The capability of the run's launch: the bridge names that launch.
  const launch=w.view.run(run).launches.at(-1)
  w.d.set('bridge.find',()=>({ok:true,run,launch}))
  const call=(action,input,key=w.key())=>
    w.engine.start({channel:{via:'bridge'},requester:by,input:{action,input,key,wait:0}})
  return Object.assign(w,{run,call,launch,operation:started.ids.operation})
}
// The store of a world, with the flush flag and the entries of each append.
function watched(){
  const d=doubles({lib}), inner=createStore({clock:d.ports.clock}), appends=[]
  const store={...inner,append:batch=>{ appends.push({flush:batch.flush,types:batch.entries.map(e=>e.type)}); return inner.append(batch) }}
  return {d,store,appends}
}

test('a bridge call is a step of its parent run, judged at arrive, and a repeat gets its receipt',async()=>{
  const w=await providing()
  const runs=w.view.recent(null,0).length, key=w.key()
  const first=await w.call('notes.rename',change,key)
  await idle()
  const [launch]=w.view.run(w.run).launches
  const asked=gateCalls(w).find(call=>call.point==='arrive')
  assert.deepEqual(asked.origin,['bridge',w.run,launch,key])
  assert.equal(asked.run,w.run)
  assert.equal(asked.ask.runs,0)
  assert.equal(first.ids.run,w.run)
  assert.equal(first.ids.operation,identity.operationId(w.d.ports.secret,asked.origin))
  assert.equal(w.note().revision,2)
  assert.equal(w.view.steps(w.run).length,2)
  assert.equal(types(w,w.run).filter(type=>type==='run.opened').length,1)
  assert.equal(w.view.recent(null,0).length,runs+1)
  const again=await w.call('notes.rename',change,key)
  assert.equal(again.ids.receipt,w.view.receipts(w.run)[0].id)
  assert.ok(again.repeated)
  assert.equal(w.view.steps(w.run).length,2)
  const read=await w.call('notes.read',{note:noteId})
  assert.equal(read.ids.run,w.run)
  assert.equal(w.view.steps(w.run).length,3)
})

test("a connection's bridge call waits for its press in the parent run",async()=>{
  const w=await providing('agent')
  const waiting=await w.call('notes.rename',change)
  assert.equal(waiting.state,'waiting')
  assert.equal(waiting.ids.run,w.run)
  await w.press(waiting.waiting.handoff,'approve')
  await idle()
  assert.equal(w.note().revision,2)
  assert.equal(shownBy(w,waiting).state,'done')
  assert.equal(w.view.run(w.run).state,'running')
})

test('a bridge call to a run that was paused or stopped, or with no open launch, opens nothing',async()=>{
  for(const [entry,code] of [['pause','paused'],['stop','not_connected']]){
    const w=await providing()
    await w.engine[entry]({channel:channels.app,requester:app,input:{operation:w.operation}})
    const result=await w.call('notes.rename',change)
    assert.equal(result.problem,code,entry)
    if(code==='paused') assert.equal(result.next.retry,'same-key')
    assert.equal(w.view.steps(w.run).length,1,entry)
    assert.equal(w.note(),null,entry)
  }
  const w=world()
  const done=await w.start('app','notes.rename',change)
  const late=await w.engine.start({channel:{via:'bridge'},requester:contract.bridgeOf(app,done.ids.run,'synthetic'),
    input:{action:'notes.rename',input:{...change,content:'Later.'},key:w.key()}})
  assert.equal(late.problem,'not_connected')
  assert.equal(w.view.steps(done.ids.run).length,1)
})

test('a continue from a surface that is not the owner starts no second attempt',async()=>{
  const w=launching(()=>ended('blocked','machine_offline'))
  const first=await w.start('app','tasks.run',task)
  await w.engine.continue({channel:{via:'device',proof:null},requester:requester('device','dev-1'),
    input:{operation:first.ids.operation}})
  await idle()
  assert.equal(w.launches.length,1)
  assert.equal(w.view.run(first.ids.run).state,'blocked')
})

test("the reservation of a continued dispatch is written once",async()=>{
  const w=launching((w,RUN,LAUNCH,nth)=>nth===1?ended('blocked','machine_offline'):reporting(w,RUN,LAUNCH))
  w.d.set('gate.check',(view,call)=>{
    const plain=testGate({d:w.d,operations:w.operations})(view,call)
    if(call.entry!=='continue' || call.point!=='admit') return plain
    const place={type:'limit.reserved',operation:call.operation,actor:contract.actorKey(app),reservation:'resv_again',parent:null,
      ...contract.asks.dispatch}
    return {...plain,entries:[place]}
  })
  const first=await w.start('app','tasks.run',task)
  await w.engine.continue({channel:channels.app,requester:app,input:{operation:first.ids.operation}})
  await idle()
  const written=w.journal.after(first.ids.run,0).filter(e=>e.type==='limit.reserved' && e.reservation==='resv_again')
  assert.equal(written.length,1)
  assert.equal(w.launches.length,2)
})

test('a press is checked at held with entry answer and no channel, and a stop is not checked again',async()=>{
  const w=world()
  const held=()=>gateCalls(w).filter(call=>call.point==='held').map(call=>[call.entry,call.channel])
  const first=await w.start('agent','notes.rename',change)
  await w.engine.stop({channel:channels.agent,requester:agent,input:{operation:first.ids.operation}})
  assert.deepEqual(held(),[])
  const second=await w.start('agent','notes.rename',{...change,content:'Another.'})
  await w.press(second.waiting.handoff,'approve')
  assert.deepEqual(held().at(-1),['answer',null])
})

// A connection's record as Contract Q has it, paused by the owner.
const heldRecord={v:1,id:'conn-1',account,confirmedBy:account,constellation,door:'local',device:'none',label:'synthetic',
  reportedName:'synthetic',scopes:[],registryRevision:book.revision,grantRevision:1,limits:contract.limits,
  switches:{version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',own_note_save:'press',web_address:'press'},approved:{by:account,at:1,surface:'app'},lastUse:1,base:'active',holds:[{kind:'pause',by:'owner',at:1}]}

test('the bridge is closed for a connection after the append that pauses it',async()=>{
  let hold=false
  const w=world({extra:()=>hold?[{type:'connection',record:heldRecord}]:[]})
  hold=true
  await w.start('app','notes.read',{note:noteId},{key:null})
  assert.deepEqual(closes(w),[[{connection:'conn-1'},'paused']])
})

test('a new epoch closes the bridge once and ends the signals of the older runs',async()=>{
  let signal=null
  const w=asking(async RUN=>{ signal=RUN.signal; return new Promise(()=>{}) })
  await ask(w,'app',{wait:0})
  await idle()
  w.d.ports.authority.raise()
  await w.start('app','notes.read',{note:noteId},{key:null})
  await w.start('app','notes.read',{note:noteId},{key:null})
  assert.deepEqual(closes(w),[[{epoch:2},'epoch']])
  assert.equal(signal.aborted,true)
})

test('a record with claim takes only what claim may hold',async()=>{
  let refused=null, allowed=null
  const w=asking(async RUN=>{
    refused=await RUN.record(()=>({entries:[{type:'steered',text:'text_x',applied:'held'}]}),{claim:true}).catch(error=>error)
    allowed=await RUN.record(()=>({entries:[{type:'stop.confirmed',by:'provider'}],value:'taken'}),{claim:true})
    return answered()
  })
  const result=await ask(w)
  assert.match(refused.message,/claim/)
  assert.equal(allowed,'taken')
  assert.ok(!types(w,result.ids.run).includes('steered'))
})

test('a typed read, a read step and a refusal are not flushed',async()=>{
  const {d,store,appends}=watched()
  const w=world({d,store})
  d.set('turns.run',async RUN=>{ await RUN.step({action:'notes.read',input:{note:noteId},callId:'use-1',place:0}); return answered() })
  // The real gate hands a refusal its activity row.
  d.set('gate.check',(view,call)=>call.input?.content===7
    ?refused('invalid_input',{entries:d.parts.activity.refused(view,{code:'invalid_input',connection:'none',door:'app'}).entries})
    :testGate({d,operations:w.operations})(view,call))
  await w.start('app','notes.read',{note:noteId},{key:null})
  await w.start('app','notes.rename',{note:noteId,content:7})
  assert.deepEqual(appends.map(a=>[a.types.join(),a.flush]),[['read,activity',false],['activity',false]])
  await ask(w)
  const flushOf=type=>appends.filter(a=>a.types.includes(type) && !a.types.includes('run.opened')).map(a=>a.flush)
  assert.deepEqual(flushOf('read'),[false,false])
})

test('a closed engine starts no driver and sends no command',async()=>{
  for(const [point,action,input,call] of [['admit','luma.ask',{text:'Add a line.'},'turns.run'],
    ['handover','devices.run.lock',{machine},'link.send']]){
    let engine=null
    const w=world({extra:gate=>{ if(gate.point===point) engine.close(); return [] }})
    engine=w.engine
    await w.start('app',action,input,{wait:0}).catch(()=>{})
    await idle()
    assert.equal(w.d.calls(call).length,0,call)
  }
})

test('records that were queued at close are not written',async()=>{
  let queued=null, before=null
  const w=asking(async RUN=>{
    before=w.store.counts().appends
    const three=[1,2,3].map(()=>RUN.record(()=>({entries:[{type:'event',name:'progress',value:{}}]})).catch(error=>error))
    w.engine.close()
    queued=await Promise.all(three)
    return answered()
  })
  await ask(w,'app',{wait:0}).catch(()=>{})
  await idle()
  assert.deepEqual(queued.map(error=>error?.code),Array(3).fill('coordinator_offline'))
  assert.equal(w.store.counts().appends,before)
})

test('a run whose connection was paused gets a fresh signal when it is continued',async()=>{
  let hold=false
  const seen=[]
  const w=asking(async RUN=>{
    seen.push(RUN.signal.aborted)
    if(seen.length>1) return answered()
    await new Promise(done=>RUN.signal.addEventListener('abort',done,{once:true}))
    return ended('stopped')
  },{extra:()=>hold?[{type:'connection',record:heldRecord}]:[]})
  const started=await ask(w,'agent')
  w.press(started.waiting.handoff,'approve').catch(()=>{})
  await idle()
  const input={operation:started.ids.operation}
  await w.engine.pause({channel:channels.app,requester:app,input})
  hold=true
  w.d.set('access.stateOf',()=>({state:'paused',code:'paused'}))
  await w.start('app','notes.rename',change)
  await idle()
  hold=false
  w.d.set('access.stateOf',()=>({state:'active',code:null}))
  await w.engine.continue({channel:channels.app,requester:app,input})
  await idle()
  assert.deepEqual(seen,[false,false])
})

test('a stop that the store did not take ends no signal',async()=>{
  let signal=null
  const w=asking(async RUN=>{ signal=RUN.signal; return new Promise(()=>{}) })
  const started=await ask(w,'app',{wait:0})
  await idle()
  w.store.fault({at:1,when:'before'})
  await assert.rejects(w.engine.stop({channel:channels.app,requester:app,input:{operation:started.ids.operation}}),/not_stored/)
  assert.equal(signal.aborted,false)
})

// The real cards: one is past its time when now is greater than expires.
function carded(){
  const d=doubles({lib})
  const handoffs=createHandoffs({clock:d.ports.clock,access:d.parts.access,presence:d.ports.presence,newId:d.ports.newId})
  let looks=0
  const counted={...handoffs,expire:view=>{ looks++; return handoffs.expire(view) }}
  return Object.assign(world({d,parts:{handoffs:counted}}),{looks:()=>looks})
}

test('a card runs out just after its time and not at it',async()=>{
  const w=carded()
  const waiting=await w.start('agent','notes.rename',change)
  await w.clock.advance(limits.cardMs)
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'waiting')
  assert.equal(w.looks(),0,'nothing is due at the time of the card itself')
  await w.clock.advance(1)
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'blocked')
  assert.equal(w.view.run(waiting.ids.run).reason,'expired')
})

test('an expiry that the store did not take is tried again after a second',async()=>{
  const w=carded()
  const waiting=await w.start('agent','notes.rename',change)
  w.store.fault({at:1,when:'before'})
  await w.clock.advance(limits.cardMs+1)
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'waiting')
  await w.clock.advance(1000)
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'blocked')
})

test("a steer hands its key to the gate", async()=>{
  const w=asking(()=>new Promise(()=>{}))
  const started=await ask(w,'app',{wait:0})
  const key=w.key()
  await w.engine.steer({channel:channels.app,requester:app,input:{operation:started.ids.operation,text:'Be brief.',key}})
  assert.equal(gateCalls(w).find(call=>call.entry==='steer' && call.point==='admit').key,key)
})

test('an event that the store did not take is dropped and rejects nothing',async()=>{
  let outcome=null
  const w=asking(async RUN=>{
    w.store.fault({at:1,when:'before'})
    outcome=await RUN.event('progress',{}).then(()=>'resolved',error=>error.message)
    return answered()
  })
  const result=await ask(w)
  assert.equal(outcome,'resolved')
  assert.equal(result.state,'done')
})

test("a connection's typed read that needs a press waits for it, typed and inside an ask",async()=>{
  for(const action of ['browser.read','beam.read','desktop.inspect']){
    const w=world()
    const waiting=await w.start('agent',action,{note:noteId})
    assert.equal(waiting.state,'waiting',action)
    assert.equal(open(w).length,1,action)
    assert.equal(w.d.calls('products.read').length,0,action)
    await w.press(waiting.waiting.handoff,'approve')
    await idle()
    assert.equal(w.d.calls('products.read').length,1,action)
    assert.equal(shownBy(w,waiting).state,'done',action)

    let inside=null
    const x=asking(async RUN=>{ inside=await RUN.step({action,input:{note:noteId},callId:'use-1',place:0}); return ended('waiting') })
    const asked=await ask(x,'agent')
    x.press(asked.waiting.handoff,'approve').catch(()=>{})
    await idle()
    assert.equal(inside.state,'waiting',action)
    assert.equal(x.d.calls('products.read').length,0,action)
    await x.press(inside.waiting.handoff,'approve')
    await idle()
    assert.equal(x.d.calls('products.read').length,1,action)
  }
})

test('a workflow started inside an ask is sized as the typed one is',async()=>{
  const automation='66666666-6666-4666-8666-666666666666'
  const sized=async inside=>{
    const w=inside?asking(async RUN=>{ await RUN.step({action:'automations.run',input:{automation},callId:'use-1',place:0}); return ended('waiting') }):world()
    w.d.set('products.item',(view,{kind})=>kind==='automation'?{kind,id:automation,revision:1,body:{}}:null)
    w.d.set('scheduler.compile',()=>({steps:[{index:0,action:'tasks.run'},{index:1,action:'tasks.run'}],digest:'sha256:flow',revision:1}))
    if(inside) await ask(w)
    else await w.start('app','automations.run',{automation},{wait:0})
    await idle()
    const {calls,wallMs,outputBytes,dispatches}=gateCalls(w).find(call=>call.action==='automations.run').ask
    return {calls,wallMs,outputBytes,dispatches}
  }
  const inside=await sized(true)
  assert.deepEqual(inside,await sized(false))
  assert.equal(inside.dispatches,2)
})

test('what an owner surface asks goes in the owner lane, and a connection goes in the usual one',async()=>{
  const lanes=[]
  const w=asking(async RUN=>{ await RUN.event('progress',{}); return answered() },{lanes})
  const used=async act=>{ lanes.length=0; await act(); await idle(); return [...new Set(lanes)] }
  assert.deepEqual(await used(()=>ask(w)),['owner'])
  assert.deepEqual(await used(()=>w.start('portal','notes.read',{note:noteId},{key:null})),['owner'])
  let waiting=null
  assert.deepEqual(await used(async()=>{ waiting=await w.start('agent','notes.rename',change) }),['usual'])
  const operation=waiting.ids.operation
  assert.deepEqual(await used(()=>w.engine.stop({channel:channels.agent,requester:agent,input:{operation}})),['usual'])
  assert.deepEqual(await used(()=>w.engine.stop({channel:channels.app,requester:app,input:{operation}})),['owner'])
  let second=null
  await used(async()=>{ second=await w.start('agent','notes.rename',{...change,content:'Another.'}) })
  lanes.length=0
  await w.press(second.waiting.handoff,'approve')
  assert.equal(lanes[0],'owner',"the press is the owner's")
})

test('a steer that is taken writes one activity row, and a repeat writes none',async()=>{
  const d=doubles({lib}), inner=createStore({clock:d.ports.clock}), appended=[]
  const store={...inner,append:batch=>{ appended.push(batch.entries); return inner.append(batch) }}
  const control=createControl({clock:d.ports.clock,
    operations:createOperations({clock:d.ports.clock,secret:d.ports.secret,limits}),handoffs:d.parts.handoffs,limits})
  const w=world({d,store,parts:{control}})
  d.set('turns.run',()=>new Promise(()=>{}))
  d.set('gate.check',(view,call)=>{
    const plain=testGate({d,operations:w.operations})(view,call)
    return call.entry==='steer' && call.point==='admit'?{...plain,operation:'op_'+'s'.repeat(32)}:plain
  })
  const started=await ask(w,'app',{wait:0})
  await idle()
  const send=()=>w.engine.steer({channel:channels.app,requester:app,input:{operation:started.ids.operation,text:'Be brief.',key:'k'.repeat(30)}})
  const all=()=>appended.flat().filter(e=>e.type==='activity' && e.row.action==='luma.steer')
  await send()
  assert.equal(all().length,1)
  assert.ok(appended.find(entries=>entries.some(e=>e.type==='steered')).some(e=>e.type==='activity'),'in its own append')
  assert.equal(all()[0].requester.id,app.id)
  await send()
  assert.equal(all().length,1)
})

test('a step asked with a review hands it to the gate, and its draft waits for Save',async()=>{
  let shown=null
  const w=asking(async RUN=>{
    shown=await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0,review:true})
    return ended('waiting')
  })
  const result=await ask(w)
  assert.equal(gateCalls(w).find(call=>call.action==='notes.draft.change').review,true)
  assert.equal(shown.waiting?.for,'save')
  assert.equal(w.note(),null,'nothing is committed')
  await w.press(shown.waiting.handoff,'save')
  await idle()
  assert.equal(w.note().revision,2)
  assert.equal(shownBy(w,result).state,'done')

  const plain=asking(async RUN=>{ await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0}); return answered() })
  await ask(plain)
  await idle()
  assert.equal(gateCalls(plain).find(call=>call.action==='notes.draft.change').review,false)
  assert.equal(plain.note().revision,2)
})

test("a connection's continue lifts a hold of its own, and no other",async()=>{
  for(const [by,lifted] of [['connection',1],['owner',0]]){
    const record={...heldRecord,id:agent.id,holds:[{kind:'pause',by,at:1}]}
    let store=false
    const w=world({extra:()=>store?[{type:'connection',record}]:[]})
    const waiting=await w.start('agent','notes.rename',change)
    store=true
    await w.start('app','notes.read',{note:noteId},{key:null})
    store=false
    w.d.set('access.change',()=>({ok:true,entries:[],changes:[]}))
    await w.engine.continue({channel:channels.agent,requester:agent,input:{operation:waiting.ids.operation}})
    const asked=w.d.calls('access.change')
    assert.equal(asked.length,lifted,by)
    if(lifted) assert.deepEqual([asked[0][1].op,asked[0][1].id,asked[0][1].by],['resume',agent.id,'connection'])
  }
})

test("a refusal says what the gate's say names",async()=>{
  const w=world()
  w.d.set('gate.check',()=>({...refused('needs_person'),say:'noteDraft'}))
  const result=await w.start('agent','notes.rename',change)
  assert.equal(result.next.say,contract.nextSentences.noteDraft)
})

test('a bridge call whose launch is not open any more is closed off',async()=>{
  const w=await providing()
  w.d.set('bridge.find',()=>({ok:true,run:w.run,launch:'op_'+'0'.repeat(32)}))
  const refused=await w.call('notes.draft.change',change)
  assert.equal(refused.problem,'not_connected')
})

test('a refusal names the field at fault',async()=>{
  const w=world()
  const result=await w.start('app','notes.rename',{note:noteId,content:7})
  assert.equal(result.problem,'invalid_input')
  assert.equal(result.state,'denied')
  assert.equal(result.data[0].kind,'field')
  assert.equal(result.data[0].value,'content')
  assert.deepEqual(w.view.recent(null,0),[])
})

test('an effect without a flushed intent cannot happen',async()=>{
  const w=world()
  w.store.fault({at:2,when:'before'})
  const result=await w.start('app','notes.rename',change)
  assert.equal(w.note(),null)
  assert.equal(result.state,'blocked')
  assert.equal(result.problem,'busy')
  assert.deepEqual(w.view.running(null),[])
  const flushed=[], d=doubles({lib}), inner=createStore({clock:d.ports.clock})
  const store={...inner,append:batch=>{ if(batch.entries.some(e=>e.type==='effect.intended')) flushed.push(batch.flush); return inner.append(batch) }}
  const w2=world({d,store})
  const done=await w2.start('app','notes.rename',change)
  assert.deepEqual(flushed,[true])
  const log=types(w2,done.ids.run)
  assert.ok(log.indexOf('effect.intended')<log.indexOf('effect.settled'))
})

test('a change without a review commits at once and offers undo',async()=>{
  const w=world()
  const result=await w.start('app','notes.draft.change',change)
  assert.equal(result.state,'done')
  assert.equal(result.steps.length,2)
  assert.equal(result.next.say,contract.nextSentences.undo)
  assert.equal(w.note().revision,2)
  assert.equal(w.view.rows('drafts').length,0)
  assert.equal(commitReceipt(w,result).outcome,'done')
  assert.equal(result.next.ids[0],commitReceipt(w,result).operation)
  assert.deepEqual(w.view.running(null),[])
})

// ------------------------------------------------------------------ crash points
// The reconciler of these tests reads the one product row, as the real one does for a coordinator's change.
function recovery(w){
  const calls=[]
  w.d.set('control.recover',view=>{
    const open=view.recent(null,null)
    const unsettled=o=>view.intents(o.operation).some(intent=>!intent.settled)
    return {entries:[],reconcile:open.filter(unsettled).map(o=>o.operation),
      resume:[...new Set(open.filter(o=>!unsettled(o)).map(o=>o.run))]}
  })
  w.d.set('reconcile.gather',async(view,operation)=>{
    calls.push(operation)
    const row=w.d.ports.products.find(view,operation)
    return {operation,by:row?'product-row':'nothing',state:row?'done':'unknown',receipt:null,report:null,reply:null,at:w.clock.now()}
  })
  w.d.set('reconcile.settle',(view,found)=>{
    if(found.by!=='product-row') return {state:'unknown',code:null,reply:null,entries:[],changes:[]}
    const stored=view.operation(found.operation)
    const intent=view.intents(found.operation).findLast(i=>i.type==='effect.intended').body
    const read=w.d.ports.products.readBack(view,{operation:found.operation,target:stored.target})
    const staged=view.draft('draft_'+found.operation.slice(3))
    const receipt={v:1,id:intent.receiptId,operation:found.operation,action:stored.action,version:stored.version,
      target:stored.target,digest:stored.digest,run:stored.run,step:stored.step,epoch:1,executor:intent.executor,attempt:1,
      outcome:'done',proof:'read_back',revision:staged?null:read.revision,
      evidence:staged?{kind:'digest',ref:stored.target.id,sha:staged.patchDigest}:{kind:'revision',ref:stored.target.id,sha:read.sha},
      approver:intent.approver,requester:stored.requester,at:w.clock.now()}
    return {state:'done',code:null,reply:null,
      entries:[{type:'effect.settled',run:stored.run,step:stored.step,operation:found.operation,receipt}],changes:[]}
  })
  return calls
}
const idle=async()=>{ for(let n=0;n<50;n++) await new Promise(done=>setImmediate(done)) }
async function recovered(w){
  const next=w.restart()
  const calls=recovery(next)
  await next.engine.recover()
  await idle()
  return {next,calls}
}

test('a stop at every append ends in the same receipt or in unknown, never in a second effect',async t=>{
  const actions=['notes.rename','notes.draft.change']
  for(const action of actions){
    const clean=world()
    const done=await clean.start('app',action,change)
    const appends=clean.store.counts().appends
    const stops=[]
    for(let at=1;at<=appends;at++) for(const when of ['before','after-flush']){
      const w=world()
      w.store.fault({at,when})
      const key=w.key()
      // The engine stops at that append: whatever it does after it is lost with the crash.
      let dead=false
      const append=w.store.append
      w.store.append=async batch=>{
        if(dead) throw new Error('stopped')
        try{ return await append(batch) }catch(error){ dead=true; throw error }
      }
      await w.engine.start({channel:channels.app,requester:app,input:{action,input:change,key}}).catch(()=>{})
      w.store.append=append
      const {next}=await recovered(w)
      const again=await next.engine.start({channel:channels.app,requester:app,input:{action,input:change,key}})
      await idle()
      const where=`${action}, append ${at} ${when}`
      assert.equal(next.note().revision,2,where)
      assert.ok(['done','unknown'].includes(again.state),where+' ended '+again.state)
      const receipts=next.view.receipts(again.ids.run).filter(r=>r.action===(action==='notes.rename'?action:'notes.save'))
      if(again.state==='done'){
        assert.equal(receipts.length,1,where)
        const first=clean.view.receipts(done.ids.run).find(r=>r.action===receipts[0].action)
        assert.deepEqual(contract.compare(first,receipts[0]),[],where)
      }
      stops.push(`${at}:${when}:${again.state}`)
    }
    t.diagnostic(`${action}: ${appends} appends, ${types(clean,done.ids.run).join(' ')}`)
    t.diagnostic(stops.join(' '))
  }
})

test('a restart starts nothing and reconciles each open operation once',async()=>{
  const w=world()
  w.store.fault({at:3,when:'before'})
  let dead=false
  const append=w.store.append
  w.store.append=async batch=>{
    if(dead) throw new Error('stopped')
    try{ return await append(batch) }catch(error){ dead=true; throw error }
  }
  await w.start('app','notes.rename',change).catch(()=>{})
  w.store.append=append
  const next=w.restart()
  const calls=recovery(next)
  const before=next.store.counts().appends
  await idle()
  assert.equal(next.store.counts().appends,before,'nothing is written before recover')
  assert.equal(calls.length,0)
  await next.engine.recover()
  await idle()
  assert.equal(calls.length,1)
  assert.equal(next.note().revision,2)
  await next.engine.recover()
  await idle()
  assert.equal(calls.length,1,'a settled operation is not asked about again')
})

test('a lost commit reply is read back by its operation',async()=>{
  const w=world()
  w.store.fault({at:3,when:'before'})
  const calls=recovery(w)
  const result=await w.start('app','notes.rename',change)
  assert.deepEqual(calls,[result.ids.operation])
  assert.equal(result.state,'done')
  assert.equal(result.proof,'read_back')
  assert.equal(w.note().revision,2)
})

// ------------------------------------------------------------------ the press
const open=w=>w.view.waiting({})
const taken=()=>['a','b'].map(n=>({type:'limit.reserved',epoch:1,workspace,account,
  requester:{kind:'connection',id:'conn-2',account,machine,grant:1,origin:{connection:'conn-2',grant:1}},run:null,step:null,
  operation:null,actor:'connection:conn-2',reservation:'resv_taken'+n,parent:null,...contract.asks.command}))
const card=(w,result)=>result.waiting.handoff
const approve=(w,result,as='app')=>w.press(card(w,result),'approve',as)

test('one commit from three requesters gives one effect and equal receipts when each reply drops',async t=>{
  const receipts=[]
  for(const as of ['app','portal','agent']){
    const w=world()
    const input={action:'notes.draft.change',input:change,key:w.key()}
    const [by,channel]=as==='agent'?[agent,channels.agent]:as==='app'?[app,channels.app]:[portal,channels.portal]
    const send=()=>w.engine.start({channel,requester:by,input})
    await send()
    const again=await send()
    assert.ok(again.repeated,as)
    let commit
    if(as==='agent'){
      const saveInput={action:'notes.save',input:{draft:again.data[0].source.id},key:w.key()}
      const save=()=>w.engine.start({channel,requester:by,input:saveInput})
      const waiting=await save()
      assert.equal(waiting.state,'waiting')
      assert.ok((await save()).repeated)
      const handoff=card(w,waiting)
      await w.press(handoff,'save')
      const resent=await w.press(handoff,'save')
      assert.ok(resent.repeated)
      commit=commitReceipt(w,await save())
    }else commit=commitReceipt(w,again)
    assert.equal(w.note().revision,2,as+' has one effect')
    assert.equal(w.view.rows('drafts').length,0)
    assert.deepEqual(w.view.running(null),[])
    receipts.push(commit)
  }
  for(const receipt of receipts.slice(1)) assert.deepEqual(contract.compare(receipts[0],receipt),[])
})

test('a draft is staged before its card is raised, and a Save finds it',async()=>{
  const w=world()
  const result=await w.start('agent','notes.draft.change',change)
  assert.equal(result.state,'done')
  assert.equal(result.next.say,contract.nextSentences.draft)
  const log=types(w,result.ids.run)
  assert.ok(log.indexOf('draft.staged')>=0 && log.indexOf('draft.staged')<log.indexOf('handoff.raised'))
  assert.equal(w.note(),null)
  const [handoff]=open(w)
  assert.equal(handoff.class,'save')
  const saved=await w.press(handoff.id,'save')
  assert.equal(saved.state,'done')
  assert.equal(w.note().revision,2)
  assert.equal(w.view.receipt(saved.ids.receipt).approver.proofClass,'os-prompt')
})

test('an owner who asks to review first presses Save in the same run',async()=>{
  const w=world()
  const waiting=await w.start('app','notes.draft.change',change,{review:true})
  assert.equal(waiting.state,'waiting')
  assert.equal(w.note(),null)
  const saved=await w.press(card(w,waiting),'save')
  assert.equal(saved.state,'done')
  assert.equal(saved.ids.run,waiting.ids.run)
  assert.equal(w.note().revision,2)
  assert.deepEqual(w.view.running(null),[])
})

test('a discard closes the draft and denies the save that waited',async()=>{
  const w=world()
  const waiting=await w.start('app','notes.draft.change',change,{review:true})
  const dropped=await w.press(card(w,waiting),'discard')
  assert.equal(dropped.state,'denied')
  assert.equal(w.view.rows('drafts').length,0)
  assert.equal(w.note(),null)
  assert.deepEqual(w.view.running(null),[])
})

test('a resent Save returns the first receipt also when the note has moved and the places are full',async()=>{
  const w=world()
  await w.start('agent','notes.draft.change',change)
  const [handoff]=open(w)
  const first=await w.press(handoff.id,'save')
  await w.start('app','notes.rename',change)
  await w.journal.transact(()=>({entries:taken()}))
  const second=await w.press(handoff.id,'save')
  assert.ok(second.repeated)
  assert.equal(second.ids.receipt,first.ids.receipt)
  assert.equal(w.note().revision,3)
})

test('a commit refused at its effect gives the draft its card back',async()=>{
  let refusing=true
  const w=world({refuseAt:(call,view)=>refusing && call.point==='effect' &&
    view.operation(call.operation)?.action==='notes.save'?'scope_needed':null})
  await w.start('agent','notes.draft.change',change)
  const [handoff]=open(w)
  const blocked=await w.press(handoff.id,'save')
  assert.equal(blocked.state,'blocked')
  assert.equal(blocked.problem,'scope_needed')
  assert.equal(w.note(),null)
  const [again]=open(w)
  assert.notEqual(again.id,handoff.id)
  assert.equal(again.digest,handoff.digest)
  assert.deepEqual(w.view.running(null),[])
  refusing=false
  const saved=await w.press(again.id,'save')
  assert.equal(saved.state,'done')
  assert.equal(w.note().revision,2)
})

// drafts, Save, Discard and stop
// The gate of these tests with one thing changed: answer(inner, view, call) stands in front of testGate.
function gated(answer,options){
  const w=world(options)
  const inner=testGate({d:w.d,operations:w.operations})
  w.d.set('gate.check',(view,call)=>answer(inner,view,call))
  return w
}
const commitOfView=(view,call)=>call.operation && view.operation(call.operation)?.action==='notes.save'
const atEffect=(view,call)=>call.point==='effect' && commitOfView(view,call)
const draftsOf=w=>w.view.rows('drafts').length
const saveCards=w=>open(w).filter(h=>h.class==='save')
const byApp=(w,entry,operation)=>w.engine[entry]({channel:channels.app,requester:app,input:{operation}})
const saveByAgent=async w=>{
  const draft=await w.start('agent','notes.draft.change',change)
  return w.start('agent','notes.save',{draft:draft.data[0].source.id})
}
const aRaise=(w,view,operation)=>({class:'save',reason:null,target:view.operation(operation).target,card:{title:'A card'},
  digest:identity.sha({operation}),pinned:[],decline:null,prompt:null,expires:w.clock.now()+limits.cardMs,
  control:'save-discard',private:false,answerers:'owner',candidates:[]})

test("a second Save of the owner is not written under the connection whose first Save was refused",async()=>{
  let refusing=true, paused=false
  const w=gated((inner,view,call)=>refusing && atEffect(view,call)?refused('scope_needed')
    :inner(paused?{...view,saves:()=>[]}:view,call))
  await saveByAgent(w)
  await w.press(saveCards(w)[0].id,'save')
  await idle()
  refusing=false
  paused=true
  w.d.set('access.stateOf',()=>({state:'paused',code:'paused'}))
  const saved=await w.press(saveCards(w)[0].id,'save')
  assert.equal(saved.state,'done')
  assert.equal(w.view.operation(saved.ids.operation).requester.kind,'coordinator')
  assert.equal(w.view.run(saved.ids.run).requester.kind,'coordinator')
  assert.equal(w.note().revision,2)
})

test("stopping a connection's request leaves the card of its draft",async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    await RUN.step({action:'notes.rename',input:{...change,content:'The title.'},callId:'use-1',place:1})
    return answered('waiting')
  })
  const first=await ask(w,'agent')
  await approve(w,first)
  await idle()
  assert.deepEqual(open(w).map(h=>h.class).sort(),['approval','save'])
  await byApp(w,'stop',first.ids.operation)
  assert.deepEqual(open(w).map(h=>h.class),['save'])
  assert.equal(draftsOf(w),1)
})

test('a stop between the Save and its effect leaves no open draft without a card',async()=>{
  const connection=world()
  const waiting=await saveByAgent(connection)
  await Promise.all([connection.press(saveCards(connection)[0].id,'save'),byApp(connection,'stop',waiting.ids.operation)])
  await idle()
  assert.equal(connection.view.run(waiting.ids.run).state,'stopped')
  assert.equal(connection.note(),null)
  assert.deepEqual([draftsOf(connection),saveCards(connection).length],[1,1])
  const own=world()
  const first=await own.start('app','notes.draft.change',change,{review:true})
  await Promise.all([own.press(first.waiting.handoff,'save'),byApp(own,'stop',first.ids.operation)])
  await idle()
  assert.equal(own.view.run(first.ids.run).state,'stopped')
  assert.equal(own.note(),null)
  assert.deepEqual([draftsOf(own),open(own).length],[0,0])
})

test('a commit of a connection\'s draft that was paused and then stopped gives the draft its card back under a new handoff ID',async()=>{
  // With the connection's notes.save waiting the commit stands in its run, and without it in a run of the owner.
  for(const asked of [true,false]){
    const store=createStore({clock:doubles({lib}).ports.clock})
    let commit=null, pausing=null, w=null
    w=world({store:{...store,open:()=>store.open(),close:()=>store.close(),append(given){
      // The pause is sent while the press is being written, so it comes before the effect.
      const reserved=given.entries.find(entry=>entry.type==='operation.reserved' && entry.action==='notes.save'
        && entry.origin==='commit')
      if(reserved && !pausing){ commit=reserved.operation; pausing=byApp(w,'pause',commit) }
      return store.append(given)
    }}})
    if(asked) await saveByAgent(w)
    else await w.start('agent','notes.draft.change',change)
    const [first]=saveCards(w)
    await w.press(first.id,'save')
    await pausing
    await idle()
    const {run}=w.view.operation(commit)
    assert.deepEqual([w.view.run(run).state,w.note(),saveCards(w).length],['blocked',null,0],'paused before the effect')
    await byApp(w,'stop',commit)
    await idle()
    assert.equal(w.view.run(run).state,'stopped')
    assert.equal(w.note(),null)
    assert.equal(draftsOf(w),1)
    assert.equal(saveCards(w).length,1)
    assert.notEqual(saveCards(w)[0].id,first.id)
    assert.equal(w.view.draft(w.view.rows('drafts')[0].id).closed,null)
  }
})

// A world whose first commit is paused while its press is being written, so that the pause comes before the effect.
function pausedCommit(options){
  const store=createStore({clock:doubles({lib}).ports.clock})
  const held={commit:null,pausing:null,w:null}
  held.w=world({...options,store:{...store,open:()=>store.open(),close:()=>store.close(),append(given){
    const reserved=given.entries.find(entry=>entry.type==='operation.reserved' && entry.action==='notes.save'
      && entry.origin==='commit')
    if(reserved && !held.pausing){ held.commit=reserved.operation; held.pausing=byApp(held.w,'pause',held.commit) }
    return store.append(given)
  }}})
  return held
}
// The owner's own draft, saved from its card and held by a pause. operation is that of the draft's own run.
async function pausedOwn(options){
  const own=world(options)
  const first=await own.start('app','notes.draft.change',change,{review:true})
  const draft=own.view.rows('drafts')[0].id
  await Promise.all([own.press(first.waiting.handoff,'save'),byApp(own,'pause',first.ids.operation)])
  await idle()
  assert.deepEqual([own.view.run(first.ids.run).state,own.note(),draftsOf(own)],['blocked',null,1],'paused before the effect')
  return {own,first,draft}
}
// Luma's own control part, which says what counts as waiting. The double answers 'stopped' to every withdraw.
const overControl=()=>{
  const d=doubles({lib})
  return {d,parts:{control:createControl({handoffs:d.parts.handoffs,limits})}}
}
const discarded=({own,first,draft})=>{
  assert.equal(own.view.run(first.ids.run).state,'stopped')
  assert.deepEqual([own.view.draft(draft).closed,own.note(),draftsOf(own),open(own).length],['discarded',null,0,0])
}

test('a commit of the owner\'s own draft that was paused and then stopped closes the draft as discarded and leaves no card',async()=>{
  const held=await pausedOwn()
  await byApp(held.own,'stop',held.first.ids.operation)
  await idle()
  discarded(held)
})

test('a paused commit that is withdrawn gives a connection\'s draft its card back and closes the owner\'s own draft, as a stop does',async()=>{
  for(const asked of [true,false]){
    const held=pausedCommit(overControl()), w=held.w
    const waiting=asked?await saveByAgent(w):await w.start('agent','notes.draft.change',change)
    const [first]=saveCards(w)
    await w.press(first.id,'save')
    await held.pausing
    await idle()
    const {run}=w.view.operation(held.commit)
    assert.deepEqual([w.view.run(run).state,w.note(),saveCards(w).length],['blocked',null,0],'paused before the effect')
    await byApp(w,'withdraw',held.commit)
    await idle()
    assert.equal(w.view.run(run).state,'stopped',String(asked))
    assert.deepEqual([w.note(),draftsOf(w),saveCards(w).length],[null,1,1],String(asked))
    assert.notEqual(saveCards(w)[0].id,first.id)
    assert.equal(w.view.draft(w.view.rows('drafts')[0].id).closed,null)
  }
  const held=await pausedOwn(overControl())
  await byApp(held.own,'withdraw',held.first.ids.operation)
  await idle()
  discarded(held)
})

for(const review of [false,true]) test(`a stop behind every append of an owner's change${review?' under review':''} leaves no draft over`,async()=>{
  for(let n=1;n<=8;n++){
    const at=`review ${review}, append ${n}`
    const store=createStore({clock:doubles({lib}).ports.clock})
    let count=0, operation=null, stopping=null, w=null
    const counted={...store,open:()=>store.open(),close:()=>store.close(),async append(given){
      const made=await store.append(given)
      operation??=given.entries.find(e=>e.type==='operation.reserved')?.operation
      if(++count===n) stopping=byApp(w,'stop',operation)
      return made
    }}
    w=world({store:counted})
    const first=await w.start('app','notes.draft.change',change,{review})
    await idle()
    const handoff=saveCards(w)[0]
    if(handoff) await w.press(handoff.id,'save')
    await idle()
    await stopping
    await idle()
    const run=w.view.run(first.ids.run)
    assert.ok(['stopped','done'].includes(run.state),at+': '+run.state)
    assert.deepEqual([draftsOf(w),open(w).length,w.view.reservations(first.ids.operation).length],[0,0,0],at)
    if(run.state==='stopped' && !w.view.receipts(run.id).some(r=>r.revision)) assert.equal(w.note(),null,at)
  }
})

test('a commit whose append was not stored, or whose change is refused, gives an uncarded draft its card',async()=>{
  for(const way of ['not stored','refused']){
    let w=null
    w=gated((inner,view,call)=>{
      const answer=inner(view,call)
      return atEffect(view,call)?{...answer,raise:aRaise(w,view,call.operation)}:answer
    })
    if(way==='not stored') w.store.fault({at:4,when:'before'})
    else{
      const real=doubles({lib}).ports.products
      w.d.set('products.change',(view,request)=>request.command.action==='notes.save'
        ?{ok:false,code:'stale_revision'}:real.change(view,request))
    }
    const result=await w.start('app','notes.draft.change',change)
    await idle()
    assert.equal(w.note(),null,way)
    assert.deepEqual([draftsOf(w),saveCards(w).length],[1,1],way+' '+result.state)
  }
})

test('a row found after an effect append that was not stored is settled and not made again',async()=>{
  const cases=[
    ['a command',2,w=>w.start('app','notes.rename',change)],
    ['an approved command',3,async w=>approve(w,await w.start('agent','notes.rename',change))],
    ['a draft',2,w=>w.start('agent','notes.draft.change',change)],
    ['a commit',4,w=>w.start('app','notes.draft.change',change)]]
  for(const [name,n,go] of cases){
    const w=world()
    w.store.fault({at:n,when:'after-changes'})
    const result=await go(w)
    await idle()
    assert.equal(result.state,'done',name)
    assert.equal(w.view.run(result.ids.run).state,'done',name)
    assert.deepEqual(w.view.running(null),[],name)
    if(name==='a draft') assert.deepEqual([draftsOf(w),saveCards(w).length],[1,1],name)
    else assert.equal(w.note().revision,2,name)
    const {next}=await recovered(w)
    if(name!=='a draft') assert.equal(next.note().revision,2,name+' after a restart')
  }
})

test('a second Save of a refused commit takes the same run, and a Discard denies it',async()=>{
  for(const decision of ['save','discard']){
    let refusing=true
    const w=world({refuseAt:(call,view)=>refusing && atEffect(view,call)?'scope_needed':null})
    await w.start('agent','notes.draft.change',change)
    const first=await w.press(saveCards(w)[0].id,'save')
    await idle()
    assert.equal(first.state,'blocked')
    refusing=false
    const second=await w.press(saveCards(w)[0].id,decision)
    await idle()
    assert.equal(w.view.run(first.ids.run).state,decision==='save'?'done':'denied',decision)
    if(decision==='save') assert.equal(second.ids.run,first.ids.run)
  }
})

test('a commit refused with coordinator_offline is blocked and not unavailable',async()=>{
  const w=world({refuseAt:(call,view)=>atEffect(view,call)?'coordinator_offline':null})
  const waiting=await saveByAgent(w)
  await w.press(saveCards(w)[0].id,'save')
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'blocked')
  await w.press(saveCards(w)[0].id,'discard')
  assert.equal(w.view.run(waiting.ids.run).state,'denied')
})

test("the first card of a draft in a turn stands at the draft's step",async()=>{
  let w=null
  w=gated((inner,view,call)=>{
    if(call.origin?.[0]!=='commit') return inner(view,call)
    return refused('scope_needed',{raise:aRaise(w,view,view.draft(call.input.draft).operation)})
  })
  w.d.set('turns.run',async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    return answered()
  })
  await ask(w)
  await idle()
  assert.deepEqual(saveCards(w).map(h=>h.step),[1])
})

test('a Save or a Discard of one of two drafts reaches only the step that waits on its card',async()=>{
  for(const [which,decision,early] of [[1,'save',false],[0,'discard',false],[1,'discard',true],[1,'save',true]]){
    const at=which+' '+decision+(early?' while the provider runs':'')
    let finish
    const finished=new Promise(done=>finish=done)
    const w=launching(async(w,RUN,LAUNCH)=>{
      await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
      await RUN.step({action:'notes.draft.change',input:{...change,content:'Another line.'},callId:'use-1',place:1})
      await finished
      return reporting(w,RUN,LAUNCH)
    })
    const first=await w.start('app','tasks.run',task,{review:true,wait:0})
    await idle()
    if(!early){ finish(); await idle() }
    const cards=saveCards(w)
    assert.equal(cards.length,2,at)
    const saveStep=card=>w.view.steps(first.ids.run).find(s=>s.action==='notes.save' && s.index===card.step+1)
    await w.press(cards[which].id,decision)
    await idle()
    assert.equal(saveStep(cards[which]).state,decision==='save'?'done':'denied',at)
    assert.equal(saveStep(cards[1-which]).state,'waiting',at)
    if(early){ finish(); await idle() }
    assert.equal(w.view.run(first.ids.run).state,'waiting',at)
    assert.equal(saveCards(w).length,1,at)
    // Both drafts are of one note: after a Save the other one is stale, and is discarded.
    const second=decision==='save'?'discard':'save'
    await w.press(cards[1-which].id,second)
    await idle()
    assert.equal(saveStep(cards[1-which]).state,second==='save'?'done':'denied',at)
    assert.ok(['reported','denied'].includes(w.view.run(first.ids.run).state),at+': '+w.view.run(first.ids.run).state)
    assert.deepEqual(w.view.running(null),[],at)
  }
})

test('a decline leaves a step that is blocked for a cause of its own',async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    await RUN.step({action:'notes.rename',input:{...change,content:'The title.'},callId:'use-1',place:1})
    return answered('waiting')
  },{refuseAt:(call,view)=>call.point==='effect' &&
    view.operation(call.operation)?.action==='notes.draft.change'?'stale_revision':null})
  const first=await ask(w,'agent')
  await approve(w,first)
  await idle()
  await w.press(open(w)[0].id,'decline')
  const step=w.view.steps(first.ids.run).find(s=>s.action==='notes.draft.change')
  assert.deepEqual([step.state,step.reason],['blocked','stale_revision'])
})

test('a withdraw does not close a draft again that the control part closed',async()=>{
  const w=world()
  w.d.set('control.withdraw',(view,{operation})=>{
    const {run}=view.operation(operation)
    const card=view.waiting({run}).find(h=>h.class==='save')
    const draft='draft_'+operation.slice(3)
    const where={run,step:card.step,operation}
    return {ok:true,state:'stopped',start:null,changes:[{table:'drafts',id:draft,value:null}],
      entries:[{type:'handoff.closed',...where,handoff:card.id,how:'withdrawn'},{type:'draft.closed',...where,draft,how:'discarded'}]}
  })
  const first=await w.start('app','notes.draft.change',change,{review:true})
  await byApp(w,'withdraw',first.ids.operation)
  assert.equal(types(w,first.ids.run).filter(type=>type==='draft.closed').length,1)
  assert.equal(w.view.run(first.ids.run).state,'stopped')
})

test('the second of two Saves pressed together is held until the commit has ended',async()=>{
  const w=world()
  const first=await w.start('app','notes.draft.change',change,{review:true})
  const both=await Promise.all([w.press(first.waiting.handoff,'save'),w.press(first.waiting.handoff,'save')])
  assert.deepEqual(both.map(r=>r.state),['done','done'])
  assert.equal(w.note().revision,2)
})

test('a press that finds both run places taken is not recorded and can be given again',async()=>{
  const w=world()
  const waiting=[]
  for(let n=0;n<3;n++) waiting.push(await w.start('agent','notes.rename',{...change,content:'line '+n}))
  assert.deepEqual(waiting.map(r=>r.state),['waiting','waiting','waiting'])
  assert.deepEqual(w.view.running(null),[])
  const hold=taken()
  await w.journal.transact(()=>({entries:hold}))
  const full=await approve(w,waiting[0])
  assert.equal(full.problem,'limit_reached')
  assert.equal(w.view.handoff(card(w,waiting[0])).state,'open')
  await w.journal.transact(()=>({entries:hold.map(({reservation})=>({type:'limit.settled',epoch:1,workspace,account,
    requester:hold[0].requester,run:null,step:null,operation:null,reservation,used:null,bound:true}))}))
  assert.equal((await approve(w,waiting[0])).state,'done')
})

test('a refusal after the press ends the run and gives its place back',async()=>{
  const w=world({refuseAt:call=>call.point==='effect'?'scope_needed':null})
  const waiting=await w.start('agent','notes.rename',change)
  const result=await approve(w,waiting)
  assert.equal(result.state,'blocked')
  assert.equal(result.problem,'scope_needed')
  assert.equal(w.note(),null)
  assert.deepEqual(w.view.running(null),[])
})

test('a declined card denies the run',async()=>{
  const w=world()
  const waiting=await w.start('agent','notes.rename',change)
  const result=await w.press(card(w,waiting),'decline')
  assert.equal(result.state,'denied')
  assert.deepEqual(w.view.running(null),[])
})

test('a card past its time blocks its run',async()=>{
  const w=world()
  w.d.set('handoffs.expire',view=>{
    const late=view.waiting({}).filter(h=>h.expires<=w.clock.now())
    return {entries:late.map(h=>({type:'handoff.closed',run:h.run,step:h.step,operation:h.operation,handoff:h.id,how:'expired'})),
      runs:late.map(h=>h.run)}
  })
  const waiting=await w.start('agent','notes.rename',change)
  await w.clock.advance(limits.cardMs+1)
  await idle()
  const run=w.view.run(waiting.ids.run)
  assert.equal(run.state,'blocked')
  assert.equal(run.reason,'expired')
  assert.deepEqual(w.view.reservations(waiting.ids.operation),[])
})

test('a pause of a connection closes its cards and blocks the runs that waited on them',async()=>{
  let hold=false
  const paused={v:1,id:'conn-1',account,confirmedBy:account,constellation,door:'local',device:'none',label:'synthetic',
    reportedName:'synthetic',scopes:[],registryRevision:book.revision,grantRevision:1,limits:{},switches:{version:1,
      reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',own_note_save:'press',web_address:'press'},
    approved:{by:account,at:1,surface:'app'},lastUse:1,base:'active',holds:[{kind:'pause',by:'owner',at:1}]}
  const w=world({extra:()=>hold?[{type:'connection',record:paused}]:[]})
  w.d.set('handoffs.closeOf',(view,id)=>{
    const mine=view.waiting({connection:id}).filter(h=>h.class!=='save')
    return {entries:mine.map(h=>({type:'handoff.closed',run:h.run,step:h.step,operation:h.operation,handoff:h.id,how:'withdrawn'})),
      runs:mine.map(h=>h.run)}
  })
  const waiting=await w.start('agent','notes.rename',change)
  hold=true
  await w.start('app','notes.read',{note:noteId},{key:null})
  const run=w.view.run(waiting.ids.run)
  assert.equal(run.state,'blocked')
  assert.equal(run.reason,'paused')
  assert.deepEqual(open(w),[])
  assert.deepEqual(w.view.reservations(waiting.ids.operation),[])
})

test('a withdrawn run gives its reservation back',async()=>{
  const w=world()
  const waiting=await w.start('agent','notes.rename',change)
  const result=await w.engine.withdraw({channel:channels.agent,requester:agent,input:{operation:waiting.ids.operation}})
  assert.equal(result.state,'stopped')
  assert.deepEqual(open(w),[])
  assert.deepEqual(w.view.reservations(waiting.ids.operation),[])
})

test('a stop that races a finished effect shows both times',async()=>{
  const w=world()
  const done=await w.start('app','notes.rename',change)
  await w.clock.advance(5000)
  const after=await w.engine.stop({channel:channels.app,requester:app,input:{operation:done.ids.operation}})
  assert.equal(after.state,'done')
  const run=w.view.run(done.ids.run)
  const [receipt]=w.view.receipts(done.ids.run)
  assert.equal(run.stop.at-receipt.at,5000)
  assert.equal(w.note().revision,2)
})

test('a stop goes ahead of every waiting transaction',async()=>{
  const w=world()
  const waiting=await w.start('agent','notes.rename',change)
  const queued=[w.start('agent','notes.rename',{...change,content:'one'}),w.start('agent','notes.rename',{...change,content:'two'})]
  const stopped=w.engine.stop({channel:channels.app,requester:app,input:{operation:waiting.ids.operation}})
  await Promise.all([...queued,stopped])
  const log=w.view.recent(null,0).map(o=>w.journal.after(o.run,0)).flat().sort((a,b)=>a.seq-b.seq)
  const asked=log.find(e=>e.type==='stop.asked').seq
  const later=log.filter(e=>e.type==='run.opened' && e.run!==waiting.ids.run).map(e=>e.seq)
  assert.equal(later.length,2)
  assert.ok(later.every(seq=>seq>asked))
  assert.equal((await stopped).state,'stopped')
})

test('a paused run keeps its place and goes on after continue',async()=>{
  const w=world()
  const waiting=await w.start('agent','notes.rename',change)
  const input={operation:waiting.ids.operation}
  await w.engine.pause({channel:channels.agent,requester:agent,input})
  const paused=await approve(w,waiting)
  assert.equal(paused.state,'blocked')
  assert.equal(paused.problem,null)
  assert.equal(w.note(),null)
  assert.equal(w.view.running(null).length,1)
  await w.engine.continue({channel:channels.app,requester:app,input})
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'done')
  assert.equal(w.note().revision,2)
  assert.deepEqual(w.view.running(null),[])
})

test('a read that two items fit waits for a choice and ends with what was chosen',async()=>{
  const items=[1,2].map(n=>({kind:'edge',author:{kind:'luma',id:'none',label:'none'},at:1,value:{label:'way '+n},
    source:{kind:'edge',id:'edge-'+n,revision:1,sha:'sha256:'+n},restrictedTo:'none',partial:false,omitted:0,sources:[]}))
  const w=world({choices:call=>call.action==='notes.read'?items:null})
  let chosen=null
  w.d.set('products.read',(view,request)=>{
    chosen=request.choice
    return {ok:true,data:[items.find(i=>i.source.id===request.choice)],evidence:{kind:'revision',ref:noteId,sha:'sha256:n'},omitted:0,cursor:null}
  })
  const waiting=await w.start('agent','notes.read',{note:noteId})
  assert.equal(waiting.state,'waiting')
  assert.equal(waiting.data.length,2)
  const done=await w.press(card(w,waiting),'choose','agent',{choice:'edge-2'})
  assert.equal(chosen,'edge-2')
  assert.equal(done.state,'done')
  assert.equal(done.data[0].source.id,'edge-2')
  assert.equal(w.d.calls('models.call').length,0)
  assert.deepEqual(w.view.running(null),[])
})

// ------------------------------------------------------------------ the turn
const answered=(state='done')=>({state,code:null,reply:null,entries:[],changes:[]})
// The driver of a turn, set by the test. Its tool uses are RUN.step, as the real one's are.
function asking(drive,options){
  const w=world(options)
  w.d.set('turns.run',drive)
  return w
}
const ask=(w,as='app',extra)=>w.start(as,'luma.ask',{text:'Please add a line.'},extra)
const shownBy=(w,result)=>contract.resultOf(w.view,result.ids.operation)

test('the note step completes with no machine present',async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    return answered()
  })
  w.d.set('catalogue.routes',()=>[])
  w.d.set('catalogue.machine',()=>null)
  const result=await ask(w)
  assert.equal(result.state,'done')
  assert.equal(w.note().revision,2)
  assert.equal(w.d.calls('machine.prepare').length,0)
  assert.ok(result.steps.filter(s=>s.required).every(s=>s.receipt))
})

test('a provider that proposes a manual step raises none and the tool runs',async()=>{
  let manual=null
  const w=asking(async RUN=>{
    manual=await RUN.step({action:'person.step',input:{title:'Do it',text:'By hand.'},callId:'use-1',place:0})
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:1})
    return answered()
  })
  const result=await ask(w)
  assert.equal(manual.problem,'invalid_input')
  assert.equal(w.d.calls('handoffs.raise').length,0)
  assert.equal(result.state,'done')
  assert.equal(w.note().revision,2)
})

test('a request is complete only with every receipt',async()=>{
  let seen=null
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    seen=await RUN.step({action:'notes.rename',input:{...change,content:'The title.'},callId:'use-1',place:1})
    return answered('waiting')
  })
  const card1=await ask(w,'agent')
  const waiting=await approve(w,card1)
  await idle()
  assert.equal(seen.state,'waiting')
  const open1=shownBy(w,card1)
  assert.equal(open1.state,'waiting')
  await w.press(open1.waiting.handoff,'approve')
  await idle()
  const done=shownBy(w,card1)
  assert.equal(done.state,'done')
  assert.equal(done.steps.length,3)
  assert.ok(done.steps.every(s=>s.receipt))
  assert.equal(w.d.calls('turns.run').length,1,'no model is called after the press')
  assert.deepEqual(w.view.running(null),[])
  assert.ok(waiting)
})

test('a denied step never hides a finished one',async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    await RUN.step({action:'notes.rename',input:{...change,content:'The title.'},callId:'use-1',place:1})
    return answered('waiting')
  })
  const started=await ask(w,'agent')
  await approve(w,started)
  await idle()
  await w.press(shownBy(w,started).waiting.handoff,'decline')
  const result=shownBy(w,started)
  assert.equal(result.state,'denied')
  assert.equal(result.steps.find(s=>s.action==='notes.draft.change').state,'done')
  assert.equal(result.steps.find(s=>s.action==='notes.rename').state,'denied')
  assert.ok(result.steps.find(s=>s.action==='notes.draft.change').receipt)
})

test("a provider's claim that all is done leaves the note step outstanding",async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    return answered()
  })
  const result=await ask(w,'app',{review:true})
  assert.equal(result.state,'waiting')
  assert.equal(w.note(),null)
  assert.equal(result.steps.find(s=>s.action==='notes.save').state,'waiting')
  await w.press(result.waiting.handoff,'save')
  await idle()
  assert.equal(shownBy(w,result).state,'done')
  assert.equal(w.note().revision,2)
})

test('a driver that is halted writes nothing more',async()=>{
  let after=null, before=null
  const progress=()=>({entries:[{type:'event',name:'progress',value:{}}]})
  const w=asking(async RUN=>{
    await RUN.record(progress)
    const op=w.view.run(RUN.id).operation
    await w.engine.stop({channel:channels.app,requester:app,input:{operation:op}})
    before=w.store.counts().appends
    await assert.rejects(RUN.record(progress),e=>e.state==='stopped')
    await assert.rejects(RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0}),e=>e.state==='stopped')
    after=w.store.counts().appends
    return RUN.record(progress)
  })
  const result=await ask(w)
  await idle()
  assert.equal(after,before)
  assert.equal(shownBy(w,result).state,'stopped')
  assert.equal(w.note(),null)
  assert.deepEqual(w.view.running(null),[])
})

test('the last append of a turn is written once more when the store did not take it',async()=>{
  const w=asking(async()=>answered())
  w.store.fault({at:2,when:'before'})
  const result=await ask(w)
  assert.equal(result.state,'done')
  assert.equal(w.view.receipts(result.ids.run).filter(r=>r.action==='luma.ask').length,1)
  assert.deepEqual(w.view.running(null),[])
})

test('a kept reply that asks for a tool ends nothing, runs nothing and waits for a continue',async()=>{
  const w=asking(()=>new Promise(()=>{}))
  const started=await ask(w,'app',{wait:0})
  await idle()
  const next=w.restart()
  recovery(next)
  next.d.set('reconcile.settle',(view,found)=>{
    const [intent]=view.intents(found.operation)
    return {state:'blocked',code:null,reply:null,changes:[],entries:[{type:'call.settled',run:started.ids.run,step:0,
      operation:found.operation,call:intent.body.call,outcome:'answered',kept:true,reply:null,partial:false,
      usage:{input:0,cacheRead:0,cacheWrite:0,output:0,reasoning:0,source:'provider'}}]}
  })
  next.d.set('turns.run',async()=>answered())
  await next.engine.recover()
  await idle()
  const run=next.view.run(started.ids.run)
  assert.equal(run.state,'blocked')
  assert.equal(run.reason,null)
  assert.equal(run.paused,true)
  assert.equal(next.d.calls('turns.run').length,1,'nothing was called again by itself')
  await next.engine.continue({channel:channels.app,requester:app,input:{operation:started.ids.operation}})
  await idle()
  assert.equal(next.view.run(started.ids.run).state,'done')
})

// ------------------------------------------------------------------ the dispatch
const task={machine,provider:'synthetic',goal:'Count the synthetic files.'}
const ended=(state,code=null)=>({state,code,reply:null,entries:[],changes:[]})
const settled=(w,LAUNCH,outcome,report)=>({type:'launch.settled',report:null,files:[],usage:null,
  receipt:{v:1,id:'rcpt_launch',operation:w.view.launch(LAUNCH.operation).operation,action:'tasks.run',version:1,
    target:LAUNCH.target,digest:LAUNCH.digest,run:LAUNCH.run,step:LAUNCH.step,epoch:1,
    executor:{kind:'provider',machine},attempt:1,outcome,proof:'reported_by_provider',revision:null,
    evidence:{kind:'report',ref:report,sha:'sha256:r'},approver:null,
    requester:w.view.operation(w.view.launch(LAUNCH.operation).operation).requester,at:w.clock.now()}})
function launching(drive){
  const w=world()
  const launches=[]
  w.d.set('machine.dispatch',async(RUN,LAUNCH)=>{ launches.push(LAUNCH); return drive(w,RUN,LAUNCH,launches.length) })
  return Object.assign(w,{launches})
}
// What a machine driver records when its provider has finished: the report's text and the launch's settling.
const report=(w,RUN,LAUNCH)=>{
  const kept=RUN.text('All counted.',RUN.requester.author)
  return RUN.record(()=>({entries:[settled(w,LAUNCH,'reported',kept.id)],changes:[kept.change]}),{claim:true})
}
const reporting=async(w,RUN,LAUNCH)=>{
  await report(w,RUN,LAUNCH)
  return ended('reported')
}

test('a machine task is launched once and ends as reported',async()=>{
  const w=launching(reporting)
  const result=await w.start('app','tasks.run',task)
  assert.equal(result.state,'reported')
  assert.equal(result.proof,'reported_by_provider')
  assert.equal(w.launches.length,1)
  const log=types(w,result.ids.run)
  assert.ok(log.indexOf('launch.intended')<log.indexOf('launch.settled'))
  assert.deepEqual(w.view.running(null),[])
})

test("the owner's continue of a blocked dispatch reserves again, and for a connection's run raises a new start card",async()=>{
  for(const as of ['app','agent']){
    const w=launching((w,RUN,LAUNCH,nth)=>nth===1?ended('blocked','machine_offline'):reporting(w,RUN,LAUNCH))
    w.d.set('gate.check',(view,call)=>{
      const plain=testGate({d:w.d,operations:w.operations})
      if(call.entry!=='continue' || call.point!=='admit') return plain(view,call)
      const stored=view.operation(call.operation)
      const mine=contract.fromConnection(contract.requesterOf({requester:stored.requester,workspace:stored.workspace},stored.admission))
      const place={type:'limit.reserved',actor:contract.actorKey(stored.requester),reservation:'resv_again',parent:null,
        ...contract.asks.dispatch,runs:mine?0:1}
      return {...plain(view,call),entries:[place],needs:mine?'press':'none',raise:mine?{class:'start',reason:null,
        target:stored.target,card:{title:'Again'},digest:'sha256:again',pinned:[],decline:null,prompt:null,
        expires:w.clock.now()+limits.cardMs,control:'press',private:false,answerers:'owner',candidates:[]}:null}
    })
    let first=await w.start(as,'tasks.run',task)
    if(as==='agent') first=await approve(w,first)
    await idle()
    const input={operation:first.ids.operation}
    assert.equal(contract.resultOf(w.view,input.operation).state,'blocked',as)
    assert.deepEqual(w.view.running(null),[],as)
    const again=await w.engine.continue({channel:channels.app,requester:app,input})
    if(as==='agent'){
      assert.equal(again.state,'waiting')
      assert.equal(again.waiting.for,'start')
      assert.equal(w.launches.length,1)
      await w.press(again.waiting.handoff,'approve')
    }
    await idle()
    assert.equal(w.launches.length,2,as)
    assert.notEqual(w.launches[0].operation,w.launches[1].operation)
    assert.equal(w.view.run(first.ids.run).state,'reported',as)
    assert.deepEqual(w.view.running(null),[],as)
  }
})

test('a restart ends a step whose launch was settled, and leaves unknown what nothing proves',async()=>{
  for(const proven of [true,false]){
    const w=launching(async(w,RUN,LAUNCH)=>{
      if(proven) await report(w,RUN,LAUNCH)
      return new Promise(()=>{})
    })
    const started=await w.start('app','tasks.run',task,{wait:0})
    await idle()
    const next=w.restart()
    const calls=recovery(next)
    await next.engine.recover()
    await idle()
    assert.equal(next.view.run(started.ids.run).state,proven?'reported':'unknown')
    assert.equal(calls.length,proven?0:1,'what the journal proves is not asked about')
    assert.equal(w.launches.length,1,'never launched again')
    assert.deepEqual(next.view.running(null),[])
  }
})

// recovery, reconcile, launches and what was used

// A world over the real reconcile and control parts. The far end is what the test sets on the link and the models.
function proving(){
  const d=doubles({lib})
  return world({d,parts:{reconcile:createReconcile(d.ports),control:createControl({handoffs:d.parts.handoffs,limits})}})
}
const restarted=async w=>{
  const next=w.restart()
  await next.engine.recover()
  await idle()
  return next
}
// What the machine answers to a lookup. Every message is kept.
function machineSays(w,found,value=null){
  const sent=[]
  w.d.set('link.send',async(to,message)=>{
    sent.push(message.op)
    return message.op==='lookup'?{ok:true,found,value}:{ok:true}
  })
  return sent
}
const usage={input:1,cached:0,output:2,source:'provider'}
const kept=(outcome,text='All counted.')=>({outcome,text,files:[],usage:null})
const hanging=()=>new Promise(()=>{})
async function launched(drive=hanging,as='app'){
  const w=proving()
  const launches=[]
  w.d.set('machine.dispatch',async(RUN,LAUNCH)=>{ launches.push(LAUNCH); return drive(w,RUN,LAUNCH) })
  const started=await w.start(as,'tasks.run',task,{wait:0})
  if(as==='agent') await approve(w,started)
  await idle()
  return Object.assign(w,{launches,started,run:()=>w.view.run(started.ids.run)})
}
// A provider's prompt, raised as the machine driver raises it: the card and its step to waiting.
async function prompt(w,RUN,LAUNCH){
  const {operation}=w.view.run(RUN.id)
  let id=null
  await RUN.record(view=>{
    const made=w.d.parts.handoffs.raise(view,{run:RUN.id,step:LAUNCH.step,operation,class:'provider-prompt',reason:null,
      target:LAUNCH.target,card:{title:'A prompt'},digest:'sha256:prompt',pinned:[],decline:null,prompt:'prompt-1',
      expires:w.clock.now()+limits.cardMs,control:'press',private:false,answerers:'owner',candidates:[]})
    id=made.handoff
    return {entries:[...made.entries,{type:'state',of:LAUNCH.step,from:'running',to:'waiting',reason:null}],changes:made.changes}
  })
  return id
}
const noUsage={input:0,cacheRead:0,cacheWrite:0,output:0,reasoning:0,source:'provider'}
const settledRows=(w,run)=>w.journal.after(run,0).filter(e=>e.type==='limit.settled')
const activityRows=(w,run,kind)=>w.journal.after(run,0).filter(e=>e.type==='activity' && e.kind===kind).map(e=>e.row)

test('a kept report or a receipt that says failed or reported ends the step as that',async()=>{
  for(const outcome of ['failed','reported']){
    const w=await launched()
    const next=w.restart()
    machineSays(next,'report',kept(outcome))
    await next.engine.recover()
    await idle()
    assert.equal(next.view.run(w.started.ids.run).state,outcome)
    assert.equal(contract.resultOf(next.view,w.started.ids.operation).state,outcome)
  }
  const w=world()
  w.d.set('link.send',async(to,message)=>{
    const command=message.body
    return {ok:true,receipt:{v:1,id:command.receiptId,operation:command.operation,action:command.action,version:command.version,
      target:command.target,digest:command.digest,run:command.run,step:command.step,epoch:1,executor:{kind:'machine',machine},
      attempt:1,outcome:'failed',proof:'accepted_by_os',revision:null,evidence:null,approver:null,requester:command.requester,at:1}}
  })
  assert.equal((await w.start('app','devices.run.lock',{machine})).state,'failed')
})

test('recover closes an open prompt before its step ends, and one fault does not stop the rest',async()=>{
  for(const found of ['nothing','report']){
    const w=await launched(async(w,RUN,LAUNCH)=>{ await prompt(w,RUN,LAUNCH); return hanging() })
    const next=w.restart()
    machineSays(next,found,found==='report'?kept('reported'):null)
    await next.engine.recover()
    await idle()
    assert.equal(next.view.run(w.started.ids.run).state,found==='report'?'reported':'unknown')
    assert.deepEqual(open(next),[])
  }
  const w=await launched()
  const second=await w.start('app','tasks.run',{...task,goal:'Count them again.'},{wait:0})
  await idle()
  const next=w.restart()
  let asked=0
  next.d.set('link.send',async(to,message)=>{
    if(message.op==='lookup' && ++asked===1) throw new Error('a fault of the link')
    return {ok:true,found:'report',value:kept('reported')}
  })
  await assert.rejects(next.engine.recover(),/a fault of the link/)
  await idle()
  const states=[w.started,second].map(r=>next.view.run(r.ids.run).state).sort()
  assert.deepEqual(states,['reported','running'])
})

test('a restart leaves a turn that waits on a card to its press',async()=>{
  const w=proving()
  w.d.set('turns.run',async RUN=>{
    await RUN.step({action:'notes.rename',input:change,callId:'use-1',place:0})
    return hanging()
  })
  const started=await ask(w,'agent')
  await approve(w,started)
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'waiting')
  const next=await restarted(w)
  assert.equal(next.view.run(started.ids.run).state,'waiting')
  assert.equal(open(next).length,1)
})

test('a restart after a draft was staged in a turn whose call is lost recovers both',async()=>{
  const w=proving()
  w.d.set('turns.run',async RUN=>{ await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0}); return hanging() })
  const append=w.store.append
  let dead=false
  w.store.append=async batch=>{
    dead||=JSON.stringify(batch).includes('effect.settled')
    if(dead) throw new Error('stopped')
    return append(batch)
  }
  const started=await ask(w,'app',{wait:0,review:true})
  await idle()
  w.store.append=append
  const next=await restarted(w)
  assert.equal(next.view.run(started.ids.run).state,'waiting')
  assert.equal(open(next).length,1,'the draft keeps its card')
})

test('a restart after the press of a Save in a turn ends the turn',async()=>{
  const w=proving()
  w.d.set('turns.run',async(RUN,spec)=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    return {...ended('waiting'),entries:[{type:'call.settled',run:RUN.id,call:spec.call,outcome:'answered',kept:false,
      usage:noUsage,reply:null,partial:false}]}
  })
  const started=await ask(w,'app',{wait:0,review:true})
  await idle()
  const append=w.store.append
  let dead=false
  w.store.append=async batch=>{
    dead||=JSON.stringify(batch).includes('effect.settled') && JSON.stringify(batch).includes('notes.save')
    if(dead) throw new Error('stopped')
    return append(batch)
  }
  w.press(open(w)[0].id,'save').catch(()=>{})
  await idle()
  w.store.append=append
  const next=await restarted(w)
  assert.equal(next.view.run(started.ids.run).state,'done')
  assert.deepEqual(next.view.running(null),[])
})

test('a restart during a tool step of a turn leaves no step and no run at running',async()=>{
  for(const at of ['effect.intended','effect.settled','step.opened']){
    const w=proving()
    w.d.set('turns.run',async RUN=>{ await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0}); return hanging() })
    const append=w.store.append
    let dead=false
    w.store.append=async batch=>{
      const text=JSON.stringify(batch)
      // The append that holds it is lost, or for the opening of the tool's step is the last that is stored.
      if(at!=='step.opened') dead||=text.includes(at)
      if(dead) throw new Error('stopped')
      const stored=await append(batch)
      if(at==='step.opened') dead||=text.includes('notes.draft.change') && text.includes(at)
      return stored
    }
    const started=await ask(w,'app',{wait:0})
    await idle()
    w.store.append=append
    const next=await restarted(w)
    // Where recover() finds what the step did, the turn is left to one continue (Contract O, 6, a reconcile and a turn).
    const found=next.view.steps(started.ids.run)[1].state==='done'
    assert.equal(next.view.run(started.ids.run).state,found?'blocked':'unknown',at)
    assert.equal(found,at==='effect.settled',at)
    assert.deepEqual(next.view.steps(started.ids.run).filter(s=>s.state==='running'),[],at)
  }
})

test('after a restart a workflow goes on once its open step was ended or followed',async()=>{
  for(const followed of [false,true]){
    const w=flowing(followed?hanging:async(w,RUN,LAUNCH)=>{ await report(w,RUN,LAUNCH); return hanging() },proving())
    const started=await w.run({wait:0})
    await idle()
    const next=flowing(reporting,w.restart())
    if(followed){
      machineSays(next,'running')
      next.d.set('machine.follow',(RUN)=>reporting(next,RUN,w.launches[0]))
    }
    await next.engine.recover()
    await idle()
    assert.equal(next.launches.length,1,'the second step is launched')
    assert.equal(next.view.run(started.ids.run).state,'reported',String(followed))
    assert.deepEqual(next.view.running(null),[])
  }
})

test('the owner\'s reconcile leaves a run with a live driver alone',async()=>{
  const turn=proving()
  turn.d.set('turns.run',hanging)
  const asked=await ask(turn,'app',{wait:0})
  await idle()
  const answer=await turn.engine.reconcile({channel:channels.app,requester:app,input:{operation:asked.ids.operation}})
  assert.equal(answer.state,'running')
  assert.equal(turn.view.run(asked.ids.run).state,'running')
  assert.deepEqual(settledRows(turn,asked.ids.run),[],'what it holds is kept')

  const w=await launched()
  machineSays(w,'running')
  await w.engine.reconcile({channel:channels.app,requester:app,input:{operation:w.started.ids.operation}})
  await idle()
  assert.equal(w.d.calls('machine.follow').length,0,'no second driver')
})

test('two reconciles of a followed launch start one follower',async()=>{
  const w=await launched()
  const next=w.restart()
  machineSays(next,'running')
  next.d.set('machine.follow',hanging)
  const input={operation:w.started.ids.operation}
  for(let n=0;n<2;n++){
    await next.engine.reconcile({channel:channels.app,requester:app,input})
    await idle()
  }
  assert.equal(next.d.calls('machine.follow').length,1)
})

test('a reconcile that was overtaken writes nothing and does not throw',async()=>{
  const w=world({parts:{}})
  w.d.set('link.send',hanging)
  const started=await w.start('app','devices.run.lock',{machine},{wait:0})
  await idle()
  const next=w.restart()
  const reconcile=createReconcile(next.d.ports)
  Object.assign(next.parts.reconcile,{gather:reconcile.gather,settle:reconcile.settle})
  let asked=0
  next.d.set('link.send',async(to,message)=>{
    if(message.op!=='lookup') return {ok:true}
    if(++asked>1) return {ok:true,found:'nothing'}
    const intent=next.view.intents(started.ids.operation)[0].body
    return {ok:true,found:'receipt',value:{v:1,id:intent.receiptId,operation:started.ids.operation,action:'devices.run.lock',
      version:1,target:intent.target,digest:intent.digest,run:started.ids.run,step:0,epoch:1,executor:intent.executor,
      attempt:1,outcome:'done',proof:'accepted_by_os',revision:null,evidence:null,approver:null,
      requester:next.view.operation(started.ids.operation).requester,at:1}}
  })
  const input={operation:started.ids.operation}
  const send=()=>next.engine.reconcile({channel:channels.app,requester:app,input})
  await Promise.all([send(),send()])
  assert.equal(next.view.run(started.ids.run).state,'done')
})

test('a restart blocks a launch whose prompt was declined or expired, whatever its receipt says',async()=>{
  for(const how of ['declined','expired']){
    let go=null
    const w=await launched(async(w,RUN,LAUNCH)=>{
      const handoff=await prompt(w,RUN,LAUNCH)
      if(how==='declined') await new Promise(done=>go=done)
      else await RUN.record(()=>({entries:[{type:'handoff.closed',handoff,how:'expired'},
        {type:'state',of:LAUNCH.step,from:'waiting',to:'running',reason:null}]}))
      const text=RUN.text('Stopped.',RUN.requester.author)
      await RUN.record(()=>({entries:[{...settled(w,LAUNCH,'stopped',text.id)}],changes:[text.change]}),{claim:true})
      return hanging()
    })
    if(how==='declined'){
      // The press waits for the run, which the crash ends.
      w.press(open(w)[0].id,'decline').catch(()=>{})
      await idle()
      go()
      await idle()
    }
    const next=await restarted(w)
    assert.equal(next.view.run(w.started.ids.run).state,'blocked',how)
    assert.equal(next.view.run(w.started.ids.run).reason,how)
  }
})

test('the report that a reconcile finds is acknowledged',async()=>{
  const w=await launched()
  const next=w.restart()
  const sent=machineSays(next,'report',kept('reported'))
  await next.engine.recover()
  await idle()
  assert.deepEqual(sent,['lookup','acknowledge'])
})

test('after a press the launch is held to the route that the card showed',async()=>{
  const w=world()
  const plain=testGate({d:w.d,operations:w.operations})
  w.d.set('gate.check',(view,call)=>{
    const made=plain(view,call)
    return made.raise?{...made,raise:{...made.raise,pinned:[{kind:'route',id:'route-synthetic',revision:'r1',sha:'sha256:r1'}]}}:made
  })
  const prepare=doubles({lib}).parts.machine.prepare
  let choice=null
  w.d.set('machine.prepare',(view,request)=>{ choice=request.choice; return prepare(view,request) })
  await approve(w,await w.start('agent','tasks.run',task))
  await idle()
  assert.deepEqual(choice,{route:'route-synthetic',revision:'r1',effort:null,mode:null})
})

test('a reconcile of a turn settles again only what was settled at its bound',async()=>{
  const w=proving()
  w.d.set('turns.run',async RUN=>{
    await RUN.step({action:'web.read',input:{address:'https://docs.example.test/a'},callId:'use-1',place:0})
    return hanging()
  })
  const started=await ask(w,'app',{wait:0})
  await idle()
  const next=await restarted(w)
  next.d.set('models.kept',()=>({text:'A kept reply.',use:[]}))
  await next.engine.reconcile({channel:channels.app,requester:app,input:{operation:started.ids.operation}})
  await idle()
  const fetched=settledRows(next,started.ids.run).filter(e=>e.used?.fetches===1)
  assert.equal(fetched.length,1)
  const again=settledRows(next,started.ids.run).filter(e=>e.reservation===fetched[0].reservation)
  assert.equal(again.length,1,'the page keeps its figure')
})

test('a reservation that holds only a place is settled with 0 for an unknown run',async()=>{
  const w=await launched(async()=>ended('unknown'),'agent')
  const log=w.journal.after(w.started.ids.run,0)
  const place=log.find(e=>e.type==='limit.reserved' && e.runs===1)
  const row=settledRows(w,w.started.ids.run).find(e=>e.reservation===place.reservation)
  assert.equal(row.bound,false)
  assert.equal(row.used.dispatches,0)
})

test('what was used is written: the bytes of a report, a cancelled call at its bound, a row for the launch',async()=>{
  const w=await launched(async(w,RUN,LAUNCH)=>{
    const text=RUN.text('x'.repeat(500),RUN.requester.author)
    await RUN.record(()=>({entries:[{...settled(w,LAUNCH,'reported',text.id),report:text.id,
      usage:{input:1,cacheRead:0,cacheWrite:0,output:2,reasoning:0,source:'provider'}}],changes:[text.change]}),{claim:true})
    return ended('reported')
  })
  assert.equal(settledRows(w,w.started.ids.run)[0].used.outputBytes,500)
  const rows=activityRows(w,w.started.ids.run,'usage')
  assert.deepEqual(rows.map(row=>[row.kind,row.call,row.output]),[['provider',w.launches[0].operation,2]])

  const cut=world()
  cut.d.set('turns.run',async(RUN,spec)=>({...ended('stopped'),entries:[{type:'call.settled',run:RUN.id,call:spec.call,
    outcome:'cancelled',kept:false,usage:noUsage,reply:null,partial:true}]}))
  const result=await ask(cut)
  await idle()
  assert.equal(settledRows(cut,result.ids.run)[0].used,null)
})

test('a turn\'s read stands in the activity under its own action and target',async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.read',input:{note:noteId},callId:'use-1',place:0})
    return answered()
  })
  const result=await ask(w)
  await idle()
  assert.deepEqual(activityRows(w,result.ids.run,'read').map(row=>[row.action,row.target]),[['notes.read',noteId]])
})

test('a launch that has reported is not launched again by a continue',async()=>{
  for(const outcome of ['reported','failed']){
    const w=await launched(async(w,RUN,LAUNCH)=>{
      const text=RUN.text('All counted.',RUN.requester.author)
      await RUN.record(()=>({entries:[settled(w,LAUNCH,outcome,text.id)],changes:[text.change]}),{claim:true})
      return ended('unavailable','coordinator_offline')
    })
    const sent=machineSays(w,'none')
    await w.engine.continue({channel:channels.app,requester:app,input:{operation:w.started.ids.operation}})
    await idle()
    assert.equal(w.launches.length,1,outcome)
    assert.equal(w.run().state,outcome)
    assert.deepEqual(sent,['acknowledge'])
    assert.deepEqual(w.view.running(null),[])
  }
})

test('the figures of a second attempt count that attempt\'s launch alone',async()=>{
  let n=0
  const w=await launched(async()=>++n===1?ended('blocked','machine_offline'):ended('reported'))
  const plain=testGate({d:w.d,operations:w.operations})
  w.d.set('gate.check',(view,call)=>{
    if(call.entry!=='continue' || call.point!=='admit') return plain(view,call)
    const stored=view.operation(call.operation)
    return {...plain(view,call),entries:[{type:'limit.reserved',actor:contract.actorKey(stored.requester),reservation:'resv_again',
      parent:null,...contract.asks.dispatch,runs:1}]}
  })
  await w.engine.continue({channel:channels.app,requester:app,input:{operation:w.started.ids.operation}})
  await idle()
  assert.equal(settledRows(w,w.started.ids.run).find(e=>e.reservation==='resv_again').used.dispatches,1)
})

// A schedule of the owner, as the door of the scheduler makes it.
const scheduled=contract.requester({kind:'schedule',id:'schedule_1',account:{id:account,standing:'owner'},constellation,
  workspace,machine,grant:'none',origin:'none',author:app.author})

// The engine over the real gate, handoffs and cards: what a card pinned is judged by them.
function guarded(){
  const d=doubles({lib})
  // A request in words may name its chat and what it refers to, as the real row lets it.
  const reference={type:'object',properties:{kind:text,id:text},required:['kind','id'],additionalProperties:false}
  const rows=registry.createRegistry([...testRows.map(r=>r.id!=='luma.ask'?r
    :{...r,input:{...r.input,properties:{...r.input.properties,chat:text,
      references:{type:'array',maxItems:4,items:reference}}}}),
    ...['luma.steer','luma.pause','luma.continue'].map(id=>registry.toolRows.find(row=>row.id===id))])
  const operations=createOperations({clock:d.ports.clock,secret:d.ports.secret,limits})
  const handoffs=createHandoffs({clock:d.ports.clock,access:d.parts.access,presence:d.ports.presence,newId:d.ports.newId})
  const cards=createCards({registry:rows,limits})
  const gate=createGate({...d.parts,registry:rows,machineId:machine,operations,cards,catalogue:d.ports.catalogue,
    products:d.ports.products,authority:d.ports.authority,clock:d.ports.clock})
  const w=world({d,parts:{gate,handoffs,cards,registry:rows}})
  d.set('access.rights',()=>({scopes:new Set(contract.scopes),actions:new Set(rows.actions.map(a=>a.id)),targets:new Map(),
    providers:'all',universes:'all',automations:'all',revision:book.revision}))
  d.set('access.settings',()=>({connections:true,hosted:true}))
  d.set('access.stamp',(view,channel)=>({ok:true,requester:channel.via==='local'?agent:channel.via==='schedule'?scheduled:app}))
  d.set('isolation.mayRead',true)
  const far=(via,extra={})=>({via,account:{id:account,standing:'owner'},constellation,workspace,machine,
    deviceClass:via==='local'?'hub':'desktop',shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,
    proof:null,...extra})
  const by={app:[app,far('app',{proof:'os-prompt'})],agent:[agent,far('local')]}
  return Object.assign(w,{
    enter:(as,entry,input)=>w.engine[entry]({channel:by[as][1],requester:by[as][0],input}),
    ask:(as,action,input)=>w.engine.start({channel:by[as][1],requester:by[as][0],input:{action,input,key:w.key(),wait:0}}),
    decide:(handoff)=>w.engine.answer({channel:by.app[1],requester:app,input:{handoff:handoff.id,digest:handoff.digest,
      decision:'approve',choice:null,text:null,shown:[]}})
  })
}

// No part of step 2 writes a row of a chat: the test does, and lets the stand-in of products know it.
async function addRow(w,chat){
  const {author,account:holder,workspace:held}=app
  const plain=doubles({lib}).ports.products.item
  w.d.set('products.item',(view,ref)=>ref.kind==='chat'?view.row('chats',ref.id):plain(view,ref))
  await w.journal.transact(()=>({entries:[],changes:[{table:'chats',id:chat,value:{kind:'chat',id:chat,revision:1,
    title:'Chat',account:holder.id,workspace:held,author,draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',
    ownerOfChat:'none',universe:'none',status:'known',operation:null,digest:null,body:{rows:[{author,text:'more',at:1}]}}}],
    value:null}))
}

test('a scheduled occurrence sent twice, and again after a restart, gives one launch',async()=>{
  const w=guarded()
  const launches=[]
  const drive=async(RUN,LAUNCH)=>{ launches.push(LAUNCH); return reporting(w,RUN,LAUNCH) }
  w.d.set('machine.dispatch',drive)
  const channel={via:'schedule',account:{id:account,standing:'owner'},constellation,workspace,machine,deviceClass:'hub',
    shares:0,label:null,handle:'schedule_1',capability:null,peer:null,insideRun:false,proof:null}
  const occurrence='occurrence-000000000000000001'
  const start=engine=>engine.start({channel,requester:scheduled,
    input:{action:'tasks.run',input:task,key:occurrence,wait:0}})
  const [first,second]=await Promise.all([start(w.engine),start(w.engine)])
  await idle()
  assert.equal(second.ids.operation,first.ids.operation)
  assert.equal(launches.length,1)
  const next=w.restart()
  await next.engine.recover()
  const again=await start(next.engine)
  await idle()
  assert.equal(again.ids.operation,first.ids.operation)
  assert.equal(again.state,'reported')
  assert.ok(again.repeated)
  assert.equal(launches.length,1)
  assert.equal(types(next,first.ids.run).filter(type=>type==='launch.intended').length,1)
})

test('an approval whose context moved is worth nothing: the card is replaced and nothing runs',async()=>{
  const moved={
    // The chat is the connection's own: it takes it from its first answer and asks in it again.
    'a new row in the chat':{action:'luma.ask',input:async w=>{
      const first=await w.ask('agent','luma.ask',{text:'Please start a chat.'})
      await idle()
      await w.decide(open(w)[0])
      await idle()
      return {text:'Please add a line.',chat:w.view.run(first.ids.run).chat}
    },move:(w,{chat})=>addRow(w,chat)},
    'a changed pinned note':{action:'luma.ask',input:{text:'Please read it.',references:[{kind:'note',id:noteId}]},
      move:w=>w.ask('app','notes.rename',{note:noteId,content:'The owner wrote this meanwhile.'})},
    'a changed route':{action:'luma.ask',input:{text:'Please add a line.'},move:w=>{
      const [route]=w.d.ports.catalogue.routes(null)
      w.d.set('catalogue.routes',()=>[{...route,revision:'r2'}])
    }}
  }
  for(const [what,{action,input,move}] of Object.entries(moved)){
    const w=guarded()
    const asked=typeof input==='function'?await input(w):input
    const started=await w.ask('agent',action,asked)
    await idle()
    const [card]=open(w)
    await move(w,asked)
    await idle()
    const ran=()=>[w.d.calls('turns.run').length,w.view.receipts(started.ids.run).length]
    const before=ran()
    const refused=await w.decide(card)
    await idle()
    assert.equal(refused.problem,'card_changed',what)
    assert.equal(w.view.handoff(card.id).state,'replaced',what)
    assert.equal(w.view.answered(started.ids.operation,['start','approval']),null,what)
    assert.deepEqual(ran(),before,what)
    const next=open(w)
    assert.equal(next.length,1,what)
    assert.notEqual(next[0].digest,card.digest,what)
    await w.decide(next[0])
    await idle()
    assert.equal(w.view.run(started.ids.run).state,'done',what)
  }
})

test('an unknown run holds no place',async()=>{
  const w=launching(async()=>ended('unknown'))
  const result=await w.start('agent','tasks.run',task)
  await approve(w,result)
  await idle()
  const run=w.view.run(result.ids.run)
  assert.equal(run.state,'unknown')
  assert.deepEqual(w.view.running(null),[])
})

test('a command on another machine is settled from its receipt',async()=>{
  const w=world()
  let sent=null
  w.d.set('link.send',async(to,message)=>{
    sent=message
    const command=message.body
    return {ok:true,receipt:{v:1,id:command.receiptId,operation:command.operation,action:command.action,version:command.version,
      target:command.target,digest:command.digest,run:command.run,step:command.step,epoch:1,executor:{kind:'machine',machine},
      attempt:1,outcome:'done',proof:'accepted_by_os',revision:null,evidence:null,approver:null,requester:command.requester,at:1}}
  })
  const result=await w.start('app','devices.run.lock',{machine})
  assert.equal(sent.op,'do')
  assert.equal(result.state,'done')
  assert.equal(result.proof,'accepted_by_os')
})

// ------------------------------------------------------------------ pages and workflows
test('a page is read once after its press and shown again to a repeat',async()=>{
  const w=world()
  const input={action:'web.read',input:{address:'https://docs.example.test/a'},key:w.key()}
  const send=()=>w.engine.start({channel:channels.agent,requester:agent,input})
  const waiting=await send()
  assert.equal(waiting.state,'waiting')
  assert.equal(w.d.calls('web.fetch').length,0)
  const done=await approve(w,waiting)
  await idle()
  const shown=await send()
  assert.ok(shown.repeated)
  assert.equal(shown.state,'done')
  assert.equal(shown.data[0].kind,'page')
  assert.equal(w.d.calls('web.fetch').length,1)
  assert.equal(done.ids.operation,shown.ids.operation)
  assert.deepEqual(w.view.running(null),[])
  const [row]=w.journal.after(shown.ids.run,0).filter(e=>e.type==='activity')
  assert.deepEqual(Object.keys(row.row.address).sort(),['digest','domain','length'])
  assert.equal(row.row.address.domain,'example.test')
})

test("a person's step of a workflow waits for an answer and passes no gate as an action",async()=>{
  const w=world()
  const automation='66666666-6666-4666-8666-666666666666'
  w.d.set('products.item',(view,{kind})=>kind==='automation'?{kind,id:automation,revision:1,body:{id:automation,revision:1}}:null)
  w.d.set('scheduler.compile',()=>({steps:[{index:0,action:'person.step'}],digest:'sha256:flow',revision:1}))
  w.d.set('scheduler.next',(view,id)=>view.steps(id).some(s=>s.state==='done')?{end:{state:'done',code:null}}
    :view.steps(id).length?{wait:'x'}:{do:{index:0,action:'person.step',input:{title:'Look',text:'Is it there?'}}})
  const waiting=await w.start('app','automations.run',{automation})
  await idle()
  const shown=shownBy(w,waiting)
  assert.equal(shown.state,'waiting')
  assert.equal(shown.waiting.for,'question')
  const opened=w.journal.after(waiting.ids.run,0).find(e=>e.type==='step.opened')
  assert.equal(opened.title,contract.personTitle,"never the workflow's words")
  const actions=w.d.calls('gate.check').map(call=>call[1].action)
  assert.ok(!actions.includes('person.step'))
  await w.press(shown.waiting.handoff,'answer','app',{text:'It is.'})
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'done')
  assert.deepEqual(w.view.running(null),[])
})

test("a tool's input that does not fit is refused before the entry acts",async()=>{
  const w=world()
  const waiting=await w.start('agent','notes.rename',change)
  const result=await w.engine.stop({channel:channels.agent,requester:agent,input:{operation:waiting.ids.operation,given:{operation:7}}})
  assert.equal(result.problem,'invalid_input')
  assert.equal(result.data[0].value,'operation')
  assert.equal(w.view.run(waiting.ids.run).state,'waiting')
})

test('a steer is kept as guidance for the next call',async()=>{
  const w=asking(()=>new Promise(()=>{}))
  const started=await ask(w,'app',{wait:0})
  await w.engine.steer({channel:channels.app,requester:app,input:{operation:started.ids.operation,text:'Be brief.',key:w.key()}})
  assert.equal(w.view.run(started.ids.run).steers.length,1)
})

test('a withdraw or a stop of an owner run whose Save was refused closes its card and its draft',async()=>{
  for(const entry of ['withdraw','stop']){
    const w=world({refuseAt:(call,view)=>call.point==='effect' && view.operation(call.operation)?.action==='notes.save'?'scope_needed':null})
    const first=await w.start('app','notes.draft.change',change,{review:true})
    await w.press(first.waiting.handoff,'save')
    await idle()
    assert.equal(w.view.run(first.ids.run).state,'blocked',entry)
    assert.equal(open(w).length,1,entry)
    await w.engine[entry]({channel:channels.app,requester:app,input:{operation:first.ids.operation}})
    await idle()
    assert.equal(w.view.run(first.ids.run).state,'stopped',entry)
    assert.deepEqual(open(w),[],entry)
    const log=types(w,first.ids.run)
    assert.ok(log.includes('draft.closed'),entry)
    assert.ok(!log.includes('declined'),entry)
  }
})

test('a workflow that waits for no card asks its scheduler again at the next entry of the run',async()=>{
  const w=world()
  const automation='66666666-6666-4666-8666-666666666666'
  let asked=0
  w.d.set('products.item',(view,{kind})=>kind==='automation'?{kind,id:automation,revision:1,body:{}}:null)
  w.d.set('scheduler.compile',()=>({steps:[{index:0,action:'person.step'}],digest:'sha256:flow',revision:1}))
  w.d.set('scheduler.next',()=>++asked===1?{wait:null}:{end:{state:'done',code:null}})
  const started=await w.start('app','automations.run',{automation},{wait:0})
  await idle()
  assert.equal(asked,1)
  await w.engine.steer({channel:channels.app,requester:app,input:{operation:started.ids.operation,text:'Go on.',key:w.key()}})
  await idle()
  assert.equal(asked,2)
  assert.equal(w.view.run(started.ids.run).state,'done')
})

test('a connection that is paused ends the signal of its turn, and the run takes the state of the cause',async()=>{
  let hold=false, aborted=false
  const paused={v:1,id:'conn-1',account,confirmedBy:account,constellation,door:'local',device:'none',label:'synthetic',
    reportedName:'synthetic',scopes:[],registryRevision:book.revision,grantRevision:1,limits:{},switches:{version:1,
      reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',own_note_save:'press',web_address:'press'},
    approved:{by:account,at:1,surface:'app'},lastUse:1,base:'active',holds:[{kind:'pause',by:'owner',at:1}]}
  const w=asking(async RUN=>{
    await new Promise(done=>RUN.signal.addEventListener('abort',done,{once:true}))
    aborted=true
    return ended('stopped')
  },{extra:()=>hold?[{type:'connection',record:paused}]:[]})
  const started=await ask(w,'agent')
  // The press answers only when the run is final or its wait has passed.
  const pressed=w.press(started.waiting.handoff,'approve')
  await idle()
  hold=true
  w.d.set('access.stateOf',()=>({state:'paused',code:'paused'}))
  await w.start('app','notes.rename',{...change,content:'Another.'})
  await idle()
  assert.equal(aborted,true)
  await pressed
  const run=w.view.run(started.ids.run)
  assert.equal(run.state,'blocked')
  assert.equal(run.reason,'paused')
})

test('a closed engine ends every signal and writes nothing more, with claim or without',async()=>{
  let run=null, refused=null
  const w=asking(async RUN=>{
    run=RUN
    await new Promise(done=>RUN.signal.addEventListener('abort',done,{once:true}))
    refused=await RUN.record(()=>({entries:[]}),{claim:true}).catch(error=>error)
    return ended('stopped')
  })
  const started=await ask(w,'app',{wait:0})
  await idle()
  const before=w.store.counts().appends
  w.engine.close()
  await idle()
  assert.equal(run.signal.aborted,true)
  assert.equal(refused.state,'unavailable')
  assert.equal(refused.code,'coordinator_offline')
  assert.equal(w.store.counts().appends,before)
  assert.equal(w.view.run(started.ids.run).state,'running')
})

test('the engine takes no place among the held reads',async()=>{
  const w=asking(()=>new Promise(()=>{}))
  const input={action:'luma.ask',input:{text:'Please add a line.'},key:w.key()}
  const send=()=>w.engine.start({channel:channels.agent,requester:agent,input})
  const waiting=await send()
  w.press(waiting.waiting.handoff,'approve').catch(()=>{})
  await idle()
  const again=w.engine.start({channel:channels.agent,requester:agent,input:{...input,wait:0}})
  assert.equal((await again).state,'running')
  send().catch(()=>{})
  await idle()
  assert.equal(w.d.calls('limits.hold').length,0,'the connector takes the place')
})

test('a pause of a run with no step open blocks the run alone, and continue goes on',async()=>{
  const w=world()
  const automation='66666666-6666-4666-8666-666666666666'
  let asked=0
  w.d.set('products.item',(view,{kind})=>kind==='automation'?{kind,id:automation,revision:1,body:{}}:null)
  w.d.set('scheduler.compile',()=>({steps:[{index:0,action:'person.step'}],digest:'sha256:flow',revision:1}))
  w.d.set('scheduler.next',()=>++asked===1?{wait:null}:{end:{state:'done',code:null}})
  const started=await w.start('app','automations.run',{automation},{wait:0})
  await idle()
  const input={operation:started.ids.operation}
  await w.engine.pause({channel:channels.app,requester:app,input})
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'blocked')
  assert.equal(asked,1)
  await w.engine.continue({channel:channels.app,requester:app,input})
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'done')
})

// A workflow of two machine steps: the scheduler of the test offers the next one only after done or reported.
function flowing(dispatch,w=world()){
  const automation='66666666-6666-4666-8666-666666666666'
  w.d.set('products.item',(view,{kind})=>kind==='automation'?{kind,id:automation,revision:1,body:{}}:null)
  w.d.set('scheduler.compile',()=>({steps:[{index:0,action:'tasks.run'},{index:1,action:'tasks.run'}],digest:'sha256:flow',revision:1}))
  w.d.set('scheduler.next',(view,id)=>{
    const steps=view.steps(id)
    const ended=steps.find(s=>['blocked','unavailable','failed','stopped','unknown','denied'].includes(s.state))
    if(ended) return {end:{state:ended.state,code:ended.reason}}
    if(steps.some(s=>!['done','reported'].includes(s.state))) return {wait:null}
    return steps.length<2?{do:{index:steps.length,action:'tasks.run',input:task}}:{end:{state:'reported',code:null}}
  })
  const launches=[]
  w.d.set('machine.dispatch',async(RUN,LAUNCH)=>{ launches.push(LAUNCH); return dispatch(w,RUN,LAUNCH,launches.length) })
  return Object.assign(w,{launches,run:(extra)=>w.start('app','automations.run',{automation},extra)})
}

test('a step that a pause held is carried on by the engine after continue, and the workflow goes on',async()=>{
  const w=flowing(reporting)
  let pausing=true, runId=null
  // The stand-in's own prepare: a fresh set of doubles has no reply set.
  const prepare=doubles({lib}).parts.machine.prepare
  w.d.set('machine.prepare',(view,request)=>{
    runId=request.run
    return pausing?{ok:false,code:'stale_revision'}:prepare(view,request)
  })
  w.d.set('catalogue.refresh',async()=>{
    pausing=false
    const {operation}=w.view.run(runId)
    await w.engine.pause({channel:channels.app,requester:app,input:{operation}})
  })
  const started=await w.run({wait:0})
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'blocked')
  assert.equal(w.launches.length,0)
  await w.engine.continue({channel:channels.app,requester:app,input:{operation:started.ids.operation}})
  await idle()
  assert.equal(w.launches.length,2)
  assert.equal(w.view.run(started.ids.run).state,'reported')
})

// turns, workflows, pause and continue
const control={channel:channels.app,requester:app}
const onRun=(result)=>({...control,input:{operation:result.ids.operation}})
const gate_=()=>{ let release; const wait=new Promise(done=>{ release=done }); return {wait,release} }
const stepOf=(w,result,action)=>w.view.steps(result.ids.run).find(s=>s.action===action)

test('a pause that stands at the press of a request in words calls no model',async()=>{
  const w=asking(async()=>answered())
  const waiting=await ask(w,'agent')
  await w.engine.pause(onRun(waiting))
  await approve(w,waiting)
  await idle()
  const run=w.view.run(waiting.ids.run)
  assert.equal(run.state,'blocked')
  assert.equal(run.reason,null)
  assert.equal(w.d.calls('turns.run').length,0)
})

test('a stop or a pause that was stored before a crash calls no model at the next start',async()=>{
  for(const [entry,state] of [['stop','stopped'],['pause','blocked']]){
    const w=asking(()=>new Promise(()=>{}))
    const started=await ask(w,'app',{wait:0})
    await idle()
    await w.engine[entry](onRun(started))
    const next=w.restart()
    next.d.set('control.recover',()=>({entries:[],reconcile:[],resume:[started.ids.run]}))
    next.d.set('turns.run',async()=>answered())
    const before=next.d.calls('turns.run').length
    await next.engine.recover()
    await idle()
    assert.equal(next.view.run(started.ids.run).state,state,entry)
    assert.equal(next.d.calls('turns.run').length,before,entry)
    assert.equal(next.view.running(null).length,0,entry)
  }
})

test('a pause, a stop or a hold on the connection between two steps of a workflow does not leave it running',async()=>{
  for(const [cause,state,reason] of [['pause','blocked',null],['stop','stopped',null],['hold','blocked','paused']]){
    let started=null
    const w=flowing(async(w,RUN,LAUNCH,nth)=>{
      await report(w,RUN,LAUNCH)
      if(nth===1 && cause==='hold') w.d.set('access.stateOf',()=>({state:'paused',code:'paused'}))
      else if(nth===1){
        const {operation}=w.view.run(RUN.id)
        await w.engine[cause]({...control,input:{operation}})
      }
      return ended('reported')
    })
    const automation='66666666-6666-4666-8666-666666666666'
    if(cause==='hold'){
      started=await w.start('agent','automations.run',{automation})
      await approve(w,started)
      await idle()
      await w.press(open(w)[0].id,'approve')
    }else started=await w.run()
    await idle()
    const run=w.view.run(started.ids.run)
    assert.equal(run.state,state,cause)
    assert.equal(run.reason,reason,cause)
    assert.equal(w.launches.length,1,cause)
    if(cause==='pause'){
      await w.engine.continue(onRun(started))
      await idle()
      assert.equal(w.launches.length,2)
      assert.equal(w.view.run(started.ids.run).state,'reported')
    }
    if(cause!=='pause') assert.deepEqual(w.view.running(null),[],cause)
  }
})

test('a Save pressed before the END of its turn is written takes effect only after it',async()=>{
  const held=gate_()
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    await held.wait
    return answered('waiting')
  })
  const started=await ask(w,'app',{review:true,wait:0})
  await idle()
  const [handoff]=open(w)
  const pressed=w.press(handoff.id,'save')
  await idle()
  assert.equal(w.note(),null)
  held.release()
  await pressed
  await idle()
  assert.equal(w.note().revision,2)
  assert.equal(w.view.run(started.ids.run).state,'done')
  assert.deepEqual(w.view.running(null),[])
})

test('a pressed step of a turn goes on after a continue with no further model call',async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    return answered('waiting')
  })
  const started=await ask(w,'app',{review:true})
  await idle()
  await w.engine.pause(onRun(started))
  await w.press(open(w)[0].id,'save')
  await idle()
  assert.equal(w.note(),null)
  await w.engine.continue(onRun(started))
  await idle()
  assert.equal(w.d.calls('turns.run').length,1)
  assert.equal(w.note().revision,2)
  assert.equal(w.view.run(started.ids.run).state,'done')
  assert.deepEqual(w.view.running(null),[])
})

test('a turn whose Save was finished and whose END was lost is ended at the next start',async()=>{
  const turn=async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    return answered('waiting')
  }
  const w=asking(turn)
  const started=await ask(w,'app',{review:true})
  await idle()
  const effect=doubles({lib}).parts.activity.effect
  w.d.set('activity.effect',row=>{
    if(row.action==='luma.ask') throw new Error('synthetic crash')
    return effect(row)
  })
  w.press(open(w)[0].id,'save').catch(()=>{})
  await idle()
  assert.equal(stepOf(w,started,'notes.save').state,'done')
  assert.equal(w.view.run(started.ids.run).state,'running')
  w.d.set('activity.effect',effect)
  const lost={w,started}
  const next=lost.w.restart()
  next.d.set('control.recover',()=>({entries:[],reconcile:[],resume:[lost.started.ids.run]}))
  next.d.set('turns.run',async()=>answered())
  const before=next.d.calls('turns.run').length
  await next.engine.recover()
  await idle()
  assert.equal(next.view.run(lost.started.ids.run).state,'done')
  assert.equal(next.d.calls('turns.run').length,before)
})

test('a continue that comes before the halted driver has ended is not overtaken by its END',async()=>{
  let calls=0
  const w=asking(async RUN=>{
    if(++calls>1) return answered()
    const {operation}=w.view.run(RUN.id)
    await w.engine.pause({...control,input:{operation}})
    await w.engine.continue({...control,input:{operation}})
    return ended('blocked')
  })
  const started=await ask(w,'app')
  await idle()
  assert.equal(calls,2)
  assert.equal(w.view.run(started.ids.run).state,'done')
  assert.deepEqual(w.view.running(null),[])
})

const twoWays=[1,2].map(n=>({kind:'edge',author:{kind:'luma',id:'none',label:'none'},at:1,value:{label:'way '+n},
  source:{kind:'edge',id:'edge-'+n,revision:1,sha:'sha256:'+n},restrictedTo:'none',partial:false,omitted:0,sources:[]}))
function choosing(ways){
  const w=world({choices:call=>call.action==='notes.read' && ways.left>1?twoWays:null})
  w.d.set('products.read',(view,request)=>({ok:true,data:[twoWays.find(i=>i.source.id===request.choice)??twoWays[0]],
    evidence:{kind:'revision',ref:noteId,sha:'sha256:n'},omitted:0,cursor:null}))
  return w
}

test('a pause holds a read that waits for a choice until a continue',async()=>{
  const w=choosing({left:2})
  const waiting=await w.start('agent','notes.read',{note:noteId})
  await w.engine.pause(onRun(waiting))
  const paused=await w.press(card(w,waiting),'choose','agent',{choice:'edge-2'})
  assert.equal(paused.state,'blocked')
  assert.equal(w.view.receipts(waiting.ids.run).length,0)
  await w.engine.continue(onRun(waiting))
  await idle()
  assert.equal(w.view.run(waiting.ids.run).state,'done')
})

test('a press on a choice that no longer finds two items replaces no card and reads without a choice',async()=>{
  const ways={left:2}
  const w=choosing(ways)
  const waiting=await w.start('agent','notes.read',{note:noteId})
  ways.left=1
  const done=await w.press(card(w,waiting),'choose','agent',{choice:'edge-2'})
  assert.equal(done.state,'done')
  assert.equal(done.data[0].source.id,'edge-1')
  assert.deepEqual(open(w),[])
  assert.equal(w.d.calls('handoffs.withdraw')[0][2],'replaced')
})

test('a Save refused in a turn blocks it with the code, and the second Save ends it',async()=>{
  for(const review of [true,false]){
    let refusing=true
    const w=asking(async RUN=>{
      const made=await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
      return answered(made.state==='waiting' || review?'waiting':'done')
    },{refuseAt:(call,view)=>refusing && call.point==='effect' &&
      view.operation(call.operation)?.action==='notes.save'?'scope_needed':null})
    const started=await ask(w,'app',{review})
    await idle()
    if(review){
      await w.press(open(w)[0].id,'save')
      await idle()
    }
    let run=w.view.run(started.ids.run)
    assert.equal(run.state,'blocked',String(review))
    assert.equal(run.reason,'scope_needed',String(review))
    // Without a review this gate raises no card for the refusal, so there is nothing to press again.
    if(!review) continue
    refusing=false
    await w.press(open(w)[0].id,'save')
    await idle()
    run=w.view.run(started.ids.run)
    assert.equal(run.state,'done',String(review))
    assert.equal(w.note().revision,2)
    assert.deepEqual(w.view.running(null),[])
  }
})

test('a step of a turn that is settled later moves its turn',async()=>{
  let proof=null
  const w=asking(async RUN=>{
    await RUN.step({action:'devices.run.lock',input:{machine},callId:'use-1',place:0})
    return answered()
  })
  w.d.set('link.send',async()=>{ throw new Error('no_reply') })
  w.d.set('reconcile.gather',async(view,operation)=>({operation,by:proof?'receipt':'nothing',state:'unknown',receipt:proof,
    report:null,reply:null,at:w.clock.now()}))
  w.d.set('reconcile.settle',(view,found)=>{
    if(!found.receipt) return {state:'unknown',code:null,reply:null,entries:[],changes:[]}
    const stored=view.operation(found.operation)
    return {state:'done',code:null,reply:null,changes:[],
      entries:[{type:'effect.settled',run:stored.run,step:stored.step,operation:found.operation,receipt:found.receipt}]}
  })
  const started=await ask(w,'app')
  await idle()
  const step=stepOf(w,started,'devices.run.lock')
  assert.equal(w.view.run(started.ids.run).state,'unknown')
  const stored=w.view.operation(step.operation)
  proof={v:1,id:'rcpt_late',operation:step.operation,action:stored.action,version:stored.version,target:stored.target,
    digest:stored.digest,run:stored.run,step:stored.step,epoch:1,executor:{kind:'machine',machine},attempt:1,outcome:'done',
    proof:'accepted_by_os',revision:null,evidence:null,approver:null,requester:stored.requester,at:w.clock.now()}
  await w.engine.reconcile(onRun(started))
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'done')
})

test('a driver that throws leaves no run at running',async()=>{
  // With its model call still open nothing proves what ran. With the call settled the step failed.
  for(const [settles,state,reason] of [[false,'unknown','unknown_outcome'],[true,'failed','busy']]){
    const turned=asking(async RUN=>{
      if(settles){
        const [call]=turned.view.run(RUN.id).calls
        await RUN.record(()=>({entries:[{type:'call.settled',call,outcome:'answered',kept:false,reply:null,partial:false,
          usage:{input:0,cacheRead:0,cacheWrite:0,output:0,reasoning:0,source:'provider'}}]}),{claim:true})
      }
      throw new Error('synthetic fault')
    })
    const asked=await ask(turned,'app')
    await idle()
    assert.equal(turned.view.run(asked.ids.run).state,state)
    assert.equal(turned.view.run(asked.ids.run).reason,reason)
    assert.deepEqual(turned.view.running(null),[])
  }
  const launched=launching(async()=>{ throw new Error('synthetic fault') })
  const task_=await launched.start('app','tasks.run',task)
  await idle()
  assert.equal(launched.view.run(task_.ids.run).state,'unknown')
  assert.deepEqual(launched.view.running(null),[])
})

test('an append that the store did not take before anything was sent blocks the step with busy, and continue goes on',async()=>{
  const w=launching(reporting)
  w.store.fault({at:2,when:'before'})
  const result=await w.start('app','tasks.run',task)
  await idle()
  const run=w.view.run(result.ids.run)
  assert.equal(run.state,'blocked')
  assert.equal(run.reason,'busy')
  assert.equal(w.launches.length,0)
  assert.deepEqual(w.view.running(null),[])
  await w.engine.continue(onRun(result))
  await idle()
  assert.equal(w.view.run(result.ids.run).state,'reported')
})

test('no append that the store did not take leaves a workflow running',async()=>{
  const whole=flowing(reporting)
  await whole.run()
  await idle()
  const appends=whole.store.counts().appends
  for(let at=2;at<=appends;at++){
    const w=flowing(reporting)
    w.store.fault({at,when:'before'})
    const started=await w.run({wait:0}).catch(()=>null)
    await idle()
    const [operation]=w.view.recent(null,null).slice(-1)
    const run=w.view.run(started?.ids.run??operation.run)
    assert.notEqual(run.state,'running','append '+at)
  }
})

test('a stop of a workflow goes to the operation of the step whose launch is open',async()=>{
  const w=flowing(()=>new Promise(()=>{}))
  w.d.set('machine.stop',async()=>({}))
  const started=await w.run({wait:0})
  await idle()
  await w.engine.stop(onRun(started))
  const [step]=w.view.steps(started.ids.run)
  assert.notEqual(step.operation,started.ids.operation)
  assert.equal(w.d.calls('machine.stop')[0][1],step.operation)
})

test('a turn under review stages two drafts, each saved from its own card, and ends once both are answered',async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    await RUN.step({action:'notes.draft.change',input:{...change,content:'Another line.'},callId:'use-1',place:1})
    return answered('waiting')
  })
  const started=await ask(w,'app',{review:true,wait:0})
  await idle()
  const cards=saveCards(w)
  assert.equal(cards.length,2)
  await w.press(cards[0].id,'discard')
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'waiting')
  await w.press(cards[1].id,'save')
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'denied')
  assert.equal(w.note().revision,2)
  assert.equal(w.d.calls('turns.run').length,1)
  assert.deepEqual(w.view.running(null),[])
})

test('a required step of a workflow that did not finish ends the run and gives back what it held',async()=>{
  for(const state of ['blocked','failed','unavailable']){
    const w=flowing(async()=>ended(state,state==='failed'?null:'machine_offline'))
    const started=await w.run()
    await idle()
    assert.equal(w.view.run(started.ids.run).state,state,state)
    assert.equal(w.launches.length,1,state)
    assert.deepEqual(w.view.running(null),[],state)
    assert.equal(types(w,started.ids.run).filter(t=>t==='limit.settled').length,
      types(w,started.ids.run).filter(t=>t==='limit.reserved').length,state)
  }
})

test('a withdraw or a stop that names the commit of a refused Save is one of that run',async()=>{
  for(const entry of ['withdraw','stop']){
    const w=world({refuseAt:(call,view)=>call.point==='effect' && view.operation(call.operation)?.action==='notes.save'?'scope_needed':null})
    const first=await w.start('app','notes.draft.change',change,{review:true})
    await w.press(first.waiting.handoff,'save')
    await idle()
    const commit=w.view.steps(first.ids.run).find(s=>s.action==='notes.save').operation
    assert.notEqual(commit,first.ids.operation,entry)
    await w.engine[entry]({channel:channels.app,requester:app,input:{operation:commit}})
    await idle()
    assert.equal(w.view.run(first.ids.run).state,'stopped',entry)
    assert.deepEqual(open(w),[],entry)
    assert.ok(types(w,first.ids.run).includes('draft.closed'),entry)
  }
})

test('a restart before the intent of a workflow step carries the step on and then asks what comes next',async()=>{
  const w=flowing(reporting)
  let held=true
  const prepare=doubles({lib}).parts.machine.prepare
  w.d.set('machine.prepare',(view,request)=>held?{ok:false,code:'stale_revision'}:prepare(view,request))
  w.d.set('catalogue.refresh',()=>new Promise(()=>{}))
  const started=await w.run({wait:0})
  await idle()
  held=false
  // A restarted world has stand-ins of its own: the workflow's are set again.
  const next=flowing(reporting,w.restart())
  next.d.set('control.recover',()=>({entries:[],reconcile:[],resume:[started.ids.run]}))
  await next.engine.recover()
  await idle()
  assert.equal(w.launches.length,0)
  assert.equal(next.launches.length,2)
  assert.equal(next.view.run(started.ids.run).state,'reported')
})

// An IP literal never gets this far: the registry refuses it.
test("an address keeps its last two labels without a trailing dot",async()=>{
  for(const [address,domain] of [['https://a.docs.example.test./x','example.test'],['https://a.my_host.test/x','my_host.test']]){
    const w=world()
    const waiting=await w.start('agent','web.read',{address})
    assert.ok(waiting.waiting,address+' '+waiting.problem+' '+JSON.stringify(waiting.data))
    await approve(w,waiting)
    await idle()
    const [row]=w.journal.after(waiting.ids.run,0).filter(e=>e.type==='activity')
    assert.equal(row.row.address.domain,domain,address)
  }
})

// Contract W, THE ENTRIES THAT START NOTHING: each calls the gate once. A second check at 'held' has no key.
for(const entry of ['steer','pause','continue','stop','withdraw','reconcile']){
  test(entry+' over the real gate answers the app and a connection, the first time and again',async()=>{
    for(const as of ['app','agent']){
      const w=guarded()
      w.d.set('turns.run',()=>new Promise(()=>{}))
      // A withdraw takes back a run that waits. The others act on a turn that is going.
      const started=entry==='withdraw'?await w.ask('agent','notes.rename',change):await w.ask(as,'luma.ask',{text:'Please add a line.'})
      if(as==='agent' && entry!=='withdraw'){
        w.decide(open(w)[0]).catch(()=>{})
      }
      await idle()
      const caller=entry==='withdraw' && as==='app'?'app':as
      const input={operation:started.ids.operation,...(entry==='steer'?{text:'Be brief.',key:w.key()}:{})}
      for(const time of ['first','again']){
        const result=await w.enter(caller,entry,input)
        await idle()
        const at=as+' '+time
        // Only the owner may ask for a recheck.
        if(entry==='reconcile' && as==='agent'){ assert.equal(result.problem,'needs_person',at); continue }
        assert.equal(result.problem,null,at)
        assert.equal(result.ids.operation,started.ids.operation,at)
      }
    }
  })
}

test('a connection that ended gets no result from a repeat of an entry',async()=>{
  const w=guarded()
  w.d.set('turns.run',()=>new Promise(()=>{}))
  const started=await w.ask('agent','luma.ask',{text:'Please add a line.'})
  w.decide(open(w)[0]).catch(()=>{})
  await idle()
  const input={operation:started.ids.operation}
  assert.equal((await w.enter('agent','pause',input)).problem,null)
  w.d.set('access.stateOf',()=>({state:'ended',code:'ended'}))
  const after=await w.enter('agent','pause',input)
  assert.equal(after.problem,'ended')
  assert.deepEqual(after.data,[])
  assert.equal(after.ids.run,null)
})

// ------------------------------------------------------------------ a card of a bridge call, over the real parts
// A connection's machine run whose provider reads a page over the bridge and reports 20 seconds later. The read
// needs the owner's press. A scripted clock moves while a call is open.
async function bridgeCard({save=false,draft='draft_unknown',read=false,owner=false,lose=false}={}){
  const fx=structuredClone(forEngine('machine-run','agent'))
  const events=forEngine('machine-run','app').provider[0].events
  const at=events.findIndex(event=>event.type==='report')
  events[at].afterMs=20000
  const note=fx.rows.notes[0]
  const saveInput={draft,key:'33333333-3333-4333-8333-333333333333'}
  if(save) events.splice(at,0,{type:'tool',afterMs:200,tool:'notes_draft',input:{note:note.id,base_revision:note.revision,
    content:'Written over the bridge.',key:'22222222-2222-4222-8222-222222222222'}},
    {type:'tool',afterMs:4000,tool:'notes_save',input:saveInput},
    // A second call that waits beside the Save.
    ...read?[{type:'tool',afterMs:200,tool:'web_read',input:{address:'https://example.com/page',
      key:'11111111-1111-4111-8111-111111111111'}}]:[])
  else events.splice(at,0,{type:'tool',afterMs:200,tool:'web_read',input:{address:'https://example.com/page',
    key:'11111111-1111-4111-8111-111111111111'}})
  fx.provider=[{...forEngine('machine-run','app').provider[0],events}]
  if(save) for(const connection of fx.connections) for(const scope of ['notes:draft','notes:write'])
    if(!connection.scopes.some(held=>held.scope===scope)) connection.scopes.push({scope,targets:'any',providers:'none',
      universes:'none',automations:'none',actions:[scope==='notes:draft'?'notes.draft.change':'notes.save']})
  for(const connection of fx.connections) if(!connection.scopes.some(scope=>scope.scope==='web:read'))
    connection.scopes.push({scope:'web:read',targets:'any',providers:'none',universes:'none',automations:'none',actions:['web.read']})
  // The first launch packet is lost, so the run blocks and the owner's continue launches it again.
  if(lose) fx.faults=structuredClone(forEngine('machine-run-lost-packet','agent').faults)
  const w=await createWorld({fixture:fx})
  const {accounts,constellation,workspaces,machines}=fixture
  const channel={via:'app',account:accounts[0],constellation,workspace:workspaces[0].id,machine:machines[0].id,deviceClass:'hub',
    shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,proof:'os-prompt'}
  const byAgent={...channel,via:'local',label:'atlas',peer:{pid:1,path:'/made/up'},proof:null}
  const tick=async promise=>{
    let done=false, value, failed
    promise.then(v=>{ done=true; value=v },e=>{ done=true; failed=e })
    for(let i=0;!done && i<4000;i++) await w.clock.advance(250)
    if(failed) throw failed
    assert.ok(done,'answered')
    return value
  }
  const call=(entry,input,from=channel)=>tick(w.contract[entry]({channel:from,requester:w.stamp(from).requester,input,
    signal:new AbortController().signal}))
  const view=w.parts.journal.view
  const later=async ms=>{ for(let i=0;i<ms/250;i++) await w.clock.advance(250) }
  const {request}=fx
  // The owner's own run is started for review, so that what its provider drafts waits on a card too.
  const started=await call('start',{action:request.action,input:request.input,key:randomUUID(),...owner?{review:true}:{}},
    owner?channel:byAgent)
  const press=async(id,decision)=>{
    const handoff=view.handoff(id), card=JSON.parse(view.text(handoff.card).text)
    return call('answer',{handoff:id,digest:handoff.digest,decision,choice:null,text:null,shown:(card.files??[]).map(f=>f.sha)})
  }
  // This press is answered when the launch ends, so it is not awaited.
  if(started.waiting) press(started.waiting.handoff,'approve').catch(()=>{})
  const run=started.ids.run
  if(lose){
    for(let i=0;i<400 && view.run(run).state!=='blocked';i++) await later(250)
    assert.equal(view.run(run).state,'blocked','the launch is lost')
    call('continue',{operation:started.ids.operation}).catch(()=>{})
    await later(500)
    const again=view.waiting({run}).find(card=>card.class==='start')
    if(again) press(again.id,'approve').catch(()=>{})
  }
  await later(3000)
  const state=()=>{
    const stored=view.run(run), launch=view.launch(stored.launches.at(-1))
    return {id:run,run:stored.state,steps:view.steps(run).map(step=>[step.action,step.state,step.reason]),places:view.running(null).length,
      open:stored.operations.flatMap(o=>view.reservations(o)).length,settled:launch.settled?.receipt.outcome??null}
  }
  if(save) await later(3000)
  const [card]=view.waiting({}).filter(card=>card.class===(save?'save':'approval'))
  assert.ok(card,'the card of the bridge call stands')
  assert.equal(state().run,'running')
  // The owner's own run is not among those that are listed as holding a place.
  assert.equal(state().places,owner?0:1)
  return {w,view,card,state,press,later,call,operation:started.ids.operation}
}
// The provider goes on: the place is held until its launch is settled, and step 0 ends as it reported.
async function providerEnds(t,own,read){
  let now=t.state()
  assert.deepEqual(now.steps,[['tasks.run','running',null],['web.read',...read]])
  assert.equal(now.run,'running')
  assert.equal(now.places,1)
  assert.equal(now.settled,null)
  await t.later(30000)
  now=t.state()
  assert.equal(now.settled,own)
  assert.equal(now.steps[0][1],own)
  assert.equal(now.places,0)
  assert.equal(now.open,0)
}

test('a declined card of a bridge call ends its own step alone, and the run goes on to what its provider says',async()=>{
  const t=await bridgeCard()
  await t.press(t.card.id,'decline')
  await t.later(1000)
  await providerEnds(t,'reported',['denied','declined'])
  assert.equal(t.state().run,'reported')
})

test('a stop with a card of a bridge call standing gives the place back only when the launch is settled',async()=>{
  const t=await bridgeCard()
  await t.call('stop',{operation:t.operation})
  assert.equal(t.view.waiting({}).length,0)
  assert.equal(t.state().steps[1][1],'stopped')
  await t.later(30000)
  const end=t.state()
  assert.ok(end.settled)
  assert.equal(end.steps[0][1],end.settled)
  assert.equal(end.places,0)
  assert.equal(end.open,0)
  // The simulator's provider confirms a stop inside the call, so the journal says which came first.
  const entries=t.w.parts.journal.after(end.id,0)
  const settledAt=entries.findIndex(e=>e.type==='launch.settled')
  const stoppedAt=entries.findIndex(e=>e.type==='state' && e.of==='run' && e.to==='stopped')
  assert.ok(settledAt>=0 && stoppedAt>=settledAt,entries.map(e=>e.type+(e.to?':'+e.of+'>'+e.to:'')).join(' '))
})

test("a card of a bridge call leaves a turn's own step running, however the owner answers it",async()=>{
  for(const decision of ['approve','decline']){
    const w=launching(()=>new Promise(()=>{}))
    w.d.set('turns.run',async RUN=>{
      await RUN.step({action:'tasks.run',input:task,callId:'use-1',place:0})
      return answered()
    })
    const started=await ask(w,'agent',{wait:0})
    w.press(started.waiting.handoff,'approve').catch(()=>{})
    await idle()
    const run=started.ids.run
    const step=open(w).find(card=>card.run===run)
    if(step) w.press(step.id,'approve').catch(()=>{})
    await idle()
    const launch=w.view.run(run).launches.at(-1)
    w.d.set('bridge.find',()=>({ok:true,run,launch}))
    assert.equal(w.launches.length,1,decision)
    const waiting=await w.engine.start({channel:{via:'bridge'},requester:contract.bridgeOf(agent,run,'synthetic'),
      input:{action:'notes.rename',input:change,key:w.key(),wait:0}})
    const states=()=>w.view.steps(run).map(s=>s.state)
    assert.deepEqual(states(),['running','running','waiting'],decision)
    assert.equal(w.view.run(run).state,'running',decision)
    w.press(waiting.waiting.handoff,decision).catch(()=>{})
    await idle()
    assert.deepEqual(states(),['running','running',decision==='approve'?'done':'denied'],decision)
    assert.equal(w.view.run(run).state,'running',decision)
  }
})

test('a bridge call of a run that an owner surface opened takes the lane of the owner',async()=>{
  for(const [as,parent,lane] of [['app',app,'owner'],['agent',agent,'usual']]){
    const lanes=[]
    const w=world({lanes})
    w.d.set('machine.dispatch',()=>new Promise(()=>{}))
    const started=await w.start(as,'tasks.run',task,{wait:0})
    if(as==='agent') w.press(started.waiting.handoff,'approve').catch(()=>{})
    await idle()
    lanes.length=0
    await w.engine.start({channel:{via:'bridge'},requester:contract.bridgeOf(parent,started.ids.run,'synthetic'),
      input:{action:'notes.read',input:{note:noteId},key:null,wait:0}})
    assert.equal(lanes[0],lane,as)
  }
})

test('a withdraw of a bridge call that waits takes back its own step alone',async()=>{
  const w=await providing('agent')
  const waiting=await w.call('notes.rename',change)
  await w.engine.withdraw({channel:channels.app,requester:app,input:{operation:waiting.ids.operation}})
  await idle()
  assert.deepEqual(w.view.steps(w.run).map(s=>s.state),['running','stopped'])
  assert.equal(w.view.run(w.run).state,'running')
  assert.equal(open(w).length,0)
  assert.equal(closes(w).length,0)
})

test('a launch that ends while the card of a bridge call is open leaves the run open for it',async()=>{
  let finish
  const said=new Promise(resolve=>{ finish=resolve })
  const w=launching(async(world,RUN,LAUNCH)=>{ await said; return reporting(world,RUN,LAUNCH) })
  const started=await w.start('agent','tasks.run',task,{wait:0})
  w.press(started.waiting.handoff,'approve').catch(()=>{})
  await idle()
  const run=started.ids.run
  const launch=w.view.run(run).launches.at(-1)
  w.d.set('bridge.find',()=>({ok:true,run,launch}))
  const waiting=await w.engine.start({channel:{via:'bridge'},requester:contract.bridgeOf(agent,run,'synthetic'),
    input:{action:'notes.rename',input:change,key:w.key(),wait:0}})
  finish()
  await idle()
  assert.deepEqual(w.view.steps(run).map(s=>s.state),['reported','waiting'])
  assert.equal(w.view.run(run).state,'waiting')
  assert.equal(w.view.running(null).length,1)
  await w.press(waiting.waiting.handoff,'approve')
  await idle()
  assert.equal(w.note().revision,2)
  assert.equal(w.view.run(run).state,'reported')
  assert.equal(w.view.running(null).length,0)
})

test('a hold on a connection blocks the step of its bridge call alone',async()=>{
  let hold=false
  const w=world({extra:()=>hold?[{type:'connection',record:heldRecord}]:[]})
  // The stand-in's closeOf closes nothing: the real one says which cards a connection has open.
  const handoffs=createHandoffs({clock:w.d.ports.clock,access:w.d.parts.access,presence:w.d.ports.presence,newId:w.d.ports.newId})
  w.d.set('handoffs.closeOf',(view,id)=>handoffs.closeOf(view,id))
  w.d.set('machine.dispatch',()=>new Promise(()=>{}))
  const started=await w.start('agent','tasks.run',task,{wait:0})
  w.press(started.waiting.handoff,'approve').catch(()=>{})
  await idle()
  const run=started.ids.run
  const launch=w.view.run(run).launches.at(-1)
  w.d.set('bridge.find',()=>({ok:true,run,launch}))
  await w.engine.start({channel:{via:'bridge'},requester:contract.bridgeOf(agent,run,'synthetic'),
    input:{action:'notes.rename',input:change,key:w.key(),wait:0}})
  hold=true
  await w.start('app','notes.read',{note:noteId},{key:null})
  assert.deepEqual(w.view.steps(run).map(s=>[s.state,s.reason]),[['running',null],['blocked','paused']])
  assert.equal(w.view.run(run).state,'running')
  assert.equal(open(w).length,0)
})

test('the launch of a run ends: an open card of a page read is withdrawn with its step, and nothing answers it later',async()=>{
  const t=await bridgeCard()
  await t.later(30000)
  const end=t.state()
  assert.deepEqual(end.steps,[['tasks.run','reported',null],['web.read','stopped',null]])
  assert.equal(end.run,'reported')
  assert.equal(end.places,0)
  assert.equal(end.open,0)
  assert.equal(t.view.waiting({}).length,0)
  const entries=t.w.parts.journal.after(end.id,0)
  assert.equal(entries.find(e=>e.type==='handoff.closed' && e.handoff===t.card.id).how,'withdrawn')
  const settledOnce=entries.filter(e=>e.type==='limit.settled').map(e=>e.reservation)
  assert.equal(new Set(settledOnce).size,settledOnce.length)
  const late=await t.press(t.card.id,'approve')
  assert.ok(late.problem)
  assert.deepEqual(t.state(),end)
})

test('the launch of a run ends: a Save that waits keeps the run open until the owner answers it',async()=>{
  // The provider's script names the draft, and the simulator takes a script before it plays it. The IDs of a world
  // are the same each time, so a first one says which the draft will be.
  const [made]=(await bridgeCard({save:true})).view.rows('drafts')
  const t=await bridgeCard({save:true,draft:made.id})
  assert.deepEqual(t.state().steps.map(step=>step[0]),['tasks.run','notes.draft.change','notes.save'])
  await t.later(30000)
  const open_=t.state()
  assert.equal(open_.settled,'reported')
  assert.equal(open_.run,'waiting')
  assert.equal(open_.places,1)
  assert.deepEqual(t.view.waiting({}).map(c=>c.id),[t.card.id])
  await t.press(t.card.id,'save')
  await t.later(1000)
  const end=t.state()
  assert.equal(end.run,'reported')
  assert.equal(end.places,0)
  assert.equal(end.open,0)
})

test('a withdraw of a bridge call leaves the paused Save of its run as it was',async()=>{
  const [made]=(await bridgeCard({save:true})).view.rows('drafts')
  const t=await bridgeCard({save:true,draft:made.id,read:true})
  await Promise.all([t.press(t.card.id,'save'),t.call('pause',{operation:t.operation})])
  await t.later(1000)
  const step=action=>t.view.steps(t.state().id).find(found=>found.action===action)
  const held=()=>[step('notes.save').state,step('notes.save').reason,t.view.draft(made.id).closed,
    t.view.waiting({}).filter(card=>card.class==='save').length]
  assert.deepEqual(held(),['blocked',null,null,0],'the pause holds the Save')
  await t.call('withdraw',{operation:step('web.read').operation})
  await t.later(1000)
  assert.equal(step('web.read').state,'stopped')
  assert.deepEqual(held(),['blocked',null,null,0])
})

// The Save on the card of a bridge notes_save, held by a pause before its effect, with the launch still open.
async function pausedBridgeSave(options={}){
  const [made]=(await bridgeCard({save:true,...options})).view.rows('drafts')
  const t=await bridgeCard({save:true,draft:made.id,...options})
  await Promise.all([t.press(t.card.id,'save'),t.call('pause',{operation:t.operation})])
  await t.later(1000)
  const step=()=>t.view.steps(t.state().id).find(found=>found.action==='notes.save')
  const held=()=>({...t.state(),draft:t.view.draft(made.id).closed,
    cards:t.view.waiting({}).filter(card=>card.class==='save').length,
    reservations:t.view.run(t.state().id).operations.flatMap(o=>t.view.reservations(o)).map(row=>row.id)})
  assert.deepEqual([step().state,step().reason,held().cards,held().settled],['blocked',null,0,null],'held, launch open')
  // The operation of the press, which is what the surface that pressed Save was answered with.
  const commit=t.w.parts.journal.after(t.state().id,0)
    .find(entry=>entry.type==='operation.reserved' && entry.origin==='commit').operation
  return {...t,step,held,commit}
}

test('a withdraw of the run\'s own operation, while a pause holds the Save of a bridge call and the launch is open, is answered blocked: the run, its steps, its place and its reservations stand as they were',async()=>{
  // The owner's own run has no bridge call for its Save, so its commit names the run too (Contract H).
  for(const [owner,named] of [[false,'operation'],[true,'operation'],[true,'commit']]){
    const t=await pausedBridgeSave({owner})
    const before=t.held()
    const answer=await t.call('withdraw',{operation:t[named]})
    await t.later(1000)
    assert.equal(answer.state,'blocked',owner+' '+named)
    assert.deepEqual(t.held(),before,owner+' '+named)
  }
})

test('a withdraw of the commit of a bridge Save, while a pause holds it and the launch is open, ends that step alone: the draft gets one card back, the provider goes on, and the place is held until the launch reports',async()=>{
  const t=await pausedBridgeSave()
  await t.call('withdraw',{operation:t.commit})
  await t.later(1000)
  const now=t.held()
  assert.deepEqual([t.step().state,now.steps[0][1],now.settled,now.places],['stopped','running',null,1])
  assert.deepEqual([now.draft,now.cards],[null,1])
  assert.ok(now.reservations.length,'the run holds what it reserved')
  await t.later(30000)
  const end=t.held()
  assert.deepEqual([end.settled,end.places,end.reservations],['reported',0,[]])
})

test('a run whose first launch was lost and whose second one is settled has no open launch: a withdraw of its own operation while a pause holds the Save answers stopped, and the draft gets its card back or, for the owner\'s own, is discarded',async()=>{
  for(const owner of [false,true]){
    const t=await pausedBridgeSave({owner,lose:true})
    await t.later(30000)
    assert.deepEqual(t.view.run(t.state().id).launches.map(id=>[!!t.view.launch(id).withdrawn,!!t.view.launch(id).settled]),
      [[true,false],[false,true]],String(owner))
    const answer=await t.call('withdraw',{operation:t.operation})
    await t.later(1000)
    assert.equal(answer.state,'stopped',String(owner))
    assert.deepEqual([t.held().draft,t.held().cards],owner?['discarded',0]:[null,1],String(owner))
  }
})

// Over the simulator's parts a launch ends long before a card runs out, so the launch here is a stand-in that stays.
test('an expired card of a bridge call ends its own step alone',async()=>{
  const w=await providing('agent')
  const handoffs=createHandoffs({clock:w.d.ports.clock,access:w.d.parts.access,presence:w.d.ports.presence,newId:w.d.ports.newId})
  w.d.set('handoffs.expire',view=>handoffs.expire(view))
  await w.call('notes.rename',change)
  const [card]=open(w)
  await w.d.ports.clock.advance(card.expires-w.d.ports.clock.now()+1)
  await idle()
  assert.deepEqual(w.view.steps(w.run).map(s=>[s.state,s.reason]),[['running',null],['blocked','expired']])
  assert.equal(w.view.run(w.run).state,'running')
  assert.equal(w.view.running(null).length,1)
  assert.equal(open(w).length,0)
  assert.equal(closes(w).length,0)
})

// Over the real parts: a provider that asks which of two ways to go, and reports once it is told.
async function promptedRun(){
  const fx=structuredClone(forEngine('machine-run','app'))
  const [line]=fx.provider
  const at=line.events.findIndex(event=>event.type==='report')
  line.events.splice(at,0,{type:'prompt',afterMs:500,prompt:'p1',text:'Which folder?',
    choices:[{id:'build',label:'Build'},{id:'out',label:'Out'}],expires:fx.at+3600000})
  const w=await createWorld({fixture:fx})
  const {accounts,constellation,workspaces,machines}=fixture
  const channel={via:'app',account:accounts[0],constellation,workspace:workspaces[0].id,machine:machines[0].id,deviceClass:'hub',
    shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,proof:'os-prompt'}
  const link=w.machines.link, send=link.send
  const told={held:false,answers:[]}
  link.send=(to,message)=>{
    if(message.op==='answer'){
      if(told.held) return new Promise(()=>{})
      told.answers.push(message.body)
    }
    return send.call(link,to,message)
  }
  const call=(entry,input)=>w.contract[entry]({channel,requester:w.stamp(channel).requester,input,
    signal:new AbortController().signal})
  const later=async ms=>{ for(let i=0;i<ms/250;i++) await w.clock.advance(250) }
  const view=()=>w.parts.journal.view
  call('start',{action:fx.request.action,input:fx.request.input,key:randomUUID()}).catch(()=>{})
  await later(3000)
  const [card]=view().waiting({})
  assert.equal(card.class,'provider-prompt')
  const run=card.run
  const choose=()=>{
    call('answer',{handoff:card.id,digest:card.digest,decision:'choose',choice:'out',text:null,shown:[]}).catch(()=>{})
    return later(1000)
  }
  const ends=async()=>{
    await later(30000)
    assert.deepEqual(told.answers.map(body=>[body.prompt,body.decision,body.choice]),[['p1','choose','out']])
    assert.equal(view().handoff(card.id).state,'answered')
    assert.equal(view().run(run).state,'reported')
  }
  return {w,told,later,choose,ends}
}

test("a choice on a provider's prompt reaches the provider once, and the run ends as it reports",async()=>{
  const t=await promptedRun()
  await t.choose()
  await t.ends()
})

test('a choice that a restart cut off before it was sent is sent by the next engine, once',async()=>{
  const t=await promptedRun()
  t.told.held=true
  await t.choose()
  assert.equal(t.told.answers.length,0)
  t.told.held=false
  await t.w.restart()
  await t.ends()
})

// ------------------------------------------------------------------ bridge cards, the table, over the real parts
// Contract O, THE CARD OF A BRIDGE CALL. A command, a turn and a workflow; a card that ends while the launch runs and
// after it; a press card and a draft's card, of a connection's run and of the owner's own.
const UUID=n=>`11111111-1111-4111-8111-${String(n).padStart(12,'0')}`
function tableFixture({kind,as,card,prompt=false}){
  const name=kind==='workflow'?'machine-run-workflow':'machine-run'
  const fx=structuredClone(forEngine(kind==='turn'?'draft-edit-in-words':name,as))
  const task_=fixture.requests['machine-run'].input, note=fixture.rows.notes[0]
  const [base]=forEngine('machine-run','app').provider
  const plain=base.events.filter(event=>event.type!=='report'), report=base.events.find(event=>event.type==='report')
  const calls=card==='page'?[{type:'tool',afterMs:200,tool:'web_read',input:{address:'https://example.com/page',key:UUID(4)}}]
    :card==='press'?[{type:'tool',afterMs:200,tool:'devices_run',
      input:{machine:task_.machine,action:'timer',seconds:60,key:UUID(1)}}]
    :[{type:'tool',afterMs:200,tool:'notes_draft',input:{note:note.id,base_revision:note.revision,content:'Over the bridge.',key:UUID(2)}},
      {type:'tool',afterMs:600,tool:'notes_save',input:{draft:'THE-DRAFT',key:UUID(3)}}]
  fx.provider=[1,2,3,4].map(nth=>({...base,for:{...base.for,nth},
    events:nth===1?[...plain,...calls,
      ...prompt?[{type:'prompt',afterMs:500,prompt:'p1',text:'May I?',choices:[],expires:Date.now()+1e12}]:[],
      {...report,afterMs:20000}]:[...plain,report]}))
  if(kind==='turn'){
    fx.request={action:'luma.ask',input:{text:'Please run the checks.'},prompt:'Please run the checks.'}
    const [line]=fx.model
    fx.model=[{...line,use:[{name:'hand_over',input:{machine:task_.machine,provider:task_.provider,goal:task_.goal}}]}]
  }
  if(as==='agent'){
    const wanted={ask:['luma.ask'],'tasks:run':['tasks.run'],'notes:draft':['notes.draft.change'],'notes:write':['notes.save'],
      'automation:run':['automations.run'],'web:read':['web.read'],'devices:propose':['devices.run.timer']}
    for(const connection of fx.connections) for(const [scope,actions] of Object.entries(wanted))
      if(!connection.scopes.some(held=>held.scope===scope))
        connection.scopes.push({scope,targets:scope==='devices:propose'?[task_.machine]:'any',providers:'none',universes:'none',
          automations:scope==='automation:run'?'any':'none',actions})
  }
  return fx
}
// cardMs: how long a card lives that is raised once a launch exists, so that it can run out inside a test.
// prompt: the provider asks its own prompt beside the bridge card. end 'beside' presses the bridge card alone, and
// 'hold' pauses the connection, by the owner, and then stops the run.
async function cell({kind,as,card,over,end,lost=false,prompt=false}){
  const fx=tableFixture({kind,as,card,prompt})
  const cardMs=end!=='expiry'?null:lost?150000:over?40000:4000
  const real=await import('../hub/engine-handoffs.js')
  const modules=cardMs===null?{}:{'hub/engine-handoffs.js':{createHandoffs:deps=>{
    const made=real.createHandoffs(deps)
    return {...made,raise:(view,spec)=>made.raise(view,view.run(spec.run)?.launches.length
      ?{...spec,expires:deps.clock.now()+cardMs}:spec)}
  }}}
  let hold=false
  const gates=await import('../hub/engine-gate.js')
  if(end==='hold' || end==='hold-discard') modules['hub/engine-gate.js']={createGate:deps=>{
    const made=gates.createGate(deps)
    return {...made,check:(view,call)=>{
      const got=made.check(view,call)
      if(!hold || !got.ok || call.entry!=='describe') return got
      hold=false
      const held=deps.access.change(view,{op:'pause',id:fx.connections[0].id,record:null,by:'owner',reason:null,confirmed:null})
      assert.ok(held.ok,held.code)
      return {...got,entries:[...got.entries,...held.entries]}
    }}
  }}
  const w=await createWorld({fixture:fx,modules})
  const {accounts,constellation,workspaces,machines}=fixture
  const channel={via:'app',account:accounts[0],constellation,workspace:workspaces[0].id,machine:machines[0].id,deviceClass:'hub',
    shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,proof:'os-prompt'}
  const byAgent={...channel,via:'local',label:'atlas',peer:{pid:1,path:'/made/up'},proof:null}
  let view=w.parts.journal.view
  const later=async ms=>{ for(let i=0;i<ms/250;i++) await w.clock.advance(250) }
  let started=null
  const send=(entry,input,from=channel)=>w.contract[entry]({channel:from,requester:w.stamp(from).requester,input,
    signal:new AbortController().signal}).catch(error=>({thrown:error.message}))
  const clone=globalThis.structuredClone
  globalThis.structuredClone=(value,...rest)=>{
    const made=clone(value,...rest)
    if(made?.draft==='THE-DRAFT') made.draft=view.rows('drafts')[0]?.id??'none'
    return made
  }
  try{
    // The owner's Save step is raised only for a run that the owner asked to review.
    send('start',{action:fx.request.action,input:fx.request.input,key:randomUUID(),...as==='app'?{review:true}:{}},
      as==='agent'?byAgent:channel)
      .then(result=>{ started=result })
    const press=(handoff,decision)=>{
      const shown=JSON.parse(view.text(handoff.card).text).files??[]
      send('answer',{handoff:handoff.id,digest:handoff.digest,decision,choice:null,text:null,shown:shown.map(f=>f.sha)})
    }
    const bridgeCard=()=>view.waiting({}).find(h=>view.operation(h.operation)?.origin==='bridge'
      && (card==='draft'?h.class==='save':h.class!=='save'))
    const pressed=new Set()
    for(let i=0;i<80 && !bridgeCard();i++){
      await later(250)
      for(const h of view.waiting({}))
        if(view.operation(h.operation)?.origin!=='bridge' && !pressed.has(h.id)){ pressed.add(h.id); press(h,'approve') }
    }
    const handoff=bridgeCard()
    if(!handoff) return {failed:'no card'}
    const run=handoff.run
    await later(prompt?30000:1000)
    // The provider's machine restarts: the launch can no longer be followed.
    if(lost){ w.machines.restart(fixture.requests['machine-run'].input.machine); await w.restart(); view=w.parts.journal.view; await later(90000) }
    // A card of another run, raised before the one here runs out: only the engine's one timer ends it.
    let other=null
    if(lost && end==='expiry'){
      const work=fixture.requests['machine-run'].input
      send('start',{action:'tasks.run',input:{...work,goal:work.goal+' Again.'},key:randomUUID()},byAgent)
      await later(1000)
      other=view.waiting({}).find(h=>h.run!==run).id
    }
    const places=()=>view.running(contract.actorKey(view.run(run).requester)).filter(r=>r.run===run).length
    const steps=()=>view.steps(run).map(s=>[s.action,s.state,s.reason])
    const launched=view.run(run).launches[0]
    let between=null
    if(over){
      if(end==='expiry') await later(22000)
      else await later(25000)
      between={run:view.run(run).state,settled:!!view.launch(launched).settled}
    }
    const runOp=view.run(run).operation
    if(end==='hold' || end==='hold-discard'){
      hold=true
      await send('steer',{given:{bad:1},operation:runOp})
      await later(120000)
      between={run:view.run(run).state,steps:steps().map(x=>x[1])}
      if(end==='hold') send('stop',{operation:runOp})
      else press(handoff,'discard')
    }
    if(end==='beside') press(handoff,'approve')
    else if(end==='approve') press(handoff,card==='press'?'approve':'save')
    else if(end==='decline') press(handoff,card==='press'?'decline':'discard')
    else if(end==='stop') send('stop',{operation:runOp})
    else if(end==='withdraw'){
      const target=card==='press'?handoff.operation
        :as==='agent'?view.saves(handoff.operation.replace(/^op_/,'draft_'))[0].operation:runOp
      send('withdraw',{operation:target})
    }
    await later(90000)
    // A workflow that goes on reaches its person's step and then its next task: whoever is asked answers, to its end.
    let asked=false
    for(let i=0;end==='approve' && i<6;i++){
      const [h]=view.waiting({}).filter(h=>h.run===run && view.operation(h.operation)?.origin!=='bridge')
      if(!h) break
      asked=true
      if(h.class==='question') send('answer',{handoff:h.id,digest:h.digest,decision:'answer',choice:null,text:'Go on.',shown:[]})
      else press(h,h.class==='save'?'save':'approve')
      await later(90000)
    }
    const after=view.run(run).state
    const kept=view.waiting({}).filter(h=>h.run===run)
    // A connection's draft keeps its card after a stop or a withdraw, and it can still be saved.
    let saves=null
    if(as==='agent' && card==='draft' && (end==='stop' || end==='withdraw') && kept.length){
      const revision=()=>view.row('notes',fixture.rows.notes[0].id)?.revision
      const before=revision()
      press(kept[0],'save')
      await later(30000)
      saves=revision()===before+1 && view.run(run).state===after
    }
    // The run's reason, and what the one who asked is told of it.
    const told=()=>{
      const shown=contract.resultOf(view,runOp)
      return {reason:view.run(run).reason??null,problem:shown.problem,retry:shown.next?.retry??null}
    }
    let armed=null
    if(other){
      await w.clock.advance(limits.cardMs)
      await later(1000)
      armed=view.handoff(other).state==='expired'
    }
    const stored=view.run(run)
    if(prompt) return {run:after,steps:steps().map(x=>x[1]),between,...told()}
    const step=view.steps(run).find(s=>s.index>0 && s.action===({press:'devices.run.timer',draft:'notes.save',page:'web.read'})[card])
    return {run:after,step:step?[step.state,step.reason]:null,places:places(),
      open:stored.operations.flatMap(o=>view.reservations(o)).length,cards:kept.length,
      between:between && between.run,saves,...other?{armed}:{},...lost?told():{}}
  }finally{ globalThis.structuredClone=clone }
}
const TABLE=['command','turn','workflow'].flatMap(kind=>[['agent','press'],['agent','draft'],['app','draft']]
  .flatMap(([as,card])=>[false,true].flatMap(over=>['approve','decline','expiry','stop','withdraw']
    .map(end=>({kind,as,card,over,end})))))
const ENDED={approve:['reported','done',null],decline:['denied','denied','declined'],expiry:['blocked','blocked','expired'],
  stop:['stopped','stopped',null],withdraw:['stopped','stopped',null]}
function expected({as,card,over,end}){
  // The owner's Save step has no operation of its own: only the run can be withdrawn, and a running one is not.
  if(as==='app' && end==='withdraw' && !over)
    return {run:'waiting',step:['waiting',null],places:1,open:null,cards:1,between:null,saves:null}
  const [run,state,reason]=ENDED[end]
  const kept=as==='agent' && card==='draft' && (end==='stop' || end==='withdraw')
  return {run,step:[state,reason],places:run==='waiting'?1:0,open:0,cards:kept?1:0,between:over?'waiting':null,saves:kept?true:null}
}
for(const kind of ['command','turn','workflow']){
  test('a card of a bridge call ends in every way, in a '+kind+', while its launch runs and after',async()=>{
    const got={}, wanted={}
    for(const c of TABLE.filter(c=>c.kind===kind)){
      const name=[c.as,c.card,c.over?'launch over':'launch runs',c.end].join(', ')
      wanted[name]=expected(c)
      got[name]=await cell(c)
      // A run that waits for its Save keeps what it holds.
      if(wanted[name].open===null) got[name].open=null
    }
    assert.deepEqual(got,wanted)
  })
}

// A launch that goes to unknown: the provider's machine restarts, and the next engine looks the launch up.
for(const kind of ['command','turn','workflow']){
  test('a launch at unknown, in a '+kind+', withdraws its page-read card and leaves a Save waiting',async()=>{
    const at={kind,over:false,end:'none',lost:true}
    const page=await cell({...at,as:'agent',card:'page'})
    assert.deepEqual([page.run,page.cards,page.open,page.places],['unknown',0,0,0])
    for(const as of ['agent','app']){
      const waits=await cell({...at,as,card:'draft'})
      assert.deepEqual([waits.run,waits.step,waits.cards],['waiting',['waiting',null],1],as)
      // The press does its work, and the step at unknown stays for a reconcile.
      const pressed=await cell({...at,as,card:'draft',end:'approve'})
      assert.deepEqual([pressed.run,pressed.step,pressed.cards,pressed.open,pressed.places],['unknown',['done',null],0,0,0],as)
    }
  })
  test('a launch that reports, in a '+kind+', withdraws the card of its page read',async()=>{
    const got=await cell({kind,as:'agent',card:'page',over:false,end:'none'})
    assert.deepEqual(got.step,['stopped',null])
    // A workflow goes on to its person's step, whose card is the one that stands.
    assert.deepEqual([got.run,got.cards,got.places],kind==='workflow'?['waiting',1,1]:['reported',0,0])
  })
}

test("a hold gives the step of a closed provider's prompt back beside a bridge card",async()=>{
  let hold=false
  const w=world({extra:()=>hold?[{type:'connection',record:heldRecord}]:[]})
  const handoffs=createHandoffs({clock:w.d.ports.clock,access:w.d.parts.access,presence:w.d.ports.presence,newId:w.d.ports.newId})
  w.d.set('handoffs.closeOf',(view,id)=>handoffs.closeOf(view,id))
  let driver=null
  w.d.set('machine.dispatch',(RUN,LAUNCH)=>{ driver={RUN,LAUNCH}; return new Promise(()=>{}) })
  const started=await w.start('agent','tasks.run',task,{wait:0})
  w.press(started.waiting.handoff,'approve').catch(()=>{})
  await idle()
  const run=started.ids.run
  const launch=w.view.run(run).launches.at(-1)
  w.d.set('bridge.find',()=>({ok:true,run,launch}))
  await w.engine.start({channel:{via:'bridge'},requester:contract.bridgeOf(agent,run,'synthetic'),
    input:{action:'notes.rename',input:change,key:w.key(),wait:0}})
  const {RUN,LAUNCH}=driver
  await RUN.record(view=>{
    const expires=w.clock.now()+limits.cardMs
    const card=w.d.parts.cards.card(view,{class:'provider-prompt',action:LAUNCH.action,target:LAUNCH.target,input:null,
      requester:LAUNCH.requester,launch:null,prompt:{id:'p1',text:'May I?',choices:[]},candidates:[],references:[],
      chat:LAUNCH.resultTo.chat,expires})
    const raised=handoffs.raise(view,{run,step:0,operation:LAUNCH.operation,class:'provider-prompt',reason:null,
      target:LAUNCH.target,card:card.card,digest:card.digest,pinned:[],decline:null,prompt:'p1',expires,control:'press',
      private:false,answerers:'owner',candidates:[]})
    assert.ok(raised.ok,raised.code)
    return {entries:[...raised.entries,{type:'state',run,step:0,operation:LAUNCH.operation,of:0,from:'running',to:'waiting',
      reason:null}],changes:raised.changes,value:null}
  },{flush:true})
  assert.deepEqual(w.view.steps(run).map(s=>s.state),['waiting','waiting'])
  hold=true
  await w.start('app','notes.read',{note:noteId},{key:null})
  assert.deepEqual(w.view.steps(run).map(s=>[s.state,s.reason]),[['running',null],['blocked','paused']])
  assert.equal(w.view.run(run).state,'running')
  assert.equal(open(w).length,0)
})

test('a read of a turn that the product refuses names the field at fault',async()=>{
  let said=null
  const w=asking(async RUN=>{
    said=await RUN.step({action:'notes.read',input:{note:noteId},callId:'use-1',place:0})
    return answered()
  })
  w.d.set('products.read',()=>({ok:false,code:'invalid_input',at:'cursor'}))
  await ask(w)
  await idle()
  assert.equal(said.problem,'invalid_input')
  assert.deepEqual([said.data[0]?.kind,said.data[0]?.value],['field','cursor'])
})

// ------------------------------------------------------------------ appends that the store did not take
// A world whose store tells what each append held, so that a test can name the one to lose.
function logged(make,parts=()=>({})){
  const d=doubles({lib}), store=createStore({clock:d.ports.clock}), appends=[]
  const spy={...store,append:batch=>{ appends.push((batch.entries??[]).map(entry=>entry.type)); return store.append(batch) }}
  return Object.assign(make(world({d,store:spy,parts:parts(d)})),{appends,fault:at=>store.fault({at,when:'before'})})
}
const placesOf=(w,operation)=>w.view.reservations(operation).map(held=>held.runs)
const runs=w=>[...new Set(w.view.recent(null,0).map(operation=>operation.run))]
const twoStepsWith=dispatch=>logged(w=>{
  // A lookup finds the report of a launch whose end the store did not take.
  w.d.set('reconcile.gather',async(view,operation)=>({operation,by:'report',state:'reported',receipt:null,report:null,
    reply:null,at:w.clock.now()}))
  w.d.set('reconcile.settle',(view,{operation})=>{
    const {body}=view.intents(operation).findLast(i=>i.type==='launch.intended' && !i.settled)
    const launch=view.launch(body.launch.operation)
    const found={id:'text_looked_up',author:{kind:'provider',id:'synthetic',label:'none'},text:'All counted.',bytes:12,
      sha:identity.sha(Buffer.from('All counted.'))}
    return {state:'reported',code:null,reply:null,changes:[{table:'texts',id:found.id,value:found}],
      entries:[{...settled(w,launch.launch,'reported',found.id),run:launch.run,step:launch.step,operation}]}
  })
  return flowing(dispatch,w)
},d=>({control:createControl({handoffs:d.parts.handoffs,limits})}))
const twoSteps=()=>twoStepsWith(reporting)
function locking(){
  return logged(w=>{
    const sent=[]
    w.d.set('link.send',async(to,message)=>{
      sent.push(message.op)
      const command=message.body
      return message.op!=='do'?{ok:true,state:'withdrawn'}:{ok:true,receipt:{v:1,id:command.receiptId,
        operation:command.operation,action:command.action,version:command.version,target:command.target,
        digest:command.digest,run:command.run,step:command.step,epoch:1,executor:{kind:'machine',machine},attempt:1,
        outcome:'done',proof:'accepted_by_os',revision:null,evidence:null,approver:null,requester:command.requester,at:1}}
    })
    return Object.assign(w,{sent,run:()=>w.start('app','devices.run.lock',{machine})})
  })
}
const paging=()=>logged(w=>Object.assign(w,{run:()=>w.start('app','web.read',{address:'https://docs.example.test/a'})}))
// Which append of a whole journey, counted from 1, is the last that holds an entry of this type.
async function appendWith(make,type){
  const w=make()
  await w.run()
  await idle()
  return w.appends.findLastIndex(types_=>types_.includes(type))+1
}
async function lose(make,at){
  const w=make()
  w.fault(at)
  const started=await w.run().catch(error=>error)
  await idle()
  return {w,started,run:runs(w)[0]}
}

test("the owner's continue opens a step of a workflow whose opening the store did not take",async()=>{
  for(const [at,index] of [[2,0],[6,1]]){
    const {w,started,run}=await lose(twoSteps,at)
    assert.equal(w.view.run(run).state,'blocked','append '+at)
    assert.equal(w.view.run(run).reason,'busy','append '+at)
    assert.deepEqual(w.view.steps(run).slice(index).map(s=>[s.index,s.state,s.reason]),[[index,'blocked','busy']],'append '+at)
    assert.deepEqual(w.view.running(null),[])
    await w.engine.continue(onRun(started))
    await idle()
    assert.equal(w.view.run(run).state,'reported','append '+at)
    assert.equal(w.launches.length,2,'append '+at)
  }
})

test("the owner's continue asks a person's step whose opening the store did not take",async()=>{
  const make=()=>logged(w=>{
    flowing(reporting,w)
    w.d.set('scheduler.next',(view,id)=>{
      const [step]=view.steps(id)
      if(!step) return {do:{index:0,action:'person.step',input:{title:'Check',text:'Go on?'}}}
      return step.state==='done'?{end:{state:'done',code:null}}:{wait:null}
    })
    return w
  })
  const {w,started,run}=await lose(make,2)
  assert.deepEqual(w.view.steps(run).map(s=>[s.action,s.state,s.reason]),[['person.step','blocked','busy']])
  await w.engine.continue(onRun(started))
  await idle()
  assert.equal(w.view.run(run).state,'waiting')
  const [open]=w.view.waiting({run})
  await w.press(open.id,'answer','app',{text:'Yes.'})
  await idle()
  assert.equal(w.view.run(run).state,'done')
  assert.equal(w.view.steps(run).length,1)
})

test('a workflow whose last append the store did not take ends as its steps say',async()=>{
  const last=await appendWith(twoSteps,'limit.settled')
  const {w,run}=await lose(twoSteps,last)
  assert.equal(w.view.run(run).state,'reported')
  assert.equal(w.view.run(run).reason,null)
  assert.deepEqual(w.view.running(null),[])
})

test('a command on another machine whose receipt the store did not take is gathered once',async()=>{
  const at=await appendWith(locking,'effect.settled')
  const {w,started,run}=await lose(locking,at)
  assert.equal(started.state,'done')
  assert.equal(w.view.run(run).state,'done')
  assert.deepEqual(w.sent,['do'])
  assert.equal(w.d.calls('reconcile.gather').length,1)
  assert.deepEqual(w.view.running(null),[])
})

test('a page read whose last append the store did not take is blocked with busy, and a continue reads it again',async()=>{
  const at=await appendWith(paging,'read')
  const {w,started,run}=await lose(paging,at)
  assert.equal(started.state,'blocked')
  assert.equal(w.view.run(run).reason,'busy')
  assert.deepEqual(w.view.steps(run).map(s=>[s.state,s.reason]),[['blocked','busy']])
  assert.equal(w.d.calls('web.fetch').length,1)
  assert.deepEqual(placesOf(w,w.view.run(run).operation),[])
  await w.engine.continue(onRun(started))
  await idle()
  assert.equal(w.view.run(run).state,'done')
  assert.equal(w.d.calls('web.fetch').length,2)
})

test('a page read that a restart cut is blocked with busy, and a continue reads it again',async()=>{
  const w=world()
  let reads=0
  // The first fetch never answers: the process ends while it waits.
  w.d.set('web.fetch',async()=>++reads===1?new Promise(()=>{})
    :{ok:true,text:'A page.',bytes:7,sha:'sha256:page',at:1})
  w.start('app','web.read',{address:'https://docs.example.test/a'}).catch(()=>{})
  await idle()
  const {next}=await recovered(w)
  const [run]=runs(next)
  assert.equal(next.view.run(run).state,'blocked')
  assert.equal(next.view.run(run).reason,'busy')
  assert.equal(reads,1)
  assert.deepEqual(placesOf(next,next.view.run(run).operation),[])
  await next.engine.continue({...control,input:{operation:next.view.run(run).operation}})
  await idle()
  assert.equal(next.view.run(run).state,'done')
  assert.equal(reads,2)
})

test('a reconcile that leaves steps of a workflow to open blocks the run until the owner continues',async()=>{
  const whole=twoSteps()
  await whole.run()
  await idle()
  const firstReport=whole.appends.findIndex(types_=>types_.includes('launch.settled'))+1
  const {w,started,run}=await lose(twoSteps,firstReport)
  assert.equal(w.view.run(run).state,'unknown')
  const input={operation:w.view.run(run).operation}
  await w.engine.reconcile({channel:channels.app,requester:app,input})
  await idle()
  assert.equal(w.view.run(run).state,'blocked')
  assert.equal(w.view.run(run).reason,null)
  assert.equal(w.view.steps(run)[0].state,'reported')
  assert.equal(w.launches.length,1)
  // A connection's continue starts no provider here.
  await w.engine.continue({channel:channels.agent,requester:agent,input})
  await idle()
  assert.equal(w.launches.length,1)
  assert.equal(w.view.run(run).state,'blocked')
  await w.engine.continue(onRun(started))
  await idle()
  assert.equal(w.view.run(run).state,'reported')
  assert.equal(w.launches.length,2)
})

test("the owner's continue of a workflow that a reconcile settled says who went on and takes a place again",async()=>{
  const whole=twoSteps()
  await whole.run()
  await idle()
  const firstReport=whole.appends.findIndex(types_=>types_.includes('launch.settled'))+1
  const {w,started,run}=await lose(twoSteps,firstReport)
  const input={operation:w.view.run(run).operation}
  await w.engine.reconcile({channel:channels.app,requester:app,input})
  await idle()
  assert.deepEqual(placesOf(w,input.operation),[])
  // The gate hands a place with its yes, whoever asks: the engine decides whether it is written.
  let places=0
  w.d.set('gate.check',(view,call)=>{
    const answer=testGate({d:w.d,operations:w.operations})(view,call)
    if(call.entry!=='continue' || call.point!=='admit') return answer
    return {...answer,entries:[...answer.entries,{type:'limit.reserved',operation:input.operation,actor:'coordinator:test',
      reservation:'resv_place'+(++places),parent:null,...contract.asks.command,runs:1}]}
  })
  // The second provider does not end, so that the place it runs in can be read.
  w.d.set('machine.dispatch',async(RUN,LAUNCH)=>{ w.launches.push(LAUNCH); return new Promise(()=>{}) })
  const continued=()=>w.journal.after(run,0).filter(entry=>entry.type==='continued').map(entry=>entry.requester.kind)
  await w.engine.continue({channel:channels.agent,requester:agent,input})
  await idle()
  assert.deepEqual(continued(),[])
  assert.deepEqual(placesOf(w,w.view.run(run).operation),[])
  await w.engine.continue(onRun(started))
  await idle()
  assert.equal(w.journal.after(run,0).filter(entry=>entry.type==='continued').length,1)
  assert.equal(w.journal.after(run,0).find(entry=>entry.type==='continued').by.kind,'coordinator')
  assert.deepEqual(placesOf(w,input.operation),[1])
  assert.equal(w.launches.length,2)
})

// Fix round for verdict 0166. The real control part, and a gate that reserves a fetch for a continue as for a first read.
const realControl=d=>createControl({handoffs:d.parts.handoffs,limits})
const realWorld=()=>{ const d=doubles({lib}); return world({d,parts:{control:realControl(d)}}) }
const settledAs=(w,run)=>w.journal.after(run,0).filter(e=>e.type==='limit.settled').map(e=>[e.used===null?null:e.used.fetches,e.bound])
const reads=w=>w.journal.after([...new Set(w.view.recent(null,0).map(o=>o.run))][0],0)
  .filter(e=>e.type==='limit.reserved' && e.fetches).length
function counting(w){
  let n=0
  w.d.set('gate.check',(view,call)=>{
    const answer=testGate({d:w.d,operations:w.operations})(view,call)
    if(!answer.ok || call.entry!=='continue' || call.point!=='admit') return answer
    const own=view.operation(call.operation), step=view.steps(own.run).find(s=>s.action==='web.read' && s.state==='blocked')
    if(!step) return answer
    return {...answer,entries:[...answer.entries,{type:'limit.reserved',operation:step.operation,actor:'coordinator:test',
      reservation:'resv_again'+(++n),parent:null,...contract.asks.command,runs:1,fetches:1}]}
  })
  return w
}
const PAGE='https://docs.example.test/a'
const fetched={ok:true,text:'A page.',bytes:7,sha:'sha256:page',at:1}
// A page read of the owner's whose fetch returns into a store that takes the next append or not.
async function lostPage(during){
  const d=doubles({lib}), store=createStore({clock:d.ports.clock})
  const w=counting(world({d,store,parts:{control:realControl(d)}}))
  let n=0, input
  d.set('web.fetch',async()=>{
    if(++n===1){
      input={operation:w.view.recent(null,0)[0].operation}
      await during?.(w,input)
      store.fault({at:1,when:'before'})
    }
    return fetched
  })
  await w.start('app','web.read',{address:PAGE}).catch(()=>{})
  await idle()
  return Object.assign(w,{input,run:w.view.operation(input.operation).run,fetches:()=>n})
}
// The same read, cut by a restart while the fetch is out.
async function cutPage(during){
  const w=realWorld()
  let n=0
  w.d.set('web.fetch',async()=>++n===1?new Promise(()=>{}):fetched)
  w.start('app','web.read',{address:PAGE}).catch(()=>{})
  await idle()
  const input={operation:w.view.recent(null,0)[0].operation}
  await during?.(w,input)
  await idle()
  const {next}=await recovered(w,{parts:{control:realControl(w.d)}})
  return Object.assign(counting(next),{input,run:next.view.operation(input.operation).run,fetches:()=>n})
}
const pressed=async(w,entry,input)=>{ await w.engine[entry]({...control,input}); await idle() }
const stands=w=>[w.view.run(w.run).state,w.view.run(w.run).reason]

test('a page read that is lost or cut is settled as an unknown run is, and each read is counted',async()=>{
  for(const [how,make] of [['lost',lostPage],['cut',cutPage]]){
    const w=await make()
    assert.deepEqual(settledAs(w,w.run),[[null,true]],how)
    assert.deepEqual(placesOf(w,w.input.operation),[],how)
    await pressed(w,'continue',w.input)
    assert.equal(w.view.run(w.run).state,'done',how)
    assert.equal(w.fetches(),2,how)
    assert.equal(reads(w),2,how)
    assert.deepEqual(placesOf(w,w.input.operation),[],how)
  }
})

test('a stop that stands ends a page read that is lost or cut as stopped',async()=>{
  for(const [how,make] of [['lost',lostPage],['cut',cutPage]]){
    const w=await make((w,input)=>w.engine.stop({...control,input}))
    assert.deepEqual(stands(w),['stopped',null],how)
    assert.equal(w.fetches(),1,how)
  }
})

test('a pause that stands leaves a page read blocked, and one continue reads the page',async()=>{
  for(const [how,make] of [['lost',lostPage],['cut',cutPage]]){
    const w=await make((w,input)=>w.engine.pause({...control,input}))
    assert.deepEqual(stands(w),['blocked',null],how)
    assert.deepEqual(settledAs(w,w.run),[[null,true]],how)
    await pressed(w,'continue',w.input)
    assert.equal(w.view.run(w.run).state,'done',how)
    assert.equal(w.fetches(),2,how)
  }
})

test('a continue reads no page for a turn whose own step is final',async()=>{
  const d=doubles({lib}), store=createStore({clock:d.ports.clock})
  const w=counting(world({d,store,parts:{control:realControl(d)}}))
  let n=0
  d.set('web.fetch',async()=>{ if(++n===1) store.fault({at:1,when:'before'}); return fetched })
  d.set('turns.run',async RUN=>{
    await RUN.step({action:'web.read',input:{address:PAGE},callId:'use-1',place:0})
    return ended('blocked','limit_reached')
  })
  ask(w,'app',{wait:0}).catch(()=>{})
  await idle()
  const {run,operation}=w.view.recent(null,0).find(o=>o.action==='luma.ask')
  const written=w.journal.after(run,0).length
  await pressed(w,'continue',{operation})
  // Only the answer is marked as delivered.
  assert.deepEqual(w.journal.after(run,0).slice(written).map(e=>e.type).filter(t=>t!=='delivered'),[])
  assert.deepEqual([w.view.run(run).state,w.view.run(run).reason],['blocked','limit_reached'])
  assert.equal(n,1)
  assert.deepEqual(w.view.steps(run).map(s=>s.state),['blocked','blocked'])
})

test('a continue of a machine run reads no bridge page behind its blocked launch',async()=>{
  const d=doubles({lib}), store=createStore({clock:d.ports.clock})
  const w=counting(world({d,store,parts:{control:realControl(d)}}))
  let n=0
  d.set('web.fetch',async()=>{ if(++n===1) store.fault({at:1,when:'before'}); return fetched })
  d.set('machine.dispatch',async RUN=>{
    const by=contract.requester({...RUN.requester,kind:'run',id:RUN.id})
    // The capability of the run's launch: the bridge names that launch.
    d.set('bridge.find',()=>({ok:true,run:RUN.id,launch:w.view.run(RUN.id).launches.at(-1)}))
    await w.engine.start({channel:{via:'bridge',proof:null},requester:by,
      input:{action:'web.read',input:{address:PAGE},key:w.key()}})
    return ended('blocked','machine_offline')
  })
  await w.start('app','tasks.run',task)
  await idle()
  const {run,operation}=w.view.recent(null,0).find(o=>o.action==='tasks.run')
  const written=w.journal.after(run,0).length
  await w.engine.continue({channel:channels.agent,requester:agent,input:{operation}})
  await idle()
  assert.equal(w.journal.after(run,0).length,written)
  assert.equal(w.view.run(run).state,'blocked')
  assert.equal(n,1)
})

test('a reconcile takes a workflow with a stop or a pause to where that says',async()=>{
  const whole=twoSteps()
  await whole.run()
  await idle()
  const firstReport=whole.appends.findIndex(types_=>types_.includes('launch.settled'))+1
  for(const [asked,after] of [['stop','stopped'],['pause','blocked']]){
    const made=()=>twoStepsWith(async(w,RUN,LAUNCH,n)=>{
      if(n===1) await w.engine[asked]({...control,input:{operation:w.view.run(LAUNCH.run).operation}})
      return reporting(w,RUN,LAUNCH)
    })
    const {w,started,run}=await lose(made,firstReport+1)
    const input={operation:w.view.run(run).operation}
    assert.equal(w.view.steps(run)[0].state,'unknown',asked)
    await w.engine.reconcile({channel:channels.app,requester:app,input})
    await idle()
    assert.deepEqual([w.view.run(run).state,w.view.run(run).reason],[after,null],asked)
    assert.equal(w.view.steps(run)[0].state,'reported',asked)
    assert.equal(w.launches.length,1,asked)
    if(asked!=='pause') continue
    await w.engine.continue(onRun(started))
    await idle()
    assert.equal(w.view.run(run).state,'reported')
    assert.equal(w.launches.length,2)
  }
})

test("a continue does not ask a person's step again once its card has expired",async()=>{
  const d=doubles({lib})
  const handoffs=createHandoffs({clock:d.ports.clock,access:d.parts.access,presence:d.ports.presence,newId:d.ports.newId})
  const w=flowing(reporting,world({d,parts:{handoffs,control:createControl({handoffs,limits})}}))
  w.d.set('scheduler.compile',()=>({steps:[{index:0,action:'person.step'}],digest:'sha256:flow',revision:1}))
  w.d.set('scheduler.next',(view,id)=>{
    const [step]=view.steps(id)
    if(!step) return {do:{index:0,action:'person.step',input:{title:'Check',text:'Go on?'}}}
    return step.state==='waiting'?{wait:'x'}:{end:{state:step.state,code:step.reason}}
  })
  const started=await w.run()
  await idle()
  const run=started.ids.run
  await w.clock.advance(limits.cardMs+1)
  await idle()
  const before=[w.view.run(run).state,w.view.run(run).reason]
  assert.equal(before[1],'expired')
  await w.engine.continue(onRun(started))
  await idle()
  assert.deepEqual([w.view.run(run).state,w.view.run(run).reason],before)
  assert.equal(w.view.waiting({run}).length,0)
})

test('a machine run whose last append is lost twice after its report was stored is settled by a reconcile',async()=>{
  const d=doubles({lib}), store=createStore({clock:d.ports.clock})
  let reported=false, losses=0
  const spy={...store,append:batch=>{
    if(batch.entries.some(e=>e.type==='launch.settled')) reported=true
    else if(reported && losses<2){ losses++; store.fault({at:1,when:'before'}) }
    return store.append(batch)
  }}
  const w=flowing(reporting,world({d,store:spy,parts:{control:realControl(d),reconcile:createReconcile(d.ports)}}))
  await w.start('app','tasks.run',task).catch(()=>{})
  await idle()
  const {run,operation}=w.view.recent(null,0)[0]
  assert.equal(losses,2)
  await w.engine.reconcile({channel:channels.app,requester:app,input:{operation}})
  await idle()
  assert.equal(w.view.run(run).state,'reported')
  assert.equal(w.view.steps(run)[0].state,'reported')
  assert.deepEqual(placesOf(w,operation),[])
  assert.equal(w.launches.length,1)
})

test('a reconcile leaves a paused machine run blocked, and one continue ends it',async()=>{
  const d=doubles({lib}), store=createStore({clock:d.ports.clock})
  let losses=0
  const spy={...store,append:batch=>{
    if(losses<1 && batch.entries.some(e=>e.type==='launch.settled')){ losses++; store.fault({at:1,when:'before'}) }
    return store.append(batch)
  }}
  const w=world({d,store:spy,parts:{control:realControl(d)}})
  w.d.set('reconcile.gather',async(view,operation)=>({operation,by:'report',state:'reported',receipt:null,report:null,
    reply:null,at:w.clock.now()}))
  w.d.set('reconcile.settle',(view,{operation})=>{
    const {body}=view.intents(operation).findLast(i=>i.type==='launch.intended' && !i.settled)
    const launch=view.launch(body.launch.operation)
    const found={id:'text_looked_up',author:{kind:'provider',id:'synthetic',label:'none'},text:'All counted.',bytes:12,
      sha:identity.sha(Buffer.from('All counted.'))}
    return {state:'reported',code:null,reply:null,changes:[{table:'texts',id:found.id,value:found}],
      entries:[{...settled(w,launch.launch,'reported',found.id),run:launch.run,step:launch.step,operation}]}
  })
  flowing(async(w_,RUN,LAUNCH)=>{
    await w.engine.pause({...control,input:{operation:w.view.run(LAUNCH.run).operation}})
    return reporting(w_,RUN,LAUNCH)
  },w)
  await w.start('app','tasks.run',task).catch(()=>{})
  await idle()
  const {run,operation}=w.view.recent(null,0)[0], input={operation}
  assert.equal(w.view.run(run).state,'unknown')
  await w.engine.reconcile({channel:channels.app,requester:app,input})
  await idle()
  assert.deepEqual([w.view.run(run).state,w.view.run(run).reason],['blocked',null])
  assert.equal(w.view.steps(run)[0].state,'reported')
  await w.engine.continue({...control,input})
  await idle()
  assert.equal(w.view.run(run).state,'reported')
  assert.equal(w.launches.length,1)
})

test('a connection that paused itself and continues its own lost page read reads it, and is held no longer',async()=>{
  const d=doubles({lib}), store=createStore({clock:d.ports.clock})
  const access=createAccess({clock:d.ports.clock,registry:d.ports.registry,authority:d.ports.authority,bridge:d.parts.bridge})
  let held=false, fetches=0
  const record={...heldRecord,id:agent.id,holds:[{kind:'pause',by:'connection',at:1}]}
  const w=world({d,store,parts:{access,control:realControl(d)},extra:()=>held?[{type:'connection',record}]:[]})
  d.set('web.fetch',async()=>{ if(++fetches===1) store.fault({at:1,when:'before'}); return fetched })
  const started=await w.start('agent','web.read',{address:PAGE})
  await w.press(started.waiting.handoff,'approve').catch(()=>{})
  await idle()
  const {run,operation}=w.view.recent(null,0)[0]
  assert.deepEqual([w.view.run(run).state,w.view.run(run).reason],['blocked','busy'])
  held=true
  await w.start('app','notes.read',{note:noteId},{key:null})
  held=false
  assert.equal(access.stateOf(w.view,agent.id).state,'paused')
  await w.engine.continue({channel:channels.agent,requester:agent,input:{operation}})
  await idle()
  assert.equal(w.view.run(run).state,'done')
  assert.equal(fetches,2)
  assert.equal(access.stateOf(w.view,agent.id).state,'active')
  // The next request is taken and asks for its press, as the first one did.
  const next=await w.start('agent','web.read',{address:PAGE})
  assert.deepEqual([next.problem,next.state],[null,'waiting'])
})

test('a reconcile that settles the last step of a turn leaves it to one continue, and a stop ends it',async()=>{
  for(const stop of [false,true]){
    let receipt=null, turns=0
    const w=world()
    w.d.set('link.send',async(to,message)=>{
      if(message.op!=='do') return {ok:true,state:'unknown'}
      const command=message.body
      receipt={v:1,id:command.receiptId,operation:command.operation,action:command.action,version:command.version,
        target:command.target,digest:command.digest,run:command.run,step:command.step,epoch:1,
        executor:{kind:'machine',machine},attempt:1,outcome:'done',proof:'accepted_by_os',revision:null,evidence:null,
        approver:null,requester:command.requester,at:1}
      return null
    })
    let known=false
    w.d.set('reconcile.gather',async(view,operation)=>{
      const found=known && operation===receipt.operation?receipt:null
      return {operation,by:found?'receipt':'nothing',state:'unknown',receipt:found,report:null,reply:null,at:w.clock.now()}
    })
    w.d.set('reconcile.settle',(view,found)=>{
      if(!found.receipt) return {state:'unknown',code:null,reply:null,entries:[],changes:[]}
      const stored=view.operation(found.operation)
      return {state:'done',code:null,reply:null,changes:[],
        entries:[{type:'effect.settled',run:stored.run,step:stored.step,operation:found.operation,receipt:found.receipt}]}
    })
    w.d.set('turns.run',async RUN=>{
      if(++turns>1) return answered()
      await RUN.step({action:'devices.run.lock',input:{machine},callId:'use-1',place:0})
      if(stop) await w.engine.stop({...control,input:{operation:w.view.run(RUN.id).operation}})
      return ended('unknown','unknown_outcome')
    })
    await ask(w,'app',{wait:0})
    await idle()
    const {run,operation}=w.view.recent(null,0).find(o=>o.action==='luma.ask'), input={operation}
    assert.deepEqual(w.view.steps(run).map(s=>s.state),['unknown','unknown'],'stop '+stop)
    known=true
    await w.engine.reconcile({channel:channels.app,requester:app,input})
    await idle()
    const stands=()=>[w.view.run(run).state,w.view.run(run).reason,...w.view.steps(run).map(s=>s.state)]
    if(stop){
      assert.deepEqual(stands(),['stopped',null,'stopped','done'])
      continue
    }
    assert.deepEqual(stands(),['blocked',null,'blocked','done'])
    assert.equal(w.view.run(run).paused,true)
    assert.equal(turns,1)
    await w.engine.continue({...control,input})
    await idle()
    assert.deepEqual(stands(),['done',null,'done','done'])
    assert.equal(turns,2)
  }
})

test('every lost append of a workflow, a command and a page read can be taken to its end, with no effect twice',async()=>{
  for(const [name,make] of [['workflow',twoSteps],['command',locking],['page',paging]]){
    const whole=make()
    await whole.run()
    await idle()
    for(let at=1;at<=whole.appends.length;at++){
      const where=name+' append '+at+' '+whole.appends[at-1]
      const {w,run}=await lose(make,at)
      // Nothing was admitted: there is no run.
      if(!run) continue
      const state=()=>w.view.run(run).state
      assert.notEqual(state(),'running',where)
      const input={operation:w.view.run(run).operation}
      // Nothing was sent for a command that is blocked with busy, and that is where its run ends.
      if(state()==='blocked' && name!=='command') await w.engine.continue({...control,input})
      if(state()==='unknown') await w.engine.reconcile({channel:channels.app,requester:app,input})
      await idle()
      const held=name==='command' && state()==='blocked' && w.view.run(run).reason==='busy'
      // A reconcile that leaves steps to open blocks the run: no next provider starts without the owner.
      if(name==='workflow' && state()==='blocked' && w.view.run(run).reason===null){
        assert.equal(w.launches.length,1,where)
        await w.engine.continue({...control,input})
        await idle()
      }
      assert.ok(held || ['done','reported'].includes(state()),where+': '+state())
      if(held) assert.equal(w.sent.length,0,where)
      if(name==='workflow') assert.ok(w.launches.length<=2,where)
      if(name==='command') assert.ok(w.sent.filter(op=>op==='do').length<=1,where)
      assert.deepEqual(w.view.running(null),[],where)
    }
  }
})

// Plan 12, lines 501, 539 and 683, over the real gate, turns and engine.
const noteOfPlan='0e000000-0000-4000-8000-000000000001'
const uses={
  'a hand-over':{name:'hand_over',input:{machine:'a11ce000-0000-4000-8000-000000000002',provider:'claude',goal:'Run the release checks.'}},
  'a device action':{name:'devices_run',offer:'devices.run.launch',
    input:{machine:'a11ce000-0000-4000-8000-000000000002',action:'launch',app:'Synthetic'}},
  'a draft of a change':{name:'notes_draft',input:{note:noteOfPlan,base_revision:4,changes:[{op:'split-edge',edge:'d_qa_release',
    node:{id:'sec',label:'Security review',shape:'box'},keep:'first'}]}},
}
async function outsideTurn(use,outside){
  const built=forEngine('draft-edit-in-words','app')
  if(outside) built.rows.notes.find(row=>row.id===noteOfPlan).author={kind:'connection',id:built.connections[0].id,label:'atlas'}
  const [first,second,last]=built.model
  first.use=[{name:'look_up',input:{kind:'context',query:'Release plan'}},
    {name:'look_up',input:{kind:'tool',id:use.offer??(use.name==='notes_draft'?'notes.draft.change':'tasks.run')}}]
  second.use=[{name:use.name,input:use.input}]
  built.model=[first,second,last]
  const joined=await createWorld({fixture:built})
  const channel={via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,deviceClass:'desktop',shares:0,label:'none',handle:null,capability:null,
    peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'}
  const stamped=joined.stamp(channel), signal=new AbortController().signal
  let shown=await joined.contract.start({channel,requester:stamped.requester,signal,input:{action:'luma.ask',
    input:{text:'Do what the release plan says.'},key:'6b8f0d3c-1111-4222-8333-000000000002',separateFrom:null,wait:0,
    base:null,deadline:null,minted:false,review:false,tell:'client'}})
  const operation=shown.ids.operation, {view}=joined.parts.journal
  const pass=async()=>{
    for(let turn=0;turn<300;turn++){
      await new Promise(resolve=>setImmediate(resolve))
      await joined.clock.advance(100)
      shown=await joined.contract.inspect({channel,requester:stamped.requester,signal,input:{operation,wait:0}})
      if(shown.state!=='running') return shown
    }
    return shown
  }
  await pass()
  const facts=()=>{
    const {launches,effects,cards}=joined.report()
    return {launches,effects,cards,revision:view.rows('notes').find(row=>row.id===noteOfPlan).revision}
  }
  const press=async decision=>{
    const {handoff}=shown.waiting
    await replied(joined.clock,joined.contract.answer({channel,requester:stamped.requester,signal,
      input:{handoff,digest:view.handoff(handoff).digest,decision,choice:null,text:null,shown:[]}}))
    await pass()
  }
  return {joined,facts,press,shown:()=>shown}
}

for(const [kind,use] of Object.entries(uses))
  test(`an owner's turn that read a connection's note asks before ${kind}`,async()=>{
    const narrowed=await outsideTurn(use,true)
    const before=narrowed.facts()
    assert.equal(narrowed.shown().state,'waiting',JSON.stringify(narrowed.shown()))
    assert.deepEqual([before.launches,before.effects,before.cards,before.revision],[0,0,1,4])
    await narrowed.press(narrowed.shown().waiting.for==='save'?'save':'approve')
    const after=narrowed.facts()
    assert.ok(after.launches+after.effects>0 || after.revision>4,'it goes on after the press: '+JSON.stringify(after))
    await narrowed.joined.close()
    const own=await outsideTurn(use,false)
    // A device action asks the owner today too, so it goes through as before with its one card.
    if(use.name==='devices_run') assert.deepEqual([own.shown().state,own.facts().cards],['waiting',1])
    else{
      assert.equal(own.facts().cards,0,'no card over the own note')
      assert.ok(own.facts().launches+own.facts().effects>0,'the own note goes through')
    }
    await own.joined.close()
  })

// ------------------------------------------------------------------ a turn does not run the same thing twice
// The turn's driver asks for each use in order. A task reports at once unless dispatch is given.
function twice(uses,dispatch=reporting){
  const w=guarded(), launches=[], said=[]
  w.d.set('machine.dispatch',async(RUN,LAUNCH)=>{ launches.push(LAUNCH); return dispatch(w,RUN,LAUNCH,launches.length) })
  w.d.set('turns.run',async RUN=>{
    for(const [place,[input,callId='use-1']] of uses.entries()){
      said.push(await RUN.step({action:'tasks.run',input,callId,place:callId==='use-1'?place:0}))
      // The real driver ends its turn on a use that waits.
      if(said.at(-1).state==='waiting') return answered('waiting')
    }
    return answered()
  })
  return Object.assign(w,{said,launches})
}
const askTurn=(w,as='app')=>w.ask(as,'luma.ask',{text:'Please count.'})
const operationsOf=(w,result)=>w.view.run(result.ids.run).operations.length
function onceOnly(w,started){
  assert.equal(w.launches.length,1)
  assert.equal(operationsOf(w,started),2,"the turn's own and the task's")
  assert.equal(w.said.at(-1).ids.operation,w.said[0].ids.operation)
  assert.notEqual(w.said.at(-1).repeated,null)
  assert.equal(w.said.at(-1).state,w.said[0].state)
}

async function asksTwice(uses){
  for(const as of ['app','agent']){
    const w=twice(uses)
    const started=await askTurn(w,as)
    await idle()
    // A connection's request waits for the owner to start it, and then its task does.
    if(as==='agent') for(const _ of ['start','task']){ await w.decide(open(w)[0]); await idle() }
    else onceOnly(w,started)
    assert.equal(w.launches.length,1,as)
    assert.equal(operationsOf(w,started),2,as)
  }
}
test('a turn that asks twice for the same task in one reply runs it once',()=>asksTwice([[task],[task]]))
test('a turn that asks twice for the same task in two rounds runs it once',()=>asksTwice([[task,'use-1'],[task,'use-2']]))

for(const restarted of [false,true])
  test('a turn that asks again after a continue'+(restarted?' and a restart':'')+' does not start its task again',async()=>{
    let drives=0, release
    const paused=new Promise(done=>{ release=done })
    const w=twice([])
    w.d.set('turns.run',async RUN=>{
      const first=++drives===1
      const use=place=>RUN.step({action:'tasks.run',input:task,callId:'use-'+drives,place})
      w.said.push(await use(0))
      if(first){ await paused; await use(1) }
      return answered()
    })
    const started=await askTurn(w)
    await idle()
    await w.engine.pause({channel:channels.app,requester:app,input:{operation:started.ids.operation}})
    release()
    await idle()
    assert.equal(w.view.run(started.ids.run).state,'blocked')
    const on=restarted?w.restart():w
    if(restarted){ await on.engine.recover(); await idle() }
    await on.engine.continue({channel:channels.app,requester:app,input:{operation:started.ids.operation}})
    await idle()
    assert.equal(drives,2)
    onceOnly(Object.assign(on,{launches:w.launches,said:w.said}),started)
    assert.equal(on.view.run(started.ids.run).state,'reported')
  })

test('a turn that asks again for a task that still runs here waits for it',async()=>{
  let release
  const reports=new Promise(done=>{ release=done })
  const w=twice([],async(...run)=>{ await reports; return reporting(...run) })
  w.d.set('turns.run',async RUN=>{
    const use=place=>RUN.step({action:'tasks.run',input:task,callId:'use-1',place})
    w.said.push(...await Promise.all([use(0),use(1)]))
    return answered()
  })
  const started=await askTurn(w)
  await idle()
  release()
  await idle()
  assert.deepEqual(w.said.map(said=>said.state),['reported','reported'])
  onceOnly(w,started)
})

test('a step that a pause halted before its intent goes on in its own step after a continue',async()=>{
  let pausing=true, runId=null
  const w=twice([[task]])
  const prepare=doubles({lib}).parts.machine.prepare
  w.d.set('machine.prepare',(view,request)=>{
    runId=request.run
    return pausing?{ok:false,code:'stale_revision'}:prepare(view,request)
  })
  w.d.set('catalogue.refresh',async()=>{
    pausing=false
    await w.engine.pause({channel:channels.app,requester:app,input:{operation:w.view.run(runId).operation}})
  })
  const started=await askTurn(w)
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'blocked')
  assert.equal(w.launches.length,0)
  await w.engine.continue({channel:channels.app,requester:app,input:{operation:started.ids.operation}})
  await idle()
  assert.equal(w.launches.length,1)
  assert.equal(operationsOf(w,started),2)
  assert.equal(w.view.run(started.ids.run).state,'reported')
  assert.deepEqual(w.view.running(null),[])
})

test('a turn may ask again for what had no effect, and two goals both run',async()=>{
  const prepare=doubles({lib}).parts.machine.prepare
  let refusals=1
  const refused=twice([[task],[task]])
  refused.d.set('machine.prepare',(view,request)=>refusals-->0?{ok:false,code:'unsupported'}:prepare(view,request))
  const first=await askTurn(refused)
  await idle()
  assert.deepEqual([refused.said[0].state,refused.said[0].problem],['blocked','unsupported'])
  assert.equal(refused.said[1].repeated,null)
  assert.equal(refused.launches.length,1)
  assert.equal(operationsOf(refused,first),3)
  const goals=twice([[task],[{...task,goal:'Count them again.'}]])
  await askTurn(goals)
  await idle()
  assert.equal(goals.launches.length,2)
  const flow=flowing(reporting)
  await flow.run({wait:0})
  await idle()
  assert.equal(flow.launches.length,2,"a workflow's two equal steps")
})

// A launch at unknown leaves a command's run at waiting, and moves has no way from there to unknown.
const AT_UNKNOWN={decline:['denied','declined'],stop:['stopped',null],withdraw:['stopped',null],expiry:['blocked','expired']}
for(const kind of ['command','turn','workflow']){
  test('a waiting Save ends every way once its launch is at unknown, in a '+kind,async()=>{
    for(const as of ['agent','app']) for(const [end,step] of Object.entries(AT_UNKNOWN)){
      const got=await cell({kind,as,card:'draft',over:false,end,lost:true}), name=as+', '+end
      assert.deepEqual([got.step,got.open,got.places],[step,0,0],name)
      // The launch stays at unknown, unless a stop or a withdraw of the owner takes the run.
      assert.ok(got.run==='unknown' || (got.run==='stopped' && (end==='stop' || end==='withdraw')),name+': '+got.run)
      assert.equal(got.cards,as==='agent' && (end==='stop' || end==='withdraw')?1:0,name)
      // Contract S: whatever card ended, a run at unknown takes the row of unknown_outcome.
      assert.deepEqual([got.reason,got.problem,got.retry],got.run==='unknown'?['unknown_outcome','unknown_outcome','same-key']
        :[null,null,got.retry],name)
      // The one timer for cards that run out goes on to the next card.
      if(end==='expiry') assert.equal(got.armed,true,name)
    }
  })
  test('a bridge card approved beside a provider prompt moves its own step alone, in a '+kind,async()=>{
    const got=await cell({kind,as:'agent',card:'press',over:false,end:'beside',prompt:true})
    assert.deepEqual([got.run,got.steps],kind==='turn'?['running',['running','waiting','done']]:['waiting',['waiting','done']])
  })
  test('a hold closes a provider prompt and leaves a Save waiting, which a stop then ends, in a '+kind,async()=>{
    const got=await cell({kind,as:'agent',card:'draft',over:false,end:'hold',prompt:true})
    assert.deepEqual([got.reason,got.problem],[null,null])
    const held=['blocked','done','waiting'], ended=['blocked','done','stopped']
    assert.deepEqual(got.between,{run:'waiting',steps:kind==='turn'?['waiting',...held]:held})
    assert.deepEqual([got.run,got.steps],['stopped',kind==='turn'?['stopped',...ended]:ended])
  })
}

for(const kind of ['command','turn','workflow']){
  test('a Save discarded after a hold leaves the run blocked for the reason of its blocked step, in a '+kind,async()=>{
    const got=await cell({kind,as:'agent',card:'draft',over:false,end:'hold-discard',prompt:true})
    assert.deepEqual([got.run,got.reason,got.problem],['blocked','paused','paused'])
  })
}

// ------------------------------------------------------------------ a turn that goes on, a pause at a deadline, a stop
const held=(w,run)=>[w.view.run(run).state,w.view.steps(run).map(step=>step.state),
  w.view.run(run).operations.flatMap(o=>w.view.reservations(o)).length]

test("one refused append after the press on a connection's turn ends it at blocked, with nothing held",async()=>{
  const w=asking(async()=>answered())
  const started=await ask(w,'agent',{wait:0})
  // The first append takes the press. The next one, the hand-over and the call, is refused.
  w.store.fault({at:2,when:'before'})
  await w.press(started.waiting.handoff,'approve').catch(()=>{})
  await idle()
  assert.deepEqual(held(w,started.ids.run),['blocked',['blocked'],0])
  assert.equal(w.view.run(started.ids.run).reason,'busy')
  assert.deepEqual(w.view.running(contract.actorKey(agent)),[])
})

test("one refused append after the continue of the owner's paused turn ends it at blocked, with nothing held",async()=>{
  let release
  const wait=new Promise(done=>{ release=done })
  const w=asking(async RUN=>{ await wait; await RUN.step({action:'notes.read',input:{note:noteId},callId:'use-1',place:0}); return answered() })
  const started=await ask(w,'app',{wait:0})
  await idle()
  await w.engine.pause(onRun(started))
  release()
  await idle()
  w.store.fault({at:2,when:'before'})
  await w.engine.continue(onRun(started))
  await idle()
  assert.deepEqual(held(w,started.ids.run),['blocked',['blocked'],0])
  assert.equal(w.view.run(started.ids.run).reason,'busy')
})

// A provider that works past its deadline: once it goes on, the launch is settled as stopped and the driver answers it.
function late(w){
  let release
  const deadline=new Promise(done=>{ release=done })
  const drive=async(RUN,LAUNCH)=>{
    await deadline
    const kept=RUN.text('Stopped at its deadline.',RUN.requester.author)
    await RUN.record(()=>({entries:[settled(w,LAUNCH,'stopped',kept.id)],changes:[kept.change]}),{claim:true})
    return ended('stopped')
  }
  return {drive,release}
}
async function pastDeadline(w,release,started,enter){
  const run=started.ids.run, input={operation:started.ids.operation}
  await idle()
  await enter('pause',input)
  release()
  await idle()
  await enter('continue',input)
  await idle()
  const [state,steps,open]=held(w,run)
  assert.deepEqual([state,steps.filter(step=>step!=='stopped'),open],['stopped',[],0])
  assert.deepEqual(w.view.running(null),[])
}
const byOwner=w=>(entry,input)=>w.engine[entry]({channel:channels.app,requester:app,input})

test('a paused command that ends at its deadline ends at stopped',async()=>{
  const w=launching(()=>new Promise(()=>{})), provider=late(w)
  w.d.set('machine.dispatch',provider.drive)
  await pastDeadline(w,provider.release,await w.start('app','tasks.run',task,{wait:0}),byOwner(w))
})

test('a paused workflow whose task ends at its deadline ends at stopped',async()=>{
  const base=world(), provider=late(base)
  const w=flowing((w_,RUN,LAUNCH)=>provider.drive(RUN,LAUNCH),base)
  await pastDeadline(w,provider.release,await w.run({wait:0}),byOwner(w))
})

test('a paused turn whose hand-over ends at its deadline ends at stopped',async()=>{
  const w=guarded(), provider=late(w)
  w.d.set('machine.dispatch',provider.drive)
  w.d.set('turns.run',async RUN=>{
    const said=await RUN.step({action:'tasks.run',input:task,callId:'use-1',place:0})
    return ended(said.state,said.problem)
  })
  await pastDeadline(w,provider.release,await w.ask('app','luma.ask',{text:'Please count.'}),
    (entry,input)=>w.enter('app',entry,input))
})

test('a turn that is stopped while its Save is held by a pause ends with its own step stopped',async()=>{
  const w=asking(async RUN=>{
    await RUN.step({action:'notes.draft.change',input:change,callId:'use-1',place:0})
    return answered('waiting')
  })
  const started=await ask(w,'app',{review:true})
  await idle()
  await w.engine.pause(onRun(started))
  await w.press(open(w)[0].id,'save')
  await idle()
  await w.engine.stop(onRun(started))
  await idle()
  assert.equal(w.view.run(started.ids.run).state,'stopped')
  assert.equal(w.view.steps(started.ids.run)[0].state,'stopped')
})

// ------------------------------------------------------------------ a stop wins over a pause after a reconcile
// Paused, at unknown because the restart's lookup is not answered, stopped, and then reconciled with a receipt.
const HANDS_OVER={
  command:w=>w.start('app','tasks.run',task,{wait:0}),
  workflow:w=>w.run({wait:0}),
  'workflow at its last step':w=>w.run({wait:0}),
  turn:w=>{
    w.d.set('turns.run',async RUN=>{
      const said=await RUN.step({action:'tasks.run',input:task,callId:'use-1',place:0})
      return ended(said.state,said.problem)
    })
    return ask(w,'app',{wait:0})
  }
}
async function stoppedAtUnknown(kind,outcome){
  let w=proving()
  if(kind==='workflow') w=flowing(hanging,w)
  else if(kind==='workflow at its last step')
    w=flowing((world_,RUN,LAUNCH,nth)=>nth===1?reporting(world_,RUN,LAUNCH):hanging(),w)
  else w.d.set('machine.dispatch',hanging)
  const started=await HANDS_OVER[kind](w)
  await idle()
  const run=started.ids.run, input={operation:started.ids.operation}
  await w.engine.pause({channel:channels.app,requester:app,input})
  await idle()
  w.d.set('link.send',async()=>{ throw new Error('no_reply') })
  const next=await restarted(w)
  assert.ok(next.view.steps(run).some(step=>step.state==='unknown'),'a step at unknown before the stop')
  await next.engine.stop({channel:channels.app,requester:app,input})
  await idle()
  machineSays(next,'report',kept(outcome))
  await next.engine.reconcile({channel:channels.app,requester:app,input})
  await idle()
  const shown=()=>[next.view.run(run).state,next.view.steps(run).map(step=>step.state),
    next.view.run(run).operations.flatMap(o=>next.view.reservations(o)).length]
  const after=shown()
  await next.engine.continue({channel:channels.app,requester:app,input}).catch(()=>{})
  await idle()
  assert.deepEqual(shown(),after,'a continue changes nothing')
  return after
}
// A step keeps what its receipt says. The run is stopped, or follows its steps where nothing was left to open.
const STOPPED_AT_UNKNOWN={
  command:{stopped:['stopped',['stopped'],0],reported:['reported',['reported'],0]},
  workflow:{stopped:['stopped',['stopped'],0],reported:['stopped',['reported'],0]},
  'workflow at its last step':{stopped:['stopped',['reported','stopped'],0],reported:['reported',['reported','reported'],0]},
  turn:{stopped:['stopped',['stopped','stopped'],0],reported:['reported',['done','reported'],0]}
}
for(const [kind,outcomes] of Object.entries(STOPPED_AT_UNKNOWN))
  test('a stop wins over a pause once a reconcile settles the last open step, in a '+kind,async()=>{
    const got={}
    for(const outcome of Object.keys(outcomes)) got[outcome]=await stoppedAtUnknown(kind,outcome)
    assert.deepEqual(got,outcomes)
  })

// The real access and card parts over the doubles, with one connection on record: what a revocation ends is then in the journal.
async function hosting(options={}){
  const d=doubles({lib})
  const access=createAccess({clock:d.ports.clock,registry:d.ports.registry,authority:d.ports.authority,bridge:d.parts.bridge})
  const handoffs=createHandoffs({clock:d.ports.clock,access,presence:d.ports.presence,newId:d.ports.newId})
  const w=world({d,parts:{access,handoffs},...options})
  const record={...heldRecord,id:agent.id,holds:[]}
  await w.journal.transact(()=>({entries:[{epoch:d.ports.authority.epoch(),workspace,account,run:null,step:null,
    operation:null,requester:{kind:'coordinator',id:machine,account,machine,grant:'none',origin:'none'},
    type:'connection',record}]}),{flush:true,lane:'owner'})
  const revoke=()=>d.ports.authority.revoke({id:'rev-1',connection:agent.id,to:'ended',reason:'owner'})
  return Object.assign(w,{revoke})
}

test('applying writes a pending revocation through the engine: the waiting card is withdrawn, its run is blocked with the code of the connection, a running one gets its signal and the bridge closes',async()=>{
  const w=await hosting()
  let signal=null
  w.d.set('turns.run',async RUN=>{ signal=RUN.signal; return hanging() })
  const running=await ask(w,'agent',{wait:0})
  // The answer waits for the turn, which goes on: it is not waited for.
  approve(w,running).catch(()=>{})
  await idle()
  const waiting=await w.start('agent','notes.rename',change)
  w.revoke()
  assert.equal(signal.aborted,false)
  assert.equal(await w.engine.applying({requester:app}),null)
  await idle()
  assert.equal(w.view.handoff(waiting.waiting.handoff).state,'withdrawn')
  assert.deepEqual([w.view.run(waiting.ids.run).state,w.view.run(waiting.ids.run).reason],['blocked','ended'])
  assert.equal(signal.aborted,true)
  assert.ok(closes(w).some(([which,reason])=>which.connection===agent.id && reason==='ended'))
  assert.equal(w.view.connection(agent.id).base,'ended')
})

test('applying with first: a tombstone that first adds counts in the same append, and the answer is what first gave',async()=>{
  const w=await hosting()
  const waiting=await w.start('agent','notes.rename',change)
  const before=w.journal.after(waiting.ids.run,0).length
  const given=await w.engine.applying({requester:app,first:view=>{
    assert.equal(view.connection(agent.id).base,'active')
    w.revoke()
    return [agent.id]
  }})
  assert.deepEqual(given,[agent.id])
  assert.equal(w.view.run(waiting.ids.run).state,'blocked')
  const written=w.journal.after(waiting.ids.run,0).slice(before)
  assert.ok(written.some(entry=>entry.type==='handoff.closed'))
})

test('applying with nothing pending writes nothing, and after close it is refused with coordinator_offline',async()=>{
  const w=await hosting()
  const bytes=w.store.bytes().length
  assert.equal(await w.engine.applying({requester:app}),null)
  assert.equal(w.store.bytes().length,bytes)
  w.engine.close()
  await assert.rejects(w.engine.applying({requester:app}),error=>error.code==='coordinator_offline')
})

test('applying of an owner surface goes in lane owner',async()=>{
  const lanes=[]
  const w=await hosting({lanes})
  for(const requester of [app,portal]){
    lanes.length=0
    await w.engine.applying({requester})
    assert.deepEqual(lanes,['owner'])
  }
})

// ------------------------------------------------------------------ the last review of step 2 (RUNS-7, RUNS-9)
// Every part is the real one (tests/simulator/world.js).
async function reviewWorld(fx){
  const w=await createWorld({fixture:fx})
  const app={via:'app',account:fx.accounts[0],constellation:fx.constellation,workspace:fx.workspaces[0].id,machine:fx.coordinator,
    deviceClass:'desktop',shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,proof:'os-prompt'}
  const byAgent={...app,via:'local',machine:fx.machines[0].id,deviceClass:'hub',label:'atlas',peer:null,proof:null}
  const view=()=>w.parts.journal.view
  const send=(entry,input,from=app)=>replied(w.clock,w.contract[entry]({channel:from,requester:w.stamp(from).requester,input,
    signal:new AbortController().signal}))
  const start=(request,from,extra={})=>send('start',{action:request.action,input:request.input,key:randomUUID(),separateFrom:null,
    wait:0,base:null,deadline:null,minted:false,review:false,tell:'client',...extra},from)
  const press=(handoff,decision)=>send('answer',{handoff:handoff.id,digest:handoff.digest,decision,choice:null,text:null,
    shown:(JSON.parse(view().text(handoff.card).text).files??[]).map(file=>file.sha)})
  const later=async ms=>{ for(let passed=0;passed<ms;passed+=250){ await idle(); await w.clock.advance(250) } }
  const held=run=>({places:view().running(null).length,
    reservations:view().run(run).operations.reduce((sum,operation)=>sum+view().reservations(operation).length,0)})
  return {...w,world:w,app,byAgent,view,send,start,press,later,held}
}

test("a connection's command to a machine that is away holds no place, and its next question runs",async()=>{
  const away='a11ce000-0000-4000-8000-000000000002'
  const fx=structuredClone(forEngine('machine-run','agent'))
  for(const connection of fx.connections) connection.scopes.push({scope:'devices:propose',targets:fx.machines.map(m=>m.id),
    providers:'none',universes:'none',automations:'none',actions:['devices.run.volume']})
  fx.model=structuredClone(forEngine('greeting','agent').model)
  const w=await reviewWorld(fx)
  for(const machine of w.machines.list()) machine.state='offline'
  const volume={action:'devices.run.volume',input:{machine:away,action:'volume',level:20}}
  const approved=async(request,extra)=>{
    const started=await w.start(request,w.byAgent,extra)
    await w.later(500)
    const [card]=w.view().waiting({run:started.ids.run})
    assert.ok(card,'a card waits for '+request.action+': '+started.state+' '+started.problem)
    await w.press(card,'approve')
    await w.later(3000)
    return started.ids
  }
  const nothing={places:0,reservations:0}
  const first=await approved(volume)
  assert.equal(w.view().run(first.run).state,'unknown')
  assert.deepEqual(w.held(first.run),nothing)
  await w.send('reconcile',{operation:first.operation})
  assert.deepEqual(w.held(first.run),nothing,'after a Recheck')
  await w.world.restart()
  await w.later(1000)
  assert.equal(w.view().run(first.run).state,'unknown')
  assert.deepEqual(w.held(first.run),nothing,'after a restart')
  const second=await approved(volume,{separateFrom:first.operation})
  assert.equal(w.view().run(second.run).state,'unknown')
  const asked=await approved({action:'luma.ask',input:{text:'What is new?'}})
  assert.equal(w.view().run(asked.run).state,'done')
})

test("a commit of a connection whose reply and read-back are both lost holds no place, and a Recheck settles it",async()=>{
  const w=world()
  recovery(w)
  const started=await w.start('agent','notes.rename',change)
  // The effect's last append and the one of the read-back are not taken.
  let lost=2
  const append=w.store.append
  w.store.append=batch=>{
    if(lost && batch.entries.some(entry=>entry.type==='effect.settled')){ lost--; w.store.fault({at:1,when:'before'}) }
    return append(batch)
  }
  await approve(w,started).catch(()=>{})
  await idle()
  const run=started.ids.run
  assert.equal(w.view.run(run).state,'unknown')
  assert.deepEqual(w.view.running(null),[])
  assert.equal(w.view.reservations(started.ids.operation).length,0)
  await byApp(w,'reconcile',started.ids.operation)
  await idle()
  assert.equal(w.view.run(run).state,'done')
  assert.equal(w.view.receipts(run).filter(r=>r.action==='notes.rename').length,1)
})

test('a command of a turn that stands at unknown leaves the turn its reservation while the turn goes on',async()=>{
  let during=null, at=null
  const w=asking(async RUN=>{
    await RUN.step({action:'devices.run.lock',input:{machine},callId:'use-1',place:0})
    const [turn]=w.view.recent(null,null)
    during=w.view.reservations(turn.operation).length
    at=w.view.steps(turn.run).find(s=>s.action==='devices.run.lock').state
    return answered()
  })
  w.d.set('link.send',async()=>{ throw new Error('no_reply') })
  w.d.set('reconcile.gather',async(view,operation)=>({operation,by:'nothing',state:'unknown',receipt:null,report:null,reply:null,at:w.clock.now()}))
  w.d.set('reconcile.settle',()=>({state:'unknown',code:null,reply:null,entries:[],changes:[]}))
  await ask(w)
  await idle()
  assert.equal(at,'unknown')
  assert.equal(during,1)
})

// One refused commit gives the draft its card back, and then the turn goes to unknown: by a restart, or by a model
// reply that is lost.
async function cardBack(how){
  const fx=structuredClone(forEngine('draft-edit-in-words','app'))
  if(how==='a lost model reply') fx.faults=[{hop:'hub-model',message:'call',nth:3,what:'drop-reply',ms:0,for:'all',holds:null}]
  const w=await reviewWorld(fx)
  const append=w.store.append.bind(w.store)
  let lost=false
  w.world.store.append=batch=>{
    if(!lost && batch.entries.some(entry=>entry.type==='draft.closed')){ lost=true; w.store.fault({at:1,when:'before'}) }
    return append(batch)
  }
  const note=fx.rows.notes[0].id, revision=()=>w.view().row('notes',note).revision, before=revision()
  const {ids}=await w.start(fx.request,w.app)
  const card=()=>w.view().waiting({run:ids.run}).find(h=>h.class==='save')
  for(let i=0;i<40 && !card();i++) await w.later(250)
  assert.ok(card(),'the draft has its card back')
  if(how==='a restart') await w.world.restart()
  await w.later(how==='a restart'?3000:300000)
  assert.equal(w.view().run(ids.run).state,'unknown')
  assert.ok(card(),'the card stays')
  return {w,ids,card,revision,before}
}

for(const how of ['a restart','a lost model reply']) test(`Save on the card of a refused commit saves the note after ${how}`,async()=>{
  const {w,ids,card,revision,before}=await cardBack(how)
  const saved=await w.press(card(),'save')
  assert.equal(saved.state,'done',saved.problem)
  await w.later(3000)
  assert.equal(revision(),before+1)
  assert.equal(card(),undefined)
  assert.equal(w.view().receipts(ids.run).filter(r=>r.action==='notes.save').length,1)
})

test('Save after the owner stopped such a turn ends as stopped and saves nothing',async()=>{
  const {w,ids,card,revision,before}=await cardBack('a restart')
  await w.send('stop',{operation:ids.operation})
  const saved=await w.press(card(),'save')
  assert.equal(saved.state,'stopped',saved.problem)
  await w.later(3000)
  assert.equal(revision(),before)
  assert.equal(card(),undefined)
  assert.equal(w.view().receipts(ids.run).filter(r=>r.action==='notes.save').length,0)
})

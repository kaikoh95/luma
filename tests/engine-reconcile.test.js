// The reconciler of Contract M against the real journal and the real executor. The link to the executor is a small
// one of this test. The products and models ports are the stand-ins of Contract D.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import * as registry from '../hub/action-registry.js'
import {openJournal} from '../hub/engine-journal.js'
import {createExecutor} from '../hub/engine-executor.js'
import {createReconcile} from '../hub/engine-reconcile.js'
import {createStore} from './simulator/store.js'
import {doubles,sameShape} from './simulator/doubles.js'

const account='11111111-1111-4111-8111-111111111111', workspace='33333333-3333-4333-8333-333333333333',
  machine='44444444-4444-4444-8444-444444444444', noteId='55555555-5555-4555-8555-555555555555'
const requester={kind:'web',id:'web-1',account,machine,grant:'none',origin:'none'}
const operation='op_'+'a'.repeat(32), launchId='op_'+'b'.repeat(32), run='run_'+'c'.repeat(32), receiptId='rcpt_'+'d'.repeat(32)
const digest='digest-1'
const authorLuma={kind:'luma',id:'none',label:'none'}
const textChange=(id,text)=>({table:'texts',id,value:{id,author:authorLuma,text,bytes:Buffer.byteLength(text),
  sha:identity.sha(Buffer.from(text))}})

// One journal with one open operation, a link that reaches the real executor, and counts of what the ports were asked.
function world({reply=null}={}){
  const given=doubles({lib:{contract,identity,operations,registry}})
  const {clock,newId,products,models}=given.ports
  if(reply) given.set('models.kept',reply)
  const journal=openJournal({store:createStore({clock}),clock,moves:contract.moves,
    versions:[contract.contractVersion,contract.contractVersion-1]})

  const far={effects:0,starts:0,emit:null,lost:false}
  const executor=createExecutor({machine,store:createStore({clock}),clock,limits:contract.limits,
    async perform(){ far.effects++; return {outcome:'done',proof:'confirmed_by_device',revision:null,evidence:null,data:[]} },
    provider:{consented:()=>true,installed:()=>({ok:true,reason:null}),revision:()=>'r1',modes:()=>['default'],
      start(launch,{emit}){ far.starts++; far.emit=emit; return {stop(){},answer(){}} }},
    authority:{epoch:()=>1}})
  const sent=[]
  const link={async send(to,message){
    assert.equal(to,machine)
    sent.push(message.op)
    if(far.lost) throw new Error('no_reply')
    return executor.receive(message)
  }}

  const reconcile=createReconcile({link,models,products,clock,newId})
  const head={epoch:1,workspace,account,requester,run,step:0,operation}
  const write=(entries,changes=[])=>journal.transact(()=>({entries:entries.map(entry=>({...head,...entry})),changes}))
  const open=(action,target,entries,changes=[])=>write([
    {type:'run.opened',chat:'chat_1',turn:null,kind:'command',parent:null,contract:1,registry:'r',deadline:null,asked:[0],
      automation:null,draftedBy:null},
    {type:'operation.reserved',action,version:1,target,digest,input:'text_'+operation.slice(3),chat:null,origin:'client',
      keySha:null,minted:false,separateFrom:null,deadline:null,base:null,commit:null,
      admission:{via:'app',connection:'none',grant:'none',epoch:1,registry:'r',standing:'owner',constellation:'none',
        review:false,at:clock.now(),switches:null}},
    {type:'step.opened',index:0,action,title:'A step',required:true,machine,provider:'none',inputRevision:null},
    ...entries],changes)
  // gather, then settle, and what settle answered written as the engine writes it.
  const reconciled=async()=>{
    const found=await reconcile.gather(journal.view,operation)
    const settled=await journal.transact(()=>{
      const answer=reconcile.settle(journal.view,found)
      return {entries:answer.entries.map(entry=>({...head,...entry})),changes:answer.changes,value:answer}
    })
    return {found,settled}
  }
  return {given,journal,clock,far,sent,executor,reconcile,write,open,reconciled}
}

const noteTarget={kind:'note',id:noteId,revision:1}
const machineTarget={kind:'machine',id:machine,revision:null}

const intendEffect=(w,executor,target=noteTarget,action='notes.save')=>w.open(action,target,[
  {type:'effect.intended',receiptId,digest,target,draft:null,executor,deadline:w.clock.now()+30000,approver:null}])

const coordinator={kind:'coordinator',machine}
const onMachine={kind:'machine',machine}

const command=w=>({v:1,operation,run,step:0,action:'device.open',version:1,target:machineTarget,digest,input:{},
  requester,actor:requester,workspace,base:null,policy:{},epoch:1,deadline:w.clock.now()+30000,receiptId,attempt:1,
  needsApprover:false,approver:null})

const route={connection:'connection-synthetic',provider:'synthetic',type:'api',model:'synthetic-model',effort:null,
  host:machine,revision:'r1'}
const intendCall=w=>w.open('luma.ask',{kind:'none',id:'none',revision:null},[
  {type:'call.intended',call:'call_1',purpose:'reasoning-only',route,parts:{wrapper:1},transportBytes:1,restrictedTo:'none',caps:{...contract.limits.dispatch},attempt:1}])

const launchOf=w=>({v:1,operation:launchId,run,step:0,machine,provider:'synthetic',connection:'connection-synthetic',
  action:'tasks.run',version:1,target:machineTarget,digest,requester,actor:requester,workspace,goal:'A synthetic goal.',
  continuity:null,inputs:[],model:'synthetic-model',effort:null,mode:'default',permission:'default',routeRevision:'r1',
  budget:{calls:8,wallMs:600000,outputBytes:262144,hold:'hard'},epoch:1,deadline:w.clock.now()+600000,
  lostContactMs:35000,needsApprover:false,approver:null,bridge:'none',resultTo:{chat:'chat_1',turn:null}})
const intendLaunch=async(w,launch=launchOf(w))=>w.open('tasks.run',machineTarget,
  [{type:'launch.intended',launch:{...launch,goal:'text_goal'},attempt:1,label:null}],[textChange('text_goal',launch.goal)])

const started=async()=>{
  const w=world()
  const launch=launchOf(w)
  await intendLaunch(w,launch)
  assert.deepEqual(await w.executor.launch({launch,capability:null}),{ok:true,state:'started'})
  return w
}

const stepState=(w)=>w.journal.view.steps(run)[0].state
const nothing=(settled,state='unknown')=>assert.deepEqual(settled,{state,code:null,reply:null,entries:[],changes:[]})

test('the reconciler has no way to start work', async () => {
  const w=await started()
  const {link,models,products,clock,newId}=w.given.ports
  const asked=[]
  const only=(name,port,allowed)=>new Proxy(port,{get(target,key){
    asked.push(name+'.'+String(key))
    assert.ok(allowed.includes(key),name+'.'+String(key)+' is no question')
    return target[key]
  }})
  const reconcile=createReconcile({clock,newId,link:only('link',link,['send']),models:only('models',models,['kept']),
    products:only('products',products,['find'])})
  assert.deepEqual(Object.keys(reconcile).sort(),['gather','settle'])

  await reconcile.gather(w.journal.view,operation)
  const calls=world(); await intendCall(calls)
  await reconcile.gather(calls.journal.view,operation)
  const rows=world(); await intendEffect(rows,coordinator)
  await reconcile.gather(rows.journal.view,operation)

  assert.deepEqual([...new Set(asked)].sort(),['link.send','models.kept','products.find'])
  assert.deepEqual(w.given.calls('link.send').map(([to,message])=>message.op),['lookup'])
  assert.equal(w.far.starts,1)
})

test('an unknown state leaves only with evidence', async () => {
  const w=world()
  await intendEffect(w,onMachine,machineTarget,'device.open')
  await w.write([{type:'state',of:0,from:'running',to:'unknown',reason:'unknown_outcome'},
    {type:'state',of:'run',from:'running',to:'unknown',reason:'unknown_outcome'}])

  // The machine never got the command, and then cannot be reached.
  nothing((await w.reconciled()).settled)
  w.far.lost=true
  nothing((await w.reconciled()).settled)
  assert.equal(stepState(w),'unknown')

  w.far.lost=false
  await w.executor.do(command(w))
  const {settled}=await w.reconciled()
  assert.equal(settled.state,'done')
  assert.equal(settled.entries[0].receipt.outcome,'done')
})

test('a product row found without its receipt gets one from the read-back', async () => {
  const w=world()
  const row={...w.given.ports.products.item(w.journal.view,{kind:'note',id:noteId}),revision:2,operation,digest}
  await intendEffect(w,coordinator)
  await w.write([],[{table:'notes',id:noteId,value:row}])

  const {found,settled}=await w.reconciled()
  assert.equal(found.by,'product-row')
  assert.equal(settled.state,'done')
  const receipt=w.journal.view.receipt(receiptId)
  assert.deepEqual(receipt,{v:1,id:receiptId,operation,action:'notes.save',version:1,target:noteTarget,digest,run,step:0,
    epoch:1,executor:coordinator,attempt:1,outcome:'done',proof:'read_back',revision:2,
    evidence:{kind:'revision',ref:noteId,sha:identity.sha(row.body)},approver:null,requester,at:w.clock.now()})
  assert.equal(w.journal.view.intents(operation)[0].settled,true)
  // What is settled is not settled again.
  nothing((await w.reconciled()).settled)

  // A staged draft: the receipt names the note and the patch, and holds no draft ID.
  const staged=world()
  const patchDigest='sha256:'+'e'.repeat(64)
  const draftId='draft_'+operation.slice(3)
  await intendEffect(staged,coordinator,noteTarget,'notes.draft.change')
  await staged.write([],[{table:'drafts',id:draftId,value:{...row,kind:'draft',id:draftId,revision:1,
    body:{note:noteId,patchDigest}}}])
  await staged.reconciled()
  const draft=staged.journal.view.receipt(receiptId)
  assert.deepEqual([draft.revision,draft.target,draft.evidence],
    [null,noteTarget,{kind:'digest',ref:noteId,sha:patchDigest}])
})

test('an executor that kept the receipt settles the operation', async () => {
  const w=world()
  await intendEffect(w,onMachine,machineTarget,'device.open')
  const {receipt}=await w.executor.do(command(w))   // the reply is lost here

  const {found,settled}=await w.reconciled()
  assert.equal(found.by,'receipt')
  assert.equal(settled.state,'done')
  assert.deepEqual(w.journal.view.receipt(receiptId),receipt)
  assert.deepEqual(w.sent,['lookup'])
  assert.equal(w.far.effects,1)
})

test('a kept report settles as reported', async () => {
  const w=await started()
  await w.far.emit({type:'usage',input:10,output:20,cached:3,source:'provider'})
  await w.far.emit({type:'report',text:'A synthetic report.',outcome:'reported',files:[{name:'a.txt',bytes:1,sha:'s'}]})

  const {found,settled}=await w.reconciled()
  assert.equal(found.by,'report')
  assert.equal(settled.state,'reported')
  const {receipt,report,files,usage}=w.journal.view.launch(launchId).settled
  const text=w.journal.view.text(report)
  assert.equal(text.text,'A synthetic report.')
  assert.deepEqual(text.author,{kind:'provider',id:'synthetic',label:'none'})
  assert.equal(text.sha,identity.sha(Buffer.from('A synthetic report.')))
  assert.match(receipt.id,/^rcpt_/)
  assert.deepEqual({...receipt,id:null},{v:1,id:null,operation,action:'tasks.run',version:1,target:machineTarget,digest,
    run,step:0,epoch:1,executor:{kind:'provider',machine},attempt:1,outcome:'reported',proof:'reported_by_provider',
    revision:null,evidence:{kind:'report',ref:report,sha:text.sha},approver:null,requester,at:w.clock.now()})
  assert.deepEqual(files,[{name:'a.txt',bytes:1,sha:'s'}])
  assert.deepEqual(usage,{input:10,cacheRead:3,cacheWrite:'unknown',output:20,reasoning:'unknown',source:'provider'})
  assert.equal(w.far.starts,1)

  // A launch that ended otherwise is only dispatched, with no evidence.
  const failed=await started()
  await failed.far.emit({type:'report',text:'It failed.',outcome:'failed',files:[]})
  const answer=(await failed.reconciled()).settled
  const [{receipt:kept,usage:none}]=answer.entries
  assert.deepEqual([answer.state,kept.outcome,kept.proof,kept.evidence,none],['failed','failed','dispatched',null,null])
})

test('a kept model reply settles the call, and a missing one stays unknown', async () => {
  const w=world({reply:{text:'A synthetic answer.',use:[]}})
  await intendCall(w)
  const {found,settled}=await w.reconciled()
  assert.equal(found.by,'reply')
  assert.equal(found.reply.text,'A synthetic answer.')
  assert.equal(settled.state,'done')
  const call=w.journal.view.call('call_1').settled
  assert.deepEqual([call.outcome,call.kept,call.partial,call.reply],['answered',true,false,settled.reply])
  // A kept reply says nothing about usage.
  assert.deepEqual(call.usage,{input:'unknown',cacheRead:'unknown',cacheWrite:'unknown',output:'unknown',
    reasoning:'unknown',source:'unknown'})
  const text=w.journal.view.text(settled.reply)
  assert.equal(text.text,'A synthetic answer.')
  assert.deepEqual(text.author,{kind:'provider',id:'synthetic',label:'none'})

  const gone=world()
  await intendCall(gone)
  const missing=await gone.reconciled()
  assert.equal(missing.found.by,'nothing')
  nothing(missing.settled)
  assert.equal(gone.journal.view.call('call_1').settled,null)
})

test('a kept reply that asks for a tool is no answer', async () => {
  const w=world({reply:{text:'I will look.',use:[{name:'look_up',input:{}}]}})
  await intendCall(w)
  const {settled}=await w.reconciled()
  assert.deepEqual([settled.state,settled.code,settled.reply,settled.changes],['blocked',null,null,[]])
  const call=w.journal.view.call('call_1').settled
  assert.deepEqual([call.outcome,call.kept,call.reply],['answered',true,null])
})

test('nothing found changes nothing', async () => {
  // No row carries the operation.
  const rows=world()
  await intendEffect(rows,coordinator)
  nothing((await rows.reconciled()).settled)

  // A row carries it with another digest.
  const other=world()
  const row={...other.given.ports.products.item(other.journal.view,{kind:'note',id:noteId}),operation,digest:'another'}
  await intendEffect(other,coordinator)
  await other.write([],[{table:'notes',id:noteId,value:row}])
  nothing((await other.reconciled()).settled)

  // Nothing was intended.
  const none=world()
  await none.open('notes.save',noteTarget,[])
  const found=await none.reconciled()
  assert.equal(found.found.by,'nothing')
  nothing(found.settled)

  // The machine cannot be reached for a launch.
  const lost=await started()
  lost.far.lost=true
  nothing((await lost.reconciled()).settled)
  assert.equal(lost.journal.view.intents(operation)[0].settled,false)
})

test('a live run and a machine that never heard of it are told apart', async () => {
  const live=await started()
  const running=await live.reconciled()
  assert.equal(running.found.by,'running')
  nothing(running.settled,'running')

  const unheard=world()
  await intendLaunch(unheard)
  const never=await unheard.reconciled()
  assert.equal(never.found.by,'none')
  nothing(never.settled)
  assert.deepEqual(unheard.sent,['lookup'])
})

test('the real part has the shape of its stand-in (sameShape)', () => {
  const {link,models,products,clock,newId}=doubles({lib:{contract,identity,operations,registry}}).ports
  assert.deepEqual(sameShape(createReconcile({link,models,products,clock,newId}),'reconcile'),[])
})

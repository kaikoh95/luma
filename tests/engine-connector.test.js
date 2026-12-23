import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as registryModule from '../hub/action-registry.js'
import * as operationsModule from '../hub/engine-operations.js'
import {openJournal} from '../hub/engine-journal.js'
import {createContract,createStamp,createToolCall} from '../hub/connector.js'
import {doubles,sameShape} from './simulator/doubles.js'
import {createStore} from './simulator/store.js'

const lib={contract,identity,operations:operationsModule,registry:registryModule}
const {registry}=registryModule
const {limits}=contract
const account='11111111-1111-4111-8111-111111111111', constellation='22222222-2222-4222-8222-222222222222',
  workspace='33333333-3333-4333-8333-333333333333', machine='44444444-4444-4444-8444-444444444444'
const luma={kind:'luma',id:'none',label:'none'}

const person=(kind='coordinator',id=machine)=>contract.requester({kind,id,account:{id:account,standing:'owner'},constellation,
  workspace,machine,grant:'none',origin:'none',author:{kind:'owner',id:account,label:'none'}})
const agent=(id='conn_a')=>contract.requester({kind:'connection',id,account:{id:account,standing:'owner'},constellation,workspace,
  machine,grant:1,origin:{connection:id,grant:1},author:{kind:'connection',id,label:'none'}})
const channel=via=>({via})
const app=(input,signal)=>({channel:channel('app'),requester:person(),input,signal})
const local=(input,requester=agent(),signal)=>({channel:channel('local'),requester,input,signal})
const ref=r=>({kind:r.kind,id:r.id,account:r.account.id,machine:r.machine,grant:r.grant,origin:r.origin})
const tick=async()=>{ for(let i=0;i<5;i++) await new Promise(setImmediate) }

const fullRights=()=>({scopes:new Set(contract.scopes),actions:new Set(registry.actions.map(row=>row.id)),targets:new Map(),
  providers:'all',universes:'all',automations:'all',revision:registry.revision})

function world(){
  const made=doubles({lib})
  const {parts,ports}=made
  const journal=openJournal({store:createStore({clock:ports.clock}),clock:ports.clock,moves:contract.moves,versions:[contract.contractVersion]})
  const all={...parts,journal,registry,
    operations:operationsModule.createOperations({clock:ports.clock,secret:ports.secret,limits})}
  made.set('access.may',requester=>!contract.fromConnection(requester))
  made.set('access.rights',()=>fullRights())
  const api=createContract({engine:parts.engine,parts:all,ports})
  let count=0

  const head=(requester,run,step,operation)=>({epoch:1,workspace,account,requester:ref(requester),run,step,operation})
  const write=(entries,changes=[])=>journal.transact(()=>({entries,changes}))
  const textRow=(id,text)=>({table:'texts',id,value:{id,author:luma,text,bytes:Buffer.byteLength(text),sha:identity.sha(Buffer.from(text))}})

  // One run with one operation and one step, as the engine would open it.
  async function seed({requester=person(),action='files.write',input={name:'a.txt'},key=null}={}){
    const n=++count
    const origin=key===null?null:requester.kind==='connection'?['connection',requester.id,key]:['client',account,workspace,key]
    const operation=origin?identity.operationId(ports.secret,origin):'op_seed'+n
    const run='run_seed'+n, textId='text_seed'+n
    const at=head(requester,run,0,operation)
    await write([
      {...at,type:'run.opened',chat:'chat_seed'+n,turn:null,kind:'command',parent:null,contract:1,registry:registry.revision,
        asked:[0],deadline:null,automation:null,draftedBy:null},
      {...at,type:'operation.reserved',action,version:1,target:{kind:'none',id:'none',revision:null},digest:'digest'+n,
        chat:null,origin:origin?.[0]??'none',keySha:null,minted:false,deadline:null,base:null,commit:null,input:textId,
        separateFrom:null,admission:{via:'app',connection:'none',grant:'none',epoch:1,registry:registry.revision,switches:null,
          standing:'owner',constellation,review:false,at:ports.clock.now()}},
      {...at,type:'step.opened',index:0,action,title:'A step',required:true,machine:null,provider:null,inputRevision:null}
    ],[textRow(textId,identity.canonical(input))])

    const event=(name,value)=>write([{...at,type:'event',name,value}])
    const state=(from,to,reason=null)=>write([{...at,type:'state',of:0,from,to,reason},{...at,type:'state',of:'run',from,to,reason}])
    const finish=async()=>{
      await write([{...at,type:'effect.settled',receipt:{v:1,id:'rcpt_seed'+n,operation,action,version:1,
        target:{kind:'none',id:'none',revision:null},digest:'digest'+n,run,step:0,epoch:1,executor:{kind:'coordinator',machine},
        attempt:1,outcome:'done',proof:'read_back',revision:null,evidence:null,approver:null,requester:ref(requester),
        at:ports.clock.now()}}])
      await state('running','done')
    }
    const raise=async(kind='approval')=>{
      const handoff='hand_seed'+n
      await write([{...at,type:'handoff.raised',handoff,class:kind,reason:null,target:{kind:'note',id:'n1',revision:null},digest:'sha256:card'+n,
        card:'text_card'+n,pinned:[],candidates:null,decline:null,prompt:null,expires:ports.clock.now()+limits.cardMs,
        control:'press',private:false,answerers:'owner'}],[textRow('text_card'+n,identity.canonical({title:'Approve this'}))])
      await state('running','waiting')
      return handoff
    }
    return {operation,run,at,event,state,finish,raise}
  }

  const ofType=type=>journal.after(null,0).concat(...Array.from({length:count},(_,i)=>journal.after('run_seed'+(i+1),0)))
    .filter(entry=>entry.type===type)
  return {...made,api,all,journal,seed,write,ofType}
}

const events=result=>result.data.filter(item=>item.kind==='event').map(item=>item.value)

test('the ten entry points and no other',async()=>{
  const {api,calls}=world()
  assert.deepEqual(Object.keys(api),[...contract.entries])
  assert.ok(Object.isFrozen(api))
  for(const name of contract.entries.filter(name=>name!=='describe' && name!=='inspect')){
    const call=app(name==='start'?{action:'luma.ask',input:{text:'hi'}}:{operation:'op_x'})
    assert.equal((await api[name](call)).state,'done',name)
    assert.equal(calls('engine.'+name).length,1,name)
  }
  assert.equal(calls('engine.stop')[0][0].input.operation,'op_x')
})

test('every tool reaches the entry point the plan names',async()=>{
  const w=world()
  let got
  const recorder=Object.fromEntries(contract.entries.map(name=>[name,async call=>{ got={entry:name,...call.input}; return 'answered' }]))
  const toolCall=createToolCall({contract:recorder,parts:w.all})
  const reach=async(tool,input={},requester=agent())=>{
    got=null
    assert.equal(await toolCall({channel:channel('local'),requester,tool,input}),'answered',tool)
    return got
  }
  const entry={luma_status:'inspect',luma_check:'inspect',luma_stop:'stop',luma_steer:'steer',luma_pause:'pause',luma_continue:'continue'}
  const starts={luma_ask:'luma.ask',chats_list:'chats.list.owner',chats_read:'chats.read.owner',files_list:'files.list',
    files_read:'files.read',files_search:'files.search',files_write:'files.write',files_edit:'files.edit',files_verify:'files.verify',
    math_calculate:'math.calculate',data_query:'data.query',machines_inspect:'machines.inspect.providers',apps_search:'apps.search',
    shortcuts_list:'shortcuts.list',devices_run:'devices.run.timer',tasks_run:'tasks.run',notes_search:'notes.search',
    notes_read:'notes.read',diagrams_query:'diagrams.query',notes_draft:'notes.draft.new',notes_save:'notes.save',
    media_read:'media.read',web_read:'web.read',automations_list:'automations.list',automations_read:'automations.read',
    automations_draft:'automations.draft',automations_check:'automations.check',automations_run:'automations.run',
    universe_search:'universe.search',universe_read:'universe.read'}
  const names=registry.toolsFor(fullRights(),'local').map(tool=>tool.name)
  assert.equal(names.length,36)
  assert.deepEqual(names.toSorted(),[...Object.keys(entry),...Object.keys(starts)].toSorted())

  for(const [tool,name] of Object.entries(entry)) assert.equal((await reach(tool,{operation:'op_x'})).entry,name,tool)
  for(const [tool,action] of Object.entries(starts)){
    const call=await reach(tool,tool==='devices_run'?{action:'timer'}:{})
    assert.deepEqual([call.entry,call.action],['start',action],tool)
  }
  for(const row of registry.actions.filter(row=>row.family==='devices_run'))
    assert.equal((await reach('devices_run',{action:row.id.slice('devices.run.'.length)})).action,row.id)
  assert.equal((await reach('notes_draft',{note:'n1'})).action,'notes.draft.change')
  // A name that is no tool starts an action that does not exist, so the gate refuses it.
  for(const [tool,input] of [['notes.read',{}],['nothing',{}],['devices_run',{action:'format'}]])
    assert.equal(registry.action((await reach(tool,input)).action),undefined,tool)

  // Without the wider entry in the grant, the narrower one of a shared name answers.
  w.set('access.rights',()=>({...fullRights(),scopes:new Set(['ask','machines:read'])}))
  assert.equal((await reach('chats_list')).action,'chats.list.own')
  assert.equal((await reach('machines_inspect')).action,'machines.inspect')

  const waiting=await w.seed({requester:agent()})
  const handoff=await waiting.raise()
  assert.equal((await reach('luma_stop',{operation:waiting.operation})).entry,'withdraw')
  const running=await w.seed({requester:agent()})
  assert.equal((await reach('luma_stop',{operation:running.operation})).entry,'stop')
  // A run that waits on a provider's prompt has an open launch and is stopped.
  const prompted=await w.seed({requester:agent()})
  await prompted.raise()
  await w.write([{...prompted.at,type:'launch.intended',attempt:1,label:null,launch:launchOf(prompted)}])
  assert.equal((await reach('luma_stop',{operation:prompted.operation})).entry,'stop')

  const choice=await reach('luma_steer',{operation:waiting.operation,question:handoff,choice:'edge_1',key:'k'.repeat(22)})
  assert.deepEqual([choice.entry,choice.decision,choice.handoff,choice.choice,choice.digest],
    ['answer','choose',handoff,'edge_1','sha256:card1'])
  assert.equal((await reach('luma_steer',{operation:'op_x',question:'hand_none',choice:'e'})).digest,null)
})

function launchOf({run}){
  const requester=ref(agent())
  return {v:1,operation:'op_launch_'+run,run,step:0,machine,provider:'synthetic',connection:'c',action:'tasks.run',version:1,
    target:{kind:'machine',id:machine,revision:null},digest:'d',requester,actor:requester,workspace,goal:'text_goal',
    continuity:null,inputs:[],model:'m',effort:null,mode:'default',permission:'default',routeRevision:'r1',
    budget:{calls:1,wallMs:1,outputBytes:1,hold:'hard'},epoch:1,deadline:1,lostContactMs:1,needsApprover:false,approver:null,
    bridge:'none',resultTo:{chat:'chat_x',turn:null}}
}

test('a cursor gives the same events twice, and another actor\'s cursor is not_found',async()=>{
  const {api,seed}=world()
  const mine=agent(), made=await seed({requester:mine})
  await made.event('progress',{text:'one'})
  await made.event('progress',{text:'two'})
  const first=await api.inspect(local({operation:made.operation,cursor:'start',wait:0,includeText:true},mine))
  const again=await api.inspect(local({operation:made.operation,cursor:'start',wait:0,includeText:true},mine))
  assert.deepEqual(events(first),events(again))
  assert.deepEqual(events(first).map(event=>event.type),['accepted','progress','progress'])

  await made.event('progress',{text:'three'})
  const on={operation:made.operation,cursor:first.ids.cursor,wait:0,includeText:true}
  assert.deepEqual(events(await api.inspect(local(on,mine))).map(event=>event.value.text),['three'])
  assert.deepEqual((await api.inspect(local(on,mine))).data,(await api.inspect(local(on,mine))).data)

  const stranger=await api.inspect(local(on,agent('conn_b')))
  assert.equal(stranger.problem,'not_found')
  assert.deepEqual(stranger.data,[])
  const altered=on.cursor.slice(0,-1)+(on.cursor.endsWith('A')?'B':'A')
  for(const cursor of [altered,'c1.x.y','nonsense',7])
    assert.equal((await api.inspect(local({...on,cursor},mine))).problem,'not_found',String(cursor))
  const other=await seed({requester:mine})
  assert.equal((await api.inspect(local({...on,operation:other.operation},mine))).problem,'not_found')
})

test('a held read ends at an event, at its limit or when the wait is cancelled',async()=>{
  const {api,seed,ports,calls}=world()
  const made=await seed()
  let ended=null
  const read=(input,signal)=>{
    ended=null
    return api.inspect(app({operation:made.operation,includeText:true,...input},signal)).then(result=>ended=result)
  }
  const start=await api.inspect(app({operation:made.operation,cursor:'start',wait:0}))

  const atEvent=read({cursor:start.ids.cursor,wait:5})
  await tick()
  assert.equal(ended,null)
  await made.event('progress',{text:'news'})
  assert.deepEqual(events(await atEvent).map(event=>event.value.text),['news'])

  const atLimit=read({wait:5})
  await tick()
  await ports.clock.advance(4999)
  await tick()
  assert.equal(ended,null)
  await ports.clock.advance(1)
  assert.equal((await atLimit).state,'running')

  const cancel=new AbortController()
  const cancelled=read({wait:5},cancel.signal)
  await tick()
  assert.equal(ended,null)
  cancel.abort()
  assert.equal((await cancelled).state,'running')

  // Each answer that came after a wait passed the gate again, with no channel.
  const held=calls('gate.check').filter(([,call])=>call.point==='held')
  assert.equal(held.length,3)
  assert.ok(held.every(([,call])=>call.channel===null && call.operation===made.operation))

  await made.finish()
  assert.equal((await api.inspect(app({operation:made.operation,wait:25}))).state,'done')
})

test('a held read over an agent\'s door takes a place and gives it back',async()=>{
  const {api,seed,set,calls,ports}=world()
  const mine=agent(), made=await seed({requester:mine})
  let released=0
  set('limits.hold',()=>({ok:true,release(){ released++ }}))
  const reading=api.inspect(local({operation:made.operation,wait:1},mine))
  await tick()
  assert.deepEqual([calls('limits.hold').length,released],[1,0])
  await ports.clock.advance(1000)
  await reading
  assert.equal(released,1)

  set('limits.hold',{ok:false,code:'limit_reached'})
  assert.equal((await api.inspect(local({operation:made.operation,wait:1},mine))).problem,'limit_reached')
  // Every other entry goes on as with no wait. The owner's app takes no place at all.
  await api.start(local({action:'luma.ask',input:{text:'hi'},key:'k'.repeat(22),wait:9},mine))
  assert.equal(calls('engine.start')[0][0].input.wait,0)
  await api.start(app({action:'luma.ask',input:{text:'hi'},wait:9}))
  assert.equal(calls('engine.start')[1][0].input.wait,9)
  assert.equal(calls('limits.hold').length,3)
})

test('a client\'s chat excerpt is dropped before the gate',async()=>{
  const {api,seed,set,calls,ofType}=world()
  const made=await seed()
  const reply=contract.result({state:'done',proof:null,ids:{operation:made.operation,run:made.run,chat:null,receipt:null,
    cursor:null,omitted:0},steps:[],waiting:null,problem:null,next:null,repeated:null,error:false,data:[]})
  set('engine.start',()=>reply)
  const excerpt='EXCERPT-OF-AN-EARLIER-REPLY'
  assert.deepEqual(await api.start(app({action:'luma.ask',input:{text:'read them',context:excerpt}})),reply)
  assert.deepEqual(calls('engine.start')[0][0].input.input,{text:'read them'})
  assert.deepEqual(ofType('event').map(entry=>entry.name),['excerpt-dropped'])
  assert.ok(!JSON.stringify(ofType('event')).includes(excerpt))
  await api.start(app({action:'luma.ask',input:{text:'read them'}}))
  assert.equal(ofType('event').length,1)
})

test('a fault of Luma is a result and never a thrown error',async()=>{
  const {api,all,set,calls}=world()
  const broken=()=>{ throw new Error('private detail of the fault') }
  for(const name of ['engine.start','engine.stop','gate.check']) set(name,broken)
  const toolCall=createToolCall({contract:api,parts:all})
  for(const result of [
    await api.start(app({action:'luma.ask',input:{text:'hi'}})),
    await api.stop(app({operation:'op_x'})),
    await api.describe(app({})),
    await api.inspect(app({since:null})),
    await api.inspect(undefined),
    await toolCall({channel:channel('local'),requester:agent(),tool:'luma_stop',input:{operation:'op_x'}}),
    await toolCall(undefined)
  ]){
    assert.deepEqual([result.state,result.problem,result.error],['failed','busy',true])
    assert.ok(!JSON.stringify(result).includes('private detail'))
  }
  assert.ok(calls('activity.log').length>0)
  assert.ok(calls('activity.log').every(([code,ids])=>code==='busy' && ids.length===0))
})

test('a command without an ID gets one marked as minted',async()=>{
  const {api,calls}=world()
  const sent=()=>calls('engine.start').at(-1)[0].input
  const write={action:'files.write',input:{chat:'c',name:'n',content:'x'}}
  await api.start(app(write))
  assert.equal(sent().minted,true)
  assert.deepEqual(identity.checkKey(sent().key),{ok:true})
  const first=sent().key
  await api.start(app(write))
  assert.notEqual(sent().key,first)

  await api.start(app({...write,key:'k'.repeat(22)}))
  assert.deepEqual([sent().key,sent().minted],['k'.repeat(22),false])
  // An agent must make its own key, and a read needs none.
  await api.start(local(write))
  assert.deepEqual([sent().key,sent().minted],[null,false])
  await api.start(app({action:'files.list',input:{chat:'c'}}))
  assert.deepEqual([sent().key,sent().minted],[null,false])
})

test('review is refused from a requester that is no owner surface',async()=>{
  const {api,calls}=world()
  const input={action:'notes.draft.new',input:{title:'t'},review:true}
  for(const call of [local(input),
    {channel:channel('device'),requester:person('device','dev_1'),input},
    {channel:channel('bridge'),requester:agent(),input}]){
    const refused=await api.start(call)
    assert.equal(refused.problem,'invalid_input',call.channel.via)
    assert.equal(refused.data[0].value,'review')
  }
  assert.equal(calls('engine.start').length,0)
  await api.start(app(input))
  await api.start({channel:channel('portal'),requester:person('web','web_1'),input})
  assert.deepEqual(calls('engine.start').map(([call])=>call.input.review),[true,true])
})

test('key, separate_from and wait leave a tool\'s input and stand beside it',async()=>{
  const {api,all,calls}=world()
  const toolCall=createToolCall({contract:api,parts:all})
  const key='k'.repeat(22)
  await toolCall({channel:channel('local'),requester:agent(),tool:'luma_ask',
    input:{text:'hi',key,separate_from:'op_other',wait:3}})
  const sent=calls('engine.start')[0][0].input
  assert.deepEqual(sent.input,{text:'hi'})
  assert.deepEqual([sent.action,sent.key,sent.separateFrom,sent.wait,sent.review,sent.minted,sent.base,sent.deadline,sent.tell],
    ['luma.ask',key,'op_other',3,false,false,null,null,'client'])

  await toolCall({channel:channel('local'),requester:agent(),tool:'luma_pause',input:{operation:'op_x',key,wait:3}})
  assert.deepEqual(calls('engine.pause')[0][0].input,{operation:'op_x',given:{operation:'op_x'}})
  await toolCall({channel:channel('local'),requester:agent(),tool:'luma_steer',input:{operation:'op_x',text:'go',key}})
  assert.deepEqual(calls('engine.steer')[0][0].input,{operation:'op_x',text:'go',key,given:{operation:'op_x',text:'go'}})

  // The entry asks the registry about what a luma tool was given, before anything else.
  const shaped=async(tool,input)=>(await toolCall({channel:channel('local'),requester:agent(),tool,input})).data[0]?.value
  assert.equal(await shaped('luma_check',{operation:'op_x',extra:1}),'input')
  assert.equal(await shaped('luma_check',{operation:'op_x',key}),'key')
  assert.equal(await shaped('luma_check','op_x'),'input')
  assert.equal(await shaped('luma_status',{since:'yesterday'}),'since')
})

test('a final result that inspect gives first is marked as delivered once',async()=>{
  const {api,seed,ofType}=world()
  const mine=agent(), made=await seed({requester:mine,key:'k'.repeat(22)})
  await api.inspect(local({operation:made.operation,wait:0},mine))
  assert.equal(ofType('delivered').length,0,'it still runs')
  await made.finish()
  await api.inspect(app({operation:made.operation}))
  assert.equal(ofType('delivered').length,0,'the owner did not ask for it')
  const read=await api.inspect(local({key:'k'.repeat(22)},mine))
  assert.deepEqual([read.state,read.ids.operation],['done',made.operation])
  await api.inspect(local({run:made.run},mine))
  assert.deepEqual(ofType('delivered').map(entry=>[entry.operation,entry.run]),[[made.operation,made.run]])
})

test('a card in describe has its handoff and digest',async()=>{
  const {api,seed}=world()
  const made=await seed({requester:agent()})
  const handoff=await made.raise()
  const seen=await api.describe(app({}))
  assert.deepEqual(seen.data.map(item=>item.kind),['tools','summary','card'])
  const card=seen.data[2].value
  assert.deepEqual([card.handoff,card.digest,card.operation,card.run,card.card.title],
    [handoff,'sha256:card1',made.operation,made.run,'Approve this'])
  assert.deepEqual((await api.describe(local({}))).data.map(item=>item.kind),['tools'])

  const byHandoff=await api.inspect(app({handoff,wait:0}))
  assert.deepEqual([byHandoff.state,byHandoff.ids.operation,byHandoff.data[0].value.digest],['waiting',made.operation,'sha256:card1'])
})

test('the value of a card has decision: null while it is open, withdrawn, expired or replaced, and after an answer the one of handoff.answered, for a provider\'s prompt whose run goes on too',async()=>{
  const {api,seed,write}=world()
  const card=async handoff=>(await api.inspect(app({handoff,wait:0}))).data[0].value

  const open=await seed()
  const waiting=await open.raise()
  assert.strictEqual((await card(waiting)).decision,null)
  assert.strictEqual((await api.describe(app({}))).data.find(item=>item.kind==='card').value.decision,null)

  for(const how of ['withdrawn','expired','replaced']){
    const made=await seed()
    const handoff=await made.raise()
    await write([{...made.at,type:'handoff.closed',handoff,how}])
    const seen=await card(handoff)
    assert.deepEqual([seen.state,seen.decision],[how,null],how)
  }

  for(const decision of ['approve','decline']){
    const made=await seed()
    const handoff=await made.raise('provider-prompt')
    await write([{...made.at,type:'handoff.answered',handoff,decision,digest:(await card(handoff)).digest,surface:'app',
      proofClass:'none',by:made.at.requester,choice:null,text:null}])
    await made.state('waiting','running')
    const result=await api.inspect(app({handoff,wait:0}))
    const seen=result.data[0].value
    assert.deepEqual([result.state,seen.state,seen.decision],['running','answered',decision],decision)
  }
})

test('another requester\'s operation and one that does not exist give one answer',async()=>{
  const {api,seed,set}=world()
  const theirs=await seed({requester:agent('conn_b'),key:'k'.repeat(22)})
  const handoff=await theirs.raise()
  set('gate.check',(view,call)=>call.operation
    ?{ok:false,code:'not_found',at:null,candidates:[],entries:[],operation:null}
    :{ok:true,rights:fullRights(),entries:[],changes:[]})
  const answers=[]
  for(const input of [{operation:theirs.operation},{run:theirs.run},{handoff},{operation:'op_none'},{run:'run_none'},
    {handoff:'hand_none'},{key:'k'.repeat(22)},{}]) answers.push(await api.inspect(local(input)))
  assert.equal(answers[0].problem,'not_found')
  for(const answer of answers) assert.deepEqual(answer,answers[0])

  // The caller is judged first.
  set('gate.check',{ok:false,code:'paused',at:null,candidates:[],entries:[],operation:null})
  assert.equal((await api.inspect(local({operation:'op_none'}))).problem,'paused')
})

test('events stand in the data of an answer that a cursor asked for',async()=>{
  const {api,seed}=world()
  const mine=agent(), made=await seed({requester:mine})
  await made.event('learn',false)
  await made.event('class-ignored',null)
  await made.event('prompt',{text:'May I?'})
  await made.finish()
  const ask=(input,requester=mine)=>requester===mine?api.inspect(local({operation:made.operation,wait:0,...input},mine))
    :api.inspect(app({operation:made.operation,wait:0,...input}))

  assert.deepEqual(events(await ask({})),[])
  assert.match((await ask({})).ids.cursor,/^c1\./)
  const seen=await ask({cursor:'start',includeText:true})
  assert.deepEqual(events(seen).map(event=>event.type),['accepted','handoff','result','state','state'])
  assert.deepEqual(events(seen)[2].value,{receipt:'rcpt_seed1',text:null})
  assert.deepEqual(events(seen)[3].value,{of:0,from:'running',to:'done',reason:null})
  assert.deepEqual(seen.data.filter(item=>item.kind==='event').map(item=>item.author.kind),['luma','luma','provider','luma','luma'])
  const owners=events(await ask({cursor:'start'},person())).map(event=>event.type)
  assert.ok(owners.includes('learn'))
  assert.ok(!owners.includes('class-ignored'),'no type of that name')
  assert.ok(events(await ask({cursor:'start',includeText:false})).every(event=>event.value===null))

  // Events are a page of their own: what does not fit comes with the next call, and a long one is cut.
  const long=await seed({requester:mine})
  const from=(await api.inspect(local({operation:long.operation,cursor:'start',wait:0},mine))).ids.cursor
  await long.event('delta','x'.repeat(limits.page*2))
  await long.event('progress',{text:'after'})
  const page=await api.inspect(local({operation:long.operation,cursor:from,wait:0,includeText:true},mine))
  const [cut]=page.data.filter(item=>item.kind==='event')
  assert.equal(events(page).length,1)
  assert.equal(cut.partial,true)
  assert.equal(cut.value.value.length+cut.omitted,limits.page*2)
  assert.ok(JSON.stringify([cut]).length<=limits.page)
  const next=await api.inspect(local({operation:long.operation,cursor:page.ids.cursor,wait:0,includeText:true},mine))
  assert.deepEqual(events(next).map(event=>event.type),['progress'])
})

test('a status lists the operations that moved since a time',async()=>{
  const {api,seed,ports}=world()
  const mine=agent()
  const old=await seed({requester:mine,input:{name:'old'}})
  await old.finish()
  await ports.clock.advance(1000)
  const since=ports.clock.now()
  const moved=await seed({requester:mine,input:{name:'moved'}})
  await moved.finish()
  const open=await seed({requester:mine,input:{name:'open'}})
  const theirs=await seed({requester:agent('conn_b')})
  const ids=result=>result.data.map(item=>item.source.id)

  const now=await api.inspect(local({since:null},mine))
  assert.deepEqual([now.state,now.ids.operation,now.ids.run,now.steps],['done',null,null,[]])
  assert.deepEqual(ids(now),[open.operation])
  const later=await api.inspect(local({since,includeText:true},mine))
  assert.deepEqual(ids(later),[moved.operation,open.operation])
  assert.deepEqual(later.data[0].value,{action:'files.write',state:'done',input:{name:'moved'}})
  assert.equal(later.data[0].kind,'operation')
  assert.equal((await api.inspect(local({since,includeText:false},mine))).data[0].value.input,null)
  assert.deepEqual(ids(await api.inspect(app({since:null}))),[open.operation,theirs.operation])
  // Another account on the same app reads none of them.
  for(const standing of ['member','owner','guest']){
    const other={...person(),account:{id:'99999999-9999-4999-8999-999999999999',standing}}
    assert.deepEqual(ids(await api.inspect({...app({since:0}),requester:other})),[],standing)
  }

  const big=await seed({requester:mine,input:{content:'y'.repeat(limits.page)}})
  const full=await api.inspect(local({since:null,includeText:true},mine))
  assert.ok(JSON.stringify(full.data).length<=limits.page)
  assert.deepEqual([full.data.at(-1).source.id,full.data.at(-1).value.input,full.data.at(-1).partial],[big.operation,null,true])
})

test('a status over a page empties the longest inputs first and then leaves out the oldest',async()=>{
  const {api,seed}=world()
  const mine=agent(), made=[]
  for(const length of [7000,9000,8000]) made.push(await seed({requester:mine,input:{content:'y'.repeat(length)}}))
  const read=()=>api.inspect(local({since:null,includeText:true},mine))
  const ids=result=>result.data.map(item=>item.source.id)

  const cut=await read()
  assert.deepEqual(ids(cut),made.map(one=>one.operation))
  assert.deepEqual(cut.data.map(item=>item.value.input===null),[false,true,false])
  assert.deepEqual([cut.data[1].partial,cut.data[1].omitted,cut.ids.omitted],
    [true,identity.canonical({content:'y'.repeat(9000)}).length,0])

  for(let n=0;n<90;n++) made.push(await seed({requester:mine,input:{n}}))
  const full=await read()
  assert.ok(JSON.stringify(full.data).length<=limits.page)
  assert.ok(full.ids.omitted>0)
  assert.deepEqual(ids(full),made.slice(full.ids.omitted).map(one=>one.operation))
  assert.ok(full.data.every(item=>item.value.input===null),'every input goes before an operation does')
})

test('a wait over the limit is refused for a held read and shortened for every other call',async()=>{
  const {api,seed,calls}=world()
  const made=await seed()
  for(const wait of [26,-1,1.5,'5']){
    const refused=await api.inspect(app({operation:made.operation,wait}))
    assert.deepEqual([refused.problem,refused.data[0].value],['invalid_input','wait'],String(wait))
  }
  const ask={action:'luma.ask',input:{text:'hi'}}
  await api.start(app({...ask,wait:90}))
  await api.start(app(ask))
  await api.start(app({...ask,wait:0}))
  assert.deepEqual(calls('engine.start').map(([call])=>call.input.wait),[25,limits.waitMs.usual/1000,0])
  assert.equal((await api.start(app({...ask,wait:-1}))).problem,'invalid_input')
  assert.equal(calls('engine.start').length,3)
})

test('an owner\'s transactions take the owner lane and a connection\'s the usual one',async()=>{
  const {all,parts,ports,seed}=world()
  let lanes=[]
  const journal={...all.journal,transact:(fn,options)=>{ lanes.push(options?.lane); return all.journal.transact(fn,options) }}
  const api=createContract({engine:parts.engine,parts:{...all,journal},ports})
  const used=async call=>{
    lanes=[]
    await call()
    return [...new Set(lanes)]
  }
  // A run of its own for the owner, and one that a connection stands behind.
  const runOf=requester=>contract.bridgeOf(requester,'run_of','synthetic')
  for(const [requester,lane] of [[person(),'owner'],[person('web','web_1'),'owner'],
    [agent(),'usual'],[runOf(agent()),'usual']]){
    const call=input=>({channel:channel(requester.kind==='run'?'bridge':'local'),requester,input})
    const name=requester.kind+' '+requester.origin.connection
    assert.deepEqual(await used(()=>api.describe(call({}))),[lane],name)
    assert.deepEqual(await used(()=>api.inspect(call({operation:'op_none'}))),[lane],name)
  }
  // The mark of a delivered result and the event of a dropped excerpt are appends too.
  const made=await seed()
  await made.finish()
  assert.deepEqual(await used(()=>api.inspect(app({operation:made.operation}))),['owner'])
})

test('a bridge call takes the lane of whoever opened its run',async()=>{
  const {all,parts,ports,seed}=world()
  let lanes=[]
  const journal={...all.journal,transact:(fn,options)=>{ lanes.push(options?.lane); return all.journal.transact(fn,options) }}
  const api=createContract({engine:parts.engine,parts:{...all,journal},ports})
  for(const [opener,lane] of [[person(),'owner'],[person('web','web_1'),'owner'],[person('device','dev_1'),'usual'],
    [person('schedule','sch_1'),'usual'],[agent(),'usual']]){
    const made=await seed({requester:opener})
    const requester=contract.bridgeOf(opener,made.run,'synthetic')
    lanes=[]
    await api.describe({channel:channel('bridge'),requester,input:{}})
    await api.inspect({channel:channel('bridge'),requester,input:{since:null}})
    assert.deepEqual(lanes,[lane,lane],opener.kind)
  }
  // A run that the view does not hold has no opener to go by.
  lanes=[]
  await api.describe({channel:channel('bridge'),requester:contract.bridgeOf(person(),'run_none','synthetic'),input:{}})
  assert.deepEqual(lanes,['usual'])
})

test('a door\'s call with no connection is counted by the stamp and answers not_connected',async()=>{
  const {all,set,calls,ofType,journal}=world()
  const stamp=createStamp({parts:all})
  const lanes=[]
  const watched=createStamp({parts:{...all,journal:{...journal,view:journal.view,
    transact:(fn,options)=>{ lanes.push(options); return journal.transact(fn,options) }}}})
  const door=via=>({via,account:{id:account,standing:'owner'},workspace,machine})
  set('access.stamp',{ok:false,code:'not_connected'})
  const answer=watched(door('paired'))
  assert.deepEqual([answer.ok,answer.code],[false,'not_connected'])
  assert.deepEqual(calls('limits.admit'),[['no-connection','paired']])
  assert.deepEqual(lanes,[{lane:'background'}])
  await tick()
  assert.deepEqual(calls('activity.refused').map(([,refusal])=>refusal),
    [{code:'not_connected',connection:'none',door:'paired'}])
  assert.deepEqual(ofType('activity').map(entry=>[entry.account,entry.workspace,entry.requester.id,entry.operation]),
    [[account,workspace,'none',null]])

  // The owner's own surfaces have no bucket and no such row, and a found connection is not counted.
  stamp(door('app'))
  set('access.stamp',{ok:true,requester:agent()})
  stamp(door('local'))
  await tick()
  assert.equal(calls('limits.admit').length,1)
  assert.equal(calls('activity.refused').length,1)
})

test('a call with no connection adds no row once its bucket is full',async()=>{
  const {all,set,calls,ofType}=world()
  const stamp=createStamp({parts:all})
  const door={via:'hosted',account:{id:account,standing:'owner'},workspace}
  set('access.stamp',{ok:false,code:'not_connected'})
  stamp(door)
  set('limits.admit',{ok:false,code:'limit_reached'})
  for(let n=0;n<3;n++) assert.equal(stamp(door).code,'not_connected')
  await tick()
  assert.equal(calls('limits.admit').length,4)
  assert.equal(ofType('activity').length,1)
})

test('the row of a call with no connection takes the epoch that stands when it is appended',async()=>{
  const {all,set,ofType,journal,seed}=world()
  const made=await seed()
  set('access.stamp',{ok:false,code:'not_connected'})
  createStamp({parts:all})({via:'local',account:{id:account,standing:'owner'},workspace})
  // Queued after the stamp's row and stored before it, because its lane goes first.
  await journal.transact(()=>({entries:[{...made.at,epoch:2,type:'event',name:'progress',value:null}]}))
  await tick()
  assert.deepEqual(ofType('activity').map(entry=>entry.epoch),[2])
  assert.equal(journal.view.epoch(),2)
})

test('over the bridge the gate is handed the run of the channel',async()=>{
  const {api,calls}=world()
  const run=contract.bridgeOf(agent(),'run_of','synthetic')
  await api.describe({channel:channel('bridge'),requester:run,input:{}})
  await api.inspect({channel:channel('bridge'),requester:run,input:{since:null}})
  await api.describe(local({}))
  assert.deepEqual(calls('gate.check').map(([,call])=>call.run),['run_of','run_of',null])
})

test('the real part has the shape of its stand-in (sameShape)',()=>{
  const {api,all,set,calls}=world()
  assert.deepEqual(sameShape(api,'contract'),[])
  const stamp=createStamp({parts:all})
  assert.equal(stamp(channel('app')).ok,true)
  assert.deepEqual(calls('access.stamp')[0][1],channel('app'))
  assert.equal(stamp.length,1)
  assert.equal(createToolCall({contract:api,parts:all}).length,1)
})

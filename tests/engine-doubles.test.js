// The parts table and the stand-ins of Contract D, checked against field lists written here. A module of wave 1 is
// used when its file exists. Until then a small fake of this test takes its place and the file is printed as open.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,createHmac} from 'node:crypto'
import {existsSync} from 'node:fs'
import {doubles,rows,sameShape,shapes} from './simulator/doubles.js'

const files={contract:'../hub/engine-contract.js',identity:'../hub/engine-identity.js',journal:'../hub/engine-journal.js',
  store:'./simulator/store.js',operations:'../hub/engine-operations.js',registry:'../hub/action-registry.js'}
const exists=path=>existsSync(new URL(path,import.meta.url))
const present=name=>exists(files[name])
// One line for each file that the cross test cannot use yet.
const openLines=has=>Object.values(files).filter(path=>!has(path))
  .map(path=>'open: '+new URL(path,import.meta.url).pathname.slice(new URL('..',import.meta.url).pathname.length))
const real={}
for(const name of Object.keys(files)) if(present(name)) real[name]=await import(files[name])

const stable=value=>Array.isArray(value)?'['+value.map(stable).join(',')+']'
  :value && typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stable(value[key])).join(',')+'}'
  :JSON.stringify(value)
const sha=value=>'sha256:'+createHash('sha256').update(Buffer.isBuffer(value)?value:stable(value)).digest('hex')
const keyed=(secret,label,value)=>createHmac('sha256',secret).update(label+'\n'+stable(value)).digest('base64url')
const fakes={
  identity:{canonical:stable,sha,keyed,
    newId:(prefix,random)=>prefix+random(24).toString('base64url'),
    operationDigest:(secret,parts)=>keyed(secret,'operation-digest',parts),
    operationId:(secret,origin)=>'op_'+keyed(secret,'operation-id',origin).slice(0,32)},
  contract:{contractVersion:1,
    limits:{cardMs:86400000,lostContactMs:35000,dispatch:{calls:8,wallMs:600000,outputBytes:262144}},
    requester:value=>value,
    result:parts=>parts},
  registry:{createRegistry:list=>({revision:'fake',actions:list,action:id=>list.find(row=>row.id===id),
    targetOf:(row,input)=>({kind:row.target,id:input?.[row.target]??'new',revision:input?.revision??null})})}
}
const lib={contract:real.contract??fakes.contract,identity:real.identity??fakes.identity,
  operations:real.operations,registry:real.registry??fakes.registry}

// A view with nothing in it, with every function Contract J names that a stand-in may ask.
const emptyView=(over={})=>({run:()=>null,operation:()=>null,handoff:()=>null,waiting:()=>[],row:()=>null,rows:()=>[],
  connection:()=>null,intents:()=>[],...over})

const expected={
  access:{stamp:2,settings:1,find:2,rights:2,union:2,stateOf:2,applying:1,change:2,set:2,may:2,wider:2},
  isolation:{mayRead:4},
  operations:{identify:1,repeatOf:2,conflictOf:2,reserve:2,declineDigest:1,declined:2,delivered:2,commitOf:1},
  limits:{admit:2,fits:4,reserve:4,settle:3,enter:3,turn:2,hold:1},
  activity:{effect:1,read:1,usage:1,refused:2,list:2,log:2},
  gate:{check:2},
  cards:{show:1,card:2},
  handoffs:{raise:2,answer:2,withdraw:3,expire:1,replace:3,closeOf:2,stale:2,waiting:2},
  context:{build:2,lookUp:2,trace:2},
  routes:{choose:1,changed:2},
  turns:{first:2,run:2},
  machine:{inspect:2,prepare:2,dispatch:2,follow:3,stop:2},
  bridge:{open:1,find:2,close:2},
  scheduler:{next:2,compile:1,child:2},
  control:{steer:2,pause:2,continue:2,withdraw:2,recover:1,open:1},
  reconcile:{gather:2,settle:2},
  engine:{start:1,steer:1,pause:1,continue:1,stop:1,withdraw:1,answer:1,reconcile:1,may:1,applying:1,recover:0,close:0,change:1},
  contract:{describe:1,start:1,inspect:1,steer:1,pause:1,continue:1,stop:1,withdraw:1,answer:1,reconcile:1},
  channel:{serve:2,connect:1,pair:1},
  launcher:{run:1},
  codec:{receive:1}
}

test('the shapes table holds every part and function of the contract and no other',()=>{
  const counted=Object.fromEntries(Object.entries(shapes).map(([key,functions])=>
    [key,Object.fromEntries(Object.entries(functions).map(([name,args])=>[name,args.length]))]))
  assert.deepEqual(counted,expected)
  console.log('parts and functions, from the data:')
  for(const [key,functions] of Object.entries(shapes))
    console.log('  '+key+': '+Object.entries(functions).map(([name,args])=>name+'('+args.join(', ')+')').join(' '))
})

const has=(value,fields,what)=>assert.deepEqual(Object.keys(value).sort(),fields.split(' ').sort(),what)

// The bodies of the entry types of Contract J, and what every entry may carry from its caller's head.
const bodies={
  'operation.reserved':'action version target digest input chat origin keySha minted separateFrom deadline base commit admission',
  'limit.reserved':'actor reservation parent runs dispatches calls wallMs outputBytes money raises asks drafts draftBytes addresses fetches webBytes localMs',
  'limit.settled':'reservation used bound',
  'handoff.raised':'handoff class reason target digest card pinned candidates decline prompt expires control private answerers',
  'handoff.answered':'handoff decision digest by surface proofClass choice text',
  'handoff.closed':'handoff how',
  'call.intended':'call purpose route parts transportBytes restrictedTo caps attempt',
  'call.settled':'call outcome kept usage reply partial',
  'launch.intended':'launch attempt label',
  'effect.settled':'receipt',
  activity:'kind row',connection:'record',setting:'name value',steered:'text applied',paused:'by',continued:'by'
}
function entriesAreFormed(entries){
  assert.ok(Array.isArray(entries))
  for(const entry of entries){
    const {type,run,step,operation,...body}=entry
    assert.ok(bodies[type],'no such entry type: '+type)
    has(body,bodies[type],type)
  }
}
const changesAreFormed=changes=>{
  assert.ok(Array.isArray(changes))
  for(const change of changes){
    has(change,'table id value')
    if(change.table==='texts') has(change.value,'id author text bytes sha')
  }
}
const rowFields='kind id revision title account workspace author draftedBy withheld restrictedTo draftOf ownerOfChat universe status operation digest body'
const resultFields='v state proof ids steps waiting problem next repeated error data'
const ask={runs:1,dispatches:0,calls:6,wallMs:600000,outputBytes:262144,money:null,raises:0,asks:1,drafts:0,draftBytes:0,
  addresses:0,fetches:0,webBytes:0,localMs:0}

const switches={version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',
  own_note_save:'press',web_address:'press'}

// Every function of every stand-in is called once, and its answer is held against the fields of its contract.
async function walk(world){
  const {parts,ports}=world
  const view=emptyView()
  const entries=[],changes=[]
  const keep=answer=>{
    if(answer.entries) entries.push(...answer.entries)
    if(answer.changes) changes.push(...answer.changes)
    return answer
  }
  const run=ports.newId('run_')
  const {requester}=parts.access.stamp(view,{via:'app'})
  has(requester,'kind id account constellation workspace machine grant origin author')

  has(parts.access.settings(view),'connections hosted')
  assert.equal(parts.access.find(view,{via:'local'}),null)
  for(const rights of [parts.access.rights(view,requester),parts.access.union(view,'conn_x')])
    has(rights,'scopes actions targets providers universes automations revision')
  has(parts.access.stateOf(view,'conn_x'),'state code')
  has(parts.access.applying(view),'entries changed')
  assert.equal(parts.access.wider(view,{id:'conn_x',record:{}}),false)
  assert.deepEqual(await parts.engine.change({requester,change:null,setting:false}),{ok:true,connection:null})
  for(const op of ['pause','resume','end']){
    const changed=keep(parts.access.change(view,{op,id:'conn_x',by:'owner'}))
    has(changed,'ok entries')
    assert.deepEqual(changed.entries[0].record.switches,switches,op)
  }
  has(keep(parts.access.set(view,{name:'connections',value:true})),'ok entries')
  assert.equal(parts.access.may(requester,'raise'),true)
  assert.equal(parts.isolation.mayRead(view,requester,{kind:'note'},[]),true)
  assert.equal(parts.isolation.mayRead(view,requester,null,[]),'not_found')

  assert.deepEqual(parts.limits.admit('connection:conn_x','local'),{ok:true})
  assert.deepEqual(parts.limits.fits(view,'coordinator:x',ask,null),{ok:true})
  const reserved=keep(parts.limits.reserve(view,'coordinator:x',ask,null))
  has(reserved,'reservation entries')
  has(keep(parts.limits.settle(view,reserved.reservation,null)),'entries')
  for(const release of [await parts.limits.enter('route','owner'),await parts.limits.turn('chat_x')])
    assert.equal(typeof release,'function')
  has(parts.limits.hold('connection:conn_x'),'ok release')

  const activityRow={connection:'none',action:'notes.read',target:'none',state:'done',receipt:'none',route:'direct',count:1,address:null}
  const kindOf=answer=>{ has(keep(answer),'entries'); return answer.entries[0].kind }
  for(const name of ['effect','read']) assert.equal(kindOf(parts.activity[name](activityRow)),name)
  const usageRow={requester:{kind:requester.kind,id:requester.id,account:requester.account.id,machine:requester.machine,
    grant:requester.grant,origin:requester.origin},run,call:'call_x',kind:'turn',input:0,cacheRead:0,cacheWrite:0,output:0,reasoning:0,
    source:'provider',price:'unpriced'}
  assert.equal(kindOf(parts.activity.usage(usageRow)),'usage')
  assert.equal(kindOf(parts.activity.refused(view,{code:'paused',connection:'none',door:'local'})),'refused')
  assert.deepEqual(parts.activity.list(view,requester),[])
  assert.equal(parts.activity.log('busy',[]),undefined)

  const call={point:'admit',channel:{via:'app'},requester,entry:'start',action:'notes.save',input:{draft:'draft_x'},key:'0'.repeat(22),
    fresh:ports.newId('op_'),separateFrom:null,chat:null,base:null,deadline:null,minted:false,review:false,run,origin:null,
    operation:null,handoff:null,admission:null,ask}
  const gate=keep(parts.gate.check(view,call))
  has(gate,'ok admission rights operation digest keySha target needs needsApprover raise reservation entries changes')
  has(gate.admission,'via connection grant epoch registry switches standing constellation review at')
  has(gate.target,'kind id revision')
  assert.deepEqual(gate.entries.map(entry=>entry.type),['operation.reserved','limit.reserved'])

  has(parts.cards.show('a line'),'ok quote')
  const card=parts.cards.card(view,{class:'approval',action:'notes.save',target:gate.target,input:call.input,requester,
    launch:null,prompt:null,candidates:[],references:[],chat:null,expires:null})
  has(card,'ok card digest shown')
  has(card.card,'v title label agent action target reads provider model effort mode ceiling bytes patch text files addresses choices references chatRevision control expires machine fields')
  has(card.shown,'patch text fields files addresses references machine provider model effort mode ceiling')
  // The machine is that of the launch, for a device action the target, else none.
  const spec={class:'approval',target:{kind:'machine',id:'target-machine',revision:null},input:{},requester,prompt:null,
    candidates:[],references:[],chat:null,expires:null}
  for(const [action,launch,machine] of [['tasks.run',{machine:'launch-machine'},'launch-machine'],
    ['devices.run.open_url',null,'target-machine'],['notes.save',null,null]]){
    const made=parts.cards.card(view,{...spec,action,launch})
    assert.deepEqual([made.card.machine,made.shown.machine,made.card.fields,made.shown.fields],[machine,machine,[],[]],action)
  }

  const raise={run,step:0,operation:gate.operation,class:'approval',reason:null,target:gate.target,card:card.card,digest:card.digest,
    pinned:[],decline:null,prompt:null,expires:card.card.expires,control:'press',private:false,answerers:'owner',candidates:[]}
  const raised=keep(parts.handoffs.raise(view,raise))
  has(raised,'ok handoff entries changes')
  const open={id:raised.handoff,...raise,card:'text_x',candidates:null,state:'open'}
  const held=emptyView({handoff:()=>open,waiting:()=>[open]})
  const answered=keep(parts.handoffs.answer(held,{handoff:raised.handoff,digest:card.digest,decision:'approve',choice:null,
    text:'yes',shown:[],requester,channel:{via:'app',proof:'os-prompt'}}))
  has(answered,'ok handoff first entries changes')
  has(keep(parts.handoffs.withdraw(held,raised.handoff,'withdrawn')),'entries')
  has(parts.handoffs.expire(held),'entries runs')
  has(keep(parts.handoffs.replace(held,raised.handoff,
    {card:card.card,digest:card.digest,pinned:[],candidates:[],decline:null,expires:card.card.expires})),'handoff entries changes')
  has(parts.handoffs.closeOf(held,'conn_x'),'entries runs')
  assert.equal(parts.handoffs.stale(held,raised.handoff),false)
  assert.deepEqual(parts.handoffs.waiting(held,requester),[open])

  const input={run,requester,route:null,purpose:'reasoning-only',text:'hello',references:[],continues:null}
  const built=parts.context.build(view,input)
  has(built,'parts instructions tools manifest left learn restrictedTo bytes')
  assert.equal(built.restrictedTo,'none')
  has(parts.context.lookUp(view,{run,requester,route:null,kind:'context',query:'note',id:null}),'ok summaries')
  assert.deepEqual(parts.context.trace(view,run),[])

  const [route]=ports.catalogue.routes(null)
  has(route,'id provider connection type host model effort holds permissions takes context price cap bridge relaysPrompts reportedMode revision seenAt found ready allowed available reason')
  has(parts.routes.choose({purpose:'reasoning-only',catalogue:[route]}),'ok route why')
  // With nothing changed the answer is the catalogue's whole record, whatever form was handed in.
  for(const given of [route,{route:route.id,revision:route.revision,effort:null,mode:null}])
    assert.deepEqual(parts.routes.changed([route],given),{same:true,route})
  assert.deepEqual(parts.routes.changed([],route),{same:false,route:null})

  const first=keep(parts.turns.first(view,{run,requester,rights:gate.rights,input:{text:'hello'},chat:'chat_x',pinned:null}))
  has(first,'ok call entries')
  has(first.call,'call run purpose route instructions parts tools schema caps manifest bytes learn')
  assert.equal(first.entries[0].restrictedTo,'none')
  has(first.entries[0].route,'connection provider type model effort host revision')
  const end=keep(await parts.turns.run({id:run},first.call))
  has(end,'state code reply entries changes')

  const launchId=ports.newId('op_')
  const prepared=keep(parts.machine.prepare(view,{run,step:0,operation:gate.operation,launchId,attempt:1,requester,
    rights:gate.rights,choice:null,goal:'a goal',continuity:null,references:[],needsApprover:false,approver:null}))
  has(prepared,'ok launch entries changes')
  const launchFields='v operation run step machine provider connection action version target digest requester actor workspace goal continuity inputs model effort mode permission routeRevision budget epoch deadline lostContactMs needsApprover approver bridge resultTo'
  has(prepared.launch,launchFields)
  has(prepared.entries[0].launch,launchFields)
  assert.match(prepared.entries[0].launch.goal,/^text_/)
  for(const driven of [await parts.machine.dispatch({id:run},prepared.launch),await parts.machine.follow({id:run},prepared.launch,0)])
    has(keep(driven),'state code reply entries changes')
  has(await parts.machine.stop({id:run},launchId),'state')

  const opened=parts.bridge.open({run,launch:launchId,epoch:7,connection:null})
  has(opened,'capability')
  assert.deepEqual(parts.bridge.find(opened.capability,{pid:1,path:'x'}),{ok:true,run,launch:launchId})
  assert.deepEqual(parts.bridge.close({run},'ended'),[run])

  has(parts.scheduler.next(view,run),'end')
  has(parts.scheduler.compile({id:'auto',revision:1}),'steps digest revision')
  has(parts.scheduler.child(view,{run,rights:gate.rights,goal:'g',inputs:[],budget:ask,expiry:1,scopes:['ask']}),
    'ok requester scopes ask deadline')

  const known=emptyView({operation:op=>({operation:op,run,step:0,action:'notes.save',version:1,target:gate.target,
    digest:gate.digest,requester:gate.entries[0].admission}),waiting:()=>[open]})
  for(const name of ['steer','pause','continue','withdraw'])
    has(keep(parts.control[name](known,{operation:gate.operation,requester,text:name==='steer'?'left':null,own:null})),
      'ok state entries changes start')
  has(keep(parts.control.recover(view)),'entries reconcile resume')
  assert.deepEqual(parts.control.open(view),[])

  const found=await parts.reconcile.gather(view,gate.operation)
  has(found,'operation by state receipt report reply at')
  has(found.receipt,'v id operation action version target digest run step epoch executor attempt outcome proof revision evidence approver requester at')
  has(keep(parts.reconcile.settle(view,found)),'state code reply entries changes')

  const results=[]
  for(const name of Object.keys(expected.contract)) results.push(await parts.contract[name]({requester,input:{}}))
  for(const name of Object.keys(expected.engine).slice(0,8)) results.push(await parts.engine[name]({requester,input:{}}))
  results.push(await parts.toolCall({requester,tool:'luma_status',input:{}}))
  for(const result of results) has(result,resultFields)
  await parts.engine.recover()
  parts.engine.close()
  assert.deepEqual(parts.stamp({via:'app'}),{ok:true,requester})

  parts.channel.serve({},{})
  has(parts.channel.connect({}),'close')
  const [a,b]=parts.channel.pair({})
  a.send('line')
  assert.deepEqual(b.lines(),['line'])
  assert.equal(await parts.launcher.run({argv:[]}),0)
  assert.equal(await parts.codec.receive({}),null)

  entriesAreFormed(entries)
  changesAreFormed(changes)

  // Ports of Contract P.
  assert.ok(Buffer.isBuffer(ports.secret),'the secret port is a value and no function')
  assert.equal(ports.secret.length,32)
  assert.equal(ports.random(24).length,24)
  assert.equal(typeof ports.machineId,'string')
  assert.equal(typeof ports.clock.now(),'number')
  let slept=false
  const sleeping=ports.clock.sleep(10).then(()=>{slept=true})
  await ports.clock.advance(9)
  assert.equal(slept,false)
  await ports.clock.advance(1)
  await sleeping
  assert.equal(slept,true)
  for(const op of ['do','launch','poll','stop','answer','lookup','withdraw','acknowledge'])
    assert.equal((await ports.link.send(ports.machineId,{id:'1',op,body:{}})).ok,true,op)
  const events=[]
  for await(const event of ports.models.call({call:'call_x'})) events.push(event.type)
  assert.deepEqual(events,['usage','reply'])
  assert.equal(ports.models.kept('call_x'),null)
  assert.equal(ports.presence.check({via:'app'}).ok,true)
  assert.equal(typeof ports.authority.epoch(),'number')
  assert.deepEqual(ports.authority.revocations(),[])
  has(ports.catalogue.machine(ports.machineId),'hosts shared class account online name platform load actions sessions seenAt')
  assert.deepEqual(ports.catalogue.list(),[ports.machineId])
  await ports.catalogue.refresh(ports.machineId)
  has(await ports.web.fetch('https://example.invalid/'),'ok text bytes sha at')

  const note=ports.products.item(view,{kind:'note',id:route.id})
  assert.equal(note,null)
  const read=ports.products.read(view,{action:'notes.read',input:{},target:gate.target,requester})
  has(read,'ok data evidence omitted cursor')
  has(read.data[0],'kind author at value source restrictedTo partial omitted sources')
  assert.deepEqual(ports.products.precheck(view,{}),{ok:true})
  const held1=ports.products.item(view,{kind:'note',id:read.data[0].source.id})
  has(held1,rowFields)
  for(const action of ['notes.draft.change','notes.save']){
    const command={operation:ports.newId('op_'),digest:'d',action,target:{kind:'note',id:held1.id,revision:held1.revision},
      input:{content:'new words'}}
    const made=ports.products.change(view,{command,item:held1,author:requester.author})
    has(made,'ok changes revision evidence data')
    const [{table,value}]=made.changes
    assert.equal(table,action==='notes.save'?'notes':'drafts')
    has(value,rowFields)
    assert.equal(value.operation,command.operation)
    const stored=emptyView({rows:name=>name===table?[value]:[]})
    has(ports.products.readBack(stored,{operation:command.operation,target:command.target}),'revision sha')
    has(ports.products.find(stored,command.operation),'target revision sha digest')
  }
  return {entries,changes,results,requester,gate,run}
}

test('each stand-in answers in the form its contract gives',async()=>{
  const world=doubles({lib})
  assert.deepEqual(Object.keys(world.parts).sort(),
    [...Object.keys(expected).filter(key=>key!=='operations'),'stamp','toolCall'].sort())
  has(world.ports,'clock random newId secret link models products web catalogue presence authority machineId')
  for(const key of Object.keys(world.parts).filter(key=>key in shapes)) assert.deepEqual(sameShape(world.parts[key],key),[],key)
  await walk(world)
  assert.equal(world.calls('gate.check').length,1)
  assert.equal(world.calls('gate.check')[0][1].action,'notes.save')

  has(rows[0],'id version title line input result effect scope second target executors review timeoutMs cancel retry proof size limit exposure door family freeText')
  for(const {result} of rows){
    assert.deepEqual([result.type,result.required,result.properties.state.type],['object',['state'],'string'])
    assert.equal('additionalProperties' in result,false)
  }
  assert.deepEqual(rows.map(row=>[row.effect,row.retry,row.review.connection]),
    [['read','safe','none'],['draft','keyed','none'],['commit','keyed','press']])
  if(real.registry){
    const {effects,scopes,proofs,doors}=real.contract??{}
    if(effects) assert.deepEqual(real.registry.rowProblems(rows,{effects,scopes,proofs,doors}),[])
  }
})

test('sameShape finds a missing function, a renamed one and a wrong argument count',()=>{
  const good={choose:input=>input,changed:(catalogue,route)=>route}
  assert.deepEqual(sameShape(good,'routes'),[])
  assert.deepEqual(sameShape({choose:good.choose},'routes'),[{function:'changed',problem:'missing'}])
  assert.deepEqual(sameShape({choose:good.choose,moved:good.changed},'routes'),
    [{function:'changed',problem:'missing'},{function:'moved',problem:'extra'}])
  assert.deepEqual(sameShape({...good,changed:route=>route},'routes'),[{function:'changed',problem:'count'}])
  assert.throws(()=>sameShape(good,'nothing'),/no such part/)
})

test('the real journal, contract and identity accept what the stand-ins return, for each file that exists',async()=>{
  for(const line of openLines(exists)) console.log(line)
  if(real.operations)
    assert.deepEqual(sameShape(real.operations.createOperations(
      {clock:{now:()=>0},secret:Buffer.alloc(32),limits:lib.contract.limits}),'operations'),[])
  const world=doubles({lib})
  const {entries,changes,results,requester,gate,run}=await walk(world)
  if(real.contract){
    real.contract.requester(requester)
    for(const result of results) real.contract.result({...result})
  }
  if(real.identity)
    assert.equal(gate.digest,real.identity.operationDigest(world.ports.secret,
      {action:'notes.save',version:1,target:gate.target,input:{draft:'draft_x'}}))
  // A connection's own call, so that an admission with a connection is judged too.
  const connectionId=world.ports.newId('conn_')
  const agent=lib.contract.requester({...requester,kind:'connection',id:connectionId,grant:1,
    origin:{connection:connectionId,grant:1},author:{kind:'connection',id:connectionId,label:'none'}})
  const asked=world.parts.gate.check(emptyView(),{point:'admit',channel:{via:'local'},requester:agent,entry:'start',
    action:'notes.draft.change',input:{note:'note-x',content:'words'},key:'c'.repeat(22),fresh:world.ports.newId('op_'),
    separateFrom:null,chat:null,base:null,deadline:null,minted:false,review:false,run,origin:null,operation:null,
    handoff:null,admission:null,ask})
  assert.deepEqual(asked.admission.switches,switches)
  assert.equal(gate.admission.switches,null)
  entries.push(...asked.entries)
  changes.push(...asked.changes)
  assert.deepEqual([...new Set(entries.map(entry=>entry.type))].sort(),Object.keys(bodies).sort(),
    'one entry of every kind that a stand-in hands over')
  if(!(real.journal && real.store && real.contract)) return
  const {moves,contractVersion}=real.contract
  const journal=await real.journal.openJournal({store:real.store.createStore({clock:world.ports.clock}),
    clock:world.ports.clock,moves,versions:[contractVersion,contractVersion-1]})
  const head={epoch:world.ports.authority.epoch(),workspace:requester.workspace,account:requester.account.id,
    requester:{kind:requester.kind,id:requester.id,account:requester.account.id,machine:requester.machine,grant:requester.grant,
      origin:requester.origin},
    run,step:null,operation:gate.operation}
  // One append, so that the journal judges every body. The head fills what a part was not given.
  await journal.transact(()=>({entries:entries.map(entry=>({...head,...entry})),changes,value:null}),{flush:true,lane:'owner'})
  await journal.close()
})

test('a refusal set for one function comes back in the refusal form',async()=>{
  const world=doubles({lib,answers:{'limits.fits':{ok:false,code:'limit_reached'}}})
  assert.deepEqual(world.parts.limits.fits(emptyView(),'a',ask,null),{ok:false,code:'limit_reached',at:null,entries:[]})
  world.set('gate.check',{ok:false,code:'paused',check:'2'})
  assert.deepEqual(world.parts.gate.check(emptyView(),{}),
    {ok:false,code:'paused',check:'2',at:null,operation:null,candidates:[],entries:[],raise:null})
  assert.deepEqual(world.parts.limits.admit('a','local'),{ok:true},'the others still say yes')
  world.set('turns.run',()=>({state:'blocked',code:'busy',reply:null,entries:[],changes:[]}))
  const driven=world.parts.turns.run({},{})
  assert.ok(driven instanceof Promise)
  assert.equal((await driven).state,'blocked')
  assert.throws(()=>world.set('gate.nothing',{}),/no such function/)

  const denied=doubles({lib,allow:false})
  assert.deepEqual(denied.parts.limits.admit('a','local'),{ok:false,code:'unsupported',at:null,entries:[]})
  assert.equal(denied.parts.access.may({},'answer'),false)
  assert.deepEqual(denied.parts.engine.may('op_synthetic'),{ok:false,state:'blocked',code:'unsupported'})
  assert.equal((await denied.parts.engine.change({})).code,'unsupported')
  assert.equal(denied.parts.isolation.mayRead(emptyView(),{},{kind:'note'},[]),'not_found')
})

test('a file that is not merged yet is printed as open',()=>{
  assert.deepEqual(openLines(()=>true),[])
  assert.deepEqual(openLines(path=>path!==files.journal && path!==files.store),
    ['open: hub/engine-journal.js','open: tests/simulator/store.js'])
})

test('the gate stand-in reserves nothing for an entry that starts nothing or for a typed read',()=>{
  const {parts,ports}=doubles({lib})
  const view=emptyView()
  const {requester}=parts.access.stamp(view,{via:'app'})
  const call={point:'admit',channel:{via:'app'},requester,entry:'stop',action:null,input:null,key:null,fresh:null,
    separateFrom:null,chat:null,base:null,deadline:null,minted:false,review:false,run:null,origin:null,
    operation:'op_journalled',handoff:null,admission:null,ask}
  const nothing=(given,operation)=>{
    const answer=parts.gate.check(view,given)
    assert.equal(answer.ok,true)
    assert.equal(answer.needs,'none')
    assert.equal(answer.operation,operation,given.entry+' '+given.action)
    assert.deepEqual([answer.entries,answer.changes,answer.reservation],[[],[],null],given.entry+' '+given.action)
    return answer
  }
  for(const entry of ['describe','inspect','pause','continue','stop','withdraw','reconcile'])
    nothing({...call,entry},'op_journalled')
  nothing({...call,entry:'inspect',point:'arrive'},'op_journalled')
  // A steer answers the ID that its key gives, and not the run's operation.
  const key='k'.repeat(22)
  nothing({...call,entry:'steer',key},lib.identity.operationId(ports.secret,['client',requester.account.id,requester.workspace,key]))
  const read={...call,entry:'start',action:'notes.read',input:{note:'note-x'},operation:null,fresh:'op_fresh',ask:null}
  assert.equal(nothing(read,'op_fresh').target.kind,'note')
  // A read step of a run.
  nothing({...read,channel:null,run:'run_x',origin:['step','run_x',1,'none',0]},'op_fresh')
})

test('an aborted signal ends a sleep at once, and a refusal set for a port comes back as it was set',async()=>{
  const world=doubles({lib})
  let woken=false
  world.ports.clock.sleep(1000,AbortSignal.abort()).then(()=>{woken=true})
  await Promise.resolve()
  assert.equal(woken,true)
  world.set('link.send',{ok:false,code:'not_found'})
  assert.deepEqual(await world.ports.link.send(world.ports.machineId,{id:'1',op:'poll',body:{}}),{ok:false,code:'not_found'})
})

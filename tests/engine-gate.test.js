// The gate (Contract W) over the real journal, operations and registry. The neighbours of wave 2 are
// the stand-ins of Contract D, set here to the answer that a case needs.
import {answered,createWorld} from './simulator/world.js'
import * as surfaces from './simulator/surfaces.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {fixture} from './simulator/fixture.js'
import {app,portal,agent as agentSurface} from './simulator/surfaces.js'
import * as codec from '../hub/connector-mcp.js'
import * as launcher from '../hub/luma-mcp.js'
import * as channels from '../hub/connector-channel.js'
import {createCards} from '../hub/engine-cards.js'
import {createRoutes} from '../hub/engine-routes.js'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operationsModule from '../hub/engine-operations.js'
import * as registryModule from '../hub/action-registry.js'
import {openJournal} from '../hub/engine-journal.js'
import {createStore} from './simulator/store.js'
import {doubles, sameShape} from './simulator/doubles.js'
import {createGate} from '../hub/engine-gate.js'

const {registry}=registryModule
const {asks,limits}=contract
const DAY=86400000
const ACCOUNT='11111111-1111-4111-8111-111111111111', CONSTELLATION='22222222-2222-4222-8222-222222222222'
const WORKSPACE='33333333-3333-4333-8333-333333333333', MACHINE='44444444-4444-4444-8444-444444444444'
const NOTE='55555555-5555-4555-8555-555555555555', OTHER='66666666-6666-4666-8666-666666666666'
const FOREIGN='77777777-7777-4777-8777-777777777777'
const KEY='k'.repeat(22), KEY2='m'.repeat(22), KEY3='n'.repeat(22)

const person=(kind,author)=>contract.requester({kind,id:kind==='web'?'web_1':MACHINE,account:{id:ACCOUNT,standing:'owner'},
  constellation:CONSTELLATION,workspace:WORKSPACE,machine:MACHINE,grant:'none',origin:'none',author})
const OWNER=person('coordinator',{kind:'owner',id:ACCOUNT,label:'none'})
const PORTAL=person('web',{kind:'owner',id:ACCOUNT,label:'none'})
const agent=(id='conn_one')=>contract.requester({kind:'connection',id,account:{id:ACCOUNT,standing:'owner'},constellation:CONSTELLATION,
  workspace:WORKSPACE,machine:MACHINE,grant:1,origin:{connection:id,grant:1},author:{kind:'connection',id,label:'none'}})
const AGENT=agent(), OTHER_AGENT=agent('conn_two')

const channel=(via,over={})=>({via,account:{id:ACCOUNT,standing:'owner'},constellation:CONSTELLATION,workspace:WORKSPACE,
  machine:MACHINE,deviceClass:{local:'hub',paired:'desktop',hosted:'worker',app:'desktop',portal:'web',bridge:'hub'}[via]??'hub',
  shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,proof:null,...over})

const ref=r=>({kind:r.kind,id:r.id,account:r.account.id,machine:r.machine,grant:r.grant,origin:r.origin})
const everything=()=>({scopes:new Set(contract.scopes),actions:new Set(registry.actions.map(a=>a.id)),targets:new Map(),
  providers:'all',universes:'all',automations:'all',revision:registry.revision})

// One world: a journal, the gate and the settable neighbours.
function world(rows=null,given=null){
  const d=doubles({lib:{contract,identity,operations:operationsModule,registry:registryModule}})
  const {ports,parts}=d
  const journal=openJournal({store:createStore({clock:ports.clock}),clock:ports.clock,moves:contract.moves,versions:[1,0]})
  const operations=operationsModule.createOperations({clock:ports.clock,secret:ports.secret,limits})
  const gate=createGate({...parts,registry:given??(rows?registryModule.createRegistry(rows):registry),machineId:ports.machineId,operations,catalogue:ports.catalogue,products:ports.products,
    authority:ports.authority,clock:ports.clock})
  const w={d,ports,parts,journal,gate,operations,view:journal.view,rights:everything(),who:OWNER,count:0}
  d.set('access.stamp',(view,ch)=>({ok:true,requester:w.who}))
  d.set('access.rights',()=>w.rights)
  d.set('access.settings',()=>({connections:true,hosted:true}))
  // The data rule is isolation's: here it lets everything through until a case says otherwise.
  d.set('isolation.mayRead',true)
  return w
}

const newRun=w=>'run_'+String(++w.count).padStart(32,'0')
const freshOp=w=>'op_'+String(++w.count).padStart(32,'0')

// A CALL of a start by the owner's app, unless a case says otherwise.
function call(w,over={}){
  const requester=over.requester??OWNER
  const via=requester===PORTAL?'portal':requester.kind==='connection'?'local':'app'
  w.who=requester
  return {point:'admit',channel:channel(via),requester,entry:'start',action:'files.write',
    input:{chat:'chat_1',name:'a.txt',content:'x'},key:KEY,fresh:freshOp(w),separateFrom:null,chat:null,base:null,
    deadline:null,minted:false,review:false,run:newRun(w),origin:null,operation:null,handoff:null,admission:null,
    ask:asks.command,...over}
}

const head=(c,r,over={})=>({epoch:r?.admission?.epoch??1,workspace:WORKSPACE,account:ACCOUNT,requester:ref(c.requester),
  run:c.run,step:null,operation:r?.operation??c.operation,...over})

// The check alone, inside a transaction, with nothing stored.
const check=(w,c)=>w.journal.transact(view=>({value:w.gate.check(view,c)}))

const write=(w,entries,changes=[])=>w.journal.transact(()=>({entries,changes,value:null}))

const opened=(c,r,kind='command',over={})=>({type:'run.opened',...head(c,r),chat:'chat_1',turn:null,kind,parent:null,
  contract:1,registry:registry.revision,asked:[0],deadline:null,automation:null,draftedBy:null,...over})
const stepOpened=(c,r,action=c.action,index=0)=>({type:'step.opened',...head(c,r),index,action,title:'Step',required:true,
  machine:'none',provider:'none',inputRevision:null})

// Admits a call and stores what the engine would store with it.
async function admit(w,c,{kind='command',step=true}={}){
  const r=await check(w,c)
  assert.equal(r.ok,true,JSON.stringify(r))
  const entries=[opened(c,r,kind),...r.entries.map(e=>({...head(c,r),step:0,...e}))]
  if(step) entries.push(stepOpened(c,r))
  await write(w,entries,r.changes)
  return r
}

// Stores the card of a raise, through the stand-in of handoffs, and the move to waiting.
async function raise(w,c,r,given=r.raise,{wait=true}={}){
  let handoff
  await w.journal.transact(view=>{
    const made=w.parts.handoffs.raise(view,{run:c.run,step:0,operation:r.operation,...given})
    handoff=made.handoff
    const entries=made.entries.map(e=>({...head(c,r),...e}))
    if(wait) entries.push({type:'state',...head(c,r),of:0,from:'running',to:'waiting',reason:null},
      {type:'state',...head(c,r),of:'run',from:'running',to:'waiting',reason:null})
    return {entries,changes:made.changes,value:null}
  })
  return w.view.handoff(handoff)
}

async function answer(w,c,r,h,decision='approve'){
  await w.journal.transact(view=>{
    const made=w.parts.handoffs.answer(view,{handoff:h.id,digest:h.digest,decision,choice:null,text:null,
      requester:OWNER,channel:channel('app')})
    return {entries:made.entries.map(e=>({...head(c,r),...e})),changes:made.changes,value:null}
  })
}

const press=(w,h,{requester=OWNER,digest=h.digest,decision='approve',choice=null,run=null}={})=>
  call(w,{point:'press',requester,entry:'answer',action:null,
    input:{handoff:h.id,digest,decision,choice,text:null,shown:[]},handoff:h.id,key:null,run,ask:null})

const later=(w,c,r,point)=>call(w,{...c,point,channel:null,operation:r.operation,key:null,ask:null,admission:r.admission})

const task=(over={})=>({action:'tasks.run',input:{machine:MACHINE,provider:'synthetic',goal:'Do the thing.'},
  ask:asks.dispatch,...over})
// A task that names one item, so that the data rule has something to judge.
const referred=(over={})=>task({input:{machine:MACHINE,provider:'synthetic',goal:'Do the thing.',
  references:[{kind:'note',id:NOTE,revision:1}]},...over})
const draftChange=(over={})=>({action:'notes.draft.change',input:{note:NOTE,base_revision:1,content:'new text'},
  ask:asks.draft,...over})

const has=(r,type)=>r.entries.some(e=>e.type===type)
const refused=(r,code,where,at)=>{
  assert.equal(r.ok,false,where+" "+JSON.stringify(r))
  assert.equal(r.code,code,where)
  if(at!==undefined) assert.equal(r.check,at,where)
}

// ---------------------------------------------------------------- a run to stand in
// A stored run with its own operation, for a step or a bridge call.
async function seedRun(w,{requester=OWNER,via=requester.kind==='connection'?'local':'app',action='luma.ask',
  input={text:'hello'},epoch=1,review=false,kind='turn'}={}){
  const run=newRun(w), operation=freshOp(w)
  const connection=requester.origin==='none'?'none':requester.origin.connection
  const admission={via,connection,grant:requester.grant,epoch,registry:registry.revision,switches:null,
    standing:'owner',constellation:CONSTELLATION,review,at:w.ports.clock.now()}
  const c={requester,run,operation,action}
  const text=identity.canonical(input), id='text_'+operation.slice(3)
  await write(w,[opened(c,{admission,operation},kind),
    {type:'operation.reserved',...head(c,{admission,operation}),action,version:1,target:{kind:'none',id:'none',revision:null},
      digest:'digest_of_'+run,input:id,chat:null,origin:'client',keySha:null,minted:false,separateFrom:null,deadline:null,
      base:null,commit:null,admission},
    {type:'step.opened',...head(c,{admission,operation}),index:0,action,title:'Turn',required:true,machine:'none',
      provider:'none',inputRevision:null}],
    [{table:'texts',id,value:{id,author:requester.author,text,bytes:Buffer.byteLength(text),sha:identity.sha(Buffer.from(text))}}])
  return {run,operation,admission,requester}
}

// A tool call that a provider makes inside the run.
function bridge(w,seeded,over={}){
  const requester=contract.bridgeOf(seeded.requester,seeded.run,'synthetic')
  return call(w,{requester,channel:channel('bridge'),run:seeded.run,origin:['bridge',seeded.run,'op_launch',KEY2],
    key:KEY2,...over})
}

// A step that Luma takes itself.
const stepCall=(w,seeded,over={})=>call(w,{requester:seeded.requester,channel:null,run:seeded.run,
  origin:['step',seeded.run,1,'none',0],key:null,...over})

// ================================================================ the order
const paused={state:'paused',code:'paused'}
const granted=(w,edit)=>{ const rights=everything(); edit(rights); w.rights=rights }
const stale={ok:false,code:'stale_revision',place:null,candidates:[]}

// Causes of one bridge call of a connection's run, in the order of the checks.
const causes=[
  {name:'0 bucket full',check:'0',code:'limit_reached',apply:(w)=>w.d.set('limits.admit',{ok:false,code:'limit_reached'})},
  {name:'1 setting off',check:'1',code:'not_connected',apply:w=>w.d.set('access.settings',()=>({connections:false,hosted:false}))},
  {name:'2 paused',check:'2',code:'paused',apply:w=>w.d.set('access.stateOf',paused)},
  {name:'3 old epoch',check:'3',code:'coordinator_offline',apply:w=>w.ports.authority.raise()},
  {name:'4b scope',check:'4',code:'scope_needed',apply:w=>granted(w,r=>r.scopes.delete('tasks:run'))},
  {name:'4d machine',check:'4',code:'target_not_granted',apply:(w,c)=>{
    w.d.set('catalogue.machine',id=>({hosts:true,shared:false,class:'desktop',account:ACCOUNT,online:true}))
    w.rights={...w.rights,targets:new Map([['tasks:run',new Set([MACHINE])]]),providers:new Set([MACHINE+'/synthetic'])}
    c.input.machine=OTHER
  }},
  {name:'4g answer only',check:'4',code:'unsupported',answerOnly:true},
  {name:'4 shape',check:'4',code:'invalid_input',apply:(w,c)=>{ c.input.extra=1 }},
  {name:'4 text',check:'4',code:'text_not_displayable',apply:(w,c)=>{
    w.d.set('cards.show',text=>text.includes('\u202e')?{ok:false,code:'text_not_displayable'}:{ok:true,quote:text})
    c.input.goal='a\u202eb'
  }},
  {name:'5a data rule',check:'5',code:'not_found',apply:w=>w.d.set('isolation.mayRead','not_found')},
  {name:'5b key',check:'5',code:'key_required',apply:(w,c)=>{ c.key=null; c.origin=['bridge',c.run,'op_launch',null] }},
  {name:'5c revision',check:'5',code:'stale_revision',apply:w=>w.d.set('products.precheck',stale)},
  {name:'6 count',check:'6',code:'limit_reached',apply:w=>w.d.set('limits.fits',{ok:false,code:'limit_reached'})},
  {name:'7 same content open',check:'7',code:'possible_repeat',setup:async(w,seeded)=>{
    const c=bridge(w,seeded,{...referred(),key:KEY3,origin:['bridge',seeded.run,'op_launch',KEY3]})
    const r=await check(w,c)
    assert.equal(r.ok,true,JSON.stringify(r))
    await write(w,r.entries.map(e=>({...head(c,r),...e})),r.changes)
  }}
]

async function bridgeCase(chosen){
  const w=world()
  const seeded=await seedRun(w,{requester:AGENT,input:{text:'hello',answer_only:chosen.some(c=>c.answerOnly)}})
  for(const cause of chosen) await cause.setup?.(w,seeded)
  const c=bridge(w,seeded,referred({key:KEY2}))
  c.input={...c.input}
  for(const cause of chosen) cause.apply?.(w,c)
  return check(w,c)
}

test('the first failing check answers, for every pair of causes',async()=>{
  const base=await bridgeCase([])
  assert.equal(base.ok,true,JSON.stringify(base))
  for(let first=0; first<causes.length; first++){
    refused(await bridgeCase([causes[first]]),causes[first].code,causes[first].name,causes[first].check)
    for(let second=first+1; second<causes.length; second++){
      // An ask that may only answer has no task open, so these two cannot meet.
      if(causes[first].answerOnly && causes[second].setup) continue
      const r=await bridgeCase([causes[first],causes[second]])
      refused(r,causes[first].code,causes[first].name+' with '+causes[second].name,causes[first].check)
    }
  }
  // An unknown action is judged at 4, behind 0 to 3, and before the grant.
  for(const cause of causes.slice(0,4)){
    const w=world(), seeded=await seedRun(w,{requester:AGENT})
    const c=bridge(w,seeded,{action:'no.such.action'})
    cause.apply(w,c)
    refused(await check(w,c),cause.code,'unknown action with '+cause.name,cause.check)
  }
  // Within check 1 the label from inside a run comes after the setting. Check 7 comes after 6.
  const w=world()
  w.d.set('access.settings',()=>({connections:false,hosted:false}))
  const inside=call(w,{requester:AGENT,channel:channel('local',{insideRun:true,label:'a'})})
  refused(await check(w,inside),'not_connected','setting with inside a run','1')
})

// ================================================================ the plan's table
// Each row of the plan's table (12:224-248): the cause, the code and the check.
const tableRows=[]
const row=(at,cause,code,make)=>tableRows.push({at,cause,code,make})
const agentCall=(w,over={})=>call(w,{requester:AGENT,...over})
const withState=(code)=>w=>{ w.d.set('access.stateOf',{state:code,code}); return agentCall(w) }

row('0','an admission bucket is full','limit_reached',w=>{ w.d.set('limits.admit',{ok:false,code:'limit_reached'}); return agentCall(w) })
row('1','the Connections setting is off','not_connected',w=>{ w.d.set('access.settings',()=>({connections:false,hosted:false})); return agentCall(w) })
row('1','the hosted switch is off','not_connected',w=>{ w.d.set('access.settings',()=>({connections:true,hosted:false}))
  return agentCall(w,{channel:channel('hosted')}) })
row('1','the standing is not the owner','not_connected',w=>agentCall(w,{channel:channel('local',{account:{id:ACCOUNT,standing:'member'}})}))
row('1','a share row is on the machine','not_connected',w=>agentCall(w,{channel:channel('local',{shares:1})}))
row('1','the device class is wrong for the door','not_connected',w=>agentCall(w,{channel:channel('local',{deviceClass:'phone'})}))
row('1','a label from inside a run','inside_a_run',w=>agentCall(w,{channel:channel('local',{insideRun:true,label:'a'})}))
row('1','a label from a peer that cannot be placed','inside_a_run',w=>agentCall(w,{channel:channel('local',{insideRun:null,label:'a'})}))
row('2','the channel does not give this requester','not_connected',w=>{ const c=agentCall(w); w.who=OTHER_AGENT; return c })
row('2','the connection is pending','not_connected',withState('not_connected'))
row('2','the connection is paused','paused',withState('paused'))
row('2','a sign-out suspended it','signed_out',withState('signed_out'))
row('2','it came back from a backup','restored',withState('restored'))
row('2','it has ended','ended',withState('ended'))
row('3','a pending revocation ends it','ended',w=>{
  w.d.set('access.applying',{entries:[],changed:[AGENT.id]})
  w.d.set('access.stateOf',{state:'ended',code:'ended'}); return agentCall(w) })
row('3','the call was admitted under an old epoch','coordinator_offline',async w=>{
  const seeded=await seedRun(w,{requester:AGENT}); w.ports.authority.raise(); return bridge(w,seeded,task()) })
row('4','the scope is not in the grant','scope_needed',w=>{ granted(w,r=>r.scopes.delete('ask')); return agentCall(w) })
row('4','the action ID is not in the grant, or its press switches were refused','scope_needed',w=>{
  granted(w,r=>r.actions.delete('files.write')); return agentCall(w) })
row('4','the second scope is not in the grant','scope_needed',w=>{ granted(w,r=>r.scopes.delete('tasks:run'))
  return agentCall(w,{action:'machines.inspect.providers',input:{},ask:null}) })
row('4','a machine of the owner that the grant does not name','target_not_granted',w=>{
  w.rights={...w.rights,targets:new Map([['tasks:run',new Set([OTHER])]]),providers:new Set([OTHER+'/synthetic'])}
  return agentCall(w,task()) })
row('4','a provider that the grant does not name','target_not_granted',w=>{
  w.rights={...w.rights,providers:new Set([MACHINE+'/other'])}
  return agentCall(w,task()) })
row('4','a note outside the grant','not_found',w=>{ w.rights={...w.rights,targets:new Map([['notes:draft',new Set([OTHER])]])}
  return agentCall(w,draftChange()) })
row('4','a made up machine','not_found',w=>agentCall(w,task({input:{machine:OTHER,provider:'synthetic',goal:'x'}})))
row('4','a machine of another account','not_found',w=>{
  w.d.set('catalogue.machine',{hosts:true,shared:true,class:'desktop',account:FOREIGN,online:true})
  return agentCall(w,task()) })
row('4','outside the door\'s ceiling','unsupported',w=>agentCall(w,{channel:channel('hosted'),...task()}))
row('4','an action that stays with a person','needs_person',w=>agentCall(w,{action:'notes.undo',
  input:{note:NOTE,revision:1,operation:'op_x'}}))
row('4','an action that is not offered','unsupported',async w=>stepCall(w,await seedRun(w),{action:'luma.status',input:{},ask:null}))
row('5','the item is withheld, restricted or foreign','not_found',w=>{ w.d.set('isolation.mayRead','not_found'); return agentCall(w) })
row('5','the key is missing','key_required',w=>agentCall(w,{key:null}))
row('5','the key is too short','key_required',w=>agentCall(w,{key:'short'}))
row('5','the key is too old','key_expired',async w=>{ await admit(w,agentCall(w)); await w.ports.clock.advance(31*DAY); return agentCall(w) })
row('5','the key was used with another input','key_reused',async w=>{ await admit(w,agentCall(w))
  return agentCall(w,{input:{chat:'chat_1',name:'b.txt',content:'y'}}) })
row('5','the key was used with another chat','key_reused',async w=>{ await admit(w,agentCall(w)); return agentCall(w,{chat:'chat_2'}) })
row('5','the named target fits more than one item','ambiguous',w=>{
  w.d.set('products.precheck',{ok:false,code:'ambiguous',place:'target',candidates:[]}); return agentCall(w) })
row('5','the named revision is stale','stale_revision',w=>{ w.d.set('products.precheck',stale); return agentCall(w) })
row('6','a count is used up','limit_reached',w=>{ w.d.set('limits.fits',{ok:false,code:'limit_reached'}); return agentCall(w) })
row('6','the budget does not cover it','budget_reached',w=>{ w.d.set('limits.fits',{ok:false,code:'budget_reached'}); return agentCall(w) })
row('6','the route has no known price','unpriced_route',w=>{ w.d.set('limits.fits',{ok:false,code:'unpriced_route'}); return agentCall(w) })
row('7','the same content is unresolved','possible_repeat',async w=>{ await admit(w,agentCall(w)); return agentCall(w,{key:KEY3}) })
row('7','the same content was declined','declined',null)

test('each cause of the plan\'s table gives its code',async t=>{
  for(const item of tableRows){
    const w=world()
    let c
    if(item.code==='declined'){
      const first=await admit(w,agentCall(w,task()))
      await write(w,[{type:'declined',...head(agentCall(w),first),decline:first.raise.decline,machine:MACHINE,
        until:w.ports.clock.now()+DAY}])
      c=agentCall(w,task({key:KEY3}))
    } else c=await item.make(w)
    const r=await check(w,c)
    refused(r,item.code,item.cause,item.at)
    // A refusal writes one activity row and no operation.
    assert.equal(r.entries.filter(e=>e.type==='activity').length,1,item.cause)
    assert.ok(!has(r,'operation.reserved') && !has(r,'limit.reserved'),item.cause)
    t.diagnostic(`check ${item.at} | ${item.cause} | ${item.code}`)
  }
})

test('another paired machine hears not_connected for every refusal before the payload',async()=>{
  const paired=w=>call(w,{requester:AGENT,channel:channel('paired')})
  const cases=[
    w=>w.d.set('limits.admit',{ok:false,code:'limit_reached'}),
    w=>w.d.set('access.settings',()=>({connections:false,hosted:false})),
    w=>w.d.set('access.stateOf',paused),
    w=>w.d.set('access.stateOf',{state:'ended',code:'ended'})]
  for(const apply of cases){
    const w=world(), c=paired(w)
    apply(w)
    refused(await check(w,c),'not_connected')
  }
  let w=world()
  refused(await check(w,call(w,{requester:AGENT,channel:channel('paired',{insideRun:true,label:'a'})})),'not_connected')
  // Behind the payload the cause shows again.
  w=world()
  const c=paired(w)
  granted(w,r=>r.scopes.delete('ask'))
  refused(await check(w,c),'scope_needed')
})

// ================================================================ the later points
// A connection's task that was admitted, carded and approved.
async function pressed(w,{requester=AGENT,over=referred()}={}){
  const c=call(w,{requester,...over})
  const r=await admit(w,c)
  assert.equal(r.needs,'press')
  const h=await raise(w,c,r)
  await answer(w,c,r,h)
  await write(w,[{type:'state',...head(c,r),of:0,from:'waiting',to:'running',reason:null},
    {type:'state',...head(c,r),of:'run',from:'waiting',to:'running',reason:null}])
  return {c,r,h}
}

test('checks 1 to 6 run again at each later point',async()=>{
  const moved=[
    ['1','not_connected',w=>w.d.set('access.settings',()=>({connections:false,hosted:false}))],
    ['2','paused',w=>w.d.set('access.stateOf',paused)],
    ['3','coordinator_offline',w=>w.ports.authority.raise()],
    ['4','scope_needed',w=>granted(w,r=>r.actions.delete('tasks.run'))],
    ['4','target_not_granted',w=>{ w.rights={...w.rights,providers:new Set([MACHINE+'/other'])} }],
    ['5','not_found',w=>w.d.set('isolation.mayRead','not_found')],
    ['6','limit_reached',w=>w.d.set('limits.fits',{ok:false,code:'limit_reached'})]]
  for(const point of ['handover','effect','held','send']){
    const w=world(), {c,r}=await pressed(w)
    const good=await check(w,later(w,c,r,point))
    assert.equal(good.ok,true,point+' '+JSON.stringify(good))
    for(const [at,code,apply] of moved){
      const fresh=world(), again=await pressed(fresh)
      apply(fresh)
      refused(await check(fresh,later(fresh,again.c,again.r,point)),code,point+' '+code,at)
    }
  }
  // The revision is judged again at the effect alone.
  let w=world(), made=await pressed(w)
  w.d.set('products.precheck',stale)
  refused(await check(w,later(w,made.c,made.r,'effect')),'stale_revision','effect','5')
  assert.equal((await check(w,later(w,made.c,made.r,'send'))).ok,true)
  // An approval that was never given.
  w=world()
  const c=call(w,{requester:AGENT,...task()}), r=await admit(w,c)
  await raise(w,c,r)
  refused(await check(w,later(w,c,r,'effect')),'needs_person','unanswered','press')
  // Past its deadline.
  w=world()
  made=await pressed(w,{over:referred({deadline:w.ports.clock.now()+1000})})
  await w.ports.clock.advance(2000)
  refused(await check(w,later(w,made.c,made.r,'handover')),'expired','deadline')
  // A pinned item that changed.
  w=world()
  made=await pressed(w)
  w.d.set('products.item',{kind:'note',id:NOTE,revision:2,body:{text:'changed'}})
  refused(await check(w,later(w,made.c,made.r,'effect')),'card_changed','pinned','press')
})

test('a repeat gets its receipt after check 5 and still counts at check 0',async()=>{
  const w=world()
  const first=await admit(w,agentCall(w))
  const fitted=w.d.calls('limits.fits').length, admitted=w.d.calls('limits.admit').length
  const again=await check(w,agentCall(w))
  assert.equal(again.ok,true)
  assert.equal(again.repeat,first.operation)
  assert.equal(typeof again.at,'number')
  assert.equal(w.d.calls('limits.fits').length,fitted)
  assert.equal(w.d.calls('limits.admit').length,admitted+1)
  w.d.set('access.stateOf',paused)
  refused(await check(w,agentCall(w)),'paused')
  const full=world()
  await admit(full,agentCall(full))
  full.d.set('limits.admit',{ok:false,code:'limit_reached'})
  refused(await check(full,agentCall(full)),'limit_reached','a repeat at check 0','0')
})

test('a bridge call works with Connections off, and one from a connection\'s run does not',async()=>{
  const w=world()
  w.d.set('access.settings',()=>({connections:false,hosted:false}))
  const own=await seedRun(w)
  assert.equal((await check(w,bridge(w,own,task()))).ok,true)
  const theirs=await seedRun(w,{requester:AGENT})
  refused(await check(w,bridge(w,theirs,task())),'not_connected','connection run','1')
})

test('a message is judged by arrival after a stop and after a new epoch',async()=>{
  const w=world(), seeded=await seedRun(w,{requester:AGENT})
  const arrive=()=>bridge(w,seeded,{...task(),point:'arrive'})
  assert.equal((await check(w,arrive())).ok,true)
  await write(w,[{type:'stop.asked',epoch:1,workspace:WORKSPACE,account:ACCOUNT,requester:ref(OWNER),run:seeded.run,
    step:null,operation:seeded.operation,by:ref(OWNER)}])
  refused(await check(w,arrive()),'not_connected','after a stop','2')
  const moved=world(), other=await seedRun(moved,{requester:AGENT})
  moved.ports.authority.raise()
  refused(await check(moved,bridge(moved,other,{...task(),point:'arrive'})),'coordinator_offline','after a new epoch','3')
})

test('the epoch is read in one place',async()=>{
  const w=world()
  const reads=async c=>{
    const before=w.d.calls('authority.epoch').length
    await check(w,c)
    return w.d.calls('authority.epoch').length-before
  }
  const {c,r}=await pressed(w)
  assert.equal(await reads(agentCall(w,{key:KEY3})),1)
  assert.equal(await reads(later(w,c,r,'handover')),1)
  assert.equal(await reads(later(w,c,r,'send')),1)
  const next=call(w,{requester:AGENT,...referred({key:KEY2}),ask:asks.dispatch})
  next.input={...next.input,goal:'Another thing.'}
  const second=await admit(w,next)
  assert.equal(await reads(press(w,await raise(w,next,second))),1)
  const source=readFileSync(new URL('../hub/engine-gate.js',import.meta.url),'utf8')
  assert.equal(source.match(/authority\.epoch\b/g).length,1)
})

test('the app, the portal and a connection share the path from check 3 on',async()=>{
  const from=[[OWNER,'app'],[PORTAL,'portal'],[AGENT,'local']]
  const causesFrom3=[
    ['invalid_input',w=>{},{input:{chat:'chat_1',name:'a.txt',content:'x',extra:1}}],
    ['not_found',w=>w.d.set('isolation.mayRead','not_found'),{}],
    ['stale_revision',w=>w.d.set('products.precheck',stale),{}],
    ['limit_reached',w=>w.d.set('limits.fits',{ok:false,code:'limit_reached'}),{}],
    ['scope_needed',w=>granted(w,r=>r.actions.delete('files.write')),{}]]
  for(const [code,apply,over] of causesFrom3){
    for(const [requester,via] of from){
      const w=world()
      const c=call(w,{requester,...over})
      apply(w)
      refused(await check(w,c),code,via+' '+code)
    }
  }
  for(const [requester] of from){
    const w=world(), c=call(w,{requester})
    const r=await check(w,c)
    assert.equal(r.ok,true)
    assert.deepEqual(Object.keys(r).sort(),['admission','changes','digest','entries','keySha','needs','needsApprover','ok',
      'operation','raise','readers','reservation','rights','target'])
    assert.equal(w.d.calls('isolation.mayRead').length,1)
    assert.equal(w.d.calls('limits.fits').length,1)
  }
})

test('the gate judges by the channel at admission and at the press alone',async()=>{
  const w=world(), {c,r}=await pressed(w)
  const stamped=w.d.calls('access.stamp').length
  for(const point of ['handover','effect','held','send']){
    const odd={...later(w,c,r,point),channel:channel('local',{shares:5,insideRun:true,deviceClass:'phone',label:'x'})}
    assert.equal((await check(w,odd)).ok,true,point)
  }
  assert.equal(w.d.calls('access.stamp').length,stamped)
  refused(await check(w,agentCall(w,{key:KEY3,channel:channel('local',{shares:5})})),'not_connected')
  const fresh=world(), made=await pressed(fresh)
  refused(await check(fresh,{...press(fresh,made.h,{digest:made.h.digest}),channel:channel('local',{shares:5}),requester:AGENT}),
    'not_connected','press','1')
})

test('the real part has the shape of its stand-in (sameShape)',()=>{
  assert.deepEqual(sameShape(world().gate,'gate'),[])
})

test('a repeat of a committed change is answered before the stale revision is looked at',async()=>{
  const w=world()
  const first=await admit(w,agentCall(w))
  w.d.set('products.precheck',stale)
  const before=w.d.calls('products.precheck').length
  const again=await check(w,agentCall(w))
  assert.equal(again.repeat,first.operation)
  assert.equal(w.d.calls('products.precheck').length,before)
})

test('bad input and a bad key each fail at their own place in the order',async()=>{
  let w=world()
  refused(await check(w,agentCall(w,{key:null,input:{chat:'chat_1'}})),'invalid_input','input before the key','4')
  w=world()
  w.d.set('isolation.mayRead','not_found')
  refused(await check(w,agentCall(w,{key:null})),'not_found','data rule before the key','5')
  w=world()
  w.d.set('products.precheck',stale)
  refused(await check(w,agentCall(w,{key:null})),'key_required','key before the revision','5')
  w=world()
  const bad=await check(w,agentCall(w,{input:{chat:'chat_1',name:'a.txt',content:'x',other:1}}))
  assert.equal(typeof bad.at,'string')
  const big=await check(w,agentCall(w,{action:'machines.inspect',input:{cursor:'x'.repeat(limits.call.bytes)},ask:null}))
  refused(big,'invalid_input','size before shape','4')
  assert.equal(big.at,'input')
})

test('a recheck does not count the call\'s own reservation twice',async()=>{
  const w=world(), {c,r}=await pressed(w)
  const open=w.view.reservations(r.operation)
  assert.equal(open.length,1)
  await check(w,later(w,c,r,'handover'))
  const [,actor,ask,own]=w.d.calls('limits.fits').at(-1)
  assert.equal(own,r.operation)
  assert.equal(actor,'connection:conn_one')
  assert.equal(ask.raises,0)
  assert.equal(ask.runs,open[0].runs)
  assert.equal(ask.calls,open[0].calls)
})

test('the review rule of the row decides who waits for a press',async()=>{
  const needs=async(w,over)=>{ const r=await check(w,call(w,over)); assert.equal(r.ok,true,JSON.stringify(r)); return r }
  const w=()=>world()
  assert.equal((await needs(w(),{requester:AGENT,...task()})).needs,'press')
  assert.equal((await needs(w(),task())).needs,'none')
  assert.equal((await needs(w(),{...task(),review:true})).needs,'press')
  const device={action:'devices.run.launch',input:{machine:MACHINE,action:'launch',app:'Notes'}}
  assert.equal((await needs(w(),device)).needs,'press')
  assert.equal((await needs(w(),{requester:AGENT,...device})).needs,'press')
  assert.equal((await needs(w(),{requester:AGENT,action:'notes.read',input:{note:NOTE},ask:null,key:null})).needs,'none')
  const ask={action:'luma.ask',ask:asks.words}
  assert.equal((await needs(w(),{requester:AGENT,...ask,input:{text:'hi'}})).needs,'press')
  assert.equal((await needs(w(),{requester:AGENT,...ask,input:{text:'hi',local_only:true}})).needs,'none')
  assert.equal((await needs(w(),{...ask,input:{text:'hi'}})).needs,'none')
  const press=await needs(w(),{requester:AGENT,...task()})
  assert.equal(press.needsApprover,true)
  assert.equal(press.raise.class,'start')
  assert.equal(press.raise.control,'press')
  assert.equal(press.raise.answerers,'owner')
  assert.equal(press.raise.expires,w().ports.clock.now()+limits.cardMs)
  assert.equal((await needs(w(),{requester:AGENT,...device})).raise.expires,w().ports.clock.now()+limits.deviceCardMs)
})

test('a named target that two items fit is refused with its candidates and reserves nothing',async()=>{
  const w=world()
  const candidates=[{source:{id:'a'}},{source:{id:'b'}}]
  w.d.set('products.precheck',{ok:false,code:'ambiguous',place:'target',candidates})
  const r=await check(w,agentCall(w))
  refused(r,'ambiguous','target','5')
  assert.deepEqual(r.candidates,candidates)
  assert.ok(!has(r,'operation.reserved') && !has(r,'limit.reserved'))
  assert.equal(r.raise,null)
  assert.equal(w.d.calls('limits.fits').length,0)
})

test('a query of a step that two items fit comes back as a choice with its candidates',async()=>{
  const candidates=[{source:{id:'e1'}},{source:{id:'e2'}}]
  const query={action:'diagrams.query',input:{note:NOTE,query:'path',node:'a',to:'b'},ask:null}
  const fits={ok:false,code:'ambiguous',place:'query',candidates}
  const w=world()
  w.d.set('products.precheck',fits)
  const step=await check(w,stepCall(w,await seedRun(w),query))
  assert.equal(step.ok,true,JSON.stringify(step))
  assert.equal(step.needs,'choice')
  assert.equal(step.raise.class,'question')
  assert.equal(step.raise.answerers,'owner')
  assert.equal(step.raise.control,'choose')
  assert.equal(step.raise.reason,'ambiguous')
  assert.deepEqual(step.raise.candidates,candidates)
  assert.equal(step.raise.decline,null)
  assert.ok(has(step,'operation.reserved'))
  assert.equal(step.reservation!==null,true)
  const typed=world()
  typed.d.set('products.precheck',fits)
  const own=await check(typed,call(typed,query))
  assert.equal(own.needs,'choice')
  assert.equal(own.raise.class,'ambiguity')
  assert.equal(own.raise.answerers,'asker')
  assert.ok(has(own,'operation.reserved'))
})

test('a question that does not exist and a foreign one give one answer',async()=>{
  const w=world()
  const {h}=await pressed(w,{requester:OTHER_AGENT})
  const missing=await check(w,{...press(w,h,{requester:AGENT,decision:'choose'}),handoff:'hand_missing',
    input:{handoff:'hand_missing',digest:h.digest,decision:'choose',choice:'a'}})
  const foreign=await check(w,press(w,h,{requester:AGENT,decision:'choose'}))
  refused(missing,'not_found','missing','press')
  assert.deepEqual(missing,foreign)
})

test('a start card whose route changed is made again, and one whose route stands is not',async()=>{
  const carded=async w=>{
    const c=call(w,{requester:AGENT,...task()}), r=await admit(w,c)
    return {c,r,h:await raise(w,c,r)}
  }
  let w=world(), made=await carded(w)
  const chosen=w.d.calls('routes.choose').length
  const stands=await check(w,press(w,made.h))
  assert.equal(stands.ok,true,JSON.stringify(stands))
  assert.equal(w.d.calls('routes.choose').length,chosen)
  assert.deepEqual(stands.raise.pinned,made.h.pinned)
  w=world(); made=await carded(w)
  w.d.set('routes.changed',{same:false,route:null})
  w.d.set('routes.choose',request=>({ok:true,why:'new',route:{...request.catalogue[0],revision:'r2'}}))
  const changed=await check(w,press(w,made.h))
  assert.equal(changed.raise.pinned.find(p=>p.kind==='route').revision,'r2')
  // No route left: its code, and the card stays open.
  w=world(); made=await carded(w)
  w.d.set('routes.changed',{same:false,route:null})
  w.d.set('routes.choose',{ok:false,code:'unsupported',reason:'purpose'})
  refused(await check(w,press(w,made.h)),'unsupported','no route')
  assert.equal(w.view.handoff(made.h.id).state,'open')
})

test('a step of a run is judged from the run\'s admission, and a missing channel without one is refused',async()=>{
  const w=world()
  const theirs=await seedRun(w,{requester:AGENT})
  const step=()=>stepCall(w,theirs,task())
  const before=w.d.calls('limits.admit').length
  assert.equal((await check(w,step())).ok,true)
  assert.equal(w.d.calls('limits.admit').length,before,'a step counts nothing at check 0')
  w.d.set('access.settings',()=>({connections:false,hosted:false}))
  refused(await check(w,step()),'not_connected','setting off','1')
  refused(await check(w,agentCall(w,{channel:null})),'not_connected','no channel and no origin','1')
  refused(await check(w,stepCall(w,{...theirs,run:'run_'+'z'.repeat(32)},task())),'not_connected','no run','1')
})

test('a request in words, a machine task and a new note pass the check of what may be read',async()=>{
  const reads=w=>w.d.calls('isolation.mayRead')
  const refs=[{kind:'note',id:NOTE,revision:1}]
  let w=world()
  let r=await check(w,agentCall(w,{action:'luma.ask',input:{text:'hi',references:refs},ask:asks.words}))
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.deepEqual(reads(w).at(-1)[3],[])
  w=world()
  r=await check(w,agentCall(w,task({input:{machine:MACHINE,provider:'synthetic',goal:'x',references:refs}})))
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.deepEqual(reads(w).at(-1)[3],[MACHINE])
  w=world()
  r=await check(w,agentCall(w,{action:'notes.draft.new',input:{title:'New'},ask:asks.draft}))
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.equal(reads(w).length,0)
  w=world()
  w.d.set('isolation.mayRead','not_found')
  refused(await check(w,agentCall(w,{action:'luma.ask',input:{text:'hi',references:refs},ask:asks.words})),'not_found','ref','5')
})

test('an answered card gives its stored answer before every later check',async()=>{
  const w=world(), {r,h}=await pressed(w)
  w.d.set('access.stateOf',paused)
  w.d.set('isolation.mayRead','not_found')
  w.ports.authority.raise()
  const again=await check(w,press(w,h,{decision:'decline'}))
  assert.equal(again.ok,true,JSON.stringify(again))
  assert.equal(again.repeat,r.operation)
  assert.equal(typeof again.at,'number')
  refused(await check(w,press(w,h,{digest:'sha256:other'})),'card_changed','other digest','press')
})

// ---------------------------------------------------------------- drafts
// A connection's (or the owner's) draft that was staged, with its card.
async function staged(w,{requester=AGENT,key=KEY}={}){
  const c=call(w,{requester,...draftChange({key}),review:requester===OWNER})
  const r=await admit(w,c,{kind:requester===OWNER?'command':'command'})
  const draft='draft_'+r.operation.slice(3)
  const patch=identity.patchDigest(c.input)
  const expires=w.ports.clock.now()+limits.drafts.days*DAY
  const value={kind:'draft',id:draft,revision:1,title:'Draft',account:ACCOUNT,workspace:WORKSPACE,author:requester.author,
    draftedBy:null,withheld:false,restrictedTo:'none',draftOf:requester.kind==='connection'?requester.id:'none',
    ownerOfChat:'none',universe:'none',status:'known',operation:r.operation,digest:r.digest,
    body:{note:NOTE,base:1,title:null,content:'new text',changes:[],patchDigest:patch,expires}}
  await write(w,[{type:'draft.staged',...head(c,r),draft,target:{kind:'note',id:NOTE,revision:1},base:1,
    patch:'text_'+r.operation.slice(3),patchDigest:patch,author:requester.author,expires}],[{table:'drafts',id:draft,value}])
  if(requester!==OWNER) await write(w,[{type:'limit.settled',...head(c,r),reservation:r.reservation,used:null,bound:true}])
  const h=await raise(w,c,r,r.raise,{wait:false})
  return {c,r,h,draft,patch}
}

const close=(w,made,how)=>write(w,[{type:'draft.closed',...head(made.c,made.r),draft:made.draft,how}],
  [{table:'drafts',id:made.draft,value:null}])

const commitOf=(w,made)=>w.operations.commitOf({draft:made.draft,patchDigest:made.patch,note:NOTE,base:1,version:1})
const save=(w,made,over={})=>call(w,{action:'notes.save',input:{draft:made.draft},ask:asks.command,key:KEY2,...over})

test('a Save on a draft\'s card reserves the commit once',async()=>{
  const w=world(), made=await staged(w)
  const r=await check(w,press(w,made.h,{decision:'save'}))
  assert.equal(r.ok,true,JSON.stringify(r))
  const commit=commitOf(w,made)
  assert.equal(r.operation,commit.operation)
  assert.equal(r.digest,commit.digest)
  assert.deepEqual(r.target,commit.target)
  const reserved=r.entries.filter(e=>e.type==='operation.reserved')
  assert.equal(reserved.length,1)
  assert.equal(reserved[0].origin,'commit')
  const places=r.entries.filter(e=>e.type==='limit.reserved')
  assert.equal(places.length,1)
  assert.equal(places[0].runs,1)
  assert.equal(places[0].parent,null)
  await write(w,r.entries.map(e=>({...head(made.c,r),...e})),r.changes)
  await answer(w,made.c,made.r,made.h,'save')
  const again=await check(w,press(w,made.h,{decision:'save'}))
  assert.equal(again.repeat,commit.operation)
  assert.ok(!has(again,'operation.reserved'))
  assert.equal(w.view.operation(commit.operation).origin,'commit')
})

test('a save asked for after the owner saved gets the commit, after a discard declined, after its time expired',async()=>{
  let w=world(), made=await staged(w)
  const commit=commitOf(w,made)
  await close(w,made,'saved')
  const r=await check(w,save(w,made,{requester:AGENT}))
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.equal(r.repeat,commit.operation)
  w=world(); made=await staged(w)
  await close(w,made,'discarded')
  refused(await check(w,save(w,made,{requester:AGENT})),'declined','discarded','5')
  w=world(); made=await staged(w)
  await close(w,made,'expired')
  refused(await check(w,save(w,made,{requester:AGENT})),'expired','expired','5')
})

test('a draft is never held back and brings its card',async()=>{
  const w=world()
  const r=await check(w,agentCall(w,draftChange()))
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.equal(r.needs,'none')
  assert.equal(r.raise.class,'save')
  assert.equal(r.raise.control,'save-discard')
  assert.equal(r.raise.expires,w.ports.clock.now()+limits.drafts.days*DAY)
  assert.ok(r.raise.pinned.some(p=>p.kind==='draft' && p.sha===identity.patchDigest({content:'new text'})))
  assert.ok(r.raise.pinned.some(p=>p.kind==='note' && p.id===NOTE && p.revision===1))
  assert.equal(typeof r.raise.decline,'string')
  assert.ok(r.reservation)
  const own=world()
  assert.equal((await check(own,call(own,draftChange()))).raise,null)
  assert.equal((await check(own,call(own,{...draftChange({key:KEY2}),review:true}))).raise.class,'save')
})

test('a pressed address is allowed in its run and in no other',async()=>{
  const w=world()
  const address='https://garden.example/plan'
  const read={action:'web.read',input:{address},ask:asks.address,requester:AGENT}
  const seeded=await seedRun(w,{requester:AGENT})
  const first=await check(w,stepCall(w,seeded,{...read,requester:seeded.requester}))
  assert.equal(first.needs,'press')
  const card=identity.canonical({addresses:[address]})
  const operation=freshOp(w), hand='hand_'+'a'.repeat(32), id='text_'+'b'.repeat(32)
  const c={requester:AGENT,run:seeded.run,operation}
  await write(w,[{type:'handoff.raised',...head(c,{admission:seeded.admission,operation}),handoff:hand,class:'approval',
    reason:null,target:{kind:'address',id:'addr_x',revision:null},digest:'sha256:a',card:id,pinned:[],candidates:null,
    decline:null,prompt:null,expires:w.ports.clock.now()+DAY,control:'press',private:false,answerers:'owner'},
    {type:'handoff.answered',...head(c,{admission:seeded.admission,operation}),handoff:hand,decision:'approve',
      digest:'sha256:a',by:ref(OWNER),surface:'app',proofClass:'os-prompt',choice:null,text:null}],
    [{table:'texts',id,value:{id,author:AGENT.author,text:card,bytes:card.length,sha:identity.sha(Buffer.from(card))}}])
  const here=await check(w,stepCall(w,seeded,{...read,origin:['step',seeded.run,2,'none',0]}))
  assert.equal(here.needs,'none',JSON.stringify(here))
  const elsewhere=await seedRun(w,{requester:AGENT})
  assert.equal((await check(w,stepCall(w,elsewhere,read))).needs,'press')
})

test('an entry that starts nothing judges its caller and whose operation it names',async()=>{
  const w=world()
  const mine=await admit(w,agentCall(w))
  const ask=(entry,over={})=>call(w,{entry,action:null,input:null,requester:AGENT,key:null,ask:null,run:null,
    operation:mine.operation,...over})
  const ok=await check(w,ask('inspect'))
  assert.equal(ok.ok,true,JSON.stringify(ok))
  assert.equal(ok.needs,'none')
  assert.equal(ok.operation,mine.operation)
  refused(await check(w,ask('inspect',{requester:OTHER_AGENT})),'not_found','another connection')
  refused(await check(w,ask('inspect',{operation:'op_'+'0'.repeat(32)})),'not_found','unknown')
  assert.equal((await check(w,ask('inspect',{requester:OWNER}))).ok,true)
  assert.equal((await check(w,ask('inspect',{requester:PORTAL}))).ok,true)
  assert.equal((await check(w,ask('describe',{operation:null}))).ok,true)
  refused(await check(w,ask('reconcile')),'needs_person','reconcile by a connection')
  assert.equal((await check(w,ask('reconcile',{requester:OWNER}))).ok,true)
  granted(w,r=>r.actions.delete('luma.stop'))
  refused(await check(w,ask('stop')),'scope_needed','no stop tool','4')
  w.rights=everything()
  const steered=await check(w,ask('steer',{key:KEY2}))
  assert.equal(steered.ok,true,JSON.stringify(steered))
  assert.match(steered.operation,/^op_/)
  assert.notEqual(steered.operation,mine.operation)
  refused(await check(w,ask('steer')),'key_required','steer without a key')
  w.d.set('access.stateOf',paused)
  refused(await check(w,ask('inspect')),'paused','paused caller','2')
  assert.equal((await check(w,ask('inspect',{requester:OWNER}))).ok,true,'nothing of the connection that asked is judged')
  await write(w,[{type:'connection',...head(agentCall(w),mine),record:{v:1,id:AGENT.id,account:ACCOUNT,confirmedBy:ACCOUNT,
    constellation:CONSTELLATION,door:'local',device:'none',label:'a',reportedName:'a',scopes:[],registryRevision:registry.revision,
    grantRevision:1,limits,switches:{version:1,reasoning_start:'press',task_and_workflow_start:'press',
      device_action:'press',own_note_save:'press',web_address:'press'},approved:null,lastUse:0,base:'active',holds:[{kind:'pause',by:'connection',at:1}]}}])
  assert.equal((await check(w,ask('continue'))).ok,true,'its own pause')
  refused(await check(w,ask('pause')),'paused')
  // At 'held' the same lines run again, without the channel.
  w.d.set('access.stateOf',{state:'active',code:null})
  assert.equal((await check(w,{...ask('inspect'),point:'held',channel:null})).ok,true)
  refused(await check(w,{...ask('inspect',{requester:OTHER_AGENT}),point:'held',channel:null}),'not_found')
})

test('a connection\'s draft is saved by an owner surface only through its card',async()=>{
  const w=world(), made=await staged(w)
  refused(await check(w,save(w,made)),'needs_person','the app','5')
  refused(await check(w,save(w,made,{requester:PORTAL})),'needs_person','the portal','5')
  const seeded=await seedRun(w)
  refused(await check(w,stepCall(w,seeded,{action:'notes.save',input:{draft:made.draft},ask:asks.command})),
    'needs_person','an owner\'s run','5')
})

test('an ask that may only answer stages, starts and commits nothing',async()=>{
  const w=world()
  const seeded=await seedRun(w,{input:{text:'hi',answer_only:true}})
  for(const over of [draftChange(),task(),{action:'files.write',input:{chat:'chat_1',name:'a',content:'b'}}]){
    refused(await check(w,stepCall(w,seeded,over)),'unsupported',over.action,'4')
    refused(await check(w,bridge(w,seeded,over)),'unsupported','bridge '+over.action,'4')
  }
  assert.equal((await check(w,stepCall(w,seeded,{action:'notes.read',input:{note:NOTE},ask:null}))).ok,true)
})

test('a continue of a blocked dispatch gets its reservation and, for a connection\'s run, its card',async()=>{
  const blocked=async(w,requester)=>{
    const c=call(w,{requester,...task()}), r=await admit(w,c)
    const entries=[{type:'state',...head(c,r),of:0,from:'running',to:'blocked',reason:'machine_offline'},
      {type:'state',...head(c,r),of:'run',from:'running',to:'blocked',reason:'machine_offline'}]
    if(r.reservation) entries.push({type:'limit.settled',...head(c,r),reservation:r.reservation,used:null,bound:true})
    await write(w,entries)
    return {c,r}
  }
  const resume=(w,r)=>call(w,{entry:'continue',action:null,input:null,key:null,ask:null,run:null,operation:r.operation})
  let w=world(), made=await blocked(w,OWNER)
  let r=await check(w,resume(w,made.r))
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.equal(r.needs,'none')
  const own=r.entries.filter(e=>e.type==='limit.reserved')
  assert.equal(own.length,1)
  assert.equal(own[0].runs,1)
  w=world(); made=await blocked(w,AGENT)
  r=await check(w,resume(w,made.r))
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.equal(r.needs,'press')
  assert.equal(r.raise.class,'start')
  assert.equal(r.raise.expires,w.ports.clock.now()+limits.cardMs)
  const theirs=r.entries.filter(e=>e.type==='limit.reserved')
  assert.equal(theirs[0].runs,0)
  assert.equal(theirs[0].raises,1)
  w=world(); made=await blocked(w,AGENT)
  w.d.set('limits.fits',{ok:false,code:'limit_reached'})
  refused(await check(w,resume(w,made.r)),'limit_reached','continue','6')
})

test('a draft that waits for one save gets no second',async()=>{
  const w=world(), made=await staged(w)
  const c=save(w,made,{requester:AGENT})
  const first=await check(w,c)
  assert.equal(first.ok,true,JSON.stringify(first))
  assert.equal(first.needs,'press')
  assert.equal(first.raise,null)
  const commit=commitOf(w,made)
  assert.equal(first.entries.find(e=>e.type==='operation.reserved').commit,commit.operation)
  await write(w,[opened(c,first),...first.entries.map(e=>({...head(c,first),...e})),stepOpened(c,first),
    {type:'state',...head(c,first),of:0,from:'running',to:'waiting',reason:null},
    {type:'state',...head(c,first),of:'run',from:'running',to:'waiting',reason:null}],first.changes)
  const second=await check(w,save(w,made,{requester:AGENT,key:KEY3,separateFrom:first.operation}))
  assert.equal(second.repeat,first.operation)
  assert.ok(!has(second,'operation.reserved'))
  const press2=await check(w,press(w,made.h,{decision:'save'}))
  assert.equal(press2.ok,true,JSON.stringify(press2))
  assert.equal(press2.operation,commit.operation)
})

test('a paired connection cannot name the coordinator as host of a task',async()=>{
  let w=world()
  refused(await check(w,call(w,{requester:AGENT,channel:channel('paired'),...task()})),'unsupported','paired','4')
  w=world()
  assert.equal((await check(w,call(w,{requester:AGENT,...task()}))).ok,true,'over the local door')
})

test('a product marked not migrated answers not_migrated',async()=>{
  const w=world(registryModule.toolRows.map(row=>row.id==='files.write'?{...row,migrated:false}:row))
  refused(await check(w,call(w,{requester:AGENT})),'not_migrated','a check marked the row','4')
  assert.equal(w.d.calls('products.precheck').length,0,'the gate alone answers it, before the products are asked')
})

test('the commit that Luma takes itself is named by its draft, and a refusal of it brings the card a draft lacks',async()=>{
  const w=world()
  const c=call(w,draftChange()), r=await admit(w,c)
  assert.equal(r.raise,null)
  const draft='draft_'+r.operation.slice(3), patch=identity.patchDigest(c.input)
  await write(w,[{type:'draft.staged',...head(c,r),draft,target:{kind:'note',id:NOTE,revision:1},base:1,
    patch:'text_'+r.operation.slice(3),patchDigest:patch,author:OWNER.author,expires:w.ports.clock.now()+DAY}])
  const commit=()=>call(w,{action:'notes.save',input:{draft},channel:null,run:c.run,origin:['commit',draft,patch],key:null})
  const good=await check(w,commit())
  assert.equal(good.ok,true,JSON.stringify(good))
  assert.equal(good.operation,w.operations.commitOf({draft,patchDigest:patch,note:NOTE,base:1,version:1}).operation)
  assert.equal(good.entries.find(e=>e.type==='operation.reserved').origin,'commit')
  w.d.set('products.precheck',stale)
  const bad=await check(w,commit())
  refused(bad,'stale_revision','commit','5')
  assert.equal(bad.raise.class,'save')
})

// A seeded chat row, which products.item of the stand-in does not know by itself.
async function chatWorld(){
  const w=world()
  const held={chat:{kind:'chat',id:'chat_1',revision:1,title:'Chat',account:ACCOUNT,workspace:WORKSPACE,author:OWNER.author,
    draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',ownerOfChat:'none',universe:'none',status:'known',
    operation:null,digest:null,body:{rows:[]}}}
  await write(w,[],[{table:'chats',id:'chat_1',value:held.chat}])
  w.d.set('products.item',(view,{kind,id})=>view.row(kind==='chat'?'chats':kind==='draft'?'drafts':'notes',id))
  w.move=()=>write(w,[],[{table:'chats',id:'chat_1',value:{...held.chat,revision:2,
    body:{rows:[{author:OWNER.author,text:'more',at:1}]}}}])
  return w
}

test('a card pins the row of the chat that the run stands in, where the table chats has one',async()=>{
  const w=await chatWorld()
  const chatOf=raise=>raise.pinned.filter(pin=>pin.kind==='chat')
  const c=call(w,{requester:AGENT,...task(),chat:'chat_1'})
  const r=await admit(w,c)
  assert.deepEqual(chatOf(r.raise),[{kind:'chat',id:'chat_1',revision:1,sha:identity.sha({rows:[]})}])
  // A step takes the chat of its run.
  const seeded=await seedRun(w,{requester:AGENT})
  const step=await check(w,stepCall(w,seeded,task({input:{machine:MACHINE,provider:'synthetic',goal:'Do another thing.'}})))
  assert.equal(step.ok,true,JSON.stringify(step))
  assert.equal(chatOf(step.raise).length,1)
  // A chat with no row is pinned by nothing.
  const bare=await check(w,call(w,{requester:AGENT,chat:'chat_new',
    ...task({key:KEY3,input:{machine:MACHINE,provider:'synthetic',goal:'Do a third thing.'}})}))
  assert.equal(bare.ok,true,JSON.stringify(bare))
  assert.deepEqual(chatOf(bare.raise),[])
  // The chat moved after the press: the dispatch is not covered any more.
  const h=await raise(w,c,r)
  await answer(w,c,r,h)
  assert.equal((await check(w,later(w,c,r,'effect'))).ok,true)
  await w.move()
  refused(await check(w,later(w,c,r,'effect')),'card_changed','moved chat','press')
})

test('a draft\'s card stays when its chat moves, and its Save goes through',async()=>{
  const w=await chatWorld()
  const c=call(w,{...draftChange(),requester:AGENT,chat:'chat_1'})
  const r=await admit(w,c)
  assert.equal(r.raise.pinned.filter(pin=>pin.kind==='chat').length,1)
  const draft='draft_'+r.operation.slice(3), patch=identity.patchDigest(c.input)
  const h=await raise(w,c,r,r.raise,{wait:false})
  await answer(w,c,r,h,'save')
  await write(w,[{type:'draft.staged',...head(c,r),draft,target:{kind:'note',id:NOTE,revision:1},base:1,
    patch:'text_'+r.operation.slice(3),patchDigest:patch,author:AGENT.author,expires:w.ports.clock.now()+DAY}],
    [{table:'drafts',id:draft,value:{kind:'draft',id:draft,revision:1,title:'Draft',account:ACCOUNT,workspace:WORKSPACE,
      author:AGENT.author,draftedBy:null,withheld:false,restrictedTo:'none',draftOf:AGENT.id,ownerOfChat:'none',universe:'none',
      status:'known',operation:r.operation,digest:r.digest,body:{note:NOTE,base:1,title:null,content:'new text',changes:[],
        patchDigest:patch,expires:w.ports.clock.now()+DAY}}}])
  w.d.set('products.item',(view,{kind,id})=>kind==='note'
    ? {kind:'note',id,revision:1,body:{text:'A synthetic line.',diagrams:[],published:null}}
    : view.row(kind==='chat'?'chats':'drafts',id))
  const commit=call(w,{action:'notes.save',input:{draft},channel:null,run:c.run,origin:['commit',draft,patch],key:null,requester:OWNER})
  const made=await check(w,commit)
  assert.equal(made.ok,true,JSON.stringify(made))
  await write(w,made.entries.map(e=>({...head(commit,made),...e})),made.changes)
  await w.move()
  const effect=await check(w,later(w,commit,made,'effect'))
  assert.equal(effect.ok,true,JSON.stringify(effect))
})

// Cards whose face holds the ceiling of the launch, as the real part's does, so that a digest moves with it.
const ceilingCards=w=>w.d.set('cards.card',(view,spec)=>{
  const face={action:spec.action,ceiling:spec.launch?.budget??null}
  return {ok:true,card:{...face,expires:spec.expires},digest:identity.sha(face),shown:{patch:null,text:null,files:[],
    addresses:[],references:spec.references??[],provider:null,model:null,effort:null,mode:null,ceiling:face.ceiling}}
})

test('the card of a workflow keeps the ceiling that was reserved, at the press too',async()=>{
  const w=await chatWorld()
  ceilingCards(w)
  const three={...asks.dispatch,calls:3*asks.dispatch.calls,wallMs:3*asks.dispatch.wallMs,outputBytes:3*asks.dispatch.outputBytes}
  const c=call(w,{requester:AGENT,action:'automations.run',input:{automation:'auto_1',revision:1},ask:three,chat:'chat_1'})
  const r=await admit(w,c)
  assert.equal(r.raise.card.ceiling.calls,three.calls)
  const h=await raise(w,c,r)
  const same=await check(w,press(w,h))
  assert.equal(same.ok,true,JSON.stringify(same))
  assert.equal(same.raise.digest,h.digest)
  await w.move()
  const moved=await check(w,press(w,h))
  assert.equal(moved.ok,true,JSON.stringify(moved))
  assert.equal(moved.raise.pinned.find(pin=>pin.kind==='chat').revision,2)
  assert.deepEqual(moved.raise.card.ceiling,r.raise.card.ceiling)
})

test('a card for a staged draft ends with the draft, and a draft past its time brings none',async()=>{
  const w=world()
  const c=call(w,draftChange()), r=await admit(w,c)
  const draft='draft_'+r.operation.slice(3), patch=identity.patchDigest(c.input)
  const expires=w.ports.clock.now()+7*DAY
  await write(w,[{type:'draft.staged',...head(c,r),draft,target:{kind:'note',id:NOTE,revision:1},base:1,
    patch:'text_'+r.operation.slice(3),patchDigest:patch,author:OWNER.author,expires}])
  const commit=()=>call(w,{action:'notes.save',input:{draft},channel:null,run:c.run,origin:['commit',draft,patch],key:null})
  await w.ports.clock.advance(3*DAY)
  w.d.set('products.precheck',stale)
  const late=await check(w,commit())
  refused(late,'stale_revision','three days after the staging','5')
  assert.equal(late.raise.expires,expires)
  await w.ports.clock.advance(5*DAY)
  w.d.set('products.precheck',{ok:false,code:'expired',place:null,candidates:[]})
  const over=await check(w,commit())
  refused(over,'expired','after the end of the draft','5')
  assert.equal(over.raise,null)
})

test('a pending suspension refuses the continue of a connection that paused itself',async()=>{
  const w=world()
  const c=call(w,{requester:AGENT,...task()}), mine=await admit(w,c)
  await write(w,[{type:'connection',...head(c,mine),record:{v:1,id:AGENT.id,account:ACCOUNT,confirmedBy:ACCOUNT,
    constellation:CONSTELLATION,door:'local',device:'none',label:'a',reportedName:'a',scopes:[],registryRevision:registry.revision,
    grantRevision:1,limits,switches:{version:1,reasoning_start:'press',task_and_workflow_start:'press',
      device_action:'press',own_note_save:'press',web_address:'press'},approved:null,lastUse:0,base:'active',
    holds:[{kind:'pause',by:'connection',at:1}]}}])
  w.d.set('access.stateOf',{state:'suspended',code:'paused'})
  w.d.set('access.applying',{entries:[],changed:[AGENT.id]})
  for(const entry of ['continue','pause'])
    refused(await check(w,call(w,{requester:AGENT,entry,action:null,input:null,key:null,ask:null,operation:mine.operation})),
      'paused',entry,'3')
})

test('no input makes the gate throw',async()=>{
  for(const row of registryModule.toolRows) for(const field of Object.keys(row.input.properties)){
    for(const value of [null,5,[],{}]) for(const requester of [OWNER,AGENT]){
      const w=world(), input={[field]:value}, where=row.id+' '+field+' '+JSON.stringify(value)
      const r=await check(w,call(w,{requester,action:row.id,input}))
      if(!registry.validate(row,input).ok) assert.equal(r.ok,false,where)
    }
  }
  for(const address of [null,5,[],{}]){
    const w=world(), r=await check(w,call(w,{action:'web.read',input:{address}}))
    refused(r,'invalid_input',JSON.stringify(address),'4')
    assert.equal(r.at,'address')
  }
})

test('a reference one revision behind is stale_revision before any card, for a task and for a request in words',async()=>{
  const references=[{kind:'note',id:NOTE,revision:1}]
  for(const [action,input,ask] of [['tasks.run',{machine:MACHINE,provider:'synthetic',goal:'Do it.',references},asks.dispatch],
    ['luma.ask',{text:'hello',references},asks.words]]){
    const w=world()
    w.d.set('products.item',(view,{kind,id})=>({kind,id,revision:2,body:{text:'x'}}))
    const r=await check(w,call(w,{requester:AGENT,action,input,ask}))
    refused(r,'stale_revision',action,'5')
    assert.equal(r.at,'references.0.revision')
    assert.equal(w.d.calls('cards.card').length,0)
    // One that names no revision takes the row's.
    const bare=await check(w,call(w,{requester:AGENT,action,input:{...input,references:[{kind:'note',id:NOTE}]},ask}))
    assert.equal(bare.ok,true,JSON.stringify(bare))
    assert.equal(bare.raise.pinned.find(pin=>pin.kind==='note').revision,2)
  }
})

test('the refusal of precheck passes on the field it names, and a card that cannot be made is found at 7',async()=>{
  let w=world()
  w.d.set('products.precheck',{ok:false,code:'invalid_input',place:null,candidates:[],at:'node'})
  const r=await check(w,call(w,{requester:AGENT}))
  refused(r,'invalid_input','precheck','5')
  assert.equal(r.at,'node')
  w=world()
  w.d.set('routes.choose',{ok:false,code:'unsupported',reason:null})
  refused(await check(w,call(w,{requester:AGENT,...task()})),'unsupported','no route','7')
  w=world()
  w.d.set('cards.card',{ok:false,code:'text_not_displayable'})
  refused(await check(w,call(w,{requester:AGENT,...task()})),'text_not_displayable','no card','7')
})

test('a moved reference stops the press of a start card, and never that of a provider\'s prompt',async()=>{
  const moved=w=>w.d.set('products.item',(view,{kind,id})=>({kind,id,revision:2,body:{text:'x'}}))
  let w=world()
  const c=call(w,{requester:AGENT,...referred()}), r=await admit(w,c)
  const start=await raise(w,c,r)
  moved(w)
  const late=await check(w,press(w,start))
  refused(late,'stale_revision','start card','5')
  assert.equal(late.at,'references.0.revision')
  w=world()
  const own=call(w,referred()), running=await admit(w,own)
  const prompt=await raise(w,own,running,{class:'provider-prompt',reason:null,target:running.target,card:{title:'May it?'},
    digest:identity.sha({prompt:1}),pinned:[],candidates:[],decline:null,prompt:null,expires:w.ports.clock.now()+DAY,
    control:'press',private:false,answerers:'owner'},{wait:false})
  moved(w)
  const approved=await check(w,press(w,prompt))
  assert.equal(approved.ok,true,JSON.stringify(approved))
})

// A launch of one step as the journal keeps it, settled with an outcome.
const launched=(c,r,index,outcome,w)=>{
  const at=w.ports.clock.now(), actor=ref(c.requester)
  const headed={...head(c,r),step:index}
  return [{type:'launch.intended',...headed,attempt:1,label:null,launch:{v:1,operation:r.operation,run:c.run,step:index,
    machine:MACHINE,provider:'synthetic',connection:'p-1',action:'tasks.run',version:1,digest:r.digest,target:r.target,
    workspace:WORKSPACE,requester:actor,actor,goal:'text_goal',model:'m',effort:null,mode:'default',permission:'default',routeRevision:'r1',
    epoch:1,deadline:at+DAY,lostContactMs:1000,inputs:[],continuity:null,budget:{calls:1,wallMs:1,outputBytes:1,hold:'none'},
    needsApprover:false,approver:null,bridge:'none',resultTo:{chat:'chat_1',turn:null}}},
    {type:'launch.settled',...headed,report:null,files:[],usage:null,receipt:{v:1,id:'rcpt_'+r.operation.slice(3),
      operation:r.operation,action:'tasks.run',version:1,digest:r.digest,epoch:1,attempt:1,outcome,at,run:c.run,step:index,proof:null,revision:null,target:r.target,
      executor:{kind:'machine',machine:MACHINE},evidence:null,approver:null,requester:actor}}]
}
const resumed=(w,operation,requester=OWNER)=>call(w,{requester,entry:'continue',action:null,input:null,key:null,ask:null,
  run:null,operation})
const reserved=r=>r.entries.filter(e=>e.type==='limit.reserved')
const stalled=(c,r,index)=>[{type:'state',...head(c,r),of:index,from:'running',to:'blocked',reason:'machine_offline'},
  {type:'state',...head(c,r),of:'run',from:'running',to:'blocked',reason:'machine_offline'}]

test('a continue takes the report of a launch that has one, and dispatches nothing',async()=>{
  for(const [requester,outcome] of [[OWNER,'reported'],[AGENT,'reported'],[AGENT,'failed']]){
    const w=world(), c=call(w,{requester,...referred()}), r=await admit(w,c)
    const where=requester.kind+' '+outcome
    await write(w,[...launched(c,r,0,outcome,w),...stalled(c,r,0)])
    // What would stop a new attempt does not stop this.
    w.d.set('products.item',(view,{kind,id})=>({kind,id,revision:2,body:{text:'x'}}))
    const next=await check(w,resumed(w,r.operation))
    assert.equal(next.ok,true,where+JSON.stringify(next))
    assert.equal(next.needs,'none',where)
    assert.equal(next.raise,null,where)
    assert.deepEqual(reserved(next),[],where)
  }
  const w=world(), c=call(w,task()), r=await admit(w,c)
  await write(w,[...launched(c,r,0,'stopped',w),...stalled(c,r,0)])
  assert.equal(reserved(await check(w,resumed(w,r.operation))).length,1,'a stopped launch allows a new attempt')
})

test('a workflow whose step has reported holds one run place for what comes next',async()=>{
  const w=world()
  const flow=call(w,{action:'automations.run',input:{automation:'auto_1',revision:1},ask:asks.dispatch})
  const whole=await admit(w,flow,{kind:'workflow'})
  const stage=stepCall(w,{requester:OWNER,run:flow.run},task())
  const step=await check(w,stage)
  assert.equal(step.ok,true,JSON.stringify(step))
  await write(w,[...step.entries.map(e=>({...head(stage,step),step:1,...e})),stepOpened(stage,step,'tasks.run',1)],step.changes)
  await write(w,[...launched(stage,step,1,'reported',w),...stalled(stage,step,1),
    ...[whole,step].filter(held=>held.reservation).map(held=>({type:'limit.settled',...head(flow,whole),
      reservation:held.reservation,used:null,bound:true}))])
  const next=await check(w,resumed(w,whole.operation))
  assert.equal(next.ok,true,JSON.stringify(next))
  assert.equal(next.needs,'none')
  assert.equal(next.raise,null)
  assert.deepEqual(reserved(next).map(e=>[e.runs,e.operation]),[[1,whole.operation]])
  // By the kind of the run: a continue that names the step's operation takes the same place, and nothing else with it.
  for(const named of [whole.operation,step.operation]){
    const held=reserved(await check(w,resumed(w,named)))
    assert.deepEqual(held.map(e=>e.operation),[whole.operation],named)
    for(const [field,value] of Object.entries(asks.command)) assert.equal(held[0][field],value,field)
  }
})

test('a moved reference stops the press of every card that the gate makes again',async()=>{
  const w=world()
  w.d.set('products.precheck',{ok:false,code:'ambiguous',place:'query',candidates:[{kind:'note',value:'one'}]})
  const c=call(w,{requester:AGENT,...referred()}), r=await admit(w,c)
  assert.equal(r.raise.control,'choose')
  const choose=await raise(w,c,r)
  w.d.set('products.item',(view,{kind,id})=>({kind,id,revision:2,body:{text:'x'}}))
  refused(await check(w,press(w,choose,{decision:'choose',choice:'one'})),'stale_revision','choice card','5')
})

test('a card and a draft are past their time after their expires, and not at that moment',async()=>{
  const w=world()
  const c=call(w,{requester:AGENT,...task()}), r=await admit(w,c)
  const card=await raise(w,c,r)
  await w.ports.clock.advance(card.expires-w.ports.clock.now())
  const at=await check(w,press(w,card))
  assert.equal(at.ok,true,JSON.stringify(at))
  await w.ports.clock.advance(1)
  refused(await check(w,press(w,card)),'expired','1 ms after','press')

  const d=world()
  const change=call(d,draftChange()), made=await admit(d,change)
  const draft='draft_'+made.operation.slice(3), patch=identity.patchDigest(change.input)
  const expires=d.ports.clock.now()+DAY
  await write(d,[{type:'draft.staged',...head(change,made),draft,target:{kind:'note',id:NOTE,revision:1},base:1,
    patch:'text_'+made.operation.slice(3),patchDigest:patch,author:OWNER.author,expires}])
  const commit=()=>call(d,{action:'notes.save',input:{draft},channel:null,run:change.run,origin:['commit',draft,patch],key:null})
  d.d.set('products.precheck',stale)
  await d.ports.clock.advance(DAY)
  assert.equal((await check(d,commit())).raise.expires,expires)
  await d.ports.clock.advance(1)
  assert.equal((await check(d,commit())).raise,null)
})

test('a person\'s step is pressed after a reference of its run has moved',async()=>{
  const w=world()
  const c=call(w,referred()), r=await admit(w,c)
  const step=await raise(w,c,r,{class:'question',reason:null,target:r.target,card:{title:'Your answer is needed'},
    digest:identity.sha({step:1}),pinned:[],candidates:[],decline:null,prompt:null,expires:w.ports.clock.now()+DAY,
    control:'answer',private:false,answerers:'owner'},{wait:false})
  w.d.set('products.item',(view,{kind,id})=>({kind,id,revision:2,body:{text:'x'}}))
  const answered=await check(w,press(w,step,{decision:'answer'}))
  assert.equal(answered.ok,true,JSON.stringify(answered))
  assert.equal(answered.raise,null)
})

test('a read that needs a press reserves its operation and puts its card on it',async()=>{
  const w=world(registryModule.toolRows.map(row=>row.id==='notes.read'?{...row,review:{connection:'press',owner:'none'}}:row))
  const c=call(w,{requester:AGENT,action:'notes.read',input:{note:NOTE},key:null,ask:null})
  const r=await admit(w,c)
  assert.equal(r.needs,'press')
  assert.equal(r.entries.find(e=>e.type==='operation.reserved').type,'operation.reserved')
  assert.equal(r.entries.find(e=>e.type==='limit.reserved'),undefined,'a direct read brings no ask to reserve')
  const card=await raise(w,c,r)
  assert.equal(card.operation,r.operation)
  refused(await check(w,later(w,c,r,'effect')),'needs_person','before the press','press')
  await answer(w,c,r,card)
  assert.equal((await check(w,later(w,c,r,'effect'))).ok,true)
  // A step of a connection's run counts the card it puts to the owner.
  const seeded=await seedRun(w,{requester:AGENT})
  const step=await check(w,stepCall(w,seeded,{action:'notes.read',input:{note:NOTE},ask:null}))
  assert.equal(step.needs,'press',JSON.stringify(step))
  assert.deepEqual(reserved(step).map(e=>[e.runs,e.raises]),[[0,1]])
})

// One owner's turn, and one step of it, with or without the flag of text from outside.
async function turnStep(flag,over){
  const w=world(), seeded=await seedRun(w)
  const c=stepCall(w,seeded,{...over,point:'arrive',review:flag}), r=await check(w,c)
  assert.equal(r.ok,true,JSON.stringify(r))
  await write(w,[...r.entries.map(e=>({...head(c,r),step:1,...e})),stepOpened(c,r,c.action,1)],r.changes)
  return {w,c,r,seeded}
}
const unflagged=(w,c,r,point)=>({...later(w,c,r,point),review:false})

test('text from outside makes every later step of the owner\'s turn that is no read need a press',async()=>{
  const rows=[
    ['a device action',{action:'devices.run.timer',input:{machine:MACHINE,action:'timer',seconds:5},ask:asks.command},'press','press'],
    ['a hand-over',task(),'none','press'],
    ['a write',{action:'files.write',input:{chat:'chat_1',name:'a',content:'b'},ask:asks.command},'none','press'],
    ['a read',{action:'notes.read',input:{note:NOTE},ask:null},'none','none']]
  for(const [name,over,without,held] of rows) for(const flag of [false,true]){
    const needs=flag?held:without, where=name+(flag?' flagged':'')
    const {w,c,r}=await turnStep(flag,over)
    assert.equal(r.needs,needs,where)
    assert.equal(r.admission.review,flag,where)
    assert.equal(!!r.raise,needs==='press',where)
    if(!w.view.operation(r.operation)) continue
    const card=needs==='press'?await raise(w,c,r,{step:1,...r.raise},{wait:false}):null
    for(const point of ['handover','effect']){
      const before=await check(w,unflagged(w,c,r,point))
      if(card) refused(before,'needs_person',where+' '+point,'press')
      else assert.equal(before.ok,true,where+' '+JSON.stringify(before))
    }
    if(!card) continue
    await answer(w,c,r,card)
    for(const point of ['handover','effect']){
      const after=await check(w,unflagged(w,c,r,point))
      assert.equal(after.ok,true,where+' '+JSON.stringify(after))
      assert.equal(after.needsApprover,true,where)
    }
  }
})

test('a flagged step stages its draft behind a card, and an unflagged one does not',async()=>{
  for(const flag of [false,true]){
    const {w,c,r}=await turnStep(flag,draftChange())
    assert.equal(r.needs,'none')
    assert.equal(r.raise?.class??null,flag?'save':null)
    for(const point of ['handover','effect']){
      const made=await check(w,unflagged(w,c,r,point))
      assert.equal(made.ok,true,JSON.stringify(made))
      if(point==='effect') assert.equal(made.raise?.class??null,flag?'save':null)
    }
  }
})

test('a flagged notes_save that the model asks for waits for a press',async()=>{
  for(const flag of [false,true]){
    // The draft was staged before the text from outside came in, so it has no card.
    const {w,c,r,seeded}=await turnStep(false,draftChange())
    const draft='draft_'+r.operation.slice(3), patch=identity.patchDigest(c.input)
    await write(w,[{type:'draft.staged',...head(c,r),draft,target:{kind:'note',id:NOTE,revision:1},base:1,
      patch:'text_'+r.operation.slice(3),patchDigest:patch,author:OWNER.author,expires:w.ports.clock.now()+DAY}])
    const ask=stepCall(w,seeded,{point:'arrive',review:flag,action:'notes.save',input:{draft},ask:asks.command,
      origin:['step',seeded.run,2,'none',0]})
    const made=await check(w,ask)
    assert.equal(made.ok,true,JSON.stringify(made))
    assert.equal(made.needs,flag?'press':'none')
    assert.equal(!!made.raise,flag)
    await write(w,[...made.entries.map(e=>({...head(ask,made),step:2,...e})),stepOpened(ask,made,'notes.save',2)],made.changes)
    const card=flag?await raise(w,ask,made,{step:2,...made.raise},{wait:false}):null
    for(const point of ['handover','effect']){
      const before=await check(w,unflagged(w,ask,made,point))
      if(card) refused(before,'needs_person',point,'press')
      else assert.equal(before.ok,true,JSON.stringify(before))
    }
    if(!card) continue
    await answer(w,ask,made,card)
    for(const point of ['handover','effect']){
      const after=await check(w,unflagged(w,ask,made,point))
      assert.equal(after.ok,true,JSON.stringify(after))
    }
  }
})

test('a flagged step needs the press also in a run whose owner asked to look first',async()=>{
  const w=world(), seeded=await seedRun(w,{review:true})
  for(const review of [false,true]){
    const r=await check(w,stepCall(w,seeded,{action:'files.write',review,
      input:{chat:'chat_1',name:'a'+review,content:'b'},ask:asks.command}))
    assert.equal(r.needs,review?'press':'none',JSON.stringify(r))
  }
})

test('a bridge call takes review from the operation of its launch',async()=>{
  for(const flag of [false,true]){
    const {w,c,r,seeded}=await turnStep(flag,task())
    await write(w,[launched(c,r,1,'reported',w)[0]])
    const made=await check(w,bridge(w,seeded,{...draftChange(),origin:['bridge',seeded.run,r.operation,KEY2]}))
    assert.equal(made.ok,true,JSON.stringify(made))
    assert.equal(made.admission.review,flag)
    assert.equal(made.raise?.class??null,flag?'save':null)
  }
})

test('a needs_person of check 4a says where to go where the registry names it, and nothing else does',async()=>{
  const rows=registryModule.toolRows.map(row=>row.id==='files.write'?{...row,review:{connection:'person',owner:'person'}}:row)
  const named={...registryModule.createRegistry(rows),pointer:id=>id==='files.write'?'noteDraft':null}
  const w=world(null,named)
  const r=await check(w,call(w,{requester:AGENT}))
  refused(r,'needs_person','a row with a pointer','4')
  assert.equal(r.say,'noteDraft')
  w.rights={...everything(),actions:new Set(),scopes:new Set()}
  assert.ok(!('say' in await check(w,call(w,{requester:AGENT,action:'notes.read',input:{note:NOTE}}))))
})

test('a held bridge read gives no result once a new epoch has come while it waited',async()=>{
  const w=world(), seeded=await seedRun(w,{requester:AGENT})
  const asked=bridge(w,seeded,{entry:'inspect',action:null,input:null,key:null,ask:null,operation:seeded.operation})
  const first=await check(w,asked)
  assert.equal(first.ok,true,JSON.stringify(first))
  const held={...asked,point:'held',channel:null}
  assert.equal((await check(w,held)).ok,true,'nothing moved')
  w.ports.authority.raise()
  refused(await check(w,held),'coordinator_offline','after the new epoch','3')
})

test('a direct entry at held gets its own answer after a new epoch, whatever run is handed in',async()=>{
  for(const requester of [OWNER,AGENT]){
    const w=world(), seeded=await seedRun(w,{requester})
    w.ports.authority.raise()
    for(const entry of ['inspect','stop','pause']){
      const r=await check(w,call(w,{requester,entry,action:null,input:null,key:null,ask:null,point:'held',channel:null,
        run:seeded.run,operation:seeded.operation}))
      assert.equal(r.ok,true,requester.kind+' '+entry+' '+JSON.stringify(r))
    }
  }
})

test('a workflow asked for inside a turn answers unsupported, and the turn goes on with nothing left open',async()=>{
  const built=forEngine('draft-edit-in-words','app')
  const workflow=built.rows.automations[0], [first,second,last]=built.model
  const say='A workflow is started on its own, not from a turn.'
  built.model=[
    {...first,use:[{name:'look_up',input:{kind:'tool',id:'automations.run'}}]},
    {...second,use:[{name:'automations_run',input:{automation:workflow.id,revision:workflow.revision,input:[]}}]},
    {...last,text:say,deltas:[say]}]
  const world=await createWorld({fixture:built})
  const channel={via:'app',account:built.accounts[0],constellation:built.constellation,workspace:built.workspaces[0].id,
    machine:built.coordinator,deviceClass:'desktop',shares:0,label:null,handle:null,capability:null,
    peer:{pid:4242,path:'/synthetic'},insideRun:false,proof:'os-prompt'}
  const {requester}=world.stamp(channel), signal=new AbortController().signal
  let shown=await world.contract.start({channel,requester,signal,input:{action:'luma.ask',input:built.request.input,
    key:'6b8f0d3c-1111-4222-8333-000000000002',separateFrom:null,wait:0,base:null,deadline:null,minted:false,
    review:false,tell:'client'}})
  for(let turn=0;turn<300 && ['running','waiting'].includes(shown.state);turn++){
    await new Promise(resolve=>setImmediate(resolve))
    await world.clock.advance(100)
    shown=await answered(world.clock,world.contract.inspect({channel,requester,signal,
      input:{operation:shown.ids.operation,wait:0}}))
  }
  const {view}=world.parts.journal
  const run=view.run(shown.ids.run)
  assert.equal(shown.state,'done',JSON.stringify(shown))
  assert.ok(JSON.stringify(shown).includes(say),'the answer says so')
  assert.deepEqual(view.steps(run.id).filter(step=>step.action==='automations.run'
    && ['running','waiting','unknown'].includes(step.state)),[])
  assert.deepEqual(run.operations.flatMap(operation=>view.reservations(operation)),[])
  assert.deepEqual(run.operations.map(operation=>view.operation(operation).action),['luma.ask'])
  assert.equal(world.report().launches,0)
  await world.close()
})

test('a workflow is refused as a step over the bridge too',async()=>{
  const w=world(), seeded=await seedRun(w)
  refused(await check(w,bridge(w,seeded,{action:'automations.run',input:{automation:'auto_1',revision:1},ask:asks.dispatch})),
    'unsupported','over the bridge','4')
})

test('only the connection that a chat belongs to goes on in it',async()=>{
  const words=(chat,requester,over={})=>({requester,action:'luma.ask',input:{text:'go on',chat},ask:asks.words,...over})
  for(const by of ['its first run','its item row']){
    const w=world(), where='chat_theirs'
    if(by==='its first run'){
      const c=call(w,{requester:AGENT}), operation=freshOp(w)
      await write(w,[opened({...c,run:newRun(w)},{admission:{via:'local',connection:AGENT.id,grant:1,epoch:1,
        registry:registry.revision,switches:null,standing:'owner',constellation:CONSTELLATION,review:false,
        at:w.ports.clock.now()},operation},'turn',{chat:where})])
    }else await write(w,[],[{table:'chats',id:where,value:{kind:'chat',id:where,revision:1,title:'Theirs',account:ACCOUNT,
      workspace:WORKSPACE,author:AGENT.author,draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',
      ownerOfChat:ref(AGENT),universe:'none',status:'known',operation:null,digest:null,body:{rows:[]}}}])
    for(const owner of [OWNER,PORTAL]) refused(await check(w,call(w,words(where,owner))),'unsupported',by+' '+owner.kind,'5')
    refused(await check(w,call(w,words(where,OTHER_AGENT))),'not_found',by+' another connection','5')
    const own=await check(w,call(w,words(where,AGENT)))
    assert.equal(own.ok,true,by+' '+JSON.stringify(own))
    const free=await check(w,call(w,words('chat_of_mine',OWNER)))
    assert.equal(free.ok,true,JSON.stringify(free))
  }
})

test('the continue of a workflow that was settled in the middle takes a run place again',async()=>{
  const w=world()
  const flow=call(w,{action:'automations.run',input:{automation:'auto_1',revision:1},ask:asks.dispatch})
  const whole=await admit(w,flow,{kind:'workflow'})
  await write(w,[{type:'state',...head(flow,whole),of:0,from:'running',to:'done',reason:null},
    {type:'state',...head(flow,whole),of:'run',from:'running',to:'blocked',reason:null},
    ...whole.reservation?[{type:'limit.settled',...head(flow,whole),reservation:whole.reservation,used:null,bound:true}]:[]])
  const next=await check(w,resumed(w,whole.operation))
  assert.equal(next.ok,true,JSON.stringify(next))
  assert.equal(next.needs,'none')
  assert.equal(next.raise,null)
  const held=reserved(next)
  assert.deepEqual(held.map(e=>e.operation),[whole.operation])
  for(const [field,value] of Object.entries(asks.command)) assert.equal(held[0][field],value,field)
})

test('a connection that names a chat that is not its own gets not_found',async()=>{
  const w=world()
  await write(w,[],[{table:'chats',id:'chat_owner',value:{kind:'chat',id:'chat_owner',revision:1,title:'Mine',account:ACCOUNT,
    workspace:WORKSPACE,author:OWNER.author,draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',ownerOfChat:'none',
    universe:'none',status:'known',operation:null,digest:null,body:{rows:[]}}}])
  // One that exists and one that does not answer alike, so no ID can be probed.
  for(const chat of ['chat_owner','chat_nowhere'])
    refused(await check(w,call(w,{requester:AGENT,action:'luma.ask',input:{text:'go on',chat},ask:asks.words})),
      'not_found',chat,'5')
})

const page=(over={})=>({action:'web.read',input:{address:'https://example.org/'},ask:asks.address,...over})
const cut=(c,r,index,{run=true,settle=true}={})=>[
  {type:'state',...head(c,r),of:index,from:'running',to:'blocked',reason:'busy'},
  ...run?[{type:'state',...head(c,r),of:'run',from:'running',to:'blocked',reason:'busy'}]:[],
  ...settle && r.reservation?[{type:'limit.settled',...head(c,r),reservation:r.reservation,used:null,bound:true}]:[]]
const places=r=>reserved(r).map(e=>[e.runs,e.fetches,e.addresses])

test('a continue that reads a page again reserves one fetch, and a run place where the run holds none',async()=>{
  for(const requester of [OWNER,AGENT]) for(const settle of [true,false]){
    const w=world(), c=call(w,{requester,...page()}), r=await admit(w,c)
    await write(w,cut(c,r,0,{settle}))
    // Nothing of check 4 or 5 is judged: what would stop a first read does not stop this.
    w.d.set('products.precheck',stale)
    const next=await check(w,resumed(w,r.operation,requester))
    const where=requester.kind+' settled '+settle
    assert.equal(next.ok,true,where+JSON.stringify(next))
    assert.equal(next.needs,'none',where)
    assert.equal(next.raise,null,where)
    // A connection's first read waits for its press and holds no place, settled or not.
    assert.deepEqual(places(next),[[settle || requester===AGENT?1:0,1,0]],where)
    assert.equal(reserved(next)[0].operation,r.operation,where)
    w.d.set('limits.fits',{ok:false,code:'limit_reached'})
    refused(await check(w,resumed(w,r.operation,requester)),'limit_reached',where,'6')
  }
})

test('a page of a turn that has ended is not read again, and takes nothing',async()=>{
  const w=world(), seeded=await seedRun(w)
  const stage=stepCall(w,seeded,page()), step=await check(w,stage)
  assert.equal(step.ok,true,JSON.stringify(step))
  await write(w,[...step.entries.map(e=>({...head(stage,step),step:1,...e})),stepOpened(stage,step,'web.read',1),
    ...cut(stage,step,1,{run:false}),
    {type:'state',...head(stage,step),of:0,from:'running',to:'done',reason:null},
    {type:'state',...head(stage,step),of:'run',from:'running',to:'done',reason:null}],step.changes)
  const next=await check(w,resumed(w,seeded.operation))
  assert.equal(next.ok,true,JSON.stringify(next))
  assert.deepEqual(reserved(next),[])
})

test('a workflow that goes on from a person\'s step takes a run place where it holds none',async()=>{
  for(const settle of [true,false]){
    const w=world()
    const flow=call(w,{action:'automations.run',input:{automation:'auto_1',revision:1},ask:asks.dispatch})
    const whole=await admit(w,flow,{kind:'workflow'})
    await write(w,[{type:'state',...head(flow,whole),of:0,from:'running',to:'done',reason:null},
      stepOpened(flow,whole,'person.step',1),...cut(flow,whole,1,{settle})])
    const next=await check(w,resumed(w,whole.operation))
    assert.equal(next.ok,true,JSON.stringify(next))
    assert.equal(next.needs,'none')
    assert.deepEqual(reserved(next).map(e=>[e.runs,e.operation]),settle?[[1,whole.operation]]:[],'settled '+settle)
  }
})

// A run of one dispatch whose bridge page and whose own step are both blocked.
async function blockedBoth(requester){
  const w=world(), c=call(w,{requester,...task()}), r=await admit(w,c)
  const run={run:c.run,requester}
  const read=bridge(w,run,{...page(),origin:['bridge',c.run,'op_launch',KEY2],key:KEY3})
  const made=await check(w,read)
  assert.equal(made.ok,true,JSON.stringify(made))
  await write(w,[...made.entries.map(e=>({...head(read,made),step:1,...e})),stepOpened(read,made,'web.read',1),
    ...cut(read,made,1,{run:false,settle:false}),...cut(c,r,0,{settle:false}),
    ...[r,made].filter(held=>held.reservation).map(held=>({type:'limit.settled',...head(c,r),reservation:held.reservation,
      used:null,bound:true}))],made.changes)
  return {w,r}
}

test('a blocked dispatch goes before a page of the same run',async()=>{
  for(const requester of [OWNER,AGENT]){
    const {w,r}=await blockedBoth(requester), where=requester.kind
    const next=await check(w,resumed(w,r.operation))
    assert.equal(next.ok,true,where+JSON.stringify(next))
    assert.equal(next.needs,requester===AGENT?'press':'none',where)
    assert.equal(next.raise?.class??null,requester===AGENT?'start':null,where)
    assert.deepEqual(reserved(next).map(e=>[e.operation,e.dispatches,e.fetches]),[[r.operation,1,0]],where)
  }
})

test('a page whose card expired is not read again, however often it is continued',async()=>{
  for(const requester of [OWNER,AGENT]){
    const w=world(), c=call(w,{requester,...page()}), r=await admit(w,c)
    await write(w,[{type:'state',...head(c,r),of:0,from:'running',to:'blocked',reason:'expired'},
      {type:'state',...head(c,r),of:'run',from:'running',to:'blocked',reason:'expired'},
      ...r.reservation?[{type:'limit.settled',...head(c,r),reservation:r.reservation,used:null,bound:true}]:[]])
    for(let time=0;time<2;time++){
      const next=await check(w,resumed(w,r.operation,requester))
      assert.equal(next.ok,true,JSON.stringify(next))
      assert.deepEqual(reserved(next),[],requester.kind+' '+time)
    }
  }
})

test('a workflow whose person\'s step expired takes no place',async()=>{
  const w=world()
  const flow=call(w,{action:'automations.run',input:{automation:'auto_1',revision:1},ask:asks.dispatch})
  const whole=await admit(w,flow,{kind:'workflow'})
  await write(w,[{type:'state',...head(flow,whole),of:0,from:'running',to:'done',reason:null},
    stepOpened(flow,whole,'person.step',1),
    {type:'state',...head(flow,whole),of:1,from:'running',to:'blocked',reason:'expired'},
    {type:'state',...head(flow,whole),of:'run',from:'running',to:'blocked',reason:'expired'},
    ...whole.reservation?[{type:'limit.settled',...head(flow,whole),reservation:whole.reservation,used:null,bound:true}]:[]])
  const next=await check(w,resumed(w,whole.operation))
  assert.equal(next.ok,true,JSON.stringify(next))
  assert.deepEqual(reserved(next),[])
})

const heldBy=(c,r)=>({type:'paused',...head(c,r),by:ref(OWNER)})
const stopped=(c,r,state,reason)=>[{type:'state',...head(c,r),of:0,from:'running',to:state,reason},
  {type:'state',...head(c,r),of:'run',from:'running',to:'blocked',reason},
  ...r.reservation?[{type:'limit.settled',...head(c,r),reservation:r.reservation,used:null,bound:true}]:[]]

test('a blocked dispatch is taken up whether its run is paused or not, and only where it has a reason',async()=>{
  for(const requester of [OWNER,AGENT]) for(const pause of [false,true])
    for(const [state,reason,taken] of [['blocked','machine_offline',true],['unavailable','machine_offline',true],['blocked',null,false]]){
      const w=world(), c=call(w,{requester,...task()}), r=await admit(w,c)
      await write(w,[...stopped(c,r,state,reason),...pause?[heldBy(c,r)]:[]])
      const next=await check(w,resumed(w,r.operation)), where=[requester.kind,pause,state,reason].join(' ')
      assert.equal(next.ok,true,where+JSON.stringify(next))
      assert.equal(next.needs,taken && requester===AGENT?'press':'none',where)
      assert.equal(next.raise?.class??null,taken && requester===AGENT?'start':null,where)
      assert.deepEqual(reserved(next).map(e=>e.dispatches),taken?[1]:[],where)
    }
})

test('a paused workflow that a reconcile settled takes a run place where it holds none',async()=>{
  for(const requester of [OWNER,AGENT]) for(const pause of [false,true]){
    const w=world()
    const flow=call(w,{requester,action:'automations.run',input:{automation:'auto_1',revision:1},ask:asks.dispatch})
    const whole=await admit(w,flow,{kind:'workflow'})
    await write(w,[...stopped(flow,whole,'done',null),...pause?[heldBy(flow,whole)]:[]])
    const next=await check(w,resumed(w,whole.operation)), where=requester.kind+' '+pause
    assert.equal(next.ok,true,where+JSON.stringify(next))
    assert.deepEqual(reserved(next).map(e=>[e.runs,e.dispatches,e.operation]),[[1,0,whole.operation]],where)
  }
})

// One use of a tool in a turn, stored as the engine stores it, and the same use asked again at another place.
async function turnUse(over=task()){
  const w=world(), seeded=await seedRun(w)
  const use=index=>stepCall(w,seeded,{...over,origin:['step',seeded.run,index,'none',index-1]})
  const c=use(1), r=await check(w,c)
  assert.equal(r.ok,true,JSON.stringify(r))
  await write(w,[...r.entries.map(e=>({...head(c,r),step:1,...e})),stepOpened(c,r,c.action,1)],r.changes)
  const move=(to,reason=null,from='running')=>write(w,[{type:'state',...head(c,r),of:1,from,to,reason}])
  return {w,c,r,use,move,again:()=>check(w,use(2))}
}
const replayed=(next,first,where)=>assert.equal(next.repeat,first.operation,where+' '+JSON.stringify(next))

test('a turn that asks for the same thing twice gets the first operation, waiting or settled',async()=>{
  const waiting=await turnUse()
  replayed(await waiting.again(),waiting.r,'running')
  const done=await turnUse()
  await write(done.w,[launched(done.c,done.r,1,'done',done.w)[0]])
  await done.move('blocked','machine_offline')
  replayed(await done.again(),done.r,'a launch that was handed over')
})

test('what is known to have had no effect does not count as the first',async()=>{
  for(const [to,reason] of [['denied','declined'],['blocked','busy']]){
    const t=await turnUse()
    await t.move(to,reason)
    const next=await t.again()
    assert.equal(next.ok,true,JSON.stringify(next))
    assert.equal(next.repeat,undefined,to)
    assert.notEqual(next.operation,t.r.operation,to)
  }
})

test('a read, another run and a workflow are not compared',async()=>{
  const read=await turnUse(page())
  assert.equal((await read.again()).repeat,undefined)
  const t=await turnUse()
  const other=await seedRun(t.w)
  assert.equal((await check(t.w,stepCall(t.w,other,task()))).repeat,undefined)
  const w=world(), flow=await seedRun(w,{action:'automations.run',input:{automation:'auto_1',revision:1},kind:'workflow'})
  const use=index=>stepCall(w,flow,{...task(),origin:['step',flow.run,index,'none',0]})
  const c=use(1), r=await check(w,c)
  assert.equal(r.ok,true,JSON.stringify(r))
  await write(w,[...r.entries.map(e=>({...head(c,r),step:1,...e})),stepOpened(c,r,c.action,1)],r.changes)
  assert.equal((await check(w,use(2))).repeat,undefined)
})

test('nobody of another account reaches the owner\'s run, by any entry',async()=>{
  const w=world(), c=call(w,task()), r=await admit(w,c)
  const elsewhere={id:'99999999-9999-4999-8999-999999999999'}
  const others=[['member',elsewhere],['owner',elsewhere],['guest',elsewhere]].flatMap(([standing,account])=>
    ['coordinator','web','device'].map(kind=>({...(kind==='web'?PORTAL:OWNER),kind,account:{...account,standing}})))
  others.push({...AGENT,account:{...elsewhere,standing:'owner'}})
  for(const requester of others) for(const entry of ['inspect','pause','continue','stop','steer']){
    const where=[requester.kind,requester.account.standing,entry].join(' ')
    const answer=await check(w,call(w,{requester,entry,action:null,input:entry==='steer'?{text:'x'}:null,key:null,ask:null,
      run:null,operation:r.operation}))
    assert.equal(answer.ok,false,where+' '+JSON.stringify(answer))
    assert.equal(answer.code,'not_found',where)
  }
})

test('a scheduled start is named by its schedule and its occurrence',async()=>{
  const w=world()
  const scheduled=id=>contract.requester({kind:'schedule',id,account:{id:ACCOUNT,standing:'owner'},constellation:CONSTELLATION,
    workspace:WORKSPACE,machine:MACHINE,grant:'none',origin:'none',author:{kind:'owner',id:ACCOUNT,label:'none'}})
  const start=async(schedule)=>{
    const c=call(w,{requester:scheduled(schedule),channel:channel('schedule',{handle:schedule}),key:KEY2,...task()})
    w.who=c.requester
    const r=await check(w,c)
    assert.equal(r.ok,true,JSON.stringify(r))
    return r.operation
  }
  const first=await start('sch_1')
  assert.equal(first,identity.operationId(w.ports.secret,['schedule','sch_1',KEY2]))
  assert.equal(await start('sch_2'),identity.operationId(w.ports.secret,['schedule','sch_2',KEY2]))
})

test('the gate answers who reads: the host of a turn\'s newest call, at admission and at the effect',async()=>{
  const w=world(), seeded=await seedRun(w)
  const host='a11ce000-0000-4000-8000-000000000007'
  await write(w,[{type:'call.intended',...head({requester:seeded.requester,run:seeded.run,operation:seeded.operation},
    {admission:w.view.operation(seeded.operation).admission,operation:seeded.operation}),step:0,call:'call_1',
    purpose:'reasoning-only',transportBytes:1,attempt:1,caps:{calls:1,outputBytes:1,wallMs:1},restrictedTo:'none',
    route:{connection:'p-1',provider:'synthetic',type:'synthetic',model:'m',effort:null,host,revision:'r1'},parts:{prompt:0}}])
  const c=stepCall(w,seeded,page()), r=await check(w,c)
  assert.equal(r.ok,true,JSON.stringify(r))
  await write(w,[...r.entries.map(e=>({...head(c,r),step:1,...e})),stepOpened(c,r,c.action,1)],r.changes)
  assert.deepEqual(r.readers,[host])
  assert.deepEqual((await check(w,later(w,c,r,'effect'))).readers,r.readers)
})

test('the readers of a bridge call are the machine of the launch that it names, and later of every open one',async()=>{
  const w=world(), c=call(w,task()), r=await admit(w,c)
  const second='a11ce000-0000-4000-8000-000000000008'
  const launch=(key,machine)=>{
    const [made]=launched(c,r,0,'done',w)
    return {...made,launch:{...made.launch,operation:key,machine}}
  }
  await write(w,[launch('op_one',MACHINE),launch('op_two',second)])
  const run={run:c.run,requester:OWNER}
  const made=bridge(w,run,{...page(),origin:['bridge',c.run,'op_one',KEY2],key:KEY3})
  const read=await check(w,made)
  assert.equal(read.ok,true,JSON.stringify(read))
  assert.deepEqual(read.readers,[MACHINE])
  await write(w,[...read.entries.map(e=>({...head(made,read),step:1,...e})),stepOpened(made,read,'web.read',1)],read.changes)
  assert.deepEqual((await check(w,later(w,made,read,'effect'))).readers,[MACHINE,second])
})

test('a card of another account is not there to be answered',async()=>{
  for(const standing of ['owner','member']){
    const w=world(), c=call(w,{requester:AGENT,...task()}), r=await admit(w,c)
    const card=await raise(w,c,r,r.raise)
    const other={...OWNER,account:{id:'99999999-9999-4999-8999-999999999999',standing}}
    for(const decision of ['approve','decline']){
      w.who=other
      refused(await check(w,press(w,card,{requester:other,decision})),'not_found',standing+' '+decision,'press')
    }
  }
})

test('a turn that a reconcile left blocked takes its run place back, by any hand of the owner',async()=>{
  const device=contract.requester({kind:'device',id:'dev_1',account:{id:ACCOUNT,standing:'owner'},constellation:CONSTELLATION,
    workspace:WORKSPACE,machine:MACHINE,grant:'none',origin:'none',author:{kind:'owner',id:ACCOUNT,label:'none'}})
  for(const requester of [OWNER,PORTAL,device]){
    const w=world(), seeded=await seedRun(w,{requester})
    const at={...head({requester,run:seeded.run,operation:seeded.operation},
      {admission:seeded.admission,operation:seeded.operation}),step:0}
    await write(w,[{type:'state',...at,of:0,from:'running',to:'blocked',reason:null},
      {type:'state',...at,of:'run',from:'running',to:'blocked',reason:null}])
    const next=await check(w,resumed(w,seeded.operation,requester))
    assert.equal(next.ok,true,requester.kind+' '+JSON.stringify(next))
    assert.deepEqual(reserved(next).map(e=>[e.runs,e.dispatches,e.operation]),[[1,0,seeded.operation]],requester.kind)
  }
})

// A turn that used tasks.run, saw it blocked, and then came to the given state of its own.
async function turnOnDispatch(own,reason,{settled=false,pause=false}={}){
  const t=await turnUse(), {w,c,r}=t
  const turn=w.view.run(c.run).operation
  await t.move('blocked','machine_offline')
  if(settled) await write(w,[{type:'limit.settled',...head(c,r),reservation:r.reservation,used:null,bound:true}])
  const at={...head(c,r),operation:turn,step:0}
  const move=(of,to,why)=>({type:'state',...at,of,from:'running',to,reason:why})
  await write(w,[move(0,own,reason),move('run',own==='done'?'blocked':own,own==='done'?'machine_offline':reason),
    ...pause?[{type:'paused',...at,by:ref(OWNER)}]:[]])
  return {...t,turn,next:(operation=turn)=>check(w,resumed(w,operation))}
}
const taken=r=>reserved(r).map(e=>[e.runs,e.dispatches,e.operation])

test('a turn that has ended takes its blocked dispatch up again',async()=>{
  for(const [own,reason] of [['done',null],['blocked','machine_offline'],['unavailable','machine_offline']]){
    const t=await turnOnDispatch(own,reason)
    for(const named of [t.turn,t.r.operation])
      assert.deepEqual(taken(await t.next(named)).map(e=>e.slice(1)),[[1,t.r.operation]],own+' '+named)
  }
})

test('a turn that was paused in the middle goes on, and no dispatch is reserved',async()=>{
  for(const settled of [false,true]){
    const t=await turnOnDispatch('blocked',null,{settled,pause:true})
    for(const named of [t.turn,t.r.operation]){
      const next=await t.next(named)
      assert.equal(next.ok,true,JSON.stringify(next))
      assert.deepEqual(taken(next),settled?[[1,0,t.turn]]:[],settled+' '+named)
    }
  }
})

test('a dispatch that a later step replaced is not taken up, and the later one is',async()=>{
  const w=world(), seeded=await seedRun(w)
  const use=async index=>{
    const c=stepCall(w,seeded,{...task(),origin:['step',seeded.run,index,'none',index-1]}), r=await check(w,c)
    assert.equal(r.ok,true,JSON.stringify(r))
    await write(w,[...r.entries.map(e=>({...head(c,r),step:index,...e})),stepOpened(c,r,c.action,index),
      {type:'state',...head(c,r),of:index,from:'running',to:'blocked',reason:'machine_offline'}],r.changes)
    return {c,r}
  }
  const first=await use(1), second=await use(2)
  assert.notEqual(second.r.operation,first.r.operation)
  const at={...head(first.c,first.r),operation:seeded.operation,step:0}
  await write(w,[{type:'state',...at,of:0,from:'running',to:'done',reason:null},
    {type:'state',...at,of:'run',from:'running',to:'blocked',reason:'machine_offline'}])
  for(const named of [seeded.operation,first.r.operation,second.r.operation])
    assert.deepEqual(taken(await check(w,resumed(w,named))).map(e=>e.slice(1)),[[1,second.r.operation]],named)
})

test('the reader of a workflow\'s step is its target machine',async()=>{
  const w=world(), flow=await seedRun(w,{action:'automations.run',input:{automation:'auto_1',revision:1},kind:'workflow'})
  const c=stepCall(w,flow,task()), r=await check(w,c)
  assert.equal(r.ok,true,JSON.stringify(r))
  assert.deepEqual(r.readers,[MACHINE])
})

test('a step whose operation the journal does not hold is replaced by none',async()=>{
  const w=world(), seeded=await seedRun(w)
  const at={...head({requester:seeded.requester,run:seeded.run,operation:seeded.operation},
    {admission:seeded.admission,operation:seeded.operation})}
  await write(w,[{type:'step.opened',...at,operation:'op_never_reserved',index:1,action:'notes.read',title:'Read',
    required:false,machine:'none',provider:'none',inputRevision:null}])
  const next=await check(w,resumed(w,seeded.operation))
  assert.equal(next.ok,true,JSON.stringify(next))
})

// A machine run and the tasks that its agent dispatched over the bridge, each ending blocked.
async function machineRun(requester,goals){
  const w=world(), c=call(w,{requester,...task()}), r=await admit(w,c)
  const run={run:c.run,requester}, made=[]
  for(const [at,goal] of goals.entries()){
    const index=at+1, key=KEY2.slice(0,-1)+index
    const b=bridge(w,run,{...task({input:{...task().input,goal}}),origin:['bridge',c.run,'op_launch',key],key})
    const got=await check(w,b)
    assert.equal(got.ok,true,JSON.stringify(got))
    await write(w,[...got.entries.map(e=>({...head(b,got),step:index,...e})),stepOpened(b,got,'tasks.run',index),
      {type:'state',...head(b,got),of:index,from:'running',to:'blocked',reason:'machine_offline'}],got.changes)
    made.push(got.operation)
  }
  const own=to=>write(w,[{type:'state',...head(c,r),of:0,from:'running',to,reason:to==='done'?null:'machine_offline'},
    {type:'state',...head(c,r),of:'run',from:'running',to:'blocked',reason:'machine_offline'}])
  const next=async named=>{
    const got=await check(w,resumed(w,named))
    assert.equal(got.ok,true,JSON.stringify(got))
    return reserved(got).filter(e=>e.dispatches).map(e=>e.operation)
  }
  return {own:r.operation,made,end:own,next}
}

test('a machine run\'s continue takes the dispatch that it names, and no other',async()=>{
  for(const requester of [OWNER,AGENT]) for(const [state,takes] of [['blocked',true],['done',false]]){
    const m=await machineRun(requester,['A second thing.'])
    await m.end(state)
    assert.deepEqual(await m.next(m.own),takes?[m.own]:[],requester.kind+' '+state)
    assert.deepEqual(await m.next(m.made[0]),[m.made[0]],requester.kind+' '+state+' named over the bridge')
  }
})

test('in a machine run a replaced dispatch gives way to the one that replaced it, not to the newest',async()=>{
  const m=await machineRun(OWNER,['A second thing.','A second thing.','A third thing.'])
  await m.end('done')
  assert.deepEqual(await m.next(m.made[0]),[m.made[1]])
})

// ---------------------------------------------------------------- RUNS-5 and a composed address
const change=fixture.requests['draft-edit'].input
const settle=async world=>{ for(let turn=0;turn<20;turn++) await new Promise(resolve=>setImmediate(resolve)) }

// A connection stages a change, the owner saves it from the card, and a pause comes before the effect. The
// connection then asks for the Save too.
async function pausedSave(surfaceName){
  const given=forEngine('draft-edit','agent'), world=await createWorld({fixture:given})
  const deps={contract:world.contract,stamp:world.stamp,toolCall:world.toolCall,clock:world.clock,faults:given.faults}
  const owner=(surfaceName==='portal'?portal:app)(deps)
  const who=agentSurface({...deps,label:given.connections[0].label,ownerPress:owner},
    {codec,launcher,channel:channels})
  const reply=sent=>answered(world.clock,sent)
  await reply(who.command({action:'notes.draft.change',input:change,wait:0}))
  await settle(world)
  const [card]=await owner.waiting()
  const {view}=world.parts.journal
  const draft=view.handoff(card.handoff).pinned.find(pin=>pin.kind==='draft').id
  const before=view.row('notes',change.note).revision
  const append=world.store.append.bind(world.store)
  let paused=null, commit=null
  world.store.append=batch=>{
    const reserved=batch.entries.find(entry=>entry.type==='operation.reserved' && entry.action==='notes.save')
    if(!paused && reserved){
      commit=reserved.operation
      paused=owner.pause({operation:commit})
    }
    return append(batch)
  }
  await reply(owner.press({handoff:card.handoff,decision:'save'}))
  assert.ok(paused,'the pause was sent')
  await reply(paused)
  await settle(world)
  assert.equal(view.row('notes',change.note).revision,before,'the pause came before the effect')
  const again=await reply(who.command({action:'notes.save',input:{draft},wait:0}))
  await settle(world)
  return {world,view,owner,commit,again,before,draft}
}

const open=view=>view.waiting({})

test('Save, pause before the effect, a second notes.save by the connection, continue: one commit, one saved note, no open card, for the app and for the portal. The same with stop in the place of continue leaves no open card for a closed draft',async()=>{
  for(const surfaceName of ['app','portal']){
    const kept=await pausedSave(surfaceName)
    assert.equal(open(kept.view).length,0,surfaceName+': the second Save makes no second card')
    assert.equal(kept.again.ids.operation,kept.commit,surfaceName+': the second is answered with the first')
    await answered(kept.world.clock,kept.owner.continue({operation:kept.commit}))
    await settle(kept.world)
    const commits=kept.world.store.bytes().toString().split('\n').filter(Boolean)
      .flatMap(line=>JSON.parse(line).entries).filter(entry=>entry.receipt?.action==='notes.save')
    assert.equal(commits.length,1,surfaceName)
    assert.equal(kept.view.row('notes',change.note).revision,kept.before+1,surfaceName)
    assert.equal(open(kept.view).length,0,surfaceName)
    await kept.world.close()

    const ended=await pausedSave(surfaceName)
    await answered(ended.world.clock,ended.owner.stop({operation:ended.commit}))
    await settle(ended.world)
    // The only card that may stand is the draft's own, and only while the draft is open.
    for(const card of open(ended.view))
      assert.deepEqual([card.class,!!ended.view.draft(ended.draft).closed],['save',false],surfaceName)
    await ended.world.close()
  }
})

test('web.read as a step with review \'address\' raises one card with the whole address, and stands behind that press at the later points too. With review true it goes on as today, and so does every other read with either value',async()=>{
  const address='https://example.org/notes/page'
  const cards=createCards({registry,limits})
  const read=async(review,action='web.read',input={address})=>{
    const w=world()
    w.d.set('cards.card',(view,spec)=>cards.card(view,spec))
    const seeded=await seedRun(w)
    const c=stepCall(w,seeded,{action,input,review,ask:action==='web.read'?asks.address:asks.command})
    const r=await check(w,c)
    assert.equal(r.ok,true,action+' '+JSON.stringify(r))
    return {w,c,r}
  }
  const {w,c,r}=await read('address')
  assert.equal(r.needs,'press')
  assert.equal(r.needsApprover,true)
  assert.equal(r.admission.review,true)
  assert.equal(r.raise.class,'approval')
  assert.deepEqual(r.raise.card.addresses,[address])
  await write(w,[...r.entries.map(e=>({...head(c,r),step:1,...e})),stepOpened(c,r,'web.read',1)],r.changes)
  const card=await raise(w,c,r,r.raise,{wait:false})
  for(const point of ['handover','effect']) refused(await check(w,later(w,c,r,point)),'needs_person',point,'press')
  await answer(w,c,r,card)
  for(const point of ['handover','effect','send']){
    const next=await check(w,later(w,c,r,point))
    assert.equal(next.ok,true,point+' '+JSON.stringify(next))
    assert.equal(next.needsApprover,true,point)
  }
  for(const review of [false,true]) assert.equal((await read(review)).r.needs,'none','web.read '+review)
  for(const review of [true,'address']) for(const [action,input] of [['notes.search',{text:'x'}],['universe.search',{text:'x'}],
    ['files.list',{chat:'chat_1'}]]) assert.equal((await read(review,action,input)).r.needs,'none',action+' '+review)
})

test('a card that is made again shows the effort and the mode of the level that chose its route',async()=>{
  const route={id:'route-level',provider:'synthetic',connection:'provider-connection',type:'cli',host:MACHINE,
    model:'synthetic-model',effort:'low',holds:['reasoning-only','machine-run'],permissions:['default'],
    takes:{images:false,audio:false,tools:true,schema:true},context:100000,price:'unpriced',cap:'bounded',bridge:false,
    relaysPrompts:true,reportedMode:null,revision:'r1',seenAt:0,found:'yes',ready:'yes',allowed:'yes',available:'yes',
    reason:null}
  const w=world(), cards=createCards({registry,limits}), routes=createRoutes()
  w.d.set('cards.card',(view,spec)=>cards.card(view,spec))
  w.d.set('routes.choose',request=>routes.choose(request))
  w.d.set('routes.changed',(list,held)=>routes.changed(list,held))
  w.d.set('catalogue.routes',()=>[route])
  await write(w,[{type:'setting',epoch:1,workspace:WORKSPACE,account:ACCOUNT,requester:ref(OWNER),run:null,step:null,
    operation:null,name:'route.feature.luma.ask',
    value:{machine:MACHINE,provider:'synthetic',model:null,effort:'high',mode:null}}])
  const c=call(w,{requester:AGENT,action:'luma.ask',input:{text:'hello'},ask:asks.words})
  const r=await admit(w,c,{kind:'turn'})
  assert.deepEqual([r.raise.card.effort,r.raise.card.mode],['high','reasoning-only'])
  const card=await raise(w,c,r)
  const next=await check(w,press(w,card,{run:c.run}))
  assert.equal(next.ok,true,JSON.stringify(next))
  assert.deepEqual([next.raise.card.effort,next.raise.card.mode],['high','reasoning-only'])
})

// An owner's or a connection's ask over the real parts, whose first model turns are the ones given. The machines and
// providers are the workflow's: claude on s1, codex on s2.
const S1='a11ce000-0000-4000-8000-000000000002', S2='a11ce000-0000-4000-8000-000000000003'
const ENTRY='e0750000-0000-4000-8000-000000000002', SEALED_TEXT='pellunt8062'
async function handingOver(turns,{change=()=>{},ask,by='app'}){
  const built=structuredClone(forEngine('machine-run-bridge-draft','app')), drawn=forEngine('machine-run-workflow','app')
  built.machines=structuredClone(drawn.machines)
  built.provider=structuredClone(drawn.provider).map(line=>({...line,keeps:true,outcome:'reported',
    events:[{type:'report',afterMs:400,text:'ok',outcome:'reported',files:[]}]}))
  built.rows.universes.find(row=>row.id===ENTRY).restrictedTo=[S1]
  const usage={input:900,cacheRead:0,cacheWrite:0,output:40,reasoning:0,source:'provider'}
  built.model=[...turns,['Done.']].map(([text,...use],i)=>({for:{purpose:'reasoning-only',case:'x',nth:i+1},
    answer:'reply',text,use:use.map(([name,input])=>({name,input})),deltas:text?[text]:[],kept:false,usage,
    retryAfter:null,ms:400}))
  built.faults=[]
  change(built)
  const world=await createWorld({fixture:built})
  const {contract,stamp,toolCall,clock}=world, deps={contract,stamp,toolCall,clock}
  const app=surfaces.app({channel:{},...deps})
  const from=by==='app'?app:surfaces.agent({...deps,label:'atlas'})
  let shown=await answered(clock,from.ask(ask))
  const operation=shown.ids.operation
  for(let turn=0;turn<300 && ['running','waiting'].includes(shown.state);turn++){
    // A connection's ask waits for its start card.
    const card=(await app.waiting()).find(card=>card.class==='start')
    if(card) await answered(clock,app.press({handoff:card.handoff,decision:'approve'}))
    await new Promise(resolve=>setImmediate(resolve))
    await clock.advance(200)
    shown=await answered(clock,from.read({operation,wait:0}))
  }
  const {view}=world.parts.journal, run=view.run(view.operation(operation).run)
  // A refused hand-over opens no step of its own: the turn's step ends with the refusal.
  const step=view.steps(run.id).find(step=>step.index===0)
  const launched=run.launches.map(id=>view.launch(id).launch.machine)
  const cards=await app.waiting()
  await world.close()
  return {step:[step?.state,step?.reason],launched,cards,restrictedTo:run.restrictedTo}
}
const readsTheEntry=[['',['look_up',{kind:'tool',id:'universe.read'}]],
  ['',['universe_read',{universe:'07e10000-0000-4000-8000-000000000001',entry:ENTRY}]]]
const handOver=(machine,provider,goal)=>['',['hand_over',{machine,provider,goal}]]
const afterTheRead=(machine,provider,goal)=>handingOver([...readsTheEntry,handOver(machine,provider,goal)],
  {ask:{text:'What do the deploy notes say? Then get it done.'}})

test('a turn that read an entry hands nothing to a machine outside its restriction',async()=>{
  for(const goal of ['Use this: '+SEALED_TEXT,'Run the checks']){
    const got=await afterTheRead(S2,'codex',goal)
    assert.deepEqual(got.restrictedTo,[S1],goal)
    assert.deepEqual(got.launched,[],goal)
    assert.deepEqual(got.step,['denied','not_found'],goal)
  }
})

test('a turn that read an entry still hands over to the machine of its restriction',async()=>{
  const got=await afterTheRead(S1,'claude','Run the checks')
  assert.deepEqual(got.launched,[S1])
})

const localAsk=(by,change)=>handingOver([handOver(S1,'claude','Run the checks')],
  {by,change,ask:{text:'Think about it',localOnly:true}})

test('a local-only ask hands nothing to a cloud provider\'s program, and raises no card for it',async()=>{
  for(const by of ['app','agent']){
    const got=await localAsk(by)
    assert.deepEqual(got.launched,[],by)
    assert.deepEqual(got.step,['denied','unsupported'],by)
    assert.deepEqual(got.cards,[],by)
  }
})

test('a local-only ask hands over to a provider that has a local route on that machine',async()=>{
  const got=await localAsk('app',built=>{
    const machine=built.machines.find(machine=>machine.id===S1)
    machine.providers.push({...machine.providers.find(route=>route.provider==='claude'),
      id:'route-claude-local-s1',connection:'pc-claude-local-s1',type:'local',holds:['machine-run']})
  })
  assert.deepEqual(got.launched,[S1])
})

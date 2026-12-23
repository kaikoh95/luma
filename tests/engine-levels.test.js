// Which level names the route (Contract E). hub/engine-levels.js reads the choices, and the gate and prepare are asked
// over the real journal and the real routes part, so that the card and the launch name one route.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operationsModule from '../hub/engine-operations.js'
import * as registryModule from '../hub/action-registry.js'
import {openJournal} from '../hub/engine-journal.js'
import {createGate} from '../hub/engine-gate.js'
import {createMachine} from '../hub/engine-machine.js'
import {createRoutes} from '../hub/engine-routes.js'
import {levels} from '../hub/engine-levels.js'
import {createStore} from './simulator/store.js'
import {doubles} from './simulator/doubles.js'

const {registry}=registryModule
const {asks,limits}=contract
const ACCOUNT='11111111-1111-4111-8111-111111111111', CONSTELLATION='22222222-2222-4222-8222-222222222222'
const WORKSPACE='33333333-3333-4333-8333-333333333333', MACHINE='44444444-4444-4444-8444-444444444444'
const RUN='run_'+'a'.repeat(32), OP='op_'+'b'.repeat(32), CHAT='chat_'+'c'.repeat(32), KEY='k'.repeat(22)

const route=(id,over={})=>({id,provider:'synthetic',connection:'provider-connection',type:'cli',host:MACHINE,
  model:'model-'+id,effort:null,holds:['reasoning-only','machine-run'],permissions:['default'],
  takes:{images:false,audio:false,tools:true,schema:true},context:100000,price:'unpriced',cap:'bounded',bridge:false,
  relaysPrompts:true,reportedMode:null,revision:'r1',seenAt:0,found:'yes',ready:'yes',allowed:'yes',available:'yes',
  reason:null,...over})
const ROUTES=['a','b','c','d','e'].map(id=>route(id))
// The second form of Contract E, the one that a setting holds.
const pin=id=>({machine:MACHINE,provider:'synthetic',model:'model-'+id,effort:null,mode:null})

const viewOf=(settings,automation=null)=>({setting:name=>settings[name],run:()=>({automation:automation&&{id:automation}})})
const ARGS={action:'luma.ask',chat:CHAT,automation:null,machine:MACHINE,purpose:'reasoning-only'}
const FOUR={['route.chat.'+CHAT]:pin('b'),'route.feature.luma.ask':pin('c'),'route.role.reasoning-only':pin('d'),
  ['route.machine.'+MACHINE]:pin('e')}

const choose=(settings,{catalogue=ROUTES,args=ARGS,dataClass='usual'}={})=>createRoutes().choose({purpose:args.purpose,
  explicit:null,...levels(viewOf(settings),args),rights:{providers:'all'},dataClass,size:{bytes:4,images:0,audio:0},
  budget:{money:null},catalogue})

test('each of the four levels wins over those after it, a parent\'s restriction wins over all, and with no setting every answer is that of step 2',()=>{
  const settings={...FOUR}
  const winner=()=>{ const chosen=choose(settings); return [chosen.route.id,chosen.why] }
  assert.deepEqual(winner(),['b','saved'])
  delete settings['route.chat.'+CHAT]
  assert.deepEqual(winner(),['c','feature'])
  delete settings['route.feature.luma.ask']
  assert.deepEqual(winner(),['d','role'])
  delete settings['route.role.reasoning-only']
  assert.deepEqual(winner(),['e','machineOverride'])
  // A parent hands choose only what it may use: no level reaches past it.
  const narrowed=ROUTES.filter(one=>['a','c'].includes(one.id))
  assert.equal(choose(FOUR,{catalogue:narrowed}).ok,false)
  assert.deepEqual(levels(viewOf({}),ARGS),{saved:null,feature:null,role:null,machineOverride:null})
  assert.deepEqual([choose({}).route.id,choose({}).why],['a','first'])
})

test('a setting of another form is no choice',()=>{
  const card={route:'b',revision:'r1',effort:null,mode:null}
  for(const value of [card,pin('b')]) assert.deepEqual(levels(viewOf({['route.chat.'+CHAT]:value}),ARGS).saved,value)
  for(const value of [null,'b',[],{},{machine:MACHINE},{route:'b'},{...pin('b'),model:7},{...card,revision:null},
    {...pin('b'),provider:''}])
    assert.equal(levels(viewOf({['route.chat.'+CHAT]:value}),ARGS).saved,null,JSON.stringify(value))
  assert.equal(levels(viewOf({'route.chat.null':pin('b'),'route.machine.null':pin('b')}),
    {...ARGS,chat:null,machine:null}).saved,null)
})

test('a chosen route that is gone stops with a reason and no other route is taken. For local_only no level brings in a cloud route',()=>{
  for(const name of Object.keys(FOUR)){
    const gone=choose({[name]:pin('gone')})
    assert.deepEqual([gone.ok,gone.code,gone.route],[false,'unsupported',undefined],name)
    const moved=choose({[name]:{route:'b',revision:'old',effort:null,mode:null}})
    assert.deepEqual([moved.ok,moved.code,moved.route],[false,'stale_revision',undefined],name)
    const cloud=choose({[name]:pin('b')},{dataClass:'local-only',
      catalogue:[...ROUTES,route('local',{type:'local'})].filter(one=>one.type==='local')})
    assert.deepEqual([cloud.ok,cloud.route],[false,undefined],name)
  }
})

test('a step of a workflow reads route.automation.<ID> and never the choice of its chat, and outside a workflow it is the other way round',()=>{
  const settings={['route.chat.'+CHAT]:pin('b'),'route.automation.auto_1':pin('c')}
  const saved=(held,automation)=>levels(viewOf(held),{...ARGS,automation}).saved
  assert.deepEqual(saved(settings,'auto_1'),pin('c'))
  assert.equal(saved({['route.chat.'+CHAT]:pin('b')},'auto_1'),null)
  assert.deepEqual(saved(settings,null),pin('b'))
  assert.equal(saved({'route.automation.auto_1':pin('c')},null),null)
})

// ---------------------------------------------------------------- the gate and prepare over one view
const person=(kind,id,over)=>contract.requester({kind,id,account:{id:ACCOUNT,standing:'owner'},
  constellation:CONSTELLATION,workspace:WORKSPACE,machine:MACHINE,...over})
const AGENT=person('connection','conn_one',{grant:1,origin:{connection:'conn_one',grant:1},
  author:{kind:'connection',id:'conn_one',label:'none'}})
const ref=r=>({kind:r.kind,id:r.id,account:r.account.id,machine:r.machine,grant:r.grant,origin:r.origin})
const everything=()=>({scopes:new Set(contract.scopes),actions:new Set(registry.actions.map(a=>a.id)),targets:new Map(),
  providers:'all',universes:'all',automations:'all',revision:registry.revision})
const TASK={machine:MACHINE,provider:'synthetic',goal:'Do the thing.'}

// One journal, the real gate and routes, the real machine part, and every choice that routes is asked for.
async function world({settings={},automation=null}={}){
  const made=doubles({lib:{contract,identity,operations:operationsModule,registry:registryModule}})
  const {ports,parts}=made
  const journal=openJournal({store:createStore({clock:ports.clock}),clock:ports.clock,moves:contract.moves,versions:[1,0]})
  const operations=operationsModule.createOperations({clock:ports.clock,secret:ports.secret,limits})
  const real=createRoutes(), asked=[]
  made.set('routes.choose',request=>{ asked.push(request); return real.choose(request) })
  made.set('routes.changed',(list,held)=>real.changed(list,held))
  made.set('access.stamp',()=>({ok:true,requester:AGENT}))
  made.set('access.rights',()=>everything())
  made.set('access.settings',()=>({connections:true,hosted:true}))
  made.set('isolation.mayRead',true)
  made.set('catalogue.routes',()=>ROUTES)
  made.set('catalogue.machine',()=>({hosts:true,shared:false,class:'desktop',account:ACCOUNT,online:true}))
  made.set('catalogue.consented',()=>true)
  made.set('catalogue.installed',()=>({ok:true,reason:null}))
  const gate=createGate({...parts,registry,machineId:ports.machineId,operations,catalogue:ports.catalogue,
    products:ports.products,authority:ports.authority,clock:ports.clock})
  const machine=createMachine({...parts,products:ports.products,link:ports.link,catalogue:ports.catalogue,
    clock:ports.clock,newId:ports.newId,limits})
  const head={epoch:1,workspace:WORKSPACE,account:ACCOUNT,requester:ref(AGENT)}
  const write=(entries,changes=[])=>journal.transact(()=>({entries:entries.map(entry=>({...head,...entry})),changes,
    value:null}))
  // A connection goes on only in a chat of its own.
  if(!automation) await write([{type:'run.opened',run:'run_'+'9'.repeat(32),step:null,operation:'op_'+'9'.repeat(32),
    chat:CHAT,turn:'turn_1',kind:'turn',parent:null,contract:1,registry:registry.revision,asked:[0],deadline:null,
    automation:null,draftedBy:null}])
  const names=Object.entries(settings).map(([name,value])=>({type:'setting',run:null,step:null,operation:null,name,value}))
  if(names.length) await write(names)
  if(automation){
    await write([
      {type:'run.opened',run:RUN,step:null,operation:OP,chat:CHAT,turn:null,kind:'workflow',parent:null,contract:1,
        registry:registry.revision,asked:[0],deadline:null,draftedBy:null,
        automation:{id:automation,revision:1,digest:'d',steps:'text_steps'}},
      {type:'operation.reserved',run:RUN,step:null,operation:OP,action:'automations.run',version:1,
        target:{kind:'automation',id:automation,revision:1},digest:'digest_flow',input:'text_flow',chat:null,
        origin:'client',keySha:null,minted:false,separateFrom:null,deadline:null,base:null,commit:null,
        admission:{via:'local',connection:'conn_one',grant:1,epoch:1,registry:registry.revision,switches:null,
          standing:'owner',constellation:CONSTELLATION,review:false,at:ports.clock.now()}}
    ],[{table:'texts',id:'text_flow',value:{id:'text_flow',author:AGENT.author,text:'{}',bytes:2,
      sha:identity.sha(Buffer.from('{}'))}}])
  }
  // A call of a connection that needs a press, so that the gate pins a route on its card.
  const card=async(action,input,over={})=>{
    const found=await journal.transact(view=>({value:gate.check(view,{point:'admit',channel:{via:'local',
      account:{id:ACCOUNT,standing:'owner'},constellation:CONSTELLATION,workspace:WORKSPACE,machine:MACHINE,
      deviceClass:'hub',shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,proof:null},
    requester:AGENT,entry:'start',action,input,key:KEY,fresh:'op_'+'f'.repeat(32),separateFrom:null,chat:null,base:null,
    deadline:null,minted:false,review:false,run:'run_'+'e'.repeat(32),origin:null,operation:null,handoff:null,
    admission:null,ask:action==='luma.ask'?asks.words:asks.dispatch,about:null,...over})}))
    assert.equal(found.ok,true,JSON.stringify(found))
    return found.raise.pinned.find(one=>one.kind==='route').id
  }
  // A step of the workflow that stands.
  const stepCard=()=>card('tasks.run',TASK,{channel:null,key:null,run:RUN,origin:['step',RUN,0,'none',0]})
  return {journal,machine,asked,card,stepCard,made}
}

const chosenBy=request=>[request.saved,request.feature,request.role,request.machineOverride]

test('the gate and prepare name the same route for one view',async()=>{
  const settings={['route.chat.'+CHAT]:pin('b'),'route.feature.tasks.run':pin('c'),'route.role.machine-run':pin('d'),
    ['route.machine.'+MACHINE]:pin('e')}
  const w=await world({settings,automation:'auto_1'})
  const named=await w.stepCard()
  w.asked.length=0
  const found=w.machine.prepare({...w.journal.view,operation:()=>({action:'tasks.run',version:1,input:'text_flow',
    target:{kind:'machine',id:MACHINE,revision:null},digest:'d',admission:{epoch:1},deadline:null})},
    {run:RUN,step:0,operation:OP,launchId:'op_'+'d'.repeat(32),attempt:1,requester:AGENT,rights:everything(),
      choice:{machine:MACHINE,provider:'synthetic',model:null,effort:null,mode:null},goal:'Do the thing.',
      continuity:null,references:[],needsApprover:true,approver:{kind:'coordinator',id:MACHINE,surface:'app',
        proofClass:'os-prompt',card:'hand_1',digest:'d',at:0}})
  assert.equal(found.ok,true,JSON.stringify(found))
  assert.equal(found.launch.model,'model-'+named)
  assert.deepEqual(chosenBy(w.asked[0]),[null,pin('c'),pin('d'),pin('e')])
})

test('the gate and prepare ask the levels with the automation of the step and not its chat',async()=>{
  const settings={['route.chat.'+CHAT]:pin('b'),'route.automation.auto_1':pin('c')}
  const w=await world({settings,automation:'auto_1'})
  await w.stepCard()
  assert.deepEqual(w.asked.at(-1).saved,pin('c'))
})

test('the card of a request in words pins the route that the chat or the feature names',async()=>{
  for(const [settings,id] of [[{['route.chat.'+CHAT]:pin('b')},'b'],[{'route.feature.luma.ask':pin('c')},'c'],
    [{'route.role.reasoning-only':pin('d')},'d'],[{['route.machine.'+MACHINE]:pin('e')},'e'],[{},'a']]){
    const w=await world({settings})
    assert.equal(await w.card('luma.ask',{text:'hello',chat:CHAT,machine:MACHINE},{chat:CHAT}),id,id)
  }
})

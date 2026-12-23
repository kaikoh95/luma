// machines.inspect and machines.inspect.providers (Contract M, MACHINES) over the real gate, machine part, registry,
// journal and operations. The catalogue is the test's own.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as registry from '../hub/action-registry.js'
import {openJournal} from '../hub/engine-journal.js'
import {createOperations} from '../hub/engine-operations.js'
import {createGate} from '../hub/engine-gate.js'
import {createMachine} from '../hub/engine-machine.js'
import {createEngine} from '../hub/engine.js'
import {createStore} from './simulator/store.js'
import {doubles} from './simulator/doubles.js'

const {limits}=contract
const book=registry.registry
const account='11111111-1111-4111-8111-111111111111', constellation='22222222-2222-4222-8222-222222222222',
  workspace='33333333-3333-4333-8333-333333333333', home='44444444-4444-4444-8444-444444444444'
const granted='66666666-6666-4666-8666-666666666666', unnamed='77777777-7777-4777-8777-777777777777',
  sharedIn='88888888-8888-4888-8888-888888888888', unknown='99999999-9999-4999-8999-999999999999'

const requester=(kind,id,extra={})=>contract.requester({kind,id,account:{id:account,standing:'owner'},constellation,
  workspace,machine:home,grant:'none',origin:'none',author:{kind:'owner',id:account,label:'none'},...extra})
const app=requester('coordinator',home)
const agent=requester('connection','conn-1',{grant:1,origin:{connection:'conn-1',grant:1},
  author:{kind:'connection',id:'conn-1',label:'none'}})
const DEVICE={app:'desktop',local:'hub',hosted:'worker'}

// A grant that names one machine, with tasks:run or without it. With many, that many machines and a grant of all.
function world({tasks=true,many=0}={}){
  const d=doubles({lib:{contract,identity,registry}})
  const {ports}=d, {clock}=ports
  const journal=openJournal({store:createStore({clock}),clock,moves:contract.moves,versions:[1,0]})
  const operations=createOperations({clock,secret:ports.secret,limits})
  const scopes=new Set(contract.scopes.filter(scope=>tasks || scope!=='tasks:run'))
  const rights={scopes,actions:new Set(book.actions.filter(row=>scopes.has(row.scope) &&
    (row.second==='none' || scopes.has(row.second))).map(row=>row.id)),targets:new Map([['machines:read',new Set([granted])]]),
    providers:new Set([granted+'/synthetic']),universes:'all',automations:'all',revision:book.revision}
  const facts=(name,extra={})=>({hosts:true,shared:false,class:'desktop',account,online:true,name,platform:'darwin',
    load:0.5,actions:['timer'],sessions:2,seenAt:clock.now()-5000,...extra})
  const fleet=new Map([[granted,facts('Workshop')],[unnamed,facts('Attic')],
    [sharedIn,facts('Elsewhere',{account:'00000000-0000-4000-8000-000000000000'})]])
  if(many){
    for(let n=0;n<many;n++) fleet.set('aaaaaaaa-aaaa-4aaa-8aaa-'+String(n).padStart(12,'0'),facts('Machine '+n))
    for(const id of [granted,unnamed,sharedIn]) fleet.delete(id)
    rights.targets.set('machines:read','all')
    rights.providers='all'
  }
  const [route]=ports.catalogue.routes(null)
  d.set('catalogue.list',()=>[...fleet.keys()])
  d.set('catalogue.machine',id=>fleet.get(id)??null)
  d.set('catalogue.routes',id=>many || id===granted?['synthetic','other'].map(provider=>
    ({...route,id:'route-'+provider,provider,host:granted,holds:['machine-run']})):[])
  d.set('access.rights',()=>rights)
  d.set('access.settings',()=>({connections:true,hosted:true}))
  d.set('access.stamp',(view,channel)=>({ok:true,requester:channel.via==='app'?app:agent}))
  d.set('isolation.mayRead',true)
  const gate=createGate({...d.parts,registry:book,machineId:home,operations,catalogue:ports.catalogue,
    products:ports.products,authority:ports.authority,clock})
  const machine=createMachine({...d.parts,products:ports.products,link:ports.link,catalogue:ports.catalogue,clock,
    newId:ports.newId,limits})
  const engine=createEngine({ports,parts:{...d.parts,journal,operations,registry:book,gate,machine}})
  const channel=via=>({via,account:{id:account,standing:'owner'},constellation,workspace,machine:home,
    deviceClass:DEVICE[via],shares:0,label:null,handle:null,capability:null,peer:null,insideRun:false,
    proof:via==='app'?'os-prompt':null})
  let keys=0
  const start=(action,input={},via='local')=>engine.start({channel:channel(via),requester:via==='app'?app:agent,
    input:{action,input,key:'key-000000000000000000000-'+(++keys),wait:0}})
  return {d,journal,engine,rights,start,channel,clock}
}
const shown=result=>result.data.map(item=>[item.kind,item.source.id])
const idle=async()=>{ for(let n=0;n<50;n++) await new Promise(done=>setImmediate(done)) }

test('a grant of one machine shows that machine, and its figures, with tasks:run and without it',async()=>{
  for(const tasks of [true,false]){
    const w=world({tasks})
    const result=await w.start('machines.inspect')
    assert.equal(result.state,'done')
    assert.deepEqual(shown(result),[['machine',granted]])
    assert.deepEqual(result.data[0].value,{name:'Workshop',online:true,platform:'darwin',load:0.5,actions:['timer'],
      sessions:2,age:5000})
    // One read and one row of activity, and no run or reservation.
    const stored=w.journal.after(null,0).map(entry=>entry.type)
    assert.deepEqual(stored.filter(type=>['run.opened','limit.reserved','delivered'].includes(type)),[])
  }
})

test('the providers of a granted machine are listed where the grant holds tasks:run',async()=>{
  const w=world()
  const result=await w.start('machines.inspect.providers',{machine:granted})
  assert.deepEqual(shown(result),[['machine',granted],['provider',granted+'/synthetic']])
  assert.deepEqual(result.data[1].value,{machine:granted,provider:'synthetic',available:true,reason:null,
    age:result.data[1].value.age})
  const without=world({tasks:false})
  assert.equal((await without.start('machines.inspect.providers')).state,'denied')
  const picked=rights=>registry.registry.toolsFor(rights,'local').find(tool=>tool.name==='machines_inspect').actions
  assert.ok(picked(w.rights).includes('machines.inspect.providers'))
  assert.deepEqual(picked(without.rights),['machines.inspect'])
})

test('an own machine outside the grant is target_not_granted, an unknown or a shared-in one not_found',async()=>{
  const w=world()
  for(const [machine,problem] of [[unnamed,'target_not_granted'],[unknown,'not_found'],[sharedIn,'not_found']]){
    assert.equal((await w.start('machines.inspect',{machine})).problem,problem,machine)
  }
})

test('over the hosted door a machine shows its name, state and actions alone, and no providers',async()=>{
  const w=world()
  const result=await w.start('machines.inspect',{},'hosted')
  assert.deepEqual(result.data.map(item=>item.value),[{name:'Workshop',online:true,actions:['timer']}])
  assert.deepEqual(registry.registry.toolsFor(w.rights,'hosted').find(tool=>tool.name==='machines_inspect').actions,
    ['machines.inspect'])
})

test('a turn reads the granted machines as a step of its run',async()=>{
  const w=world()
  let read=null
  w.d.set('turns.run',async RUN=>{
    read=await RUN.step({action:'machines.inspect',input:{},callId:'use-1',place:0})
    return {state:'done',code:null,reply:null,entries:[],changes:[]}
  })
  const result=await w.start('luma.ask',{text:'Which machines are there?'},'app')
  await idle()
  assert.equal(result.ids.run===null,false)
  assert.equal(read.state,'done')
  assert.deepEqual(shown(read),[['machine',granted]])
})

test('a cursor of another form is refused with the field it stands in',async()=>{
  const w=world()
  const result=await w.start('machines.inspect',{cursor:'x9'})
  assert.equal(result.problem,'invalid_input')
  assert.deepEqual(result.data.map(item=>[item.kind,item.value]),[['field','cursor']])
})

test('150 machines are read page by page with none missing or doubled',async()=>{
  const w=world({many:150})
  const seen=[]
  let cursor, pages=0
  do{
    const result=await w.start('machines.inspect.providers',cursor?{cursor}:{})
    assert.equal(result.state,'done')
    assert.ok(JSON.stringify(result.data).length<=limits.page)
    assert.deepEqual(result.data.filter(item=>item.partial),[])
    seen.push(...result.data.map(item=>item.source.id))
    cursor=result.ids.cursor
    pages++
  }while(cursor && pages<50)
  assert.ok(pages>1)
  assert.equal(seen.length,450)
  assert.equal(new Set(seen).size,450)
})

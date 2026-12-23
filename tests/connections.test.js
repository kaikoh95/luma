import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as actions from '../hub/action-registry.js'
import { createAccess } from '../hub/connections.js'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import { openJournal } from '../hub/engine-journal.js'
import * as operations from '../hub/engine-operations.js'
import { doubles, sameShape } from './simulator/doubles.js'
import { createStore } from './simulator/store.js'

const {registry}=actions
const uuid=n=>`${String(n).repeat(8)}-1111-4111-8111-111111111111`
const owner=uuid(1), member=uuid(2), constellation=uuid(3), workspace=uuid(4), coordinator=uuid(5), s1=uuid(6), s2=uuid(7), phone=uuid(8)
const press={version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',own_note_save:'press',web_address:'press'}
const pressed=registry.actions.filter(row=>row.review.connection==='press').map(row=>row.id)

const grant=(scope,actions,extra={})=>({scope,targets:'none',providers:'none',universes:'none',automations:'none',actions,...extra})
const basic=[grant('status',['luma.status','luma.check','luma.stop']),grant('ask',['luma.ask','files.read'])]
const reading=[...basic,grant('notes:read',['notes.read'])]
const record=(id,label,extra={})=>({v:1,id,account:owner,confirmedBy:owner,constellation,door:'local',device:'none',label,
  reportedName:label,scopes:basic,registryRevision:registry.revision,grantRevision:1,limits:{},switches:press,
  approved:{by:owner,at:1,surface:'app'},lastUse:null,base:'active',holds:[],...extra})

const channel=(extra={})=>({via:'local',account:{id:owner,standing:'owner'},constellation,workspace,machine:coordinator,
  deviceClass:'hub',shares:0,label:null,handle:null,capability:null,peer:{pid:1,path:'/synthetic'},insideRun:false,proof:null,...extra})
const person=(extra={})=>contract.requester({kind:'coordinator',id:coordinator,account:{id:owner,standing:'owner'},constellation,
  workspace,machine:coordinator,grant:'none',origin:'none',author:{kind:'owner',id:owner,label:'none'},...extra})
const agent=(id,extra={})=>person({kind:'connection',id,grant:1,origin:{connection:id,grant:1},
  author:{kind:'connection',id,label:'none'},...extra})

const confirmed={passport:true,owner:true}

function world(){
  const stand=doubles({lib:{contract,identity,operations,registry:actions}})
  const {clock,random,authority}=stand.ports
  const access=createAccess({clock,random,registry,authority,bridge:stand.parts.bridge})
  const journal=openJournal({store:createStore({clock}),clock,moves:contract.moves,
    versions:[contract.contractVersion,contract.contractVersion-1]})
  const {view}=journal
  // access gives the bodies. Who appends them puts the head of Contract J on each.
  const head={epoch:1,workspace,account:owner,run:null,step:null,operation:null,
    requester:{kind:'coordinator',id:coordinator,account:owner,machine:coordinator,grant:'none',origin:'none'}}
  const headed=entries=>entries.map(entry=>({...head,...entry}))
  const write=entries=>journal.transact(()=>({entries:headed(entries),changes:[],value:null}),{flush:true})
  const call=async fn=>journal.transact(at=>{
    const answer=fn(at)
    return {entries:headed(answer.entries),changes:[],value:answer}
  },{flush:true})
  const change=request=>call(at=>access.change(at,{by:null,reason:null,confirmed:null,record:null,...request}))
  const make=async(...args)=>{
    const answer=await change({op:'make',id:args[0],record:record(...args),confirmed})
    assert.equal(answer.ok,true,JSON.stringify(answer))
  }
  // A record as a store might hold it, past the checks of change.
  const stored=(...args)=>write([{type:'connection',record:record(...args)}])
  return {access,journal,view,authority,bridge:stand.parts.bridge,write,call,change,make,stored,clock}
}
const state=(w,id)=>w.access.stateOf(w.view,id)
const holds=(w,id)=>w.view.connection(id).holds.map(hold=>hold.kind+':'+hold.by).sort()

test('a requester comes only from a channel, and one in the call is refused', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  const app=w.access.stamp(w.view,channel({via:'app',deviceClass:'desktop'}))
  assert.deepEqual(app,{ok:true,requester:person()})
  const agentCall=w.access.stamp(w.view,channel({label:'atlas'}))
  assert.deepEqual(agentCall.requester,agent('conn_a'))
  const web=w.access.stamp(w.view,channel({via:'portal',machine:'none',handle:'web_1',proof:'passport-session'}))
  assert.deepEqual([web.requester.kind,web.requester.id,web.requester.machine],['web','web_1','none'])
  const device=w.access.stamp(w.view,channel({via:'device',machine:phone}))
  assert.deepEqual([device.requester.kind,device.requester.id],['device',phone])
  const schedule=w.access.stamp(w.view,channel({via:'schedule',handle:'schedule_1'}))
  assert.deepEqual([schedule.requester.kind,schedule.requester.id],['schedule','schedule_1'])
  for(const extra of [{requester:person()},{door:'local'},{origin:'none'}]){
    const refused=w.access.stamp(w.view,channel({label:'atlas',...extra}))
    assert.deepEqual([refused.ok,refused.code,refused.entries],[false,'invalid_input',[]])
  }
  assert.equal(w.access.stamp(w.view,channel({via:'relay'})).code,'not_connected')
  const inCall=registry.validate(registry.action('luma.status'),{requester:person()})
  assert.deepEqual([inCall.ok,inCall.code],[false,'invalid_input'])
  await w.journal.close()
})

test('a requester of a run comes from its capability, its run and its open launch', async () => {
  const w=world()
  const from={kind:'coordinator',id:coordinator,account:owner,machine:coordinator,grant:'none',origin:'none'}
  const head=entry=>({epoch:1,workspace,account:owner,requester:from,run:'run_1',step:null,operation:'op_1',...entry})
  const target={kind:'machine',id:s1,revision:null}
  const launch={v:1,operation:'op_launch',run:'run_1',step:0,machine:s1,provider:'synthetic',connection:'route_1',
    action:'tasks.run',version:1,target,digest:'d',requester:from,actor:from,workspace,goal:'text_goal',continuity:null,
    inputs:[],model:'m',effort:null,mode:'default',permission:'default',routeRevision:'r1',
    budget:{calls:1,wallMs:1,outputBytes:1,hold:'hard'},epoch:1,deadline:99,lostContactMs:1,needsApprover:false,
    approver:null,bridge:'none',resultTo:{chat:'chat_1',turn:null}}
  await w.write([
    head({type:'run.opened',chat:'chat_1',turn:null,kind:'command',parent:null,contract:1,registry:1,asked:[],deadline:null,
      automation:null,draftedBy:null}),
    head({type:'operation.reserved',action:'tasks.run',version:1,target,digest:'d',input:'text_in',chat:null,origin:'client',
      keySha:'k',minted:false,separateFrom:null,deadline:null,base:null,commit:null,
      admission:{via:'app',connection:'none',grant:'none',epoch:1,registry:1,switches:null,standing:'owner',constellation,review:false,at:1}})
  ])
  const {capability}=w.bridge.open({run:'run_1',epoch:1,connection:null})
  const over=channel({via:'bridge',capability,machine:s1})
  assert.equal(w.access.stamp(w.view,over).code,'not_connected')
  await w.write([head({type:'launch.intended',step:0,launch,attempt:1,label:null})])
  assert.deepEqual(w.access.stamp(w.view,over).requester,
    contract.bridgeOf(person(),'run_1','synthetic'))
  assert.equal(w.access.stamp(w.view,channel({via:'bridge',capability:'unknown'})).code,'not_connected')
  await w.journal.close()
})

test('each door finds its own key and never another door\'s', async () => {
  const w=world()
  await w.make('conn_local','atlas')
  await w.make('conn_paired','basil',{door:'paired',device:s1})
  await w.make('conn_hosted','cedar',{door:'hosted',device:'agents.example'})
  const found=extra=>w.access.find(w.view,channel(extra))?.id??null
  assert.equal(found({label:'atlas'}),'conn_local')
  assert.equal(found({via:'paired',machine:s1,label:'basil'}),'conn_paired')
  assert.equal(found({via:'hosted',machine:'none',handle:'conn_hosted'}),'conn_hosted')
  assert.equal(found({label:'basil'}),null)
  assert.equal(found({label:'cedar',handle:'conn_hosted'}),null)
  assert.equal(found({via:'paired',machine:s1,label:'atlas'}),null)
  assert.equal(found({via:'paired',machine:s2,label:'basil'}),null)
  assert.equal(found({via:'hosted',handle:'conn_local',label:'atlas'}),null)
  assert.equal(found({via:'app',label:'atlas'}),null)
  assert.equal(found({label:'atlas',account:{id:member,standing:'member'}}),null)
  assert.equal(w.access.stamp(w.view,channel({label:'basil'})).code,'not_connected')
  // A label that was ended may be given again, and the new connection is the one found.
  await w.change({op:'end',id:'conn_local'})
  assert.equal(found({label:'atlas'}),'conn_local')
  await w.make('conn_local2','atlas')
  assert.equal(found({label:'atlas'}),'conn_local2')
  await w.journal.close()
})

test('every state gives its code, and a suspension keeps its reason', async () => {
  const w=world()
  const cases=[
    ['conn_1',{base:'pending'},null,{state:'pending',code:'not_connected'}],
    ['conn_2',{},null,{state:'active',code:null}],
    ['conn_3',{},{op:'pause',by:'owner'},{state:'paused',code:'paused'}],
    ['conn_4',{},{op:'suspend',by:'sign-out'},{state:'suspended',code:'signed_out'}],
    ['conn_5',{},{op:'suspend',by:'machine'},{state:'suspended',code:'paused'}],
    ['conn_6',{},{op:'suspend',by:'account-link'},{state:'suspended',code:'paused'}],
    ['conn_7',{},{op:'restore',by:'backup'},{state:'restored',code:'restored'}],
    ['conn_8',{},{op:'end'},{state:'ended',code:'ended'}]
  ]
  for(const [n,[id,extra,request,expected]] of cases.entries()){
    await w.make(id,'agent-'+'abcdefgh'[n],extra)
    if(request) await w.change({id,...request})
    assert.deepEqual(state(w,id),expected,id)
  }
  assert.deepEqual(['conn_4','conn_5','conn_6'].map(id=>holds(w,id)),
    [['suspension:sign-out'],['suspension:machine'],['suspension:account-link']])
  assert.deepEqual(state(w,'conn_none'),{state:null,code:'not_connected'})
  // Ended is final.
  for(const op of ['resume','pause','regrant','widen','end']){
    const answer=await w.change({op,id:'conn_8',by:'owner',confirmed})
    assert.deepEqual([answer.ok,answer.code,answer.entries],[false,'ended',[]],op)
  }
  await w.journal.close()
})

test('labels that look alike are refused', async () => {
  const w=world()
  const taken=['atlas-1','mars','so5']
  for(const [n,label] of taken.entries()) await w.make('conn_'+n,label)
  const tries=['atlas1','at-las-i','atlasl','atias-1','rnars','mar5','s05','s-o-s','mars']
  for(const label of tries){
    const answer=await w.change({op:'make',id:'conn_x',record:record('conn_x',label),confirmed})
    assert.deepEqual([answer.ok,answer.code,answer.at],[false,'invalid_input','label'],label)
  }
  for(const label of ['','-atlas','Atlas','a_b','a'.repeat(33)]){
    const answer=await w.change({op:'make',id:'conn_x',record:record('conn_x',label),confirmed})
    assert.equal(answer.at,'label',label)
  }
  await w.make('conn_ok','basil')
  const renamed=await w.change({op:'widen',id:'conn_ok',record:record('conn_ok','rnars'),confirmed})
  assert.equal(renamed.at,'label')
  await w.journal.close()
})

test('a new machine and a new action join no old grant', async () => {
  const w=world()
  const scopes=[...basic,grant('tasks:run',['tasks.run'],{targets:[s1],providers:[{machine:s1,provider:'claude'}]}),
    grant('notes:read',['notes.read']),grant('machines:read',['machines.inspect'],{targets:[s1]})]
  await w.make('conn_a','atlas',{scopes})
  const rights=w.access.rights(w.view,agent('conn_a'))
  assert.deepEqual([...rights.scopes].sort(),['ask','machines:read','notes:read','status','tasks:run'])
  assert.deepEqual([...rights.actions].sort(),
    ['files.read','luma.ask','luma.check','luma.status','luma.stop','machines.inspect','notes.read','tasks.run'])
  assert.deepEqual([...rights.targets.get('tasks:run')],[s1])
  assert.equal(rights.targets.get('notes:read'),'all')
  assert.deepEqual([...rights.targets.get('ask')],[])
  assert.deepEqual([...rights.providers],[s1+'/claude'])
  assert.deepEqual([...rights.universes],[])
  assert.deepEqual([...rights.automations],[])
  assert.equal(rights.revision,registry.revision)
  // The owner's own rights do take in a new machine and every action of the registry.
  const own=w.access.rights(w.view,person())
  assert.equal(own.actions.size,registry.actions.length)
  assert.deepEqual([own.providers,own.universes,own.automations],['all','all','all'])
  assert.ok(contract.scopes.every(scope=>own.scopes.has(scope) && own.targets.get(scope)==='all'))
  // Status is held whatever the record lists.
  await w.make('conn_b','basil',{scopes:[grant('ask',['luma.ask'])]})
  assert.deepEqual([...w.access.rights(w.view,agent('conn_b')).actions].sort(),
    ['luma.ask','luma.check','luma.status','luma.stop'])
  // Widening takes the confirmation of the grant steps, and narrowing cannot widen.
  const wider=record('conn_b','basil',{scopes:reading})
  for(const op of ['widen','narrow']){
    const answer=await w.change({op,id:'conn_b',record:wider})
    assert.deepEqual([answer.ok,answer.code],[false,'needs_person'],op)
  }
  assert.equal((await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:[]})})).ok,true)
  assert.equal((await w.change({op:'widen',id:'conn_b',record:wider,confirmed})).ok,true)
  assert.equal(w.view.connection('conn_b').grantRevision,3)
  assert.ok(w.access.rights(w.view,agent('conn_b')).actions.has('notes.read'))
  // Targets 'none' under notes means every note, so it is wider than one named note.
  const one=[...basic,grant('notes:read',['notes.read'],{targets:['note_1']})]
  assert.equal((await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:one})})).ok,true)
  const every=await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:reading})})
  assert.equal(every.code,'needs_person')
  assert.equal((await w.change({op:'widen',id:'conn_b',record:wider,confirmed})).ok,true)
  for(const request of [{limits:{asksPerDay:500}},{limits:{asksPerDay:1}}]){
    const answer=await w.change({op:'narrow',id:'conn_b',record:record('conn_b','basil',{scopes:reading,...request})})
    assert.equal(answer.code,'needs_person')
  }
  await w.journal.close()
})

test('a switch with another value is refused and nothing starts', async () => {
  const w=world()
  const scopes=[...reading,grant('tasks:run',['tasks.run'],{targets:[s1]}),grant('web:read',['web.read']),
    grant('notes:write',['notes.save'])]
  const granted=['luma.ask','tasks.run','web.read','notes.save']
  const bad=[{...press,reasoning_start:'standing'},{...press,web_address:'never'},{...press,more:'press'},
    {...press,version:2},(({device_action,...rest})=>rest)(press),{}]
  // The journal writes no record with a missing or another name, so these stand in a view of the test's own.
  const held=[record('conn_ok','atlas',{scopes}),...bad.map((switches,n)=>record('conn_'+n,'agent-'+n,{scopes,switches}))]
  const view={connections:()=>held,connection:id=>held.find(one=>one.id===id)??null,setting:()=>undefined}
  const rights=id=>w.access.rights(view,agent(id))
  assert.ok(granted.every(id=>rights('conn_ok').actions.has(id)))
  for(const [n,switches] of bad.entries()){
    const id='conn_'+n
    const {actions,scopes:kept}=rights(id)
    assert.deepEqual(pressed.filter(action=>actions.has(action)),[],JSON.stringify(switches))
    // The reads stay, and the connection stays active.
    assert.ok(actions.has('notes.read') && kept.has('notes:read'))
    assert.equal(w.access.stateOf(view,id).state,'active')
    assert.deepEqual(pressed.filter(action=>w.access.union(view,id).actions.has(action)).sort(),[...granted].sort(),
      'the union still holds what conn_ok may start')
  }
  await w.journal.close()
})

test('the four rights are separate for each requester kind', async () => {
  const w=world()
  const rights=['raise','answer','configure','hand-to-person']
  const row=requester=>rights.filter(right=>w.access.may(requester,right))
  const from=(kind,extra={})=>person({kind,id:kind+'_1',...extra})
  assert.deepEqual(row(person()),rights)
  assert.deepEqual(row(from('web')),rights)
  for(const kind of ['device','schedule','run']) assert.deepEqual(row(from(kind)),['raise'],kind)
  assert.deepEqual(row(agent('conn_a')),['raise'])
  for(const kind of ['coordinator','web','run'])
    assert.deepEqual(row(from(kind,{origin:{connection:'conn_a',grant:1}})),['raise'],kind+' with an origin')
  for(const standing of ['member','other','guest'])
    for(const kind of ['coordinator','web'])
      assert.deepEqual(row(from(kind,{account:{id:member,standing}})),['raise'],standing)
  assert.equal(w.access.may(person(),'approve'),false)
  await w.journal.close()
})

test('a member and a guest reach no provider', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  for(const standing of ['member','other','guest']){
    const from=person({kind:'web',id:'web_1',account:{id:member,standing},author:{kind:'external',id:member,label:'none'}})
    const rights=w.access.rights(w.view,from)
    assert.deepEqual([...rights.scopes],standing==='member'?['devices:propose']:[])
    assert.deepEqual([rights.actions.size,rights.providers.size,rights.universes.size,rights.automations.size],[0,0,0,0])
    assert.ok([...rights.targets.values()].every(set=>set.size===0))
    // A connection of the owner gives nothing to another account that names it.
    const borrowed=w.access.rights(w.view,agent('conn_a',{account:{id:member,standing}}))
    assert.deepEqual([borrowed.scopes.size,borrowed.actions.size],[0,0])
  }
  await w.journal.close()
})

test('no record can hold a standing grant', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  const standing={...press,own_note_save:'standing'}
  const held=record('conn_a','atlas',{switches:standing})
  for(const request of [{op:'make',id:'conn_b',record:record('conn_b','basil',{switches:standing})},
    {op:'widen',id:'conn_a',record:held},{op:'narrow',id:'conn_a',record:held},{op:'regrant',id:'conn_a',record:held}]){
    const answer=await w.change({confirmed,...request})
    assert.deepEqual([answer.ok,answer.code,answer.at,answer.entries],[false,'invalid_input','switches',[]],request.op)
  }
  // Nor is a stored one confirmed again.
  await w.stored('conn_c','cedar',{switches:standing})
  assert.equal((await w.change({op:'regrant',id:'conn_c',confirmed})).at,'switches')
  assert.equal((await w.change({op:'end',id:'conn_c'})).ok,true)
  await w.journal.close()
})

test('the real part has the shape of its stand-in (sameShape)', async () => {
  const w=world()
  assert.deepEqual(sameShape(w.access,'access'),[])
  await w.journal.close()
})

test('the union of a machine\'s connections governs the data rule, combined access, the decline memory and the totals', async () => {
  const w=world()
  await w.make('conn_a','atlas',{scopes:reading})
  await w.make('conn_b','basil',{scopes:[...basic,grant('web:read',['web.read']),
    grant('universe:read',['universe.read'],{universes:['universe_1']})]})
  await w.make('conn_p','cedar',{door:'paired',device:s1,scopes:[grant('media:read',['media.read'])]})
  await w.make('conn_q','delta',{door:'paired',device:s1,scopes:[grant('automation:read',['automations.read'],{automations:['sha_1']})]})
  await w.make('conn_h','ember',{door:'hosted',device:'agents.example',scopes:reading})
  const union=id=>w.access.union(w.view,id)
  for(const id of ['conn_a','conn_b']){
    assert.deepEqual([...union(id).scopes].sort(),['ask','notes:read','status','universe:read','web:read'])
    assert.ok(union(id).actions.has('notes.read') && union(id).actions.has('web.read'))
    assert.equal(union(id).targets.get('notes:read'),'all')
    assert.deepEqual([...union(id).universes],['universe_1'])
  }
  assert.deepEqual([...union('conn_p').scopes].sort(),['automation:read','media:read','status'])
  assert.deepEqual([...union('conn_p').automations],['sha_1'])
  assert.deepEqual([...union('conn_h').scopes].sort(),['ask','notes:read','status'])
  // Each connection's own rights stay its own.
  assert.ok(!w.access.rights(w.view,agent('conn_b')).actions.has('notes.read'))
  // One that is not active adds nothing.
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  assert.ok(!union('conn_b').scopes.has('notes:read'))
  assert.ok(!union('conn_a').scopes.has('notes:read') && union('conn_a').scopes.has('web:read'))
  assert.equal(union('conn_none').scopes.size,0)
  await w.journal.close()
})

test('one case for each way a pause is lifted', async () => {
  const w=world()
  const cases=[
    ['pause','connection',{by:'connection'}],
    ['pause','owner',{by:'owner',confirmed:{owner:true}}],
    ['pause','declines',{by:'owner',confirmed:{owner:true}}],
    ['suspend','sign-out',{by:'sign-out',confirmed:{passport:true}}],
    ['pause','idle',{op:'regrant',confirmed}],
    ['suspend','machine',{op:'regrant',confirmed}],
    ['suspend','account-link',{op:'regrant',confirmed}],
    ['restore','backup',{op:'regrant',confirmed}]
  ]
  for(const [n,[op,by,lift]] of cases.entries()){
    const id='conn_'+n
    await w.make(id,'agent-'+'abcdefgh'[n])
    await w.change({op,id,by})
    assert.notEqual(state(w,id).state,'active',by)
    // No other act lifts it, and this one does not lift it unconfirmed.
    for(const other of ['connection','owner','sign-out'].filter(other=>other!==lift.by)){
      await w.change({op:'resume',id,by:other,confirmed})
      assert.notEqual(state(w,id).state,'active',by+' after '+other)
    }
    if(lift.confirmed){
      const bare=await w.change({op:'resume',id,...lift,confirmed:null})
      assert.deepEqual([bare.ok,bare.code],[false,'needs_person'],by)
    }
    assert.equal((await w.change({op:'resume',id,...lift})).ok,true,by)
    assert.deepEqual(state(w,id),{state:'active',code:null},by)
  }
  await w.journal.close()
})

test('a connection held for two reasons shows the stronger one, and lifting it leaves the other', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  await w.change({op:'pause',id:'conn_a',by:'owner'})
  await w.change({op:'suspend',id:'conn_a',by:'sign-out'})
  assert.deepEqual(holds(w,'conn_a'),['pause:owner','suspension:sign-out'])
  assert.deepEqual(state(w,'conn_a'),{state:'suspended',code:'signed_out'})
  await w.change({op:'restore',id:'conn_a',by:'backup'})
  assert.deepEqual(state(w,'conn_a'),{state:'restored',code:'restored'})
  await w.change({op:'resume',id:'conn_a',by:'sign-out',confirmed})
  assert.deepEqual(state(w,'conn_a'),{state:'restored',code:'restored'})
  await w.change({op:'regrant',id:'conn_a',confirmed})
  assert.deepEqual(state(w,'conn_a'),{state:'paused',code:'paused'})
  assert.deepEqual(holds(w,'conn_a'),['pause:owner'])
  await w.journal.close()
})

test('a revocation that is not in the journal yet counts already', async () => {
  const w=world()
  await w.make('conn_a','atlas',{scopes:reading})
  await w.make('conn_b','basil')
  await w.make('conn_c','cedar')
  w.authority.revoke({id:'rev_1',connection:'conn_a',to:'paused',reason:'owner'})
  w.authority.revoke({id:'rev_2',connection:'conn_c',to:'ended',reason:'disconnect'})
  w.authority.revoke({id:'rev_3',connection:'conn_unknown',to:'ended',reason:'disconnect'})
  assert.deepEqual(state(w,'conn_a'),{state:'paused',code:'paused'})
  assert.deepEqual(state(w,'conn_c'),{state:'ended',code:'ended'})
  assert.equal(w.access.rights(w.view,agent('conn_a')).actions.size,0)
  assert.ok(!w.access.union(w.view,'conn_b').scopes.has('notes:read'))
  assert.equal(w.view.connection('conn_a').base,'active')
  assert.deepEqual(holds(w,'conn_a'),[])
  const applied=await w.call(at=>w.access.applying(at))
  assert.deepEqual(applied.changed,['conn_a','conn_c'])
  assert.deepEqual(holds(w,'conn_a'),['pause:owner'])
  assert.equal(w.view.connection('conn_c').base,'ended')
  assert.deepEqual(w.access.applying(w.view),{entries:[],changed:[]})
  // Once applied it stays applied: what the owner lifted does not come back.
  await w.change({op:'resume',id:'conn_a',by:'owner',confirmed})
  assert.equal(state(w,'conn_a').state,'active')
  // A change made before applying ran keeps what was revoked.
  w.authority.revoke({id:'rev_4',connection:'conn_b',to:'suspended',reason:'portal'})
  await w.change({op:'pause',id:'conn_b',by:'declines'})
  assert.deepEqual(holds(w,'conn_b'),['pause:declines','suspension:account-link'])
  await w.journal.close()
})

test('one pass of the grant steps lifts an idle and a restored hold together, and never the owner\'s pause', async () => {
  const w=world()
  await w.make('conn_a','atlas')
  for(const [op,by] of [['pause','idle'],['restore','backup'],['pause','owner'],['pause','declines']])
    await w.change({op,id:'conn_a',by})
  assert.equal((await w.change({op:'regrant',id:'conn_a'})).code,'needs_person')
  assert.equal((await w.change({op:'regrant',id:'conn_a',confirmed:{owner:true}})).code,'needs_person')
  assert.equal((await w.change({op:'regrant',id:'conn_a',confirmed})).ok,true)
  assert.deepEqual(holds(w,'conn_a'),['pause:declines','pause:owner'])
  assert.deepEqual(state(w,'conn_a'),{state:'paused',code:'paused'})
  assert.equal(w.view.connection('conn_a').grantRevision,2)
  await w.journal.close()
})

test('the Connections setting and the hosted switch are off until the owner turns them on', async () => {
  const w=world()
  assert.deepEqual(w.access.settings(w.view),{connections:false,hosted:false})
  for(const name of ['connections','hosted']){
    const bare=await w.call(at=>w.access.set(at,{name,value:true,confirmed:null}))
    assert.deepEqual([bare.ok,bare.code],[false,'needs_person'])
    await w.call(at=>w.access.set(at,{name,value:true,confirmed}))
  }
  assert.deepEqual(w.access.settings(w.view),{connections:true,hosted:true})
  await w.call(at=>w.access.set(at,{name:'connections',value:false,confirmed:null}))
  assert.equal(w.access.settings(w.view).connections,false)
  for(const bad of [{name:'revocation.rev_1',value:false},{name:'hosted',value:'yes'}])
    assert.equal(w.access.set(w.view,{...bad,confirmed}).code,'invalid_input')
  await w.journal.close()
})

// Contract 4D: what a restart, a move, a restore and a removal leave behind. Real journal, real connections and
// real tombstones over the simulated store; the authority is a stand-in for Contract 4C.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registry } from '../hub/action-registry.js'
import { createActivity } from '../hub/engine-activity.js'
import { createAccess } from '../hub/connections.js'
import * as contract from '../hub/engine-contract.js'
import { openJournal } from '../hub/engine-journal.js'
import { openTombstones } from '../hub/engine-tombstones.js'
import {
  between, endConnection, leftBehind, regrantAllowed, removeMachine, shown
} from '../hub/engine-continuity.js'
import { clock as scripted } from './simulator/clock.js'
import { fixture } from './simulator/fixture.js'
import { createStore } from './simulator/store.js'

const uuid=n=>`${String(n).repeat(8)}-1111-4111-8111-111111111111`
const owner=uuid(1), workspace=uuid(2), constellation=uuid(3), coordinator=uuid(4)
const OLD=uuid(5), PHONE=uuid(6), OTHER=uuid(7), NEW=uuid(8)
const AT=Date.UTC(2026,11,1)
const base=fixture.connections[0]
const grant=(scope,actions,extra={})=>({scope,targets:'none',providers:'none',universes:'none',automations:'none',actions,...extra})
const basic=[grant('status',['luma.status','luma.check','luma.stop']),grant('ask',['luma.ask'])]
const record=(id,label,extra={})=>({...structuredClone(base),id,account:owner,confirmedBy:owner,constellation,
  label,reportedName:label,door:'local',device:OLD,scopes:basic,holds:[],base:'active',...extra})
const hold=(kind,by)=>({kind,by,at:AT})

// The connections of the table. Each name says why it is there.
const table=()=>[
  record('c_local','local'),
  record('c_paired','paired',{door:'paired',device:PHONE}),
  record('c_hosted','hosted',{door:'hosted',device:'none'}),
  record('c_target','target',{door:'paired',device:PHONE,
    scopes:[...basic,grant('tasks:run',['tasks.run'],{targets:[OLD],providers:'none'})]}),
  record('c_provider','provider',{door:'paired',device:PHONE,
    scopes:[...basic,grant('tasks:run',['tasks.run'],{providers:[{machine:OLD,provider:'claude'}]})]}),
  record('c_paused','paused',{door:'paired',device:PHONE,holds:[hold('pause','owner')]}),
  record('c_ended','ended',{door:'paired',device:PHONE,base:'ended'})
]

const head={epoch:2,workspace,account:owner,
  requester:{kind:'coordinator',id:coordinator,account:owner,machine:coordinator,grant:'none',origin:'none'},
  run:null,step:null,operation:null}

function folder(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-continuity-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

async function setup(t,{connections=table(),connected=true,store,clock=scripted({at:AT})}={}){
  const dir=folder(t)
  const tombstones=openTombstones({file:join(dir,'tombstones')})
  t.after(()=>tombstones.close())
  const pending=[]
  const flags={known:true,epoch:2}
  const authority={
    revocations:()=>[...tombstones.list().map(connection=>(
      {id:'tombstone.'+connection,connection,to:'ended',reason:'owner',at:null})),...pending],
    known:()=>flags.known,
    epoch:()=>flags.epoch
  }
  const access=createAccess({clock,registry,authority,bridge:{find:()=>({ok:false})}})
  const kept=store??createStore({clock})
  const open=()=>openJournal({store:kept,clock,moves:contract.moves,
    versions:[contract.contractVersion,contract.contractVersion-1]})
  let journal=open()
  const write=(entries,changes=[])=>journal.transact(()=>({entries,changes}),{flush:true,lane:'owner'})
  if(!store) await write([...connections.map(of=>({...head,type:'connection',record:of})),
    ...(connected?[{...head,type:'setting',name:'connections',value:true}]:[])])
  const keys={made:0,next:async()=>({version:++keys.made+1,key:Buffer.alloc(32,keys.made)})}
  const ends=[]
  const portal={end:async call=>{ends.push(call);return {ok:true}}}
  const w={clock,access,authority,tombstones,pending,flags,keys,portal,ends,write,store:kept,
    get journal(){ return journal },
    get view(){ return journal.view },
    async restart(){ await journal.close(); journal=open() },
    left:(as,over={})=>leftBehind({journal,access,tombstones,head,as,fence:false,from:OLD,backupAt:AT-1000,
      epoch:2,line:'restore_b',keys,...over}),
    end:(id,over={})=>endConnection({journal,access,tombstones,portal,workspace,head,id,...over}),
    remove:(machine,over={})=>removeMachine({journal,access,tombstones,portal,workspace,head,machine,...over}),
    state:id=>access.stateOf(journal.view,id).state,
    states:()=>Object.fromEntries(journal.view.connections().map(of=>[of.id,access.stateOf(journal.view,of.id).state])),
    holds:id=>journal.view.connection(id).holds.map(of=>of.kind+':'+of.by).sort(),
    snapshot:()=>({connections:journal.view.connections(),connected:journal.view.setting('connections'),
      restored:journal.view.setting('restored')??null,replicas:journal.view.rows('replicas'),
      tombstones:tombstones.list().slice().sort()})
  }
  t.after(()=>journal.close().catch(()=>{}))
  return w
}

// A journal that runs the function and then loses the append: the tombstone stands, the rows do not.
const cut=journal=>({get view(){ return journal.view },
  transact:(fn,options)=>journal.transact(view=>{ fn(view); throw new Error('cut') },options)})

// Written from plan 12, Move and Restore. hold names are kind:by.
const restoredAll=['c_local','c_paired','c_hosted','c_target','c_provider','c_paused']
const cells=[
  {as:'upgrade',fence:false,connected:false,tombstones:[],expect:{c_local:['active'],c_paired:['active'],
    c_hosted:['active'],c_target:['active'],c_provider:['active'],c_paused:['paused','pause:owner'],c_ended:['ended']}},
  {as:'upgrade',fence:true,connected:false,tombstones:[],expect:{c_local:['active'],c_paired:['active'],
    c_hosted:['active'],c_target:['active'],c_provider:['active'],c_paused:['paused','pause:owner'],c_ended:['ended']}},
  ...[false,true].map(fence=>({as:'restore',fence,connected:false,tombstones:[],expect:{
    c_local:['restored','restore:backup'],c_paired:['restored','restore:backup'],c_hosted:['restored','restore:backup'],
    c_target:['restored','restore:backup'],c_provider:['restored','restore:backup'],
    c_paused:['restored','pause:owner','restore:backup'],c_ended:['ended']}})),
  {as:'move',fence:false,connected:true,tombstones:['c_hosted','c_paired','c_paused','c_provider','c_target'],expect:{
    c_local:['suspended','suspension:machine'],c_paired:['ended'],c_hosted:['ended'],c_target:['ended'],
    c_provider:['ended'],c_paused:['ended','pause:owner'],c_ended:['ended']}},
  {as:'move',fence:true,connected:true,tombstones:[],expect:{
    c_local:['suspended','suspension:machine'],c_paired:['active'],c_hosted:['suspended','suspension:account-link'],
    c_target:['suspended','suspension:machine'],c_provider:['suspended','suspension:machine'],
    c_paused:['paused','pause:owner'],c_ended:['ended']}}
]

test('a table of connections (local, paired, hosted, one that names the old machine as target, one as provider, one paused, one ended) against as and fence, each cell written from the plan',async t=>{
  for(const cell of cells){
    const name=cell.as+' fence '+cell.fence
    const w=await setup(t)
    const answer=await w.left(cell.as,{fence:cell.fence})
    const got=Object.fromEntries(Object.keys(cell.expect).map(id=>[id,[w.state(id),...w.holds(id)]]))
    assert.deepEqual(got,cell.expect,name)
    assert.equal(w.view.setting('connections'),cell.connected,name)
    assert.deepEqual(w.tombstones.list().slice().sort(),cell.tombstones,name)
    assert.deepEqual([...answer.restored].sort(),cell.as==='restore'?[...restoredAll].sort():[],name)
    assert.deepEqual([...answer.ended].sort(),cell.tombstones,name)
  }
})

test('as restore a tombstone and a pending row are applied first',async t=>{
  const w=await setup(t)
  w.tombstones.add(['c_local'])
  w.pending.push({id:'row_1',connection:'c_paired',to:'ended',reason:'owner',at:AT},
    {id:'row_2',connection:'c_hosted',to:'suspended',reason:'account-link',at:AT})
  const answer=await w.left('restore')
  assert.deepEqual(answer.ended.sort(),['c_local','c_paired'])
  assert.deepEqual(answer.suspended,['c_hosted'])
  assert.deepEqual([w.state('c_local'),w.state('c_paired'),w.state('c_hosted')],['ended','ended','restored'])
  assert.deepEqual(w.holds('c_hosted'),['restore:backup','suspension:account-link'])
  assert.deepEqual(w.view.setting('revocation.row_2'),{at:AT,seq:0})
})

test('each function run twice, and cut after the tombstone and before the append, ends the same',async t=>{
  const cases=[
    ['upgrade',w=>w.left('upgrade'),w=>w.left('upgrade',{journal:cut(w.journal)})],
    ['restore',w=>w.left('restore'),w=>w.left('restore',{journal:cut(w.journal)})],
    ['move without the fence',w=>w.left('move'),w=>w.left('move',{journal:cut(w.journal)})],
    ['move with the fence',w=>w.left('move',{fence:true}),w=>w.left('move',{fence:true,journal:cut(w.journal)})],
    ['end',w=>w.end('c_paired'),w=>w.end('c_paired',{journal:cut(w.journal)})],
    ['remove',w=>w.remove(PHONE),w=>w.remove(PHONE,{journal:cut(w.journal)})]
  ]
  for(const [name,run,broken] of cases){
    const once=await setup(t)
    await run(once)
    const want=once.snapshot()

    const twice=await setup(t)
    await run(twice)
    const seq=twice.journal.after(null,0).length
    await run(twice)
    assert.deepEqual(twice.snapshot(),want,name+', twice')
    assert.equal(twice.journal.after(null,0).length,seq,name+', the second run writes nothing')

    const crashed=await setup(t)
    await assert.rejects(broken(crashed),/cut/,name)
    await run(crashed)
    assert.deepEqual(crashed.snapshot(),want,name+', after a cut')
  }
})

test('the tombstone stands before the journal says ended',async t=>{
  const w=await setup(t)
  await assert.rejects(w.end('c_local',{journal:cut(w.journal)}),/cut/)
  assert.equal(w.tombstones.has('c_local'),true)
  assert.equal(w.view.connection('c_local').base,'active')
  await assert.rejects(w.left('move',{journal:cut(w.journal)}),/cut/)
  assert.deepEqual(w.tombstones.list().sort(),['c_hosted','c_local','c_paired','c_paused','c_provider','c_target'])
})

test('a restored connection is not resumed by a sign-in nor by the owner, only by regrant. One that was paused in the backup is paused after it',async t=>{
  const w=await setup(t)
  await w.left('restore')
  const change=async(request)=>{
    let answer
    await w.journal.transact(view=>{
      answer=w.access.change(view,request)
      return {entries:answer.entries.map(entry=>({...head,...entry}))}
    },{flush:true,lane:'owner'})
    return answer
  }
  const confirmed={passport:true,owner:true}
  for(const id of ['c_local','c_paused']){
    for(const by of ['sign-out','owner','connection']) await change({op:'resume',id,by,confirmed})
    assert.equal(w.state(id),'restored',id)
    assert.deepEqual(shown(w.view,id),{state:'restored',backupAt:AT-1000,reached:false},id)
  }
  assert.equal((await change({op:'regrant',id:'c_local',confirmed})).ok,true)
  assert.equal((await change({op:'regrant',id:'c_paused',confirmed})).ok,true)
  assert.equal(w.state('c_local'),'active')
  assert.equal(w.state('c_paused'),'paused')
  assert.deepEqual(shown(w.view,'c_local'),{state:'active',backupAt:null,reached:false})
  await change({op:'resume',id:'c_paused',by:'owner',confirmed})
  assert.equal(w.state('c_paused'),'active')
})

test('removing a machine ends its connections and no chat row is gone. The same computer paired again has a new ID and finds none',async t=>{
  const w=await setup(t)
  const chat={...structuredClone(fixture.rows.chats[0]),account:owner,workspace}
  await w.write([],[{table:'chats',id:chat.id,value:chat}])
  const answer=await w.remove(PHONE)
  assert.deepEqual(answer.ended.sort(),['c_paired','c_paused','c_provider','c_target'])
  assert.deepEqual(w.ends.map(of=>of.connection).sort(),answer.ended.slice().sort())
  assert.deepEqual(w.ends[0].workspace,workspace)
  assert.deepEqual(w.view.row('chats',chat.id),chat)
  assert.equal(w.state('c_local'),'active')
  const channel=machine=>({via:'paired',account:{id:owner,standing:'owner'},label:'paired',machine,handle:null})
  assert.equal(w.access.find(w.view,channel(PHONE)).base,'ended')
  assert.equal(w.access.find(w.view,channel(NEW)),null)
})

test('ending a connection that the journal does not know writes no tombstone, and a portal that is offline changes nothing',async t=>{
  const w=await setup(t)
  assert.deepEqual(await w.end('c_nobody'),{ok:false,code:'not_connected'})
  assert.deepEqual(w.tombstones.list(),[])
  const offline={end:async()=>{ throw new Error('portal_offline') }}
  assert.deepEqual(await w.end('c_local',{portal:offline}),{ok:true})
  assert.equal(w.state('c_local'),'ended')
  assert.deepEqual(await w.end('c_paired',{portal:null}),{ok:true})
})

test('between lists what the connection did after the disconnect, also after a restart',async t=>{
  const w=await setup(t)
  const activity=createActivity({clock:w.clock,secret:Buffer.alloc(32)})
  const did=(connection,code)=>w.write(activity.refused(w.view,{code,connection,door:'local'}).entries
    .map(entry=>({...head,...entry})))
  await did('c_local','paused')
  await w.clock.advance(1000)
  const row={id:'row_1',connection:'c_local',to:'ended',reason:'owner',at:w.clock.now()}
  await w.clock.advance(1000)
  await did('c_local','ended')
  await did('c_paired','ended')
  await w.clock.advance(1000)
  w.pending.push(row)
  await w.journal.transact(view=>({entries:w.access.applying(view).entries.map(entry=>({...head,...entry}))}),
    {flush:true,lane:'owner'})
  await w.clock.advance(1000)
  await did('c_local','not_connected')
  const want=w.view.activity().filter(entry=>entry.row.connection==='c_local').slice(1,2)
    .map(({seq,at,row:of})=>({seq,at,...of}))
  assert.equal(want.length,1)
  assert.deepEqual(between(w.view,'c_local',row),want)
  await w.restart()
  w.pending.length=0
  assert.deepEqual(between(w.view,'c_local',{...row,at:0}),want,'the time is the one that was written')
})

test('as restore: every replica is removed, the workspace key is a new one, and a second run with the same line makes no third key',async t=>{
  const w=await setup(t)
  const replica=(id,state,cursor)=>({id,workspace,account:owner,publicKey:'synthetic',via:'relay',cursor,keyVersion:1,
    envelope:{recipient:id,keyVersion:1,ephemeral:'synthetic',box:'synthetic'},state})
  await w.write([],[replica(PHONE,'active',7),replica(OTHER,'removed',3)].map(value=>({table:'replicas',id:value.id,value})))
  await w.left('restore')
  assert.equal(w.keys.made,1)
  assert.deepEqual(w.view.rows('replicas').map(of=>[of.id,of.state,of.cursor]).sort(),
    [[PHONE,'removed',7],[OTHER,'removed',3]].sort())
  const before=w.snapshot()
  assert.deepEqual(await w.left('restore'),{ended:[],suspended:[],restored:[]})
  assert.equal(w.keys.made,1)
  assert.deepEqual(w.snapshot(),before)
  await w.left('restore',{line:'restore_c'})
  assert.equal(w.keys.made,2)
})

test('the setting restored holds the ancestry of the new line: the ancestry that stood in the backup and one more entry with the backup\'s line and its highest n',async t=>{
  const edit=(id,n)=>({table:'edits',id,value:{id,n,workspace,account:owner,device:'none',kind:'note',item:'note_1',
    base:null,digest:'synthetic',outcome:'applied',revision:1,held:null,at:AT}})
  const first=await setup(t)
  await first.left('restore',{line:'restore_a'})
  assert.deepEqual(first.view.setting('restored'),
    {backupAt:AT-1000,epoch:2,line:'restore_a',ancestry:[{line:'first',until:0}]})

  const w=await setup(t)
  await w.write([{...head,type:'setting',name:'restored',
    value:{backupAt:AT-9000,epoch:1,line:'restore_a',ancestry:[{line:'first',until:3}]}}],
    [edit('op_1',4),edit('op_2',9),edit('op_3',7)])
  await w.left('restore')
  assert.deepEqual(w.view.setting('restored'),
    {backupAt:AT-1000,epoch:2,line:'restore_b',ancestry:[{line:'first',until:3},{line:'restore_a',until:9}]})

  // The simulator's world gives line null: the ancestry stays as it was.
  const world=await setup(t)
  await world.left('restore',{line:null,keys:undefined,tombstones:undefined})
  assert.deepEqual(world.view.setting('restored'),{backupAt:AT-1000,epoch:2,line:null,ancestry:[]})
})

test('a grant step waits after a restore until the record was read',async t=>{
  const w=await setup(t)
  w.flags.known=false
  assert.deepEqual(regrantAllowed({view:w.view,authority:w.authority}),{ok:true})
  await w.left('restore')
  assert.deepEqual(regrantAllowed({view:w.view,authority:w.authority}),{ok:false,code:'coordinator_offline'})
  w.flags.known=true
  assert.deepEqual(regrantAllowed({view:w.view,authority:w.authority}),{ok:true})
  w.flags.known=false
  w.flags.epoch=3
  assert.deepEqual(regrantAllowed({view:w.view,authority:w.authority}),{ok:true})
})

test('shown says reached only once an activity row of the connection stands, and never before',async t=>{
  const w=await setup(t)
  const activity=createActivity({clock:w.clock,secret:Buffer.alloc(32)})
  const did=connection=>w.write(activity.refused(w.view,{code:'paused',connection,door:'local'}).entries
    .map(entry=>({...head,...entry})))
  assert.equal(shown(w.view,'c_local').reached,false)
  await did('c_paired')
  assert.equal(shown(w.view,'c_local').reached,false,'the row of another connection')
  await did('c_local')
  assert.equal(shown(w.view,'c_local').reached,true)
})

test('the owner\'s press on a restored connection that was paused is refused with restored, and after regrant it is paused',async t=>{
  const w=await setup(t)
  await w.left('restore')
  const confirmed={passport:true,owner:true}
  for(const by of ['owner','declines','connection']){
    const answer=w.access.change(w.view,{op:'resume',id:'c_paused',by,confirmed})
    assert.deepEqual([answer.ok,answer.code,answer.entries],[false,'restored',[]],by)
  }
  const answer=w.access.change(w.view,{op:'regrant',id:'c_paused',confirmed})
  await w.write(answer.entries.map(entry=>({...head,...entry})))
  assert.equal(w.state('c_paused'),'paused')
})

test('between ends at the entry that applied the row, also where a refused call stands in the same millisecond, and lists nothing for a row without a time',async t=>{
  const w=await setup(t)
  const activity=createActivity({clock:w.clock,secret:Buffer.alloc(32)})
  const did=code=>w.write(activity.refused(w.view,{code,connection:'c_local',door:'local'}).entries
    .map(entry=>({...head,...entry})))
  const row={id:'row_1',connection:'c_local',to:'ended',reason:'owner',at:w.clock.now()}
  w.pending.push(row)
  await did('paused')
  assert.equal(between(w.view,'c_local',row).length,1,'not applied yet: there is no end')
  await w.journal.transact(view=>({entries:w.access.applying(view).entries.map(entry=>({...head,...entry}))}),
    {flush:true,lane:'owner'})
  await did('ended')
  assert.equal(between(w.view,'c_local',row).length,1)
  assert.deepEqual(between(w.view,'c_local',{id:'row_unmet',at:null}),[])
  assert.deepEqual(between(w.view,'c_local',{id:'row_unmet'}),[])
  await w.end('c_local')
  assert.deepEqual(between(w.view,'c_local',{id:'tombstone.c_local',at:null}),[])
})

test('with the fence a move suspends a local connection whose device is an earlier host, after a regrant on the host that is left',async t=>{
  const w=await setup(t,{connections:[record('c_again','again',{device:OTHER})]})
  const answer=w.access.change(w.view,{op:'regrant',id:'c_again',confirmed:{passport:true,owner:true}})
  await w.write(answer.entries.map(entry=>({...head,...entry})))
  assert.deepEqual([w.state('c_again'),w.view.connection('c_again').device],['active',OTHER])
  await w.left('move',{fence:true})
  assert.deepEqual([w.state('c_again'),...w.holds('c_again')],['suspended','suspension:machine'])
})

test('with the fence a move suspends a paired connection whose device is the machine that is left',async t=>{
  const w=await setup(t,{connections:[record('c_oldpair','oldpair',{door:'paired',device:OLD})]})
  await w.left('move',{fence:true})
  assert.deepEqual([w.state('c_oldpair'),...w.holds('c_oldpair')],['suspended','suspension:machine'])
})

test('a connection of the machine that is made while removeMachine waits in the journal\'s queue is ended too',async t=>{
  const w=await setup(t)
  const made=w.write([{...head,type:'connection',record:record('c_late','late',{door:'paired',device:PHONE})}])
  const removed=w.remove(PHONE)
  await made
  assert.ok((await removed).ended.includes('c_late'))
  assert.equal(w.state('c_late'),'ended')
  assert.equal(w.tombstones.has('c_late'),true)
  assert.ok(w.ends.some(of=>of.connection==='c_late'))
})

test('with applying given, endConnection and removeMachine write no transaction of their own, the tombstones stand before the append, and portal.end follows it',async t=>{
  const w=await setup(t)
  const happened=[]
  // the engine's applying: first, then what access.applying says, in one transaction
  const applying=async first=>{
    const ids=await w.journal.transact(view=>{
      const value=first(view)
      happened.push(['tombstones',w.tombstones.list().slice().sort()])
      return {entries:w.access.applying(view).entries.map(entry=>({...head,...entry})),value}
    },{flush:true,lane:'owner'})
    happened.push(['appended',ids.map(id=>w.view.connection(id).base)])
    return ids
  }
  const own={get view(){ return w.view },transact:()=>{ throw new Error('a transaction of its own') }}
  const portal={end:async({connection})=>{ happened.push(['portal',connection]) }}
  const ports={applying,journal:own,portal}

  assert.deepEqual(await w.end('c_local',ports),{ok:true})
  assert.deepEqual(happened,[['tombstones',['c_local']],['appended',['ended']],['portal','c_local']])

  happened.length=0
  // The one transaction of removeMachine is the mark of the machine, which applying cannot add.
  const marking={get view(){ return w.view },transact:(fn,options)=>w.journal.transact(view=>{
    const made=fn(view)
    assert.deepEqual(made.entries.map(entry=>entry.type),['setting'])
    return made
  },options)}
  const {ended}=await w.remove(PHONE,{...ports,journal:marking})
  assert.deepEqual(ended.slice().sort(),['c_paired','c_paused','c_provider','c_target'])
  assert.deepEqual(happened.slice(0,2),[['tombstones',['c_local',...ended].sort()],['appended',ended.map(()=>'ended')]])
  assert.deepEqual(happened.slice(2),ended.map(id=>['portal',id]))

  assert.deepEqual(await w.end('c_nobody',ports),{ok:false,code:'not_connected'})
})

test('removeMachine marks the machine before a connection of it is ended, leaves the mark at a second removal, writes it anew for a machine that was paired again, and takes its time from the clock it is given',async t=>{
  const w=await setup(t)
  const mark=id=>w.view.setting('machine_removed.'+id)
  const seen=[]
  const applying=async first=>w.journal.transact(view=>{
    seen.push(view.setting('machine_removed.'+PHONE))
    const value=first(view)
    return {entries:w.access.applying(view).entries.map(entry=>({...head,...entry})),value}
  },{flush:true,lane:'owner'})
  const later={now:()=>AT+5000}
  await w.remove(PHONE,{applying,clock:later})
  assert.deepEqual(seen,[{at:AT+5000}])

  await w.remove(PHONE,{clock:{now:()=>AT+6000}})
  assert.deepEqual(mark(PHONE),{at:AT+5000})

  await w.write([{...head,type:'connection',record:record('c_again','again',{door:'paired',device:PHONE})}])
  await w.remove(PHONE,{clock:{now:()=>AT+7000}})
  assert.deepEqual(mark(PHONE),{at:AT+7000})

  // A machine that had no connection is marked all the same.
  assert.equal(mark(NEW),null)
  assert.deepEqual(await w.remove(NEW,{clock:later}),{ended:[]})
  assert.deepEqual(mark(NEW),{at:AT+5000})
})

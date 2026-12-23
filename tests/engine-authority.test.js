// Contract 4C, AUTHORITY: hub/engine-authority.js over a real host record, a real tombstones file, the simulated portal
// and the real access part.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as actions from '../hub/action-registry.js'
import { createAccess } from '../hub/connections.js'
import { createAuthority } from '../hub/engine-authority.js'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import { openJournal } from '../hub/engine-journal.js'
import * as operations from '../hub/engine-operations.js'
import { openRecord } from '../hub/engine-record.js'
import { openTombstones } from '../hub/engine-tombstones.js'
import { doubles } from './simulator/doubles.js'
import { portal as simulatedPortal } from './simulator/portal.js'
import { createStore } from './simulator/store.js'

const uuid=n=>`${String(n).repeat(8)}-1111-4111-8111-111111111111`
const owner=uuid(1), constellation=uuid(3), workspace=uuid(4), coordinator=uuid(5)
const clock={now:()=>1790000000000}

function memory(values=new Map()){
  return {get:async name=>values.get(name)??null, set:async(name,value)=>{values.set(name,value)}}
}

// A host folder: the record, the tombstones beside it and the simulated portal, whose file both sides read.
async function host(t,{fence=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-authority-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const secrets=memory()
  const record=await openRecord({dir,secrets,program:'1.0.0'})
  const tombstones=openTombstones({file:join(dir,'tombstones')})
  t.after(()=>tombstones.close())
  const file=join(dir,'portal.json')
  const portal=simulatedPortal({workspace,fence,clock,file})
  const authority=createAuthority({portal,record,tombstones,workspace})
  const saved=()=>JSON.parse(readFileSync(join(dir,'host.json'),'utf8'))
  // What the owner does, at the portal's own object, so that a cut of the host's one does not stop it.
  const owners=()=>simulatedPortal({workspace,fence,clock,file})
  return {dir,secrets,record,tombstones,portal,authority,saved,owners,file}
}

const press={version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',
  own_note_save:'press',web_address:'press'}
const connection=(id,label)=>({v:1,id,account:owner,confirmedBy:owner,constellation,door:'local',device:'none',label,
  reportedName:label,scopes:[{scope:'status',targets:'none',providers:'none',universes:'none',automations:'none',
    actions:['luma.status']}],registryRevision:actions.registry.revision,grantRevision:1,limits:{},switches:press,
  approved:{by:owner,at:1,surface:'app'},lastUse:null,base:'active',holds:[]})

// The real access part over a journal, with the authority under test as its authority.
function world(authority){
  const stand=doubles({lib:{contract,identity,operations,registry:actions}})
  const {clock:time,random}=stand.ports
  const access=createAccess({clock:time,random,registry:actions.registry,authority,bridge:stand.parts.bridge})
  const journal=openJournal({store:createStore({clock:time}),clock:time,moves:contract.moves,
    versions:[contract.contractVersion,contract.contractVersion-1]})
  const head={epoch:1,workspace,account:owner,run:null,step:null,operation:null,
    requester:{kind:'coordinator',id:coordinator,account:owner,machine:coordinator,grant:'none',origin:'none'}}
  const write=fn=>journal.transact(view=>{
    const answer=fn(view)
    return {entries:answer.entries.map(entry=>({...head,...entry})),changes:[],value:answer}
  },{flush:true})
  const change=async request=>{
    const answer=await write(view=>access.change(view,{by:null,reason:null,record:null,
      confirmed:{passport:true,owner:true},...request}))
    assert.equal(answer.ok,true,JSON.stringify(answer))
  }
  const make=(id,label)=>change({op:'make',id,record:connection(id,label)})
  const apply=()=>write(view=>access.applying(view))
  const state=id=>access.stateOf(journal.view,id).state
  return {access,journal,view:journal.view,make,change,apply,state}
}

test('a disconnect made while the portal is cut: the coordinator goes on, refresh ends the connection, and the portal says not yet reached until confirm',async t=>{
  const h=await host(t), w=world(h.authority)
  await w.make('conn_a','atlas')
  h.portal.cut()
  const row=h.owners().disconnect('conn_a')
  assert.deepEqual(await h.authority.refresh(),{ok:false,code:'portal_offline'})
  assert.equal(h.authority.known(),false)
  assert.deepEqual(h.authority.revocations(),[])
  assert.equal(w.state('conn_a'),'active')
  assert.equal(h.owners().state('conn_a'),'not yet reached')

  h.portal.join()
  assert.deepEqual(await h.authority.refresh(),{ok:true})
  assert.equal(h.authority.known(),true)
  assert.equal(h.saved().portalRead>0,true)
  assert.deepEqual(h.authority.revocations(),[
    {id:'tombstone.conn_a',connection:'conn_a',to:'ended',reason:'owner',at:null},row])
  assert.equal(w.state('conn_a'),'ended')
  await w.apply()
  assert.equal(h.owners().state('conn_a'),'not yet reached')
  await h.authority.confirm(w.view)
  assert.equal(h.owners().state('conn_a'),'applied')
  assert.deepEqual(h.saved().pending,[])
  await w.journal.close()
})

test('the tombstone is in its file before the pending row is given out: killed between the two writes, the next start still ends it',async t=>{
  const h=await host(t)
  h.tombstones.close()
  // The portal's answer names the connection in pending alone, so only the row can have buried it. The child ends
  // itself at the write of host.json.
  const row={id:'row_1',connection:'conn_a',to:'ended',reason:'owner',at:clock.now()}
  const module=name=>JSON.stringify(new URL('../hub/'+name,import.meta.url).href)
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import { createAuthority } from ${module('engine-authority.js')}
    import { openTombstones } from ${module('engine-tombstones.js')}
    const tombstones=openTombstones({file:${JSON.stringify(join(h.dir,'tombstones'))}})
    const portal={read:async()=>({epoch:0,tombstones:[],pending:[${JSON.stringify(row)}]})}
    const record={epoch:0,pending:[],update:()=>process.kill(process.pid,'SIGKILL')}
    await createAuthority({portal,record,tombstones,workspace:${JSON.stringify(workspace)}}).refresh()
  `],{timeout:30000})
  assert.equal(child.signal,'SIGKILL',String(child.stderr))

  const record=await openRecord({dir:h.dir,secrets:h.secrets,program:'1.0.0'})
  const tombstones=openTombstones({file:join(h.dir,'tombstones')})
  t.after(()=>tombstones.close())
  const authority=createAuthority({portal:h.portal,record,tombstones,workspace})
  h.portal.cut()
  await authority.refresh()
  assert.deepEqual(record.pending,[])
  const w=world(authority)
  await w.make('conn_a','atlas')
  await w.apply()
  assert.equal(w.state('conn_a'),'ended')
  await w.journal.close()
})

test('a higher epoch at the portal retires the host',async t=>{
  const h=await host(t)
  const portal=h.owners()
  const destination={machine:uuid(9),key:'synthetic-key'}
  await portal.open({workspace,transfer:'move_1',kind:'move',from:0,destination})
  assert.equal((await portal.promote({workspace,transfer:'move_1',from:0,to:1,destination})).ok,true)
  portal.disconnect('conn_b')
  h.tombstones.add(['conn_own'])
  const sent=[]
  const authority=createAuthority({record:h.record,tombstones:h.tombstones,workspace,portal:{...h.portal,
    end:async call=>{sent.push(call)}, applied:async call=>{sent.push(call)}}})
  assert.deepEqual(await authority.refresh(),{ok:false,code:'coordinator_offline'})
  assert.equal(h.saved().phase,'retired')
  assert.equal(h.saved().portalRead,null)
  assert.deepEqual(h.saved().pending,[])
  assert.deepEqual(h.tombstones.list(),['conn_own'])
  assert.deepEqual(sent,[])
})

test('confirm that fails is sent again',async t=>{
  const h=await host(t), w=world(h.authority)
  await w.make('conn_a','atlas')
  h.owners().disconnect('conn_a',{to:'paused'})
  await h.authority.refresh()
  await w.apply()
  h.portal.cut()
  await h.authority.confirm(w.view)
  assert.equal(h.saved().pending.length,1)
  assert.equal(h.owners().state('conn_a'),'not yet reached')
  h.portal.join()
  await h.authority.confirm(w.view)
  assert.deepEqual(h.saved().pending,[])
  assert.equal(h.owners().state('conn_a'),'applied')
  await w.journal.close()
})

test('over the real access part: a tombstone ends an active, a paused and a restored connection, and a second read adds no entry',async t=>{
  const h=await host(t), w=world(h.authority)
  const ids=['conn_a','conn_b','conn_c']
  await w.make('conn_a','atlas')
  await w.make('conn_b','basil')
  await w.make('conn_c','cedar')
  await w.change({op:'pause',id:'conn_b',by:'owner'})
  await w.change({op:'restore',id:'conn_c',by:'backup'})
  assert.deepEqual(ids.map(w.state),['active','paused','restored'])
  for(const id of ids) h.owners().disconnect(id)
  await h.authority.refresh()
  assert.equal((await w.apply()).changed.length,3)
  assert.deepEqual(ids.map(id=>w.view.connection(id).base),['ended','ended','ended'])
  await h.authority.refresh()
  assert.deepEqual(await w.apply(),{entries:[],changed:[]})
  await w.journal.close()
})

test('a pending row for a connection that the view does not know is confirmed and leaves host.json',async t=>{
  const h=await host(t), w=world(h.authority)
  h.owners().disconnect('conn_gone',{to:'suspended'})
  await h.authority.refresh()
  assert.equal(h.saved().pending.length,1)
  await h.authority.confirm(w.view)
  assert.deepEqual(h.saved().pending,[])
  assert.equal(h.owners().state('conn_gone'),'applied')
  await w.journal.close()
})

test('an own tombstone that the portal does not name is sent at the next refresh, also after a failure, and once it is named it is not sent again',async t=>{
  const h=await host(t)
  const sent=[]
  let failures=1
  const authority=createAuthority({record:h.record,tombstones:h.tombstones,workspace,portal:{...h.portal,
    end:async call=>{
      sent.push(call.connection)
      if(failures-->0) throw new Error('portal_offline')
      return h.portal.end(call)
    }}})
  h.tombstones.add(['conn_a'])
  assert.deepEqual(await authority.refresh(),{ok:true})
  assert.deepEqual(sent,['conn_a'])
  assert.deepEqual(await authority.refresh(),{ok:true})
  assert.deepEqual(sent,['conn_a','conn_a'])
  await authority.refresh()
  assert.deepEqual(sent,['conn_a','conn_a'])
  assert.equal(h.owners().state('conn_a'),'applied')
})

test('with portal null known() is true',async t=>{
  const h=await host(t)
  const authority=createAuthority({portal:null,record:h.record,tombstones:h.tombstones,workspace})
  h.record.update({epoch:1})
  h.tombstones.add(['conn_a'])
  assert.equal(authority.known(),true)
  assert.equal(authority.epoch(),1)
  assert.deepEqual(await authority.refresh(),{ok:true})
  assert.deepEqual(authority.revocations(),[{id:'tombstone.conn_a',connection:'conn_a',to:'ended',reason:'owner',at:null}])
  const w=world(authority)
  await authority.confirm(w.view)
  await w.journal.close()
})

test('a tombstone ends before the journal is opened to a call',async t=>{
  const h=await host(t)
  h.tombstones.add(['conn_a'])
  h.portal.cut()
  const w=world(h.authority)
  await w.make('conn_a','atlas')
  // No read of the portal and no applying yet: the state is already the ended one.
  assert.equal(w.state('conn_a'),'ended')
  await w.journal.close()
})

test('a retired host that confirms sends nothing and drops nothing',async t=>{
  const h=await host(t), w=world(h.authority)
  h.owners().disconnect('conn_gone',{to:'paused'})
  await h.authority.refresh()
  h.record.update({phase:'retired'})
  await h.authority.confirm(w.view)
  assert.equal(h.saved().pending.length,1)
  assert.equal(h.owners().state('conn_gone'),'not yet reached')
  await w.journal.close()
})

test('a host that is told epoch_moved at confirm retires and keeps its rows',async t=>{
  const h=await host(t), w=world(h.authority)
  const portal=h.owners()
  const promote=async(transfer,from)=>{
    const destination={machine:uuid(9),key:'synthetic-key'}
    await portal.open({workspace,transfer,kind:'move',from,destination})
    assert.equal((await portal.promote({workspace,transfer,from,to:from+1,destination})).ok,true)
  }
  await promote('move_1',0)
  h.record.update({epoch:1})
  portal.disconnect('conn_gone',{to:'paused'})
  await h.authority.refresh()
  // Another host is promoted after this one read the record.
  await promote('move_2',1)
  await h.authority.confirm(w.view)
  assert.equal(h.saved().phase,'retired')
  assert.equal(h.saved().pending.length,1)
  assert.equal(portal.state('conn_gone'),'not yet reached')
  await w.journal.close()
})

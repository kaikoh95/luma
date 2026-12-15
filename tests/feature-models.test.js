import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {start} from '../hub/server.js'
import {handleOrganizer} from '../hub/organizer.js'
import {workerNames} from '../hub/agent-workers.js'

async function install(t,platform,dir,key){
  let scans=0
  const calls=[]
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],think:null,execute:null,
    hostPlatform:platform,providerKey:null,discoverOnLaunch:true,
    providerFetch:async()=>Response.json({models:[]}),
    agentOptions:{
      scanApps:async()=>[],scanCLI:async()=>[],scanInstalled:async()=>[],
      scanWorkers:async()=>{
        scans++
        return [{id:key,name:workerNames[key],external:true,kind:'worker',detected:true,available:true}]
      },
      worker:async (id,prompt)=>{
        calls.push({id,prompt})
        return {text:JSON.stringify({reply:'A regular reply'}),usage:{input:20,output:5}}
      }
    }})
  const {hub}=app
  const get=async()=>hub.agent.handle('mac',{op:'describe'})
  const initial=await get()
  assert.equal(scans,1)
  assert.equal(initial.routing.platform,platform)
  const data={op:'setChat',provider:key,consent:true,workerConsent:true,revision:initial.revision}
  const save=(changes={},self='mac')=>hub.agent.handle(self,{...data,...changes})
  return {app,hub,get,calls,save,data,initial}
}

test('each coordinator discovers its own providers and keeps Chat separated from Notes, Agent and guests',async t=>{
  const root=mkdtempSync(join(tmpdir(),'luma-route-'))
  const apps=[]
  t.after(()=>{for(const app of apps)app.close();rmSync(root,{recursive:true,force:true})})
  for(const [os,key] of [['linux','worker:codex'],['windows','worker:claude'],['macos','worker:gemini']]){
    const dir=join(root,os)
    const {hub,app,calls,save,get,data,initial}=await install(t,os,dir,key)
    apps.push(app)
    assert.deepEqual(initial.routing.chatChoices.map(i=>i.id),[key])
    assert.equal(initial.routing.chatProvider,'default')
    assert.equal(hub.ai.info().enabled,false)
    for(const change of [{provider:'worker:other'},{revision:'stale'},{consent:false},{workerConsent:false},{tools:['fake']}]){
      await assert.rejects(save(change))
    }
    const guest=hub.manage({op:'create',name:'Member'}).account
    const guestId=hub.pair({code:hub.createInvite(guest.id).code,name:'Phone',platform:'android',capabilities:['note']}).deviceId
    await assert.rejects(save({},guestId),e=>e.status===403)
    const ticket=hub.createInvite('owner')
    ticket.browser=true
    ticket.cloudPin=randomUUID()
    const browser=hub.pair({code:ticket.code,name:'Browser',platform:'web',capabilities:[]},true).deviceId
    const next=await save({},browser)
    assert.equal(next.routing.chatProvider,key)
    assert.equal(calls.length,0)
    assert.equal(next.enabled,false)
    assert.equal(hub.ai.info(guestId).enabled,false)
    assert.equal(hub.ai.info(browser).route,key)
    assert.equal(hub.ai.agentModel('current').enabled,false)
    assert.notEqual(next.revision,data.revision)
    await assert.rejects(save({provider:'default'}),e=>e.status===409)
    const writer=handleOrganizer(hub,'mac',{op:'draft'}).writing
    assert(!writer.providers.some(p=>p.id==='current'))
    assert(writer.providers.some(p=>p.id===key && p.kind==='worker'))
    const reply=await hub.think({text:'Hello'},['--chat'],undefined,browser)
    assert.equal(reply.reply,'A regular reply')
    assert.equal(calls.length,1)
    assert.equal(calls[0].id,key)
    assert.deepEqual(calls[0].prompt.format.required,['reply'])
    assert(!('tools' in calls[0].prompt))
    assert.equal((await get()).routing.chatProvider,key)
    apps.pop().close()
    const reopened=await install(t,os,dir,key)
    apps.push(reopened.app)
    assert.equal(reopened.initial.routing.chatProvider,key)
    const reset=await reopened.save({provider:'default',workerConsent:false})
    assert.equal(reset.routing.chatProvider,'default')
    assert(!reopened.hub.ai.info().enabled)
    assert.equal(reopened.hub.data.chatRoute,undefined)
  }
})
test('autosaves are idempotent, versioned and independent of the active search result',async t=>{
  const root=mkdtempSync(join(tmpdir(),'luma-saves-'))
  const {hub,app}=await install(t,'windows',root,'worker:codex')
  t.after(()=>{app.close();rmSync(root,{recursive:true,force:true})})
  const save=(data)=>handleOrganizer(hub,'mac',{kind:'notes',noteQuery:'not in this draft',checkpoint:true,...data})
  const create={op:'create',draftId:randomUUID(),text:'First line  \n'}
  const {saved:first}=save(create)
  assert.equal(first.id,create.draftId)
  assert.equal(first.text,create.text)
  assert.deepEqual(save(create).saved,first)
  const edit={op:'edit',id:first.id,version:first.version,text:'My revised note'}
  const {saved:second}=save(edit)
  assert.deepEqual(save(edit).saved,second)
  for(const data of [create,{...edit,text:'Stale text'}]) assert.throws(()=>save(data),e=>e.status===409)
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.notes[0].text,second.text)
})

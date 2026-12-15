import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {readdirSync} from 'node:fs'
import {join} from 'node:path'
import {fixture,sha} from './cloud-fixture.js'
import {Problem} from '../hub/core.js'
import {agentTools} from '../hub/agent-tools.js'

const ask=(chatId=randomUUID())=>({agent:true,chatId,turnId:randomUUID(),target:'mac',text:'Calculate 6 * 7'})
function upload({chatId,turnId,revision},text='Hello',name='notes.md'){
  const bytes=Buffer.from(text)
  return {op:'import',chatId,turnId,revision,name,base64:bytes.toString('base64'),sha256:sha(bytes)}
}
async function setup(t){
  const f=await fixture()
  t.after(f.close)
  const {hub}=f,{agent,sessions}=hub
  const model={name:'Fixture',provider:'ollama',enabled:true,local:true}
  let calls=0
  hub.ai.agentModel=()=>model
  hub.ai.agentCompletion=async()=>{calls++;throw Error('Unexpected provider call')}
  t.after(()=>assert.equal(calls,0))
  const mac=data=>agent.handle('mac',data)
  const owner=await f.pair('owner','web')
  const linked=data=>owner.call('agent',data)
  const turn=ask()
  assert.equal((await owner.call('ask',turn)).session.state,'complete')
  turn.revision=(await owner.call('state')).agent.revision
  const scope={self:owner.id,chatId:turn.chatId}
  return {...f,agent,sessions,mac,owner,linked,turn,scope}
}

test('a linked owner can add, verify and query exact UTF-8 bytes in an existing Agent chat',async t=>{
  const {agent,hub,owner,linked,turn,scope,wire,dir}=await setup(t)
  assert.equal((await owner.call('state')).agent.canImport,true)
  assert.equal(agent.tools.catalog.some(t=>t.id.includes('import')),false)
  const before=structuredClone(hub.data.usage)
  const text='\uFEFFname,total\r\n"Café, A",19\r\n東京,23\r\n'
  const request=upload(turn,text,'Résumé.csv')
  const metadata={name:request.name,size:Buffer.byteLength(text),sha256:sha(text)}
  assert.deepEqual(await linked(request),{file:metadata})
  assert.deepEqual((await linked({op:'files',chatId:turn.chatId})).files,[metadata])
  const read=()=>linked({op:'read',chatId:turn.chatId,name:request.name})
  assert.deepEqual(await read(),{name:request.name,text,sha256:sha(text)})
  const restored=agentTools(dir)
  const result=await restored.run(scope,'data.query',{name:request.name,column:'total',aggregate:'sum'})
  assert.deepEqual(JSON.parse(result.text),[{sum:42}])
  await assert.rejects(linked(upload(turn,'replacement',request.name)),{status:409})
  await assert.rejects(linked(upload(turn,'replacement','RÉSUMÉ.CSV')),{status:409})
  assert.deepEqual(await agent.tools.files(scope),[metadata])
  assert.equal((await read()).text,text)
  const json=upload(turn,'\uFEFF[{"total":42}]','result.json')
  await linked(json)
  assert.deepEqual(JSON.parse((await restored.run(scope,'data.query',{name:json.name})).text),[{total:42}])
  assert.deepEqual(hub.data.usage,before)
  for(const marker of [request.name,request.base64,request.sha256]) assert(!JSON.stringify(wire).includes(marker))
})

test('only the import path carries 16 KiB over local HTTP and the encrypted relay',async t=>{
  const {origin,token,hub,owner,linked,turn,sessions}=await setup(t)
  assert.equal(hub.state('mac').agent.canImport,true)
  const local=ask()
  assert.equal((await sessions.ask('mac',local)).session.state,'complete')
  local.revision=hub.state('mac').agent.revision
  const post=async body=>{
    const response=await fetch(origin+'/v1/agent',{method:'POST',body:JSON.stringify(body),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}})
    return {status:response.status,data:await response.json()}
  }
  const text='🌱'.repeat(4096),name='example.txt',file={name,size:16384,sha256:sha(text)}
  assert.deepEqual(await linked(upload(turn,text,name)),{file})
  assert.deepEqual(await post(upload(local,text,name)),{status:200,data:{file}})
  const ordinary={op:'files',chatId:local.chatId,padding:'x'.repeat(16400)}
  assert.equal((await post(ordinary)).status,413)
  await assert.rejects(owner.call('agent',{...ordinary,chatId:turn.chatId}),{status:400})
  assert.equal((await post(upload(local,text+'!'))).status,413)
  await assert.rejects(linked(upload(turn,text+'!')),{status:413})
})

test('decoding rejects noncanonical base64, changed bytes, filtering and invalid names before storage',async t=>{
  const {agent,owner,scope,turn,linked}=await setup(t)
  const request=upload(turn,'a')
  for(const invalid of [
    ...['YQ','YQ==\n','YR==','Y Q==','YQ====','**!!',null].map(base64=>({...request,base64})),
    {...request,sha256:'missing'}, {...request,path:'/ignored'},upload(turn,Buffer.from([0xff])),
    upload(turn,'embedded\0null'),upload(turn,'token=example'),upload(turn,'name,password\nA,example','rows.csv'),
    upload(turn,'x','../outside.txt'),upload(turn,'x','app.exe')
  ]) await assert.rejects(agent.handle(owner.id,invalid),{status:400})
  await assert.rejects(linked({...request,sha256:sha('b')}),{status:409})
  assert.deepEqual(await agent.tools.files(scope),[])
  const empty=upload(turn,'','empty.txt')
  assert.deepEqual(await linked(empty),{file:{name:empty.name,size:0,sha256:empty.sha256}})
  for(let i=1;i<16;i++) await linked(upload(turn,'x',i+'.txt'))
  await assert.rejects(linked(request),{status:413})
  assert.equal((await agent.tools.files(scope)).length,16)
})

test('owner account, authorized browser, latest completed turn and Agent history are all required',async t=>{
  const {agent,hub,turn,owner,linked,pair,mac}=await setup(t)
  const member=await pair(hub.manage({op:'create',name:'Guest'}).account.id,'web')
  const phone=await pair('owner','android'),other=await pair('owner','web')
  const invite=hub.createInvite('owner')
  invite.browser=true
  const direct=hub.pair({name:'Browser',platform:'web',code:invite.code,capabilities:[]},true).deviceId
  const request=upload(turn)
  for(const peer of [member,phone]){
    assert.notEqual((await peer.call('state')).agent?.canImport,true)
    await assert.rejects(peer.call('agent',request),{status:403})
  }
  assert.equal(agent.state(direct).canImport,false)
  await assert.rejects(agent.handle(direct,request),{status:403})
  await assert.rejects(other.call('agent',request),{status:404})
  await assert.rejects(mac(request),{status:404})
  const ordinary=async chatId=>(await owner.call('ask',{...ask(chatId),agent:false,text:'Hello'})).session
  await assert.rejects(linked(upload({...turn,...await ordinary()})),{status:404})
  const latest=await ordinary(turn.chatId)
  latest.revision=turn.revision
  assert.equal(latest.hadAgent,true)
  await assert.rejects(linked(request),{status:409})
  assert.equal((await linked(upload(latest))).file.name,request.name)
})

test('completed planner rows with unfinished work or a checkpoint cannot accept imports',async t=>{
  const {hub,owner,turn,linked}=await setup(t)
  const row=hub.sessions.rows.find(r=>r.turnId===turn.turnId)
  const attempt=()=>linked(upload(turn))
  row.agent.resume=true
  await assert.rejects(attempt(),{status:409})
  delete row.agent.resume
  for(const state of ['running','queued','failed','stopped']){
    row.state=state
    await assert.rejects(attempt(),{status:409})
  }
  row.state='complete'
  row.jobId=randomUUID()
  hub.data.jobs.unshift({id:row.jobId,from:owner.id,target:'mac',status:'pending',createdAt:new Date().toISOString()})
  assert.equal(hub.sessions.summary(row).state,'waiting')
  await assert.rejects(attempt(),{status:409})
})

test('a completed follow-up does not hide an older pending receipt in the same chat',async t=>{
  const {turn,owner,pair,linked}=await setup(t)
  const device=await pair('owner','windows')
  const regular=(text,target)=>owner.call('ask',{...ask(turn.chatId),agent:false,text,target})
  const {session,job}=await regular('Note fixture',device.id)
  assert.equal(session.state,'waiting')
  const latest=(await regular('Hello','mac')).session
  latest.revision=turn.revision
  assert.equal(latest.state,'complete')
  await assert.rejects(linked(upload(latest)),{status:409})
  await device.call('jobs/'+job.id+'/resolve',{status:'declined'})
  assert.equal((await linked(upload(latest))).file.name,'notes.md')
})

test('imports require the reviewed settings revision even if the same turn remains complete',async t=>{
  const {agent,turn,owner,linked,scope}=await setup(t)
  const request=upload(turn)
  const {revision,...missing}=request
  await assert.rejects(linked(missing),{status:409})
  agent.invalidate()
  const current=(await owner.call('state')).agent
  assert.equal(current.canImport,true)
  assert.notEqual(current.revision,revision)
  await assert.rejects(linked(request),{status:409})
  assert.deepEqual(await agent.tools.files(scope),[])
  assert.equal((await linked({...request,revision:current.revision})).file.sha256,request.sha256)
})

test('a linked owner can disable Agent in the same workspace while the file write is pending',async t=>{
  const {agent,linked,turn,scope}=await setup(t)
  // Keep settings discovery offline. The permission and storage paths are real.
  agent.describe=async self=>agent.state(self)
  const results=await Promise.allSettled([
    linked(upload(turn)),linked({op:'set',enabled:false,revision:agent.revision})
  ])
  assert.equal(results[0].reason?.status,409)
  assert.equal(results[1].value?.canImport,false)
  assert.deepEqual(await agent.tools.files(scope),[])
  await assert.rejects(linked(upload({...turn,revision:agent.revision})),{status:403})
})

for(const change of ['new turn','forget','remove','expire','settings','disabled','shutdown']){
  test('a queued file cannot commit after '+change,async t=>{
    const {agent,hub,owner,turn,scope,sessions}=await setup(t)
    const pending=agent.handle(owner.id,upload(turn))
    // The write has passed its initial checks and yielded before commit.
    await Promise.resolve()
    let updated
    if(change==='new turn') updated=sessions.ask(owner.id,ask(turn.chatId))
    if(change==='forget') updated=sessions.handle(owner.id,{op:'forget',chatId:turn.chatId})
    if(change==='remove') hub.unpair(owner.id)
    if(change==='expire') hub.clipOwner(owner.id).expiresAt=new Date(0).toISOString()
    if(change==='settings') agent.invalidate()
    if(change==='disabled') hub.data.agentSettings={...agent.settings(),enabled:false}
    if(change==='shutdown') sessions.close()
    await assert.rejects(pending,{status:['remove','expire','disabled'].includes(change)?403:409})
    await updated
    assert.deepEqual(await agent.tools.files(scope),[])
  })
}

test('the last permission check runs after staging and before publication, then cleans up',async t=>{
  const {agent,owner,scope,turn,dir}=await setup(t)
  const pending=agent.handle(owner.id,upload(turn,'First'))
  await assert.rejects(agent.handle(owner.id,upload(turn,'Second','two.md')),{status:409})
  const {file}=await pending
  const root=join(dir,'agent-workspaces')
  const temporary=()=>readdirSync(root).filter(p=>p.endsWith('.tmp'))
  await assert.rejects(agent.tools.importFile(scope,upload(turn,'Second','two.md'),()=>{
    if(temporary().length) throw new Problem(409,'Access changed.')
  }),{status:409})
  assert.deepEqual(temporary(),[])
  assert.deepEqual(await agent.tools.files(scope),[file])
})

// Ephemeral listeners only. Model decisions, screen access and all devices
// are synthetic. The pending actions never reach a native executor.
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {start} from '../hub/server.js'
import {hostStatus} from '../hub/host-status.js'
import {fixture,reading} from './cloud-fixture.js'

const path='/v1/host/status'
const idle={pending:0,sharing:false,linked:false,agent:'off',working:0,waiting:0}
const local=({origin,token})=>async(endpoint='host/status',data)=>{
  const response=await fetch(origin+'/v1/'+endpoint,{method:data?'POST':'GET',body:JSON.stringify(data),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'}})
  assert.equal(response.status,200,endpoint)
  assert.equal(response.headers.get('cache-control'),'no-store')
  return response.json()
}
const bytes=value=>Buffer.byteLength(JSON.stringify(value))

test('host status is a local authenticated GET, unavailable to an authenticated paired browser',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-host-'))
  const app=await start({dir,port:0,lanPort:0,browserOrigin:'loopback',hosts:()=>[],sample:()=>reading,
    token:randomBytes(32).toString('base64url'),instance:null,execute:null,think:null,providerKey:null})
  t.after(()=>{app.close();rmSync(dir,{force:true,recursive:true})})
  const origin='http://127.0.0.1:'+app.port,call=local({origin,token:app.token})
  const auth={authorization:'Bearer '+app.token}
  assert.deepEqual(await call(),idle)
  for(const [options,expected] of [[{},401],[{headers:{authorization:'Bearer invalid'}},401],
    [{headers:{...auth,origin:app.browserURL}},403],
    [{headers:{...auth,'content-type':'application/json'},method:'POST',body:'{}'},404]]){
    const res=await fetch(origin+path,options)
    assert.equal(res.status,expected)
    assert.deepEqual(Object.keys(await res.json()),['error'])
  }
  const {link}=await call('browser/invite',{accountId:'owner'})
  const code=new URLSearchParams(new URL(link).hash.slice(1)).get('join')
  const pair=await fetch(app.browserURL+'/v1/pair',{method:'POST',headers:{origin:app.browserURL,'content-type':'application/json'},
    body:JSON.stringify({code,platform:'web',name:'Private browser',capabilities:[]})})
  assert.equal(pair.status,200)
  const headers={cookie:pair.headers.get('set-cookie').split(';')[0]}
  const peer=await fetch(app.browserURL+'/v1/state',{headers})
  assert.equal((await peer.json()).self,(await pair.json()).deviceId)
  const denied=await fetch(app.browserURL+path,{headers})
  assert.equal(denied.status,404)
  assert.deepEqual(Object.keys(await denied.json()),['error'])
})

// Same aggregate calculation as the original native status poll.
function badges({jobs,agent,assistance,linkedMac}){
  const pending=jobs.filter(j=>j.status==='pending' && j.target==='mac').length
  return {pending:pending+(linkedMac?.pending||0)+Number(assistance.session?.active===false),
    sharing:assistance.session?.active===true,linked:!!linkedMac,
    ...(assistance.available?{screenAccounts:assistance.accounts.length}:{}),
    agent:!agent.enabled?'off':agent.external==null?'ready':agent.external?'external':'local'}
}

test('pending approvals, linked requests, screen sharing and Agent setup agree with the full dashboard',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {hub,cloud}=f,call=local(f),remote=await f.pair()
  const access=cloud.services.assistance
  access.adapter=()=>assert.fail('No screen action expected')
  const check=async(pending,sharing=false)=>{
    const actual=await call()
    assert.deepEqual(actual,{...badges(await call('state')),working:0,waiting:0})
    assert.equal(actual.pending,pending)
    assert.equal(actual.sharing,sharing)
  }
  await check(0)
  const proposal={action:'note',value:'Private text',summary:'Private summary'}
  const incoming=hub.enqueue(remote.id,hub.device('mac',remote.id),'Private request',proposal).job
  hub.enqueue('mac',hub.device(remote.id),'Outgoing',proposal)
  await check(1)
  await call('assist',{op:'access',accountId:'owner',allow:true})
  const {session}=await remote.call('assist',{op:'request',target:'mac'})
  await check(2)
  await call('assist',{op:'approve',id:session.id})
  await check(1,true)
  await call('assist',{op:'stop',id:session.id})
  await call('jobs/'+incoming.id+'/resolve',{status:'declined'})
  await check(0)
  const linked={info:{name:'Private peer',accountName:'Private account',pending:3}}
  for(const external of [undefined,true,false]){
    hub.agent.state=()=>({enabled:true,external,name:'Private model',tools:['privateFixture']})
    const status=hostStatus(hub,access,linked)
    assert.deepEqual(status,{...badges({...await call('state'),linkedMac:linked.info}),working:0,waiting:0})
    assert.equal(status.pending,3)
    assert.equal(status.screenAccounts,1)
  }
})

test('owner Agent work and review are counted separately across portal and local chats, then clear on Stop and shutdown',
  {timeout:8000},async t=>{
  const f=await fixture()
  t.after(f.close)
  const {hub,cloud}=f,call=local(f),browser=await f.pair('owner','web','Private portal'),pc=await f.pair()
  hub.ai.agentModel=()=>({name:'Private provider',enabled:true,local:true,provider:'ollama'})
  hub.ai.agentCompletion=async(_,input,signal)=>{
    if(JSON.parse(input.user).goal==='Clarify a preference')
      return {text:JSON.stringify({tool:'askUser',input:{question:'Which colour do you prefer?'}})}
    if(JSON.parse(input.user).goal==='Draft a private brief')
      return {text:JSON.stringify({tool:'machines.act',input:{command:'Note private contents'}})}
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    return {text:JSON.stringify({tool:'finish',answer:'Private reply'})}
  }
  const ask=(target='mac',text='Plan a private task')=>({target,text,agent:true,background:true,chatId:randomUUID(),turnId:randomUUID()})
  const stop=({chatId,turnId})=>({op:'stop',chatId,turnId})
  const check=async(working,waiting)=>assert.deepEqual(await call(),{...idle,agent:'local',working,waiting})
  const live=ask('mac','Clarify a preference')
  assert.equal((await call('ask',live)).session.agent.handoff.kind,'question')
  await check(0,1)
  await call('sessions',stop(live))
  await check(0,0)
  const proposal=ask(pc.id,'Draft a private brief')
  const {session}=await browser.call('ask',proposal)
  assert(session.agent.pending)
  await check(0,1)
  const current=ask(),queued=ask()
  assert.equal((await call('ask',current)).session.state,'running')
  assert.equal((await browser.call('ask',queued)).session.state,'queued')
  await check(2,1)
  const {job}=await hub.approveOwn(browser.id,session.agent.pending)
  assert(job.approvedUntil>Date.now())
  await check(3,0)
  job.approvedUntil=Date.now()-1
  await check(2,1)
  await browser.call('sessions',stop(proposal))
  await check(2,0)
  await browser.call('sessions',stop(queued))
  await call('sessions',stop(current))
  await check(0,0)
  assert.equal((await browser.call('ask',ask())).session.state,'running')
  await check(1,0)
  hub.sessions.close()
  assert.deepEqual(hostStatus(hub,cloud.services.assistance,{info:null}),{...idle,agent:'local'})
})

test('ordinary chats, member activity, cancelled turns and expired browser access do not inflate Agent counts',async t=>{
  const f=await fixture()
  t.after(f.close)
  const {hub}=f,call=local(f)
  const owner=await f.pair('owner','web')
  const {account}=hub.manage({op:'create',name:'Private member'})
  const member=await f.pair(account.id,'web')
  // Simulate a snapshot taken during cancellation, before worker cleanup.
  function seed(fields){
    const row={self:'mac',account:'owner',chatId:randomUUID(),turnId:randomUUID(),state:'running',
      target:'mac',agent:{steps:[],files:[]},...fields}
    const controller=new AbortController()
    hub.sessions.rows.push(row)
    hub.sessions.active.set(row,controller)
    return controller
  }
  seed({agent:undefined})
  seed({self:member.id,account:account.id})
  seed({state:'complete'})
  seed({state:'queued'}).abort()
  const active=seed({self:owner.id})
  assert.deepEqual(await call(),{...idle,working:1})
  hub.clipOwner(owner.id).expiresAt=new Date(0).toISOString()
  assert.deepEqual(await call(),idle)
  assert(active.signal.aborted)
})

test('large private histories do not affect the size or contents of a host poll',async t=>{
  const f=await fixture()
  t.after(f.close)
  const call=local(f),{hub}=f
  const before=await call()
  const text='Private fixture body '.repeat(72)
  hub.data.notes=Array.from({length:100},()=>({id:randomUUID(),text}))
  hub.data.jobs=Array.from({length:100},()=>({id:randomUUID(),target:'mac',from:'mac',status:'done',
    action:'note',text,summary:'Private request',value:text,result:'Private receipt'}))
  const full=bytes(await call('state'))
  t.mock.method(hub,'state',()=>assert.fail('Status should not assemble a full workspace'))
  const after=await call(),small=bytes(after)
  assert.deepEqual(after,idle)
  assert.deepEqual(after,before)
  assert(full>400000 && small<180)
  t.diagnostic('Synthetic dashboard '+full.toLocaleString('en-US')+' bytes, host status '+small+' bytes ('+
    (100*(1-small/full)).toFixed(2)+'% smaller)')
})

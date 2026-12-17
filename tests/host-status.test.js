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
import {LinkedMac} from '../hub/linked.js'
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
  const headers=await pairBrowser(app,call)
  for(const asset of ['metrics.js','usage-report.js'])
    assert.equal((await fetch(app.browserURL+'/'+asset,{headers})).status,200)
  const denied=await fetch(app.browserURL+path,{headers})
  assert.equal(denied.status,404)
  assert.deepEqual(Object.keys(await denied.json()),['error'])
  assert.equal((await fetch(origin+'/v1/host/permissions',{headers:auth})).status,403)
})

async function pairBrowser(app,call) {
  const {link}=await call('browser/invite',{accountId:'owner'})
  const code=new URLSearchParams(new URL(link).hash.slice(1)).get('join')
  const pair=await fetch(app.browserURL+'/v1/pair',{method:'POST',headers:{origin:app.browserURL,'content-type':'application/json'},
    body:JSON.stringify({code,platform:'web',name:'Private browser',capabilities:[]})})
  assert.equal(pair.status,200)
  const headers={cookie:pair.headers.get('set-cookie').split(';')[0]}
  const peer=await fetch(app.browserURL+'/v1/state',{headers})
  assert.equal((await peer.json()).self,(await pair.json()).deviceId)
  return headers
}

test('display inventory and permission warnings follow an owner Mac heartbeat to the portal without extra probes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-display-'))
  const permissionsProof=randomUUID(),token=randomUUID()
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],hostPlatform:'macos',sample:()=>reading,
    token,instance:randomUUID(),permissionsProof,execute:null,think:null,providerKey:null})
  t.after(()=>{app.close();rmSync(dir,{force:true,recursive:true})})
  const origin='http://127.0.0.1:'+app.port,call=local({origin,token})
  const pulse=async(value,proof=permissionsProof,review)=>{
    const response=await fetch(origin+path,{headers:{authorization:'Bearer '+token,'X-Luma-Host':proof,
      'X-Luma-Virtual-Display':value,...(review && {'X-Luma-Mac-Permission-Review':review})}})
    assert.equal(response.status,200)
    const status=await response.json()
    assert.equal('virtualDisplay' in status || 'macPermissionReview' in status,false)
  }
  const read=async()=> (await call('state')).pool.machines[0]
  await pulse('1-auto',randomUUID(),'both')
  assert.equal((await read()).virtualDisplay,undefined)
  assert.equal((await read()).macPermissionReview,undefined)
  const cloud=await fixture()
  t.after(cloud.close)
  const paired=await cloud.pair('owner','macos','Studio'),portal=await cloud.pair('owner','web')
  const mac=new LinkedMac(dir,app.hub)
  mac.link={connected:true,info:{id:paired.id},call:paired.call}
  for(const [value,expected] of [['0-auto',{count:0,automatic:true}],['1-auto',{count:1,automatic:true}],
    ['0-manual',{count:0,automatic:false}],['unsupported',undefined],['2-auto',undefined]]){
    await pulse(value)
    assert.deepEqual((await read()).virtualDisplay,expected)
    await mac.poll()
    const state=await portal.call('state')
    const report=state.pool.machines.find(d=>d.id===paired.id)
    assert.deepEqual(report.virtualDisplay,expected)
    assert.equal(report.metrics.cores,reading.cores)
  }
  for(const [value,expected] of [['input','input'],['reviewed',undefined],['helper','helper'],['unknown',undefined]]){
    await pulse('unsupported',permissionsProof,value)
    assert.equal((await read()).macPermissionReview,expected)
    await mac.poll()
    const state=await portal.call('state',{snapshotV1:{}})
    assert.equal(state.pool.machines.find(d=>d.id===paired.id).macPermissionReview,expected)
  }
  // A Mac paired as another account's member must not send any warning upstream.
  const guest=cloud.hub.manage({op:'create',name:'Member'}).account.id
  const member=await cloud.pair(guest,'macos','Member Mac'),reports=[]
  const client=new LinkedMac(dir,app.hub)
  client.link={connected:true,info:{id:member.id},call:(path,data)=>{
    if(path==='resources') reports.push(data)
    return member.call(path,data)
  }}
  await pulse('1-auto',permissionsProof,'both')
  await client.poll()
  assert.equal(reports.length,1)
  assert.equal('macPermissionReview' in reports[0] || 'virtualDisplay' in reports[0],false)
  assert.deepEqual(app.hub.data.jobs,[])
  assert.deepEqual(cloud.hub.data.jobs,[])
})

test('Mac permission probes require the native launch proof, validate all flags, and preflight each approval',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-mac-flags-'))
  const permissionsProof=randomUUID(),token=randomUUID(),instance=randomUUID(),calls=[]
  const ready={screenRecording:true,accessibility:true,postEvent:true}
  let result=ready
  const execute=async(payload,args,signal)=>{
    calls.push({payload,args})
    if(result instanceof Error) throw result
    return typeof result==='function'?result(signal):result
  }
  const app=await start({dir,port:0,lanPort:0,browserOrigin:'loopback',hosts:()=>[],sample:()=>reading,
    hostPlatform:'macos',token,instance,permissionsProof,execute,think:null,providerKey:null,catalog:{apps:[],browsers:[]}})
  t.after(()=>{app.close();rmSync(dir,{force:true,recursive:true})})
  const origin='http://127.0.0.1:'+app.port,call=local({origin,token}),endpoint='/v1/host/permissions'
  const headers={authorization:'Bearer '+token+'.'+permissionsProof}
  const read=()=>fetch(origin+endpoint,{headers})
  const peer=await pairBrowser(app,call)
  for(const authorization of [undefined,'Bearer '+token,'Bearer '+token+'.'+instance,'Bearer '+permissionsProof]){
    const res=await fetch(origin+endpoint,{headers:authorization?{authorization}:{}})
    assert.equal(res.status,403)
  }
  assert.equal((await fetch(origin+endpoint,{headers:{...headers,origin}})).status,403)
  assert.equal((await fetch(origin+endpoint,{method:'POST',headers})).status,405)
  assert.equal((await fetch(app.browserURL+endpoint,{headers:peer})).status,404)
  assert.equal((await fetch(app.browserURL+endpoint,{headers:{...peer,...headers}})).status,404)
  assert.equal('screenRecording' in await call(),false)
  assert.deepEqual(calls,[])
  result={...ready,postEvent:false}
  const res=await read()
  assert.equal(res.headers.get('cache-control'),'no-store')
  assert.deepEqual(await res.json(),result)
  for(result of [null,{},[true,true,true],{...ready,screenRecording:1},{...ready,postEvent:'true'},
    {screenRecording:true,postEvent:true},{...ready,diagnostic:'private'},new Error('private')]){
    const bad=await read()
    assert.equal(bad.status,503)
    assert.deepEqual(await bad.json(),{error:'Could not verify Mac permissions.'})
  }
  const screen=app.hub.assistance
  const id=app.hub.pair({name:'Test device',platform:'windows',code:app.hub.createInvite('owner').code,capabilities:['note']}).deviceId
  await screen.handle('mac',{op:'access',accountId:'owner',allow:true})
  async function approve(){
    const {session}=await screen.handle(id,{op:'request',target:'mac'})
    return screen.handle('mac',{op:'approve',id:session.id})
  }
  for(const key of Object.keys(ready)){
    result={...ready,[key]:false}
    await assert.rejects(approve(),{status:409})
    assert.equal(screen.status(id).session.permissionRequired,true)
    assert.equal(screen.status(id).session.active,false)
    await screen.handle('mac',{op:'stop'})
  }
  result=ready
  assert.equal((await approve()).session.active,true)
  await screen.handle('mac',{op:'stop'})
  const pending=Promise.withResolvers()
  result=signal=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>resolve(ready),{once:true})
    pending.resolve()
  })
  const opening=approve()
  await pending.promise
  await screen.handle('mac',{op:'stop'})
  await assert.rejects(opening,{status:409})
  assert.equal(screen.status(id).session,null)
  for(const probe of calls) assert.deepEqual(probe,{args:['--permissions'],payload:{}})
})

test('Mac display preparation requires the exact native session and fresh grants without starting or extending sharing',
  {timeout:8000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-display-ready-'))
  const token=randomUUID(),permissionsProof=randomUUID(),instance=randomUUID()
  const all={screenRecording:true,accessibility:true,postEvent:true},calls=[]
  let probe=()=>all
  const app=await start({dir,port:0,lanPort:0,hostPlatform:'macos',browserOrigin:'loopback',hosts:()=>[],sample:()=>reading,
    token,instance,permissionsProof,catalog:{apps:[],browsers:[]},providerKey:null,think:null,
    execute:async(payload,args,signal)=>{calls.push([payload,args]);return probe(signal)}})
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const {hub}=app,screen=hub.assistance
  const origin='http://127.0.0.1:'+app.port,endpoint='/v1/host/display-ready'
  const peer=await pairBrowser(app,local({origin,token}))
  const authorization='Bearer '+token+'.'+permissionsProof
  const post=(data,headers={},base=origin)=>fetch(base+endpoint,{method:'POST',
    headers:{authorization,'content-type':'application/json',...headers},body:JSON.stringify(data)})
  const pair=()=>hub.pair({name:'Device',platform:'windows',code:hub.createInvite().code,capabilities:['note']}).deviceId
  const deviceId=pair(),ordinary=pair()
  const trust=enabled=>screen.setTrust({deviceId,enabled,agent:false})
  const request=async sender=>(await screen.handle(sender,{op:'request',target:'mac'})).session
  trust(true)
  const {id}=await request(ordinary)
  assert.equal((await post({id})).status,403)
  assert.equal(calls.length,0)
  await screen.handle('mac',{op:'approve',id})
  const host=screen.session.host,viewer=screen.session.viewer
  assert.deepEqual(await (await post({id})).json(),{ok:true,id})
  assert.equal(screen.session.host,host)
  assert.equal(screen.session.viewer,viewer)
  screen.stop()
  const active=await request(deviceId),data={id:active.id}
  const count=calls.length
  for(const headers of [{origin},{authorization:'Bearer '+token},{authorization:'Bearer '+token+'.'+instance}])
    assert.equal((await post(data,headers)).status,403)
  assert.equal((await post(data,{...peer,origin:app.browserURL},app.browserURL)).status,404)
  assert.equal((await fetch(origin+endpoint,{headers:{authorization}})).status,405)
  assert.equal((await post({id})).status,403)
  for(const body of [{}, {...data,agent:true},{id:1},{id:'wrong'}]) assert.equal((await post(body)).status,400)
  assert.equal(calls.length,count)
  const ready=await post(data)
  assert.equal(ready.headers.get('cache-control'),'no-store')
  assert.deepEqual(await ready.json(),{ok:true,...data})
  assert.equal(screen.session.active,false)
  assert.equal(screen.session.host,undefined)
  assert.equal(screen.session.agent,false)
  await assert.rejects(screen.handle(deviceId,{op:'frame',...data}),{status:403})
  for(const key of Object.keys(all)){
    probe=()=>({...all,[key]:false})
    assert.equal((await post(data)).status,409)
    assert.equal(screen.session.active,false)
  }
  screen.stop()
  const denied=await request(deviceId)
  assert.equal(denied.permissionRequired,true)
  probe=()=>all
  assert.equal((await post({id:denied.id})).status,403)
  screen.stop()
  const checking=Promise.withResolvers(),grants=Promise.withResolvers()
  probe=()=>{checking.resolve();return grants.promise}
  const pending=request(deviceId)
  await checking.promise
  assert.equal((await post({id:screen.session.id})).status,403)
  grants.resolve(all)
  const trusted=await pending
  const entered=Promise.withResolvers(),later=Promise.withResolvers()
  probe=signal=>{entered.resolve(signal);return later.promise}
  const check=post({id:trusted.id})
  const signal=await entered.promise
  trust(false)
  assert(signal.aborted)
  const replacement=await request(ordinary)
  later.resolve(all)
  assert.equal((await check).status,403)
  assert.equal(screen.session.id,replacement.id)
  assert.equal(screen.session.active,false)
  screen.stop()
  // An active remote viewer must never prepare the local display.
  const announcement={op:'host',instance:randomUUID(),enabled:true}
  await screen.handle(ordinary,announcement)
  const {session:outbound}=await screen.handle('mac',{op:'request',target:ordinary})
  const poll=screen.handle(ordinary,{...announcement,id:outbound.id,active:true,until:Date.now()+60000})
  assert.equal(screen.session.active,true)
  const before=calls.length
  assert.equal((await post({id:outbound.id})).status,403)
  assert.equal(calls.length,before)
  screen.stop()
  await poll
  for(const call of calls) assert.deepEqual(call,[{},['--permissions']])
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

test('a signed-in owner workspace reconnects over the encrypted relay after one native confirmation',async t=>{
  const permissionsProof=randomUUID()
  const f=await fixture({hostPlatform:'macos',instance:randomUUID(),permissionsProof,
    execute:async(_,args)=>{
      assert.deepEqual(args,['--permissions'])
      return {screenRecording:true,accessibility:true,postEvent:true}
    }})
  t.after(f.close)
  const native=local({...f,token:f.token+'.'+permissionsProof})
  const web=await f.pair('owner','web'),other=await f.pair('owner','web')
  f.hub.data.cloud.machineId=randomUUID().replaceAll('-','')
  assert.equal(f.cloud.workspace.run(f.hub.clipOwner(web.id),{op:'bind',pool:randomUUID().replaceAll('-',''),
    access:randomBytes(64).toString('base64url')}).status,200)
  const request=async viewer=>(await viewer.call('assist',{op:'request',target:'mac'})).session
  await f.hub.assistance.handle('mac',{op:'access',accountId:'owner',allow:true})
  const first=await request(web)
  assert.equal(first.active,false)
  assert.equal(first.connecting,undefined)
  const {devices}=await native('host/trust')
  assert.deepEqual(devices.map(d=>[d.id,d.requestId]),[[web.id,first.id]])
  await native('host/trust',{deviceId:web.id,enabled:true,agent:true,requestId:first.id})
  await native('host/indicator',{id:first.id})
  const screen=async()=>(await web.call('state')).assistance
  assert.equal((await screen()).session.agent,true)
  await web.call('assist',{op:'stop',id:first.id})
  assert.equal((await screen()).targets.find(t=>t.id==='mac').trusted,true)
  const again=await request(web)
  assert.equal(again.connecting,true)
  assert.equal(again.active,false)
  await native('host/indicator',{id:again.id})
  assert.equal((await screen()).session.active,true)
  await web.call('assist',{op:'stop',id:again.id})
  const pending=await request(other)
  assert.equal(pending.connecting,undefined)
  assert.equal(f.hub.assistance.status('mac').session.canRemember,undefined)
  await other.call('assist',{op:'stop',id:pending.id})
  f.hub.unpair(web.id)
  assert.equal((await native('host/trust')).devices.length,0)
})

test('full control needs local native confirmation for an exact existing pairing and an active stop indicator',async t=>{
  let granted=true
  const dir=mkdtempSync(join(tmpdir(),'luma-trust-'))
  const permissionsProof=randomUUID(),token=randomUUID(),instance=randomUUID()
  const app=await start({dir,port:0,hostPlatform:'macos',hosts:()=>[],token,instance,permissionsProof,
    execute:async(_,args)=>{
      assert.deepEqual(args,['--permissions'])
      return {screenRecording:granted,accessibility:true,postEvent:true}
    },think:null,providerKey:null,catalog:{apps:[],browsers:[]}})
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const host='http://127.0.0.1:'+app.port+'/v1/host/'
  const {hub}=app,screen=hub.assistance
  const pair=()=>hub.pair({name:'Desktop',platform:'windows',code:hub.createInvite().code,capabilities:['note']}).deviceId
  const deviceId=pair(),other=pair()
  const native=async(name,payload,proof=permissionsProof)=>fetch(host+name,{
    method:payload?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+token+(proof?'.'+proof:'')},
    body:payload && JSON.stringify(payload)})
  const change={deviceId,enabled:true,agent:false}
  assert.equal((await native('trust',change,'')).status,403)
  assert.equal((await native('trust',change)).status,200)
  const request=async from=>(await screen.handle(from,{op:'request',target:'mac'})).session
  assert.equal(screen.status(deviceId).targets[0].trusted,true)
  assert.equal(screen.status(other).targets[0].trusted,false)
  const first=await request(other)
  assert.equal(first.connecting,undefined)
  assert.equal(first.active,false)
  const status=async proof=>fetch(host+'status',{headers:{authorization:'Bearer '+token,...(proof?{'x-luma-host':permissionsProof}:{})}}).then(r=>r.json())
  assert.equal((await status(false)).screenPaired,undefined)
  assert.equal((await status(true)).screenPaired,true)
  assert.equal((await status(false)).screenRequest,undefined)
  assert.equal((await status(true)).screenRequest,first.id)
  assert.equal((await native('indicator',{id:first.id})).status,403)
  assert.equal(screen.status('mac').session.canRemember,true)
  assert.equal(screen.status(other).session.canRemember,undefined)
  const pending=await (await native('trust')).json()
  assert.equal(pending.devices.find(d=>d.id===other).requestId,first.id)
  const remember={deviceId:other,enabled:true,agent:true,requestId:first.id}
  assert.equal((await native('trust',{...remember,deviceId})).status,409)
  assert.equal((await native('trust',{...remember,requestId:randomUUID()})).status,409)
  assert.equal((await native('trust',remember)).status,200)
  assert.equal((await status(true)).pending,0)
  assert.equal((await status(true)).trustedSession,first.id)
  assert.equal(screen.session.active,false)
  assert.equal((await native('indicator',{id:first.id})).status,200)
  assert.equal(screen.session.agent,true)
  screen.stop()
  const repeat=await request(other)
  assert.equal(repeat.connecting,true)
  assert.equal((await native('indicator',{id:repeat.id})).status,200)
  assert.equal(screen.session.agent,true)
  assert.equal((await native('trust',{deviceId:other,enabled:false,agent:false})).status,200)
  assert.equal(screen.session,null)
  assert.equal((await native('trust',remember)).status,409)
  assert.equal(screen.trusted(other),false)
  granted=false
  const unavailable=await request(deviceId)
  assert.equal(unavailable.permissionRequired,true)
  assert.equal(screen.status("mac").session.canRemember,undefined)
  assert.equal(unavailable.active,false)
  const waiting=await status(true)
  assert.equal(waiting.trustedSession,undefined)
  assert.equal(waiting.screenRequest,undefined)
  assert.equal(waiting.pending,0)
  assert.equal(unavailable.resumesAfterPermissions,true)
  assert.equal((await native('indicator',{id:unavailable.id})).status,403)
  granted=true
  screen.session.permissionCheckedAt=screen.now()-2000
  assert.equal((await status(true)).trustedSession,unavailable.id)
  await assert.rejects(screen.handle('mac',{op:'approve',id:unavailable.id}),{status:403})
  assert.equal((await native('indicator',{id:unavailable.id})).status,200)
  assert.equal(screen.status(deviceId).session.active,true)
  assert.equal(screen.status(deviceId).session.permissionRequired,undefined)
  assert.equal((await status(true)).trustedSession,unavailable.id)
  assert.equal((await status(false)).trustedSession,undefined)
  assert.equal((await native('indicator',{id:unavailable.id})).status,200)
  screen.stop()
  const {id}=await request(deviceId)
  await assert.rejects(screen.handle('mac',{op:'approve',id}),{status:403})
  assert.equal((await native('indicator',{id},'')).status,403)
  assert.equal((await native('indicator',{id})).status,200)
  assert.equal(screen.session.active,true)
  assert.equal(screen.session.agent,false)
  screen.session.host-=10000
  assert.equal(screen.status(deviceId).session,null)
  const again=await request(deviceId)
  assert.equal(again.connecting,true)
  assert.equal((await native('indicator',{id:again.id})).status,200)
  await screen.handle('mac',{op:'access',accountId:'owner',allow:false})
  assert.equal(screen.session,null)
  assert.equal((await status(true)).screenPaired,false)
  await screen.handle('mac',{op:'access',accountId:'owner',allow:true})
  assert.equal((await status(true)).screenPaired,true)
  assert.equal(screen.trusted(deviceId),false)
  const before=(await status(true)).screenAccounts
  hub.unpair(other)
  assert.equal((await status(true)).screenPaired,true)
  hub.unpair(deviceId)
  const last=await status(true)
  assert.equal(last.screenAccounts,before)
  assert.equal(last.screenPaired,false)
  pair()
  assert.equal((await status(true)).screenPaired,true)
})

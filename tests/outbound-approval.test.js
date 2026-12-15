// Only loopback listeners, temporary hubs and synthetic paired devices.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import https from 'node:https'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {Hub} from '../hub/core.js'
import {LinkedMac} from '../hub/linked.js'
import {validate} from '../hub/planner.js'
import {start} from '../hub/server.js'

const mac={platform:'macos',name:'Studio Mac',capabilities:['note','timer','launch','shortcut'],
  catalog:{apps:['Calendar'],browsers:[]}}
const path=id=>'jobs/'+id+'/approve'
async function setup(t,browser=false){
  const dir=mkdtempSync(join(tmpdir(),'luma-outbound-'))
  let app
  t.after(()=>{app?.close();rmSync(dir,{recursive:true,force:true})})
  app=await start({dir,port:0,lanPort:0,hosts:()=>[{name:'Test',host:'127.0.0.1'}],
    hostPlatform:'macos',browserOrigin:browser?'loopback':undefined,token:randomUUID(),instance:null,
    execute:null,think:null,providerKey:null,sample:null})
  const {hub}=app
  const pair=(account='owner')=>hub.pair({...mac,code:hub.createInvite(account).code}).deviceId
  const target=pair()
  const propose=(from='mac',to=target,action='note',value='Review this note')=>{
    const d=hub.device(to,from)
    const proposal=validate(action,value,d)
    assert.equal(proposal.action,action)
    return hub.enqueue(from,d,'Synthetic proposed action',proposal).job
  }
  async function local(route,status=200,body,headers={}){
    const result=await fetch('http://127.0.0.1:'+app.port+'/v1/'+route,{
      method:body===undefined?'GET':'POST',body,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+app.token,...headers}})
    assert.equal(result.status,status,route+' returned '+result.status)
    assert.equal(result.headers.get('content-type'),'application/json')
    return result.json()
  }
  const approve=(job,status=200,body='{}',headers)=>local(path(job.id),status,body,headers)
  const view=async job=>(await local('state')).jobs.find(j=>j.id===job.id)
  return {app,hub,dir,target,pair,propose,local,approve,view}
}

test('an approved proposal stays pending until the second Mac claims it and sends a receipt',async t=>{
  const {hub,dir,target,propose,approve,view}=await setup(t)
  const value='Studio handoff\n'+'Planning · '.repeat(140)+'Final line'
  const job=propose('mac',target,'note',value)
  const review=await view(job)
  assert.equal(review.canReview,true)
  assert.equal(review.value,value)
  assert.equal(job.canReview,undefined)
  assert.equal(hub.state(target).jobs[0].canReview,undefined)

  const folder=join(dir,'second')
  mkdirSync(folder)
  const second=new Hub(folder,{hostPlatform:'macos'})
  const client=new LinkedMac(folder,second)
  const claims=[]
  client.link={connected:true,info:{id:target},async call(route,data){
    if(route==='state') return structuredClone(hub.state(target))
    assert.equal(route,'jobs/'+job.id+'/resolve')
    claims.push(data.status)
    return structuredClone(await hub.resolve(target,job.id,data))
  }}
  await client.poll()
  assert.deepEqual(claims,[])
  const approved=await approve(job,200,' { } ',{'Content-Type':'application/json; charset=utf-8'})
  assert.equal(approved.job.status,'pending')
  assert.equal(approved.job.value,value)
  assert.equal(approved.job.target,target)
  assert.equal(approved.job.accountRun,true)
  assert(approved.job.approvedUntil>Date.now())
  assert.equal((await view(job)).canReview,undefined)
  await approve(job,409)
  assert.deepEqual(second.data.notes,[])
  await Promise.all([client.poll(),client.poll()])
  await client.poll()
  assert.deepEqual(claims,['running','done'])
  assert.deepEqual(second.data.notes.map(n=>n.text),[value])
  assert.deepEqual(hub.data.notes,[])
  assert.equal((await view(job)).status,'done')
  await approve(job,409)
})

test('the local route requires a signed-in dashboard, the exact URL and an empty JSON object',async t=>{
  const {local,propose,approve,view}=await setup(t)
  const job=propose()
  await local(path(job.id),404)
  await local(path(job.id)+'?target=mac',404,'{}')
  await approve(job,401,'{}',{Authorization:''})
  await approve(job,403,'{}',{Origin:'https://example.invalid'})
  for(const type of ['text/plain','application/json-patch+json'])
    await approve(job,415,'{}',{'Content-Type':type})
  for(const body of ['',']','[]','null','true','{"target":"mac"}','{"value":"Different note"}',
    '{"action":"note"}','{"id":null}','{"__proto__":{}}','{"outboundOnly":false}'])
    await approve(job,400,body)
  assert.equal((await view(job)).canReview,true)
  assert.equal(job.approvedUntil,undefined)
  assert.equal(job.value,'Review this note')
})

test('local approval excludes self, incoming, other senders, shared devices and sensitive actions',async t=>{
  const {hub,target,pair,propose,approve,view}=await setup(t)
  const account=hub.manage({op:'create',name:'Gallery'}).account.id
  const shared=pair(account),other=pair()
  hub.share(shared,{deviceId:shared,accountId:'owner',capabilities:['note']})
  const outgoing=propose('mac',shared)
  for(const [job,status] of [[propose('mac','mac'),404],[propose(target,'mac'),404],
    [propose(other,target),404],[outgoing,403],[propose('mac',target,'shortcut','Morning'),403]]){
    assert.equal((await view(job))?.canReview,undefined)
    await approve(job,status)
    assert.equal(job.status,'pending')
    assert.equal(job.approvedUntil,undefined)
  }
  hub.share(shared,{deviceId:shared,accountId:'owner',capabilities:[]})
  assert.equal(outgoing.status,'cancelled')
  await approve(outgoing,409)
  assert.deepEqual(hub.data.notes,[])
})

test('lost capability, offline device, stale destination, expiry and unpair all fail closed',async t=>{
  const {hub,target,pair,propose,approve,view}=await setup(t)
  const job=propose()
  assert.equal((await view(job)).canReview,true)
  hub.seen.delete(target)
  await approve(job,403)
  assert.equal((await view(job)).canReview,undefined)
  hub.seen.set(target,Date.now())
  const peer=hub.clipOwner(target)
  peer.capabilities=peer.capabilities.filter(c=>c!=='note')
  assert.equal((await view(job)).canReview,undefined)
  await approve(job,403)
  peer.capabilities.push('note')
  hub.destination('mac',{action:'note',target})
  hub.seen.delete(target)
  assert.equal((await view(job)).canReview,undefined)
  await approve(job,409)
  hub.seen.set(target,Date.now())
  assert.equal((await view(job)).canReview,true)
  hub.destination('mac',{action:'note',target:pair()})
  await approve(job,409)
  hub.destination('mac',{action:'note',target:''})
  const expired=propose()
  expired.createdAt=new Date(0).toISOString()
  await approve(expired,409)
  assert.equal(expired.status,'expired')
  const removed=propose()
  hub.unpair(target)
  await approve(removed,409)
  assert.equal((await view(removed)).canReview,undefined)
})

test('portal review still belongs only to the originating web sender and rechecks the target',async t=>{
  const {app,hub,target,propose,approve}=await setup(t)
  const invite=hub.createInvite()
  invite.browser=true
  const {deviceId:web}=hub.pair({code:invite.code,platform:'web',name:'Portal',capabilities:[]},true)
  const job=propose(web,target)
  const call=op=>app.cloud.handle(web,{op,data:{},id:job.id})
  assert.equal(hub.state(web).jobs[0].canReview,undefined)
  assert.equal(call('state').jobs[0].canReview,true)
  await approve(job,404)
  hub.seen.delete(target)
  assert.equal(call('state').jobs[0].canReview,undefined)
  assert.throws(()=>call('approve'),{status:403})
  hub.seen.set(target,Date.now())
  assert.equal((await call('approve')).job.status,'pending')
  assert.equal(call('state').jobs[0].canReview,undefined)
})

test('paired browser and native listeners do not expose outbound approval, even to the sender',async t=>{
  const {app,dir,local,hub,target,propose}=await setup(t,true)
  const origin=app.browserURL
  const invite=await local('browser/invite',200,'{}')
  const code=new URLSearchParams(new URL(invite.link).hash.slice(1)).get('join')
  const headers={Origin:origin,'Content-Type':'application/json'}
  const web=await fetch(origin+'/v1/pair',{method:'POST',headers,
    body:JSON.stringify({name:'Browser',platform:'web',capabilities:[],code})})
  assert.equal(web.status,200)
  const fromWeb=propose((await web.json()).deviceId,target)
  const denied=await fetch(origin+'/v1/'+path(fromWeb.id),{method:'POST',body:'{}',
    headers:{...headers,Cookie:web.headers.get('set-cookie').split(';')[0]}})
  assert.equal(denied.status,404)
  await denied.json()

  const network=new URL((await local('invite',200,'{}')).link).searchParams
  const native=hub.pair({...mac,code:network.get('code')})
  const fromNative=propose(native.deviceId,target)
  const url=new URL('/v1/'+path(fromNative.id),network.get('url'))
  assert.equal(url.hostname,'127.0.0.1')
  const status=await new Promise((resolve,reject)=>{
    const req=https.request(url,{method:'POST',agent:false,ca:readFileSync(join(dir,'hub.pem')),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+native.token}},res=>{
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error',reject)
    req.end('{}')
  })
  assert.equal(status,404)
  for(const job of [fromNative,fromWeb]) assert.equal(job.approvedUntil,undefined)
})

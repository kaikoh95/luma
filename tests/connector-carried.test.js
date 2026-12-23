// The connector's carried word: data and one pure queue. Only loopback listeners, temporary hubs and synthetic devices.
import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {start} from '../hub/server.js'

// Loaded inside the tests, so that the refusal test below does not depend on the new file.
const load=()=>import('../hub/connector-carried.js')

test('a read finds its place while work waits, the sixth place is for control only, sizes and budgets at their edge',async()=>{
  const {createCarried}=await load()
  const call=(id,more)=>({id,connection:'connection-a',pairing:'pairing-a',class:'work',bytes:0,at:0,...more})
  const full={ok:false,code:'busy'},over={ok:false,code:'limit_reached'},bad={ok:false,code:'invalid_input'}

  const queue=createCarried()
  for(let n=1;n<=4;n++) assert.deepEqual(queue.take(call('work-'+n)),{ok:true,place:n})
  assert.deepEqual(queue.take(call('read-1',{class:'read'})),{ok:true,place:5})
  assert.deepEqual(queue.take(call('work-5')),full)
  assert.deepEqual(queue.take(call('read-2',{class:'read'})),full)
  assert.deepEqual(queue.take(call('stop-1',{class:'control'})),{ok:true,place:6})
  assert.deepEqual(queue.take(call('stop-2',{class:'control'})),full)
  assert.deepEqual(queue.take(call('read-1',{class:'read'})),{ok:true,place:5})
  assert.deepEqual(queue.waiting(),{read:1,work:4,control:1})
  for(const id of ['work-3','work-2','unknown']) queue.done({pairing:'pairing-a',id})
  assert.deepEqual(queue.waiting(),{read:1,work:2,control:1})
  assert.deepEqual(queue.take(call('work-5')),{ok:true,place:2})

  const controls=createCarried()
  for(let n=1;n<=6;n++) assert.deepEqual(controls.take(call('stop-'+n,{class:'control'})),{ok:true,place:n})
  assert.deepEqual(controls.take(call('read-1',{class:'read'})),full)

  const sizes=createCarried()
  // A named action, another action and no action, each at its edge.
  for(const [id,action,most,place] of [['named','files.write',65536,1],['other','notes.read',16384,2],['none',undefined,16384,3]]){
    assert.deepEqual(sizes.take(call(id+'-over',{action,bytes:most+1})),bad,id)
    assert.deepEqual(sizes.take(call(id,{action,bytes:most})),{ok:true,place},id)
  }
  for(const more of [{bytes:-1},{bytes:1.5},{at:-1},{at:0.5},{class:'owner'},{id:''},{id:7},
    {connection:''},{pairing:undefined}]) assert.deepEqual(sizes.take(call('bad',more)),bad,JSON.stringify(more))
  assert.deepEqual(sizes.waiting(),{read:0,work:3,control:0})

  const budget=createCarried()
  let n=0
  const spend=more=>{
    const id='call-'+n++
    const answer=budget.take(call(id,more))
    budget.done({pairing:more?.pairing??'pairing-a',id})
    return answer
  }
  // A busy answer and a repeat of a held id cost nothing.
  for(let i=0;i<5;i++) budget.take(call('held-'+i,{pairing:'pairing-b'}))
  for(let i=0;i<30;i++){
    assert.deepEqual(budget.take(call('held-0',{pairing:'pairing-b'})),{ok:true,place:1})
    assert.deepEqual(budget.take(call('refused-'+i,{pairing:'pairing-b'})),full)
  }
  for(let i=0;i<5;i++) budget.done({pairing:'pairing-b',id:'held-'+i})
  for(let i=0;i<15;i++) assert.equal(spend({pairing:'pairing-b'}).ok,true)
  assert.deepEqual(spend({pairing:'pairing-b'}),over)

  for(let i=0;i<20;i++) assert.equal(spend().ok,true)
  assert.deepEqual(spend({at:59999}),over)
  for(let i=0;i<20;i++) assert.equal(spend({connection:'connection-b'}).ok,true)
  for(let i=0;i<10;i++) assert.equal(spend({connection:'connection-c'}).ok,true)
  assert.deepEqual(spend({connection:'connection-c',at:59999}),over)
  assert.deepEqual(spend({at:60000}),{ok:true,place:1})
})

test('the same id under two pairings is two calls, each with its own place, budget and done',async()=>{
  const {createCarried}=await load()
  const queue=createCarried()
  const call=pairing=>({id:'same',connection:'connection-a',pairing,class:'work',bytes:0,at:0})
  assert.deepEqual(queue.take(call('pairing-a')),{ok:true,place:1})
  assert.deepEqual(queue.take(call('pairing-b')),{ok:true,place:2})
  assert.deepEqual(queue.take(call('pairing-b')),{ok:true,place:2})
  queue.done({pairing:'pairing-b',id:'same'})
  assert.deepEqual(queue.waiting(),{read:0,work:1,control:0})
  assert.deepEqual(queue.take(call('pairing-a')),{ok:true,place:1})
  // The other pairing's call spent a budget of its own: 19 more of its 20 are left.
  for(let n=0;n<19;n++) {
    const id='more-'+n
    assert.equal(queue.take({...call('pairing-b'),id}).ok,true,id)
    queue.done({pairing:'pairing-b',id})
  }
  assert.deepEqual(queue.take({...call('pairing-b'),id:'over'}),{ok:false,code:'limit_reached'})
})

test('carried is frozen data, and a call is control, read or work by its action and effect',async()=>{
  const {carried,classOf}=await load()
  assert.deepEqual(carried,{op:'connector',path:'/v1/connector',
    message:{sent:20,perMs:60000,perConnection:true,perPairing:50},
    portal:{perPairing:50,perCoordinator:100,places:6,of:24},
    bytes:{usual:16384,named:65536},
    named:['luma.ask','files.write','notes.draft.new','notes.draft.change','tasks.run'],
    heldReadMs:25000,offline:'refused'})
  for(const part of [carried,carried.message,carried.portal,carried.bytes,carried.named]) assert.ok(Object.isFrozen(part))
  for(const action of ['luma.stop','luma.pause','luma.check','luma.status'])
    for(const effect of ['read','execute']) assert.equal(classOf({action,effect}),'control')
  assert.equal(classOf({action:'notes.read',effect:'read'}),'read')
  for(const effect of ['draft','commit','execute','publish']) assert.equal(classOf({action:'luma.ask',effect}),'work')
})

test('the word connector is refused by today\'s relay switch and by the paired listener, tried through their public functions',async t=>{
  const temp=mkdtempSync(join(tmpdir(),'luma-carried-'))
  const dir=join(temp,'hub'),releaseDir=join(temp,'downloads')
  mkdirSync(releaseDir)
  let app
  t.after(()=>{app?.close();rmSync(temp,{recursive:true,force:true})})
  app=await start({dir,releaseDir,port:0,lanPort:0,hosts:()=>[{name:'Test',host:'127.0.0.1'}],
    browserOrigin:'loopback',execute:null,think:null,token:randomBytes(32).toString('base64url'),instance:null})

  const invited=await fetch('http://127.0.0.1:'+app.port+'/v1/invite',{method:'POST',signal:AbortSignal.timeout(7000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+app.token},body:JSON.stringify({accountId:'owner'})})
  const params=new URL((await invited.json()).link).searchParams
  const origin=new URL(params.get('url'))
  assert.equal(origin.hostname,'127.0.0.1')
  const tls={ca:readFileSync(join(dir,'hub.pem')),rejectUnauthorized:true,
    checkServerIdentity(_host,cert){
      if(createHash('sha256').update(cert.raw).digest('hex')!==params.get('pin')) return new Error('Unexpected test certificate')
    }}
  const paired=(path,{data,token}={})=>new Promise((resolve,reject)=>{
    const req=(origin.protocol==='https:'?https:http).request(new URL(path,origin),{...tls,agent:false,
      signal:AbortSignal.timeout(7000),method:data?'POST':'GET',
      headers:{...(data?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})}},async res=>{
      try{
        const chunks=[]
        for await(const chunk of res) chunks.push(chunk)
        resolve({status:res.statusCode,json:JSON.parse(Buffer.concat(chunks).toString())})
      }catch(error){reject(error)}
    })
    req.on('error',reject)
    req.end(data?JSON.stringify(data):undefined)
  })
  const pairing=await paired('/v1/pair',{data:{name:'Studio phone',platform:'windows',capabilities:['clipboard'],code:params.get('code')}})
  assert.equal(pairing.status,200)
  const {token}=pairing.json
  assert.equal((await paired('/v1/state',{token})).status,200)
  const refused=await paired('/v1/connector',{token,data:{}})
  assert.equal(refused.status,404)
  assert.equal(refused.json.error,'Unknown endpoint.')

  const invite=app.hub.createInvite()
  invite.browser=true
  const {deviceId}=app.hub.pair({code:invite.code,platform:'web',name:'Portal',capabilities:[]},true)
  assert.throws(()=>app.cloud.handle(deviceId,{op:'connector',data:{},id:randomUUID()}),{status:403})
})

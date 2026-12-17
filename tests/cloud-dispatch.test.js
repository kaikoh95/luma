// Synthetic encrypted clients and an event-driven relay. No external service,
// prompt, native helper or installation profile is used.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import https from 'node:https'
import {EventEmitter} from 'node:events'
import {Readable} from 'node:stream'
import {start} from './apple-fixture.js'
import {CloudTasks,seal,unseal,service} from '../hub/cloud.js'

const hash=s=>createHash('sha256').update(s).digest('hex')
const credential=()=>randomBytes(32).toString('base64url')
const note=text=>({op:'create',kind:'notes',text})
const eventually=async check=>{
  for(let i=0;i<300;i++){
    if(check()) return
    await delay(5)
  }
  assert.fail('Expected a coordinator transition')
}
async function fixture(t,{think,deliver,receive,remove}={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-dispatch-'))
  const inbox=[],receives=[],uploads=[],removed=[],waiting=new Map(),errors=[]
  let receiver,aborts=0,closed=false
  const flush=()=>{if(inbox.length && receiver) receiver({tasks:inbox.splice(0,8)})}
  const relay=async(payload,{signal}={})=>{
    if(payload.op==='register') return {key:credential(),expires:Date.UTC(9999,11,31)}
    if(payload.op==='disable') return {ok:true}
    if(payload.op==='remove'){
      removed.push(payload.pin)
      await remove?.(payload,removed.length)
      return {ok:true}
    }
    if(payload.op==='result'){
      uploads.push(payload)
      await deliver?.(payload,signal)
      const answer=waiting.get(payload.id)
      if(!answer) throw Object.assign(new Error('Disconnected sender'),{relayStatus:403})
      waiting.delete(payload.id)
      answer.resolve(payload.box)
      return {ok:true}
    }
    if(payload.op!=='receive'){errors.push('Unexpected operation');throw Error()}
    if(receiver){errors.push('Concurrent receive');throw Error()}
    receives.push(performance.now())
    const fault=receive?.(receives.length)
    if(fault) return fault
    return new Promise((resolve,reject)=>{
      const abort=()=>{receiver=null;aborts++;reject(Error('Closed'))}
      receiver=value=>{
        receiver=null
        signal.removeEventListener('abort',abort)
        resolve(value)
      }
      signal.addEventListener('abort',abort,{once:true})
      flush()
    })
  }
  const server=await start({dir,port:0,lanPort:0,token:credential(),instance:null,hosts:()=>[],
    execute:null,assistAdapter:null,hostPlatform:'linux',providerKey:null,cloudSend:relay,
    think:think?async(input,args,signal)=>args[0]==='--check'?{available:true}:think(input,signal):null,
    sample:()=>({cores:2})})
  const {hub,cloud}=server
  const close=()=>{
    if(closed) return
    closed=true
    server.close()
    rmSync(dir,{recursive:true,force:true})
    assert.deepEqual(errors,[])
  }
  t.after(close)
  const enable=()=>cloud.setup({ticket:credential()})
  await enable()
  function peer(accountId='owner'){
    const invitation=hub.createInvite(accountId)
    const pin=invitation.cloudPin=randomBytes(32).toString('hex')
    const {token,deviceId}=hub.pair({code:invitation.code,platform:'windows',name:'Demo',capabilities:['note','timer']})
    const message=(op,data={},request=randomUUID())=>{
      const id=randomBytes(16).toString('hex'),answer=Promise.withResolvers()
      const box=seal({op,data,token,request,at:Date.now()},hash(token),pin,'request')
      waiting.set(id,answer)
      inbox.push({id,box,pinHash:hash(pin)})
      flush()
      return {id,request,disconnect:()=>waiting.delete(id),result:answer.promise.then(value=>{
        const result=unseal(value,hash(token),pin,'response')
        assert.equal(result.request,request)
        return result
      })}
    }
    return {id:deviceId,pin,message}
  }
  const revoke=id=>fetch('http://127.0.0.1:'+server.port+'/v1/unpair',{method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer '+server.token},body:JSON.stringify({id})})
  return {peer,enable,cloud,hub,inbox,receives,uploads,removed,close,revoke,
    get aborts(){return aborts},get listening(){return !!receiver}}
}

test('a slow foreground model never blocks the next batch, same-peer status or duplicate turn recovery',
  {timeout:6000},async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers()
  let calls=0
  const f=await fixture(t,{think:async()=>{
    calls++
    started.resolve()
    await release.promise
    return {action:'chat',reply:'Slow answer'}
  }})
  const a=f.peer(),b=f.peer()
  const turn={text:'Explain the seasons.',chatId:randomUUID(),turnId:randomUUID(),target:'mac'}
  const slow=a.message('ask',turn)
  f.cloud.maintain()
  await started.promise
  const start=performance.now(),times=[]
  for(let n=0;n<12;n++){
    const peer=n%2?a:b,begin=performance.now()
    const state=await peer.message('state').result
    assert.equal(state.data.self,peer.id)
    times.push(performance.now()-begin)
  }
  const progress=await a.message('sessions',{op:'status',chatId:turn.chatId,turnId:turn.turnId}).result
  assert.equal(progress.data.session.state,'running')
  const retry=await a.message('ask',turn).result
  assert.equal(retry.data.background,true)
  assert.equal(calls,1)
  assert.ok(f.uploads.every(r=>r.id!==slow.id))
  await delay(Math.max(0,700-(performance.now()-start)))
  release.resolve()
  assert.equal((await slow.result).data.reply,'Slow answer')
  times.sort((a,b)=>a-b)
  t.diagnostic('Held inference '+Math.round(performance.now()-start)+' ms. 12 sequential state requests, median '+
    times[6].toFixed(1)+' ms, max '+times.at(-1).toFixed(1)+' ms. All finished while inference remained blocked.')
})

test('Stop reaches a waiting foreground turn immediately, independent of its ordered lane',
  {timeout:4000},async t=>{
  const started=Promise.withResolvers()
  let stopped=false
  const f=await fixture(t,{think:async(input,signal)=>{
    started.resolve()
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    stopped=true
    return {action:'chat',reply:'Discarded answer'}
  }})
  const peer=f.peer(),turn={chatId:randomUUID(),turnId:randomUUID()}
  const slow=peer.message('ask',{...turn,text:'Tell me a story.',target:'mac'})
  f.cloud.maintain()
  await started.promise
  const start=performance.now()
  const stop=await peer.message('sessions',{...turn,op:'stop'}).result
  assert.equal(stop.data.session.state,'stopped')
  assert.equal((await slow.result).data.session.state,'stopped')
  assert.equal(stopped,true)
  t.diagnostic('Stop and original turn settled in '+(performance.now()-start).toFixed(1)+' ms.')
})

test('Pause reaches a blocked Agent, retains verified work and rejects a second sender',
  {timeout:5000},async t=>{
  const f=await fixture(t),peer=f.peer(),other=f.peer()
  const model={provider:'ollama',name:'Fixture',local:true,enabled:true}
  const entered=Promise.withResolvers(),late=Promise.withResolvers()
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  let calls=0
  f.hub.ai.agentModel=()=>model
  f.hub.ai.agentCompletion=async(_provider,_prompt,signal)=>{
    if(++calls===1) return {text:JSON.stringify({tool:'math.calculate',input:'{"expression":"12*3"}',answer:''})}
    entered.resolve(signal)
    await late.promise
    return {text:JSON.stringify({tool:'files.write',input:'{"name":"late.txt","text":"discard"}',answer:''})}
  }
  const task=peer.message('ask',{...turn,text:'Calculate the product and then summarize.',target:'mac',agent:true})
  f.cloud.maintain()
  try{
    const signal=await entered.promise
    const status=(await peer.message('sessions',{...turn,op:'status'}).result).data.session
    assert.equal(status.agent.canPause,true)
    assert.equal(status.agent.steps[0].state,'done')
    const pause={...turn,op:'pause'}
    assert.equal((await other.message('sessions',pause).result).status,404)
    assert.equal(signal.aborted,false)
    const {session,result}=(await peer.message('sessions',pause).result).data
    assert.equal(signal.aborted,true)
    assert.equal(session.state,'stopped')
    assert.equal(session.agent.paused,true)
    assert.equal(session.agent.resume,true)
    assert.match(result.reply,/paused/i)
    assert.ok(f.uploads.every(r=>r.id!==task.id))
    assert.equal((await peer.message('sessions',pause).result).data.session.updatedAt,session.updatedAt)
  }finally{late.resolve()}
  assert.equal((await task.result).data.session.agent.paused,true)
  assert.deepEqual(await f.hub.agent.tools.files({self:peer.id,chatId:turn.chatId}),[])
  assert.equal(calls,2)
})

test('mutations stay in order during slow work, duplicate claims conflict and delivery retries never re-run a command',
  {timeout:4000},async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers(),upload=Promise.withResolvers()
  let blocked,fail,count=0
  const f=await fixture(t,{think:async()=>{
    started.resolve()
    await release.promise
    return {action:'chat',reply:'Answer'}
  },deliver:async payload=>{
    if(payload.id===blocked) await upload.promise
    if(payload.id===fail && !count++) throw Error('Dropped result')
  }})
  const a=f.peer(),b=f.peer()
  const first=a.message('ask',{text:'Explain gravity',target:'mac'})
  f.cloud.maintain()
  await started.promise
  const second=a.message('organizer',note('Second'))
  blocked=second.id
  const third=a.message('organizer',note('Third'))
  fail=third.id
  const replay=a.message('organizer',note('Third'),third.request)
  assert.equal((await replay.result).status,409)
  assert.equal((await b.message('organizer',note('Other peer')).result).status,200)
  assert.deepEqual(f.hub.data.notes.map(n=>n.text),['Other peer'])
  release.resolve()
  assert.equal((await first.result).status,200)
  assert.equal((await third.result).status,200)
  assert.deepEqual(f.hub.data.notes.map(n=>n.text),['Third','Second','Other peer'])
  const attempts=f.uploads.filter(r=>r.id===fail)
  assert.equal(attempts.length,2)
  assert.equal(attempts[0].box,attempts[1].box)
  upload.resolve()
  assert.equal((await second.result).status,200)
  await eventually(()=>f.cloud.work.size===0)
  assert.equal(f.cloud.lanes.size,0)
})

test('revoking an account discards queued actions and late results while cleanup retries lost route removal',
  {timeout:5000},async t=>{
  const started=Promise.withResolvers(),release=Promise.withResolvers()
  const f=await fixture(t,{think:async()=>{
    started.resolve()
    await release.promise
    return {action:'chat',reply:'Discarded'}
  },remove:async(_,n)=>{if(n===1) throw Error('Offline')}})
  const member=f.hub.manage({op:'create',name:'Member'}).account
  const a=f.peer(member.id)
  a.message('ask',{text:'Where is the sun?',target:a.id})
  f.cloud.maintain()
  await started.promise
  a.message('organizer',note('Revoked'))
  await eventually(()=>f.cloud.work.size===2 && f.listening)
  f.hub.manage({op:'remove',accountId:member.id})
  f.cloud.maintain()
  release.resolve()
  await eventually(()=>!f.cloud.work.size && !f.listening)
  assert.equal(f.uploads.length,0)
  assert.equal(f.hub.data.notes.length,0)
  assert.deepEqual(f.removed,[a.pin])
  await delay(620)
  f.cloud.maintain()
  await eventually(()=>!f.cloud.routes.size)
  assert.deepEqual(f.removed,[a.pin,a.pin])
  assert.equal(f.aborts,1)
})

test('local unpair interrupts an in-flight upload without interrupting the remaining pairing',
  {timeout:3500},async t=>{
  const started=Promise.withResolvers()
  let aborts=0
  const f=await fixture(t,{deliver:async(payload,signal)=>{
    if(f.uploads.length!==1) return
    started.resolve()
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>{
      aborts++
      reject(Error('Unpaired'))
    },{once:true}))
  }})
  const a=f.peer(),b=f.peer()
  const stale=a.message('state')
  f.cloud.maintain()
  await started.promise
  const response=await f.revoke(a.id)
  assert.equal(response.status,200)
  await response.json()
  assert.equal(aborts,1)
  assert.equal((await b.message('state').result).data.self,b.id)
  assert.equal(f.uploads.filter(item=>item.id===stale.id).length,1)
  assert.deepEqual(f.removed,[a.pin])
})

test('a full set of slow replies bounds outstanding work and abandoned replies release capacity without duplicate sends',
  {timeout:4500},async t=>{
  const block=Promise.withResolvers()
  const f=await fixture(t,{deliver:()=>block.promise})
  const a=f.peer()
  const requests=Array.from({length:32},()=>a.message('state'))
  requests[1].disconnect()
  f.cloud.maintain()
  await eventually(()=>f.uploads.length===24)
  await delay(30)
  assert.equal(f.cloud.work.size,24)
  assert.equal(f.inbox.length,8)
  assert.equal(f.receives.length,3)
  block.resolve()
  assert.equal((await requests.at(-1).result).status,200)
  await eventually(()=>!f.cloud.work.size && f.listening)
  assert.equal(f.uploads.length,32)
  assert.equal(f.receives.length,5)
})

test('transient errors and instant empty polls back off, disable and close abort receivers, re-enabling opens a fresh one',
  {timeout:4500},async t=>{
  const f=await fixture(t,{receive:i=>{
    if(i===1) throw Error('Network unavailable')
    if(i===2) return {tasks:[]}
  }})
  const a=f.peer()
  const first=a.message('state')
  f.cloud.maintain()
  assert.equal((await first.result).status,200)
  assert.ok(f.receives[1]-f.receives[0]>=280)
  assert.ok(f.receives[2]-f.receives[1]>=230)
  t.diagnostic('One network error and one empty response recovered in '+
    Math.round(f.receives[2]-f.receives[0])+' ms.')
  await eventually(()=>f.listening)
  const polls=f.receives.length
  await delay(50)
  assert.equal(f.receives.length,polls)
  await f.cloud.setup({disable:true})
  assert.equal(f.aborts,1)
  await f.enable()
  const b=f.peer()
  const next=b.message('state')
  f.cloud.maintain()
  assert.equal((await next.result).data.self,b.id)
  await eventually(()=>f.listening)
  f.close()
  assert.equal(f.aborts,2)
})

test('relay uses its own dual-stack connection budget, preserves cancellation and never follows redirects or retries writes',async t=>{
  const calls=[],replies=[[403,'private network diagnostics'],[302,'redirect'],[200,'{"tasks":[]}'],[200,'x'.repeat(1048577)]]
  t.mock.method(https,'request',(url,options,resolve)=>{
    const req=new EventEmitter()
    req.end=body=>{
      calls.push({url,options,body})
      const reply=replies.shift()
      if(reply) resolve(Object.assign(Readable.from([Buffer.from(reply[1])]),{statusCode:reply[0]}))
      else options.signal.addEventListener('abort',()=>req.emit('error',options.signal.reason),{once:true})
    }
    return req
  })
  await assert.rejects(service({op:'receive'}),e=>e.status===503 && e.relayStatus===403 && !e.message.includes('diagnostics'))
  await assert.rejects(service({op:'receive'}),{status:503,relayStatus:302})
  assert.deepEqual(await service({op:'receive'}),{tasks:[]})
  await assert.rejects(service({op:'receive'}),{status:503})
  const controller=new AbortController()
  const request=service({op:'receive'},{signal:controller.signal})
  controller.abort()
  await assert.rejects(request,{status:503})
  assert.equal(calls.length,5)
  const {agent}=calls[0].options
  assert.notEqual(agent,https.globalAgent)
  assert.equal(agent.options.autoSelectFamily,true)
  assert.ok(agent.options.autoSelectFamilyAttemptTimeout>=1000)
  assert.ok(calls.every(({options,body})=>options.agent===agent && options.method==='POST' &&
    options.headers['content-length']===body.length && JSON.parse(body).op==='receive'))
})

test('owner enrollment retires only outstanding anonymous owner workspace invitations',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-sign-in-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const accountId of ['owner','member']){
    const key=credential(), machineId=randomBytes(16).toString('hex')
    const pending={accountId,browser:true,cloudPin:hash(credential())}
    const hub={file:join(dir,'luma.json'),data:{cloud:{key,expires:Date.UTC(9999,11,31)},devices:[]},
      account(){},invite:pending,hostPlatform:'macos',save(){}}
    const complete=Promise.withResolvers()
    const cloud=new CloudTasks(hub,{},async payload=>{
      if(payload.op==='verifyDevice') return {ok:true}
      assert.equal(payload.op,'finishDevice')
      return complete.promise
    })
    t.after(()=>cloud.close())
    const route=cloud.route(pending.cloudPin)
    await cloud.setup({op:'signIn'})
    await assert.rejects(cloud.invite('owner',true),/Finish signing in/)
    const methods={passkey:false,password:true,google:true}
    complete.resolve({id:machineId,email:'owner@example.test',name:'Owner',methods:{...methods,extra:'ignored'}})
    await eventually(()=>cloud.status.signedIn)
    assert.equal(hub.data.cloud.key,key)
    assert.equal(cloud.status.name,'Owner')
    assert.deepEqual(cloud.status.methods,methods)
    assert.equal(hub.invite,accountId==='owner'?null:pending)
    assert.equal(route.controller.signal.aborted,accountId==='owner')
    assert.equal(cloud.status.paired,false)
  }
})

test('desktop sign-out retires the local profile and pending web invitation without unpairing or disabling sync',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-sign-out-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const key=credential(),machineId=randomBytes(16).toString('hex')
  const account={machineId,email:'owner@example.test',key,expires:Date.UTC(9999,11,31),
    name:'Owner',methods:{passkey:true,password:true,google:false},profileUpdated:Date.now()}
  const paired={id:'computer',platform:'macos',accountId:'owner'}
  const pending={accountId:'owner',browser:true,cloudPin:hash(credential())}
  const hub={file:join(dir,'luma.json'),hostPlatform:'macos',data:{cloud:account,devices:[paired]},
    invite:pending,account(){},save(){}}
  const response=Promise.withResolvers()
  const cloud=new CloudTasks(hub,{},async ({op})=>{
    if(op==='verifyDevice') return {ok:true}
    if(op==='createWorkspace') return response.promise
    assert.equal(op,'finishDevice')
    return {id:machineId,email:account.email}
  })
  t.after(()=>cloud.close())
  const route=cloud.route(pending.cloudPin)
  const inFlight=cloud.invite('owner',true)
  await assert.rejects(cloud.setup({op:'signOut',machineId:'wrong'}),{status:409})
  assert.equal(cloud.status.signedIn,true)
  hub.save=()=>{throw Error('Unavailable')}
  await assert.rejects(cloud.setup({op:'signOut',machineId}),/Unavailable/)
  assert.equal(cloud.status.email,account.email)
  hub.save=()=>{}
  await cloud.setup({op:'signOut',machineId})
  response.resolve({ok:true})
  await assert.rejects(inFlight,{status:409})
  assert.equal(hub.invite,null)
  assert.equal(route.controller.signal.aborted,true)
  assert.equal(cloud.status.signedIn,false)
  assert.equal(cloud.status.enabled,true)
  assert.ok(!cloud.status.machineId && !cloud.status.email && !hub.data.cloud.email)
  for(const prop of ['name','methods','profileUpdated']){
    assert.equal(hub.data.cloud[prop],undefined)
    assert.equal(cloud.status[prop],undefined)
  }
  assert.equal(hub.data.cloud.key,key)
  assert.deepEqual(hub.data.devices,[paired])
  await assert.rejects(cloud.invite('owner',true),{status:409})
  await cloud.setup({op:'signIn'})
  await eventually(()=>cloud.status.signedIn)
  assert.equal(cloud.status.email,account.email)
  assert.equal(hub.data.cloud.key,key)
})

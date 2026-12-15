// All credentials and profiles are temporary. No listeners, native controls,
// external providers, account services or live relay are used.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {EventEmitter} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {setImmediate as tick} from 'node:timers/promises'
import {Hub} from '../hub/core.js'
import {CloudTasks} from '../hub/cloud.js'
import {ChatSessions} from '../hub/sessions.js'
import {Metrics} from '../hub/metrics.js'

const disposable=t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-coordination-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
const profile=dir=>new Hub(dir,{hostPlatform:'linux',think:null,execute:null})
const key=()=>randomBytes(32).toString('base64url')
const pin=()=>randomBytes(32).toString('hex')
const box=()=>randomBytes(96).toString('base64url')
const turn=()=>({text:'Note check once',target:'mac',chatId:randomUUID(),turnId:randomUUID(),background:true})

test('an ordinary retry recovers its result, late retries of forgotten, cleared or evicted chats do not repeat work',async t=>{
  const dir=disposable(t)
  let dispatches=0
  function open(){
    const hub=profile(dir)
    hub.ask=async()=>{dispatches++;return {reply:'Recorded once',job:null}}
    hub.sessions=new ChatSessions(hub,new Metrics(hub))
    return hub
  }
  const first=open(),forgotten=turn(),cleared=turn(),evicted=turn()
  assert.equal(first.data.retiredTurns,undefined)
  await first.sessions.ask('mac',forgotten)
  assert.equal((await first.sessions.ask('mac',forgotten)).reply,'Recorded once')
  assert.equal(dispatches,1)
  await first.sessions.handle('mac',{op:'forget',chatId:forgotten.chatId})
  await first.sessions.ask('mac',cleared)
  first.edit({kind:'history'})
  await first.sessions.ask('mac',evicted)
  for(let i=0;i<80;i++) await first.sessions.ask('mac',turn())
  assert.ok(first.sessions.rows.every(r=>r.turnId!==evicted.turnId))
  first.sessions.close()
  const restored=open()
  t.after(()=>restored.sessions.close())
  const before=dispatches
  for(const input of [forgotten,cleared,evicted]){
    await assert.rejects(restored.sessions.ask('mac',input),{status:409})
    await assert.rejects(restored.sessions.ask('mac',{...input,chatId:randomUUID(),text:'Revised'}),{status:409})
  }
  assert.equal(dispatches,before)
  const {deviceId}=restored.pair({code:restored.createInvite().code,platform:'windows',name:'Demo',capabilities:['note']})
  await restored.sessions.ask(deviceId,forgotten)
  await restored.sessions.ask('mac',{...forgotten,turnId:randomUUID()})
  assert.equal(dispatches,before+2)
})

test('legacy profile retirement stores bounded opaque proofs and expires them after a day',t=>{
  const dir=disposable(t),hub=profile(dir),self=randomUUID()
  hub.data.chatRuns=Array.from({length:1050},()=>({...turn(),self,state:'complete',account:'owner'}))
  hub.save()
  const restored=profile(dir)
  const sessions=new ChatSessions(restored,new Metrics(restored))
  sessions.clearHistory(self)
  restored.save()
  sessions.close()
  const ledger=profile(dir).data.retiredTurns
  assert.equal(ledger.length,1024)
  assert.ok(ledger.every(row=>row.length===2 && /^[A-Za-z0-9_-]{43}$/.test(row[0]) && Number.isSafeInteger(row[1])))
  const saved=JSON.stringify(ledger)
  for(const value of [self,hub.data.chatRuns.at(-1).turnId,hub.data.chatRuns.at(-1).chatId,'Note check once'])
    assert.ok(!saved.includes(value))
  const now=Date.now()
  t.mock.method(Date,'now',()=>now+86400001)
  assert.equal(profile(dir).data.retiredTurns,undefined)
})

test('offline account removal keeps only the route for retry after restart, including loss of the acknowledgment',async t=>{
  const dir=disposable(t),first=profile(dir),route=pin(),other=pin()
  first.data.cloud={key:key(),expires:Date.now()+3600_000}
  const account=first.manage({op:'create',name:'Guest'}).account
  function pair(accountId,cloudPin){
    const invite=first.createInvite(accountId)
    invite.cloudPin=cloudPin
    return first.pair({code:invite.code,platform:'windows',name:'Demo',capabilities:['note']})
  }
  pair(account.id,route)
  const owner=pair('owner',other)
  let attempts=0,offline=true
  const send=async({op,pin:handle},{signal})=>{
    if(op==='receive') return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('Closed')),{once:true}))
    assert.equal(op,'remove')
    assert.ok(handle===route)
    attempts++
    if(offline) throw Error('Network offline')
    throw Object.assign(Error('Already removed'),{relayStatus:403})
  }
  const cloud=new CloudTasks(first,{},send)
  first.manage({op:'remove',accountId:account.id})
  cloud.maintain()
  await tick()
  assert.equal(attempts,1)
  cloud.close()
  offline=false
  const second=profile(dir)
  assert.deepEqual(second.data.devices.map(d=>d.id),[owner.deviceId])
  assert.ok(second.data.cloud.removals.length===1 && second.data.cloud.removals[0]===route)
  const resumed=new CloudTasks(second,{},send)
  t.after(()=>resumed.close())
  resumed.start()
  resumed.maintain()
  await tick()
  assert.equal(attempts,2)
  assert.equal(profile(dir).data.cloud.removals,undefined)
})

test('expired coordinator keys discard undelivered removal records without sending',()=>{
  const tdir=mkdtempSync(join(tmpdir(),'luma-expiry-'))
  try{
    const hub=profile(tdir)
    hub.data.cloud={key:key(),expires:Date.now()-1,removals:[pin()]}
    hub.save()
    assert.equal(profile(tdir).data.cloud.removals,undefined)
  }finally{rmSync(tdir,{recursive:true,force:true})}
})

// A clean coordinator-only installation has no site dependencies. Resolve
// jose from the site package just like its real login handler.
let jose
try{jose=createRequire(new URL('../site/package.json',import.meta.url)).resolve('jose')}
catch(e){if(e.code!=='MODULE_NOT_FOUND') throw e}
const site={skip:!jose && 'Install site dependencies with npm ci --prefix site'}
function response(){
  return Object.assign(new EventEmitter(),{
    setHeader(){},
    end(value){this.data=JSON.parse(value);this.writableFinished=true;this.emit('finish')},
    disconnect(){this.destroyed=true;this.emit('close')}
  })
}
async function isolated(t){
  const {tasks}=await import('../site/lib/tasks.js')
  const {EncryptJWT}=await import(pathToFileURL(jose))
  const dir=disposable(t),origin='https://example.invalid',secret=key()
  const handler=tasks({dir,origin,secret,clientId:'123-test.apps.googleusercontent.com',sendMs:1200,receiveMs:40})
  const call=async(body,res=response(),extra={})=>{
    await handler({method:'POST',headers:{host:'example.invalid','content-type':'application/json',...extra},body},res)
    return {status:res.statusCode,data:res.data}
  }
  const cookie=await new EncryptJWT({sub:'synthetic'}).setProtectedHeader({alg:'dir',enc:'A256GCM'})
    .setIssuer(origin).setAudience('__Host-luma').setIssuedAt().setExpirationTime('5m').encrypt(Buffer.from(secret,'base64url'))
  const issue=await call({op:'issue'},response(),{origin,'sec-fetch-site':'same-origin',cookie:'__Host-luma='+cookie})
  assert.equal(issue.status,200)
  const send=async payload=>{
    const result=await call(payload)
    if(result.status!==200) throw Object.assign(Error('Relay error'),{relayStatus:result.status})
    return result.data
  }
  return {ticket:issue.data.ticket,call,send}
}

test('receiver disconnect before the HTTP write preserves the batch, disconnect after write never duplicates it',site,async t=>{
  const {ticket,send,call}=await isolated(t)
  const {key}=await send({op:'register',ticket}),route=pin()
  await send({op:'create',key,pin:route})
  for(const alreadyQueued of [false,true]){
    const stream=response()
    const messages=Array.from({length:3},box)
    const submit=()=>messages.map(value=>call({op:'send',pin:route,box:value}))
    let replies
    if(alreadyQueued) replies=submit()
    const first=call({op:'receive',key},stream)
    if(!alreadyQueued) replies=submit()
    stream.disconnect()
    await first
    assert.equal(stream.data,undefined)
    const next=response()
    const recovered=await call({op:'receive',key},next)
    next.disconnect()
    assert.deepEqual(recovered.data.tasks.map(t=>t.box),messages)
    assert.equal((await send({op:'peek',key})).pending,false)
    for(const task of recovered.data.tasks) await send({op:'result',key,id:task.id,box:task.box})
    assert.deepEqual((await Promise.all(replies)).map(result=>result.data.box),messages)
  }
})

test('a sender disconnecting before delivery withdraws its unwritten task',site,async t=>{
  const {ticket,send,call}=await isolated(t)
  const {key}=await send({op:'register',ticket}),route=pin()
  await send({op:'create',key,pin:route})
  const stream=response(),receiving=send({op:'receive',key})
  const writing=call({op:'send',pin:route,box:box()},stream)
  stream.disconnect()
  await writing
  assert.deepEqual(await receiving,{tasks:[]})
})

test('a restarted coordinator clears the actual relay route before the old client can send again',site,async t=>{
  const {ticket,send,call}=await isolated(t)
  const dir=disposable(t),hub=profile(dir)
  let offline=false
  const wire=async payload=>{
    if(offline) throw Error('Network offline')
    return send(payload)
  }
  const first=new CloudTasks(hub,{},wire)
  await first.setup({ticket})
  await first.invite('owner',false)
  const {cloudPin:pin,code}=hub.invite
  await send({op:'activate',key:hub.data.cloud.key,pin})
  const {deviceId}=hub.pair({code,platform:'windows',name:'Synthetic',capabilities:['note']})
  offline=true
  hub.unpair(deviceId)
  first.maintain()
  await tick()
  first.close()
  offline=false
  const restored=profile(dir),next=new CloudTasks(restored,{},wire)
  t.after(()=>next.close())
  next.start()
  await tick()
  assert.equal((await call({op:'send',pin,box:box()})).status,403)
  assert.equal(profile(dir).data.cloud.removals,undefined)
})

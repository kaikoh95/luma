import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {mkdtemp, readFile, readdir, rm, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {EncryptJWT} from 'jose'
import {tasks} from './lib/tasks.js'

const secret = randomBytes(32).toString('base64url')
const origin = 'https://example.invalid'
const clientId = '123-test.apps.googleusercontent.com'
const options = {secret, origin, clientId, sendMs: 4000, receiveMs: 1300}
const digest = v => createHash('sha256').update(v).digest('hex')
const box = (n = 96) => randomBytes(n).toString('base64url')
const pin = () => randomBytes(32).toString('hex')
const session = '__Host-luma'

async function browser(audience = session, exp = '5m') {
  const cookie = await new EncryptJWT({sub: 'fake testing identity'})
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience(audience)
    .setIssuedAt().setExpirationTime(exp).encrypt(Buffer.from(secret, 'base64url'))
  return {origin, 'sec-fetch-site': 'same-origin', cookie: session+'='+cookie}
}

function client(handler) {
  return async (body, headers = {}, status = 200, method = 'POST') => {
    const sent = {}
    const req = {body, method, headers: {host: 'example.invalid', 'content-type': 'application/json', ...headers}}
    const res = {setHeader(k,v){sent[k]=v}, end(v){this.data=JSON.parse(v)}}
    await handler(req, res)
    assert.equal(res.statusCode, status, body?.op)
    assert.match(sent['Cache-Control'], /no-store/)
    if (status !== 200) assert.deepEqual(res.data, {error:'Task unavailable.'})
    return res.data
  }
}

test('ticket requires a genuine session cookie and same-origin POST', async () => {
  const request = client(tasks(options))
  const issue = {op:'issue'}, headers = await browser()
  await request(issue, {}, 403)
  await request(issue, {...headers,origin:undefined}, 403)
  await request(issue, {...headers,origin:'https://other.invalid'}, 403)
  await request(issue, {...headers,host:'other.invalid'}, 403)
  await request(issue, {...headers,'sec-fetch-site':'cross-site'}, 403)
  await request(issue, {...headers,cookie:''}, 401)
  await request(issue, {...headers,cookie:session+'=garbage'}, 401)
  await request(issue, await browser(session+'-challenge'), 401)
  await request(issue, await browser(session,1), 401)
  await request(issue, headers, 503)
  await request(issue, headers, 405, 'GET')
  await request(issue, {...headers,'content-type':'text/plain'}, 415)
})

test('closed schemas, canonical boxes, no secret-bearing errors', async () => {
  const request = client(tasks(options))
  const good = {op:'send',pin:pin(),box:box()}
  for (const body of [null, {}, {op:'answer'}, {op:'toString'}, {op:'disable',key:'bad'},
    {...good,url:'https://example.invalid'}, {...good,pin:'Z'.repeat(64)},
    {...good,box:box(27)}, {...good,box:'A'.repeat(41)}, {...good,box:'='.repeat(40)},
    {...good,box:box(49153)}, {op:'result',key:box(32),id:pin().slice(0,32),box:box(589825)}]) {
    await request(body, {}, 400)
  }
  await request(good, {'content-length':'900000'}, 413)
  await request(good, {origin:'null'}, 403)
  await request(good, {}, 503)
})

async function isolated(t, extra={}) {
  const dir = await mkdtemp(join(tmpdir(), 'luma-inbox-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const config = {...options, ...extra, dir}
  const handler = tasks(config), request = client(handler)
  const signed = await browser()
  const issue = () => request({op:'issue'},signed)
  const {ticket} = await issue()
  const {key,expires} = await request({op:'register',ticket})
  const p = pin()
  const route = {key,pin:p}
  await request({op:'create',...route})
  return {config,handler,request,issue,key,expires,ticket,route,dir,signed,
    send:{op:'send',pin:p,box:box()}, peek:{op:'peek',key}, receive:{op:'receive',key}}
}

test('a ticket registers once, pending pins pair, replies match and are consumed once', async t => {
  const {request,issue,key,expires,ticket,route,send,receive,peek,signed} = await isolated(t)
  assert.match(ticket,/^[A-Za-z0-9_-]{43}$/)
  assert.match(key,/^[A-Za-z0-9_-]{43}$/)
  assert.equal(expires,Date.UTC(9999,11,31))
  await request({op:'register',ticket},{},403)
  const other = (await request({op:'register',...await issue()})).key
  for (const op of ['create','activate','remove']) await request({op,...route,key:other},{},403)
  assert.deepEqual(await request(peek),{pending:false})
  await request({...send,box:box(24577)},signed,413)
  const reading = request(receive)
  await delay(10)
  const waiting = request({...send,box:box(24576)},signed)
  const {tasks:[first]} = await reading
  assert.equal(first.pinHash,digest(route.pin))
  assert.equal(first.box.length,32768)
  await request({op:'activate',...route})
  const result = {op:'result',key,id:first.id,box:box(589824)}
  await request({...result,key:other},{},403)
  await request(result)
  await request(result,{},403)
  assert.deepEqual(await waiting,{box:result.box})
  for (let n=0;n<4;n++) await issue()
  await request({op:'issue'},signed,429)
})

test('a long encrypted chat can only be sent after the pairing is active',async t=>{
  const {request,key,route,receive,signed}=await isolated(t)
  const message={op:'chatMessage',pin:route.pin,box:box(50000)}
  await request(message,signed,403)
  await request(message,{},403)
  await request({op:'activate',...route})
  await request(message,signed,403)
  const reading=request(receive)
  const waiting=request(message)
  const {tasks:[chat]}=await reading
  assert.equal(chat.chatMessage,true)
  assert.equal(chat.box,message.box)
  const response=box()
  await request({op:'result',key,id:chat.id,box:response})
  assert.deepEqual(await waiting,{box:response})
})

test('bounded batches, concurrent pollers, revocation and disabled coordinators', async t => {
  const {request,key,route,send,receive,peek} = await isolated(t)
  const senders = Array.from({length:9},()=>request({...send,box:box()}))
  assert.deepEqual(await request(peek),{pending:true})
  const [r1,r2] = await Promise.all([request(receive),request(receive)])
  assert.deepEqual([r1.tasks.length,r2.tasks.length],[8,1])
  assert.deepEqual(await request(peek),{pending:false})
  const batch = [...r1.tasks,...r2.tasks]
  assert.equal(new Set(batch.map(r=>r.id)).size,9)
  for (const task of batch) await request({op:'result',key,id:task.id,box:task.box})
  assert.deepEqual((await Promise.all(senders)).map(r=>r.box),batch.map(t=>t.box))
  const inflight = request(send,{},403)
  const {tasks:[claimed]} = await request(receive)
  await request({op:'remove',...route})
  await inflight
  await request(send,{},403)
  await request({op:'create',...route})
  await request({op:'result',key,id:claimed.id,box:box()},{},403)
  const blocked = request(receive,{},403)
  assert.deepEqual(await request(receive),{tasks:[]})
  await request({op:'disable',key})
  await blocked
  for (const op of [send,peek,receive]) await request(op,{},403)
})

test('restart preserves only hashed grants in a private file, no in-flight tasks or tickets', async t => {
  const {config,dir,request,issue,key,route,send,peek,receive,ticket} = await isolated(t)
  const unused = await issue()
  const waiting = request(send,{},403)
  await request({op:'activate',...route})
  assert.deepEqual(await readdir(dir),['tasks.json'])
  const file = join(dir,'tasks.json')
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777,0o600)
  const raw = await readFile(file,'utf8')
  for (const value of [secret,route.pin,digest(route.pin),key,send.box,ticket,unused.ticket,'fake testing identity']) {
    assert.equal(raw.includes(value),false)
  }
  const after = client(tasks(config))
  await after({op:'register',...unused},{},403)
  assert.deepEqual(await after(peek),{pending:false})
  const roundtrip = after(send)
  const {tasks:[task]} = await after(receive)
  const result = {op:'result',id:task.id,key,box:box()}
  await after(result)
  assert.deepEqual(await roundtrip,{box:result.box})
  assert.equal(await readFile(file,'utf8'),raw)
  await client(tasks({...config,secret:box(32)}))(peek,{},403)
  await request({op:'disable',key})
  await waiting
  await client(tasks(config))(peek,{},403)
})

test('timeouts, queue caps and client disconnects free pending requests', async t => {
  const {request,handler,send,receive,peek,route} = await isolated(t,{sendMs:80,receiveMs:30})
  await request(send,{},504)
  assert.deepEqual(await request(peek),{pending:false})
  assert.deepEqual(await request(receive),{tasks:[]})
  const res = Object.assign(new EventEmitter(),{setHeader(){},end(){assert.fail('closed')}})
  const pending = handler({body:send,method:'POST',headers:{host:'example.invalid','content-type':'application/json'}},res)
  assert.deepEqual(await request(peek),{pending:true})
  res.destroyed = true
  res.emit('close')
  await pending
  assert.deepEqual(await request(peek),{pending:false})
  const senders = Array.from({length:24},()=>request(send,{},403))
  await request(send,{},429)
  await request({op:'remove',...route})
  await Promise.all(senders)
})

test('large encrypted desktop replies are bounded, transient and restricted to active native routes',async t=>{
  const {request,key,route,receive,signed}=await isolated(t)
  const frame={op:'screen',pin:route.pin,box:box(540000)}
  await request(frame,{},403)
  await request({op:'activate',...route})
  await request(frame,signed,403)
  await request({...frame,op:'send'},{},400)
  const first=request(frame)
  await request(frame,{},429)
  const second={key,pin:pin()}
  await request({op:'create',...second})
  await request({op:'activate',...second})
  const next=request({...frame,pin:second.pin})
  for(const pending of [first,next]){
    const {tasks}=await request(receive)
    assert.equal(tasks.length,1)
    assert.equal(tasks[0].box.length,frame.box.length)
    const reply=box()
    await request({op:'result',key,id:tasks[0].id,box:reply})
    assert.equal((await pending).box,reply)
  }
})

test('clipboard file chunks are opaque, bounded and share the native frame upload slot',async t=>{
  const {request,key,route,receive,signed,dir}=await isolated(t)
  const chunk={op:'clipFile',pin:route.pin,box:box(570000)}
  const frame={...chunk,op:'screen'}
  assert.equal(chunk.box.length,760000)
  await request(chunk,{},403)
  await request({op:'activate',...route})
  await request(chunk,signed,403)
  await request(chunk,{origin},403)
  await request(chunk,{'x-luma-binding':box(32)},403)
  await request({...chunk,box:box(570001)},{},400)
  await request({...chunk,name:'file'},{},400)
  await request({...chunk,op:'send'},{},400)
  const file=join(dir,'tasks.json'),before=await readFile(file,'utf8')
  const pending=request(chunk)
  await request(frame,{},429)
  const {tasks:[task]}=await request(receive)
  assert.deepEqual(task,{id:task.id,pinHash:digest(route.pin),box:chunk.box})
  await request(chunk,{},429)
  const result=box()
  await request({op:'result',key,id:task.id,box:result})
  assert.deepEqual(await pending,{box:result})
  assert.equal(await readFile(file,'utf8'),before)
  const next=request(frame,{},403)
  await request(chunk,{},429)
  await request({op:'remove',...route})
  await next
  await request(chunk,{},403)
})

test('one native pairing can send 86 clipboard chunks and is limited to 100 per minute',async t=>{
  const {request,key,route,receive}=await isolated(t)
  await request({op:'activate',...route})
  const chunk={op:'clipFile',pin:route.pin,box:box()}
  for(let n=0;n<100;n++){
    const pending=request(chunk)
    const {tasks:[task]}=await request(receive)
    const result=box()
    await request({op:'result',key,id:task.id,box:result})
    assert.equal((await pending).box,result)
  }
  await request(chunk,{},429)
  const other={key,pin:pin()}
  await request({op:'create',...other})
  await request({op:'activate',...other})
  const pending=request({...chunk,pin:other.pin}, {}, 403)
  await request({op:'remove',...other})
  await pending
})

test('a phone and a second viewer behind one router can transfer a full clipboard attachment',async t=>{
  const {request,key,route,receive}=await isolated(t)
  const peer={key,pin:pin()}
  await request({op:'activate',...route})
  await request({op:'create',...peer})
  await request({op:'activate',...peer})
  async function transfer(op,pin){
    const pending=request({op,pin,box:box()})
    const {tasks:[task]}=await request(receive)
    const result=box()
    await request({op:'result',key,id:task.id,box:result})
    assert.equal((await pending).box,result)
  }
  await transfer('send',route.pin)
  for(let n=0;n<86;n++) await transfer('clipFile',route.pin)
  for(let n=0;n<86;n++) await transfer('send',peer.pin)
  // Both peers share the same address allowance, even for invalid routes.
  for(let n=86;n<120;n++) await request({op:'clipFile',pin:pin(),box:box()},{},403)
  await request({op:'clipFile',pin:peer.pin,box:box()},{},429)
  await transfer('send',peer.pin)
})

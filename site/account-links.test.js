import assert from 'node:assert/strict'
import {createHash, createHmac, randomBytes, randomUUID} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {EncryptJWT,SignJWT} from 'jose'
import {identity} from './lib/auth.js'
import {tasks} from './lib/tasks.js'
import {createChats} from './public/workspace-chat.js'
import {CloudTasks,cloudExchange} from '../hub/cloud.js'
import {Hub} from '../hub/core.js'
import {setImmediate as tick,setTimeout as delay} from 'node:timers/promises'

const token = (bytes=32) => randomBytes(bytes).toString('base64url')
const route = () => randomBytes(32).toString('hex')
const origin = 'https://portal.example.test'
const google = {clientId:'123-offline.apps.googleusercontent.com'}
const provider = {supabase:{url:'https://fixture.supabase.co', publishableKey:'sb_publishable_portal_fixture',email:true}}
const list = {op:'pools'}
const empty = {pools:[]}
const headers = {host:new URL(origin).host, 'content-type':'application/json'}
const workspace = {'x-luma-workspace':'1', 'x-luma-pools':'1'}

async function signin(config, id, extra={}) {
  const binding = token()
  const claims = {
    ...(config.supabase?{provider:'supabase',sub:'supabase:fixture:'+id}:{sub:id}),
    binding,email:'same@example.test',name:'Fixture',...extra
  }
  const value = await new EncryptJWT(claims)
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience('__Host-luma')
    .setIssuedAt().setExpirationTime(extra.exp ?? '8h').encrypt(Buffer.from(config.secret,'base64url'))
  return {origin,'sec-fetch-site':'same-origin',cookie:'__Host-luma='+value,'x-luma-binding':binding}
}

function caller(handler, machine) {
  return async (body, session={}, status=200) => {
    const response = {setHeader(k,v){this[k]=v}, end(data){this.body=JSON.parse(data)}}
    const done=handler({body,method:body?'POST':'GET',headers:{...headers,...session}},response)
    // Exercise the real queue, coordinator and storage handler. A restarted
    // handler gets the same coordinator directory but no in-memory records.
    if(machine && ['link','pools','transcript','saveTranscript'].includes(body?.op)){
      const relay=caller(handler)
      const cloud=new CloudTasks(machine,{},payload=>relay(payload))
      const key=machine.data.cloud.key
      for(let i=0;i<40;i++){
        if(i>2) await delay(3)
        else await tick()
        if(response.body) break
        if(machine.data.cloud.expires<=Date.now()) break
        if(!(await relay({op:'peek',key},{},-1)).pending) continue
        const batch=await relay({op:'receive',key})
        for(const task of batch.tasks){
          assert(task.storage)
          await cloud.process(task,key)
        }
      }
      cloud.close()
    }
    await done
    assert.equal(response['Cache-Control'],'private, no-store')
    if (status>0) assert.equal(response.statusCode,status,body?.op)
    if (response.statusCode !== 200 && body) assert.deepEqual(response.body,{error:'Task unavailable.'})
    return status ? response.body : response.statusCode
  }
}

async function setup(t, backend=google) {
  const dir = mkdtempSync(join(tmpdir(),'luma-account-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const config = {dir,secret:token(),origin,sync:true,sendMs:3000,receiveMs:1500,...backend}
  const id = randomUUID(), alice = await signin(config,id), bob = await signin(config,randomUUID())
  const storage=mkdtempSync(join(tmpdir(),'luma-machine-'))
  t.after(()=>rmSync(storage,{recursive:true,force:true}))
  const machine={file:join(storage,'luma.json'),data:{devices:[]}}
  const restart = () => caller(tasks(config),machine)
  const post = restart()
  const {ticket} = await post({op:'issue'},alice)
  const {key,expires} = await post({op:'register',ticket})
  machine.data.cloud={key,expires}
  async function create(pin=route(), activate=true) {
    machine.data.devices.push({id:randomUUID(),platform:'web',cloudPin:pin,expiresAt:new Date(expires).toISOString()})
    await post({op:'create',key,pin})
    if (activate) await post({op:'activate',key,pin})
    return pin
  }
  async function exchange(pin,user,activate=false,call=post) {
    const receiving = call({op:'receive',key})
    const sending = call({op:'send',pin,box:token(80)},user)
    const {tasks:[task]} = await receiving
    assert.ok(task)
    assert.equal(task.pinHash,createHash('sha256').update(pin).digest('hex'))
    if (activate) await call({op:'activate',key,pin})
    const box = token(96)
    await call({op:'result',key,id:task.id,box})
    const reply = await sending
    assert.equal(reply.box,box)
    return reply.receipt
  }
  async function link(pin,user=alice,box=token(120)) {
    const receipt = await exchange(pin,user)
    return post({op:'link',pin,receipt,box},user)
  }
  return {machine,storage,dir,file:join(dir,'tasks.json'),config,id,alice,bob,post,restart,key,expires,create,exchange,link}
}

for (const [name,backend] of [['direct Google',google],['Supabase',provider]]) {
  test(name+' scopes the wrapping key, pool list and sends to a verified subject',async t=>{
    const {alice,bob,config,post,id,create,exchange,expires,file,restart,key} = await setup(t,backend)
    const get = caller(identity(config))
    const profile = await get(null,{...alice,...workspace})
    assert.match(profile.poolKey,/^[\w-]{43}$/)
    assert.notEqual(profile.poolKey,profile.binding)
    assert.equal((await get(null,alice)).poolKey,undefined)
    assert.equal((await get(null,{...alice,'x-luma-workspace':'1'})).poolKey,undefined)
    assert.equal((await get(null,{...alice,'x-luma-pools':'1'})).poolKey,undefined)
    assert.equal((await get(null,{cookie:alice.cookie,...workspace})).poolKey,undefined)
    assert.notEqual((await get(null,{...bob,...workspace})).poolKey,profile.poolKey)
    const fresh = await signin(config,id,{email:'renamed@example.test'})
    assert.notEqual(fresh['x-luma-binding'],profile.binding)
    assert.equal((await get(null,{...fresh,...workspace})).poolKey,profile.poolKey)
    if (backend===provider) {
      const legacy = await signin({...config,supabase:null},id)
      assert.notEqual((await get(null,{...legacy,...workspace})).poolKey,profile.poolKey)
      assert.notEqual((await get(null,{...alice,...workspace,'x-luma-remember':'1'})).rememberKey,profile.poolKey)
    }

    const pin = await create(), box = token(3072)
    const receipt = await exchange(pin,alice)
    const request = {op:'link',pin,receipt,box}
    await post(request,fresh,403)
    await post(request,bob,403)
    const bound = await post(request,alice)
    assert.match(bound.id,/^[a-f0-9]{32}$/)
    assert.deepEqual(bound,{id:bound.id,expires})
    await post({...request,box:token()},alice,409)
    await post(request,bob,403)
    await post({op:'activate',pin,key})
    assert.deepEqual(await post(list,bob),empty)
    assert.deepEqual(await post(list,fresh),{pools:[{...bound,box}]})
    const raw = readFileSync(file,'utf8')
    for (const value of [pin,receipt,key,box,config.secret,alice.cookie,profile.binding,profile.poolKey,id,profile.user.email])
      assert.equal(raw.includes(value),false)
    const subject = backend===google?id:'supabase:fixture:'+id
    const hashed = createHmac('sha256',Buffer.from(config.secret,'base64url')).update('tasks:v1:account:'+subject).digest('hex')
    assert.ok(raw.includes(hashed))

    const resumed = restart(), send = {op:'send',pin,box:token(80)}
    assert.deepEqual(await resumed(list,fresh),{pools:[{...bound,box}]})
    assert.deepEqual(await resumed(list,bob),empty)
    await resumed(send,{},403)
    await resumed(send,{origin},401)
    await resumed(send,bob,403)
    await resumed(send,{...alice,cookie:fresh.cookie},403)
    await resumed(send,{...fresh,'x-luma-binding':undefined},403)
    assert.equal(await exchange(pin,fresh,false,resumed),undefined)
    await resumed({op:'leave',id:bound.id},bob,403)
    await resumed({op:'leave',id:bound.id},fresh)
    await resumed(send,fresh,403)
    assert.deepEqual(await restart()(list,fresh),empty)
    assert.ok(!readFileSync(file,'utf8').includes(box))
  })
}

test('only active bound browser exchanges issue short-lived, route-specific proofs',async t=>{
  const {post,create,alice,exchange,key,restart} = await setup(t)
  const pin = await create(route(),false), other = await create()
  const request = {op:'link',pin,box:token(80),receipt:token()}
  await post(request,alice,403)
  assert.equal(await exchange(pin,alice,true),undefined)
  assert.equal(await exchange(pin,{}),undefined)
  assert.equal(await exchange(pin,{origin,cookie:alice.cookie}),undefined)
  const receipt = await exchange(pin,alice)
  assert.match(receipt,/^[\w-]{43}$/)
  await post({...request,receipt,pin:other},alice,403)
  await restart()({...request,receipt},alice,403)
  await post({op:'remove',pin,key})
  await create(pin)
  await post({...request,receipt},alice,403)
  const current = await exchange(pin,alice)
  const later = Date.now()+121000
  t.mock.method(Date,'now',()=>later)
  await post({...request,receipt:current},alice,403)
  assert.deepEqual(await post(list,alice),empty)
})

test('same origin, current session, binding and closed schemas are required',async t=>{
  const {post,alice,bob,create,exchange} = await setup(t)
  const pin = await create()
  const receipt = await exchange(pin,alice)
  const request = {op:'link',pin,box:token(),receipt}
  await post({op:'issue'},{...alice,cookie:bob.cookie},403)
  for (const op of [list,request,{op:'leave',id:pin.slice(0,32)}]) {
    await post(op,{},403)
    await post(op,{origin},401)
    await post(op,{...alice,cookie:''},401)
    await post(op,{...alice,cookie:bob.cookie},403)
    await post(op,{...alice,origin:undefined},403)
    await post(op,{...alice,origin:'https://different.test'},403)
    await post(op,{...alice,'sec-fetch-site':'cross-site'},403)
    await post(op,{...alice,'x-luma-binding':undefined},403)
    await post({...op,user:'other'},alice,400)
  }
  for (const bad of [{op:'link',pin,box:token()},{...request,box:token(3073)},
    {...request,box:token(27)},{...request,box:'A'.repeat(41)},{...request,receipt:'bad'},
    {...request,pin:pin.slice(0,32)},{op:'leave',id:pin},{op:'leave',id:'Z'.repeat(32)}])
    await post(bad,alice,400)
  assert.deepEqual(await post(list,alice),empty)
})

test('a changed cookie cannot read or write another account’s transcripts',async t=>{
  const {alice,bob,post,create,link,restart} = await setup(t)
  const {id} = await link(await create())
  const read = {op:'transcript',id}
  const save = {op:'saveTranscript',id,revision:0,box:token(98304)}
  assert.deepEqual(await post(read,alice),{revision:0,box:null})
  for (const request of [read,save]) {
    await post(request,bob,403)
    await post(request,{...alice,cookie:bob.cookie},403)
    await post(request,{origin},401)
    await post(request,{...alice,origin:undefined},403)
  }
  for (const revision of [-1,0.25,'1',null,Number.MAX_SAFE_INTEGER+1])
    await post({...save,revision},alice,400)
  await post({...save,box:token(98305)},alice,400)
  assert.deepEqual(await post(save,alice),{revision:1})
  await post(save,alice,409)
  const reloaded = restart()
  await reloaded(read,bob,403)
  assert.deepEqual(await reloaded(read,alice),{revision:1,box:save.box})
  await reloaded({op:'leave',id},alice)
  await reloaded(read,alice,403)
  await reloaded(save,alice,403)
})

test('a queued request expires with its signed-in browser session',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()})
  const {config,post,create,link,key,id} = await setup(t)
  const pin = await create()
  await link(pin)
  const exp = Math.floor(Date.now()/1000)+2
  const short = await signin(config,id,{exp})
  const receive = post({op:'receive',key})
  const waiting = post({op:'send',pin,box:token()},short,403)
  const {tasks:[item]} = await receive
  t.mock.timers.tick(2000)
  await waiting
  await post({op:'result',key,id:item.id,box:token()},{},403)
  await post(list,short,401)
})

test('concurrent claims have one owner and cancel other in-flight deliveries',async t=>{
  const {alice,bob,post,key,create,exchange} = await setup(t)
  const pin = await create(), sessions = [alice,bob]
  const claims = []
  for (const user of sessions) claims.push({op:'link',pin,box:token(),receipt:await exchange(pin,user)})
  const waiting = post({op:'send',pin,box:token()},{},403)
  const {tasks:[item]} = await post({op:'receive',key})
  const statuses = await Promise.all(sessions.map((s,i)=>post(claims[i],s,0)))
  assert.deepEqual([...statuses].sort(),[200,403])
  await waiting
  await post({op:'result',key,id:item.id,box:token()},{},403)
  const winner = statuses.indexOf(200)
  assert.equal((await post(list,sessions[winner])).pools[0].box,claims[winner].box)
  assert.deepEqual(await post(list,sessions[1-winner]),empty)
})

for (const op of ['leave','remove','disable','expiry']) {
  test(op+' cancels in-flight work and removes the grant across restarts',async t=>{
    const {alice,post,create,key,link,expires,file,restart,dir} = await setup(t)
    const pin = await create()
    const {id} = await link(pin)
    await post({op:'saveTranscript',id,revision:0,box:token()},alice)
    const transcript = join(dir,'transcripts',id+'.json')
    assert.equal(existsSync(transcript),false)
    const receive = post({op:'receive',key})
    const waiting = post({op:'send',pin,box:token()},alice,403)
    const {tasks:[item]} = await receive
    if (op==='expiry') {
      const clock = t.mock.method(Date,'now',()=>expires+1)
      await post({op:'peek',key},{},403)
      // Bring the synthetic login back inside its own lifetime. A rollback
      // cannot resurrect a route the portal already expired on disk.
      clock.mock.restore()
    } else if (op==='leave') await post({op,id},alice)
    else await post(op==='remove'?{op,key,pin}:{op,key})
    await waiting
    await post({op:'result',key,id:item.id,box:token()},{},403)
    assert.equal(readFileSync(file,'utf8').includes(id),false)
    assert.ok(!existsSync(transcript))
    const resumed = restart()
    assert.deepEqual(await resumed(list,alice),empty)
    await resumed({op:'send',pin,box:token()},{},403)
  })
}

test('v1 grants reopen conservatively and migrate on the first write',async t=>{
  const {create,file,alice,exchange,restart} = await setup(t)
  const active = await create(), pending = await create(route(),false)
  const old = JSON.parse(readFileSync(file,'utf8'))
  old.version = 1
  old.pins = old.pins.map(row=>row.slice(0,3))
  writeFileSync(file,JSON.stringify(old))
  const resumed = restart()
  assert.equal(await exchange(pending,alice,false,resumed),undefined)
  const receipt = await exchange(active,alice,false,resumed)
  await resumed({op:'link',pin:active,receipt,box:token()},alice)
  const upgraded = JSON.parse(readFileSync(file,'utf8'))
  assert.equal(upgraded.version,3)
  assert.equal((await restart()(list,alice)).pools.length,1)
  const [linked,unlinked] = upgraded.pins
  for (const pins of [[linked,linked], [linked,[...unlinked.slice(0,4),linked[4]]],
    [[...linked.slice(0,4),{...linked[4],account:'invalid'}]], [linked.slice(0,3)]]) {
    writeFileSync(file,JSON.stringify({...upgraded,pins}))
    assert.throws(restart,/Cannot read inbox configuration/)
  }
})

test('quota is per account and a released slot can be used again',async t=>{
  const {alice,bob,create,post,link,exchange} = await setup(t)
  for (let i=0;i<16;i++) await link(await create())
  const extra = await create()
  const claim = {op:'link',pin:extra,receipt:await exchange(extra,alice),box:token()}
  await post(claim,alice,429)
  await link(await create(),bob)
  const {pools} = await post(list,alice)
  assert.equal(pools.length,16)
  await post({op:'leave',id:pools[0].id},alice)
  await post(claim,alice)
  assert.equal((await post(list,alice)).pools.length,16)
  assert.equal((await post(list,bob)).pools.length,1)
})

test('ACL cookies belong to one login and remote approval cannot override a revoked local grant',async t=>{
  const {config,alice,id,key,create,exchange,file,machine} = await setup(t,provider)
  const pin = await create(), racing = await create()
  const options = {...config,supabase:{...provider.supabase,acl:true,passportClientId:randomUUID()}}
  const post = caller(tasks(options),machine), identify = identity(options), get = caller(identify)
  const user = {id,email:'fake@example.test',aud:'authenticated',role:'authenticated',is_anonymous:false,
    email_confirmed_at:new Date(Date.now()-10000).toISOString()}
  const jwt = await new SignJWT({sub:id,email:user.email,role:user.role,is_anonymous:false,
    session_id:randomUUID(),metadata:token(1800)}).setProtectedHeader({alg:'HS256'})
    .setIssuer(provider.supabase.url+'/auth/v1').setAudience('authenticated')
    .setIssuedAt().setExpirationTime('10m').sign(randomBytes(32))
  const allowed = new Map()
  let removeDuringAdd = false, failure = 0, checks = 0
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const target = new URL(url)
    assert.equal(target.origin,provider.supabase.url)
    assert.ok(options.headers.Authorization==='Bearer '+jwt)
    if (target.pathname==='/auth/v1/user') return Response.json(user)
    if (target.pathname==='/rest/v1/rpc/kaikoh_sign_in_methods')
      return Response.json({passkey:true,password:false,google:true,ignored:'unrelated'})
    assert.equal(target.pathname,'/rest/v1/pool_access')
    checks++
    if (failure) return new Response(null,{status:failure})
    if (options.method==='POST') {
      const row = JSON.parse(options.body)
      allowed.set(row.grant_id,row)
      if (removeDuringAdd) await post({op:'remove',key,pin:racing})
      return Response.json([row])
    }
    if (options.method==='PATCH') {
      allowed.delete(target.searchParams.get('grant_id').slice(3))
      return Response.json([])
    }
    return Response.json([...allowed.values()])
  })
  const login = async()=>{
    const response = {setHeader(k,v){this[k]=v},end(data){this.data=JSON.parse(data)}}
    await identify({method:'GET',headers},response)
    const cookie = response['Set-Cookie'].split(';')[0]
    await identify({method:'POST',headers:{...headers,cookie,origin},body:{nonce:response.data.nonce,accessToken:jwt}},response)
    assert.equal(response.statusCode,200)
    const live = response['Set-Cookie'].filter(c=>!c.includes('Max-Age=0;'))
    assert.ok(live[0].startsWith('__Host-luma=') && live.length>=3)
    for (const item of live) {
      assert.ok(item.length<4096 && !item.includes(jwt))
      assert.ok(Number(item.match(/Max-Age=(\d+)/)[1])<=600)
      assert.match(item,/HttpOnly; Secure; Path=\/; SameSite=Lax/)
    }
    const parts = live.map(v=>v.split(';')[0])
    const session = {origin,cookie:parts.join('; ')}
    const active = await get(null,{...workspace,...session})
    assert.ok(active.poolKey && active.binding && !JSON.stringify(active).includes(jwt))
    return {session:{...session,'x-luma-binding':active.binding},parts}
  }
  const first = await login(), second = await login()
  const googleLogin = await signin({...config,supabase:null},id)
  for (const stale of [alice,googleLogin,{...first.session,cookie:first.parts[0]},
    {...first.session,cookie:[first.parts[0],...second.parts.slice(1)].join('; ')}]) {
    const fresh = await get(null,{...stale,...workspace})
    assert.ok(fresh.reauth && fresh.nonce && fresh.user===null && !fresh.poolKey)
    await post(list,stale,401)
    await post({op:'issue'},stale,401)
  }
  assert.equal(checks,0)
  const bind = async(pin,status)=>{
    const receipt = await exchange(pin,first.session,false,post)
    return post({op:'link',receipt,pin,box:token()},first.session,status)
  }
  const verifier=token(),challenge=createHash('sha256').update(verifier).digest('hex')
  await post({op:'startDevice',challenge,label:'macos'})
  await post({op:'claimDevice',challenge},first.session)
  const computer=await post({op:'finishDevice',verifier})
  assert.deepEqual(computer.methods,{passkey:true,password:false,google:true})
  assert.equal(computer.name,user.email)
  assert.equal(JSON.stringify(computer).includes(jwt),false)
  assert.doesNotMatch(readFileSync(file,'utf8'),/passkey|password|fake@example/)
  const grant = await bind(pin,200)
  assert.ok(allowed.has(grant.id) && !readFileSync(file,'utf8').includes(jwt))
  removeDuringAdd = true
  await bind(racing,403)
  assert.deepEqual([...allowed.keys()],[grant.id])
  assert.equal((await post(list,second.session)).pools.length,1)
  failure = 401
  await post(list,first.session,401)
  failure = 500
  await post({op:'send',pin,box:token()},first.session,503)
  failure = 0
  allowed.clear()
  await post({op:'send',pin,box:token()},first.session,403)
  await post({op:'transcript',id:grant.id},first.session,403)
  assert.deepEqual(await post(list,first.session),empty)
  await post({op:'leave',id:grant.id},first.session)
  assert.ok(!readFileSync(file,'utf8').includes(grant.id))
})

test('matching ciphertext checks stay account-scoped and conditional saves reject stale copies',async t=>{
  const {alice,bob,post,create,link,restart}=await setup(t)
  const {id}=await link(await create())
  const box=token(98304)
  const baseHash=createHash('sha256').update(box).digest('hex')
  const read={op:'transcript',id,revision:1,baseHash}
  const next={...read,op:'saveTranscript',box:token()}
  assert.deepEqual(await post({op:'saveTranscript',id,revision:0,box},alice),{revision:1})
  const another=restart()
  const reply=await another(read,alice)
  assert.deepEqual(reply,{revision:1,unchanged:true,baseHash})
  const bytes=JSON.stringify(reply).length,full=JSON.stringify({revision:1,box}).length
  assert.ok(bytes<128 && full>131072)
  t.diagnostic('Unchanged history response body '+bytes+' bytes vs '+full+' bytes')
  for(const op of [read,next]){
    await another(op,bob,403)
    for(const value of ['',null,'x'.repeat(64),7]) await another({...op,baseHash:value},alice,400)
  }
  await another({op:'transcript',id,baseHash},alice,400)
  await another({op:'transcript',id,revision:1},alice,400)
  await another({...next,baseHash:'0'.repeat(64)},alice,409)
  assert.deepEqual(await another({...read,baseHash:'0'.repeat(64)},alice),{revision:1,box})
  assert.deepEqual(await another(next,alice),{revision:2})
  await another(next,alice,409)
  assert.deepEqual(await another(read,alice),{revision:2,box:next.box})
  await another({op:'leave',id},alice)
  await another(read,alice,403)
  await another(next,alice,403)
})

test('no hosted copy of new access details or chats, even after restarting both sides',async t=>{
  const {machine,storage,dir,alice,create,link,restart,file}=await setup(t)
  const access=token(340),box=token(98304)
  const {id}=await link(await create(),alice,access)
  await restart()({op:'saveTranscript',id,revision:0,box},alice)
  const paths=readdirSync(join(storage,'web-workspaces'))
  assert.equal(paths.length,1)
  const path=join(storage,'web-workspaces',paths[0])
  assert.equal(statSync(path).mode&0o077,0)
  assert.deepEqual(JSON.parse(readFileSync(path)),{pool:id,access,box,revision:1})
  assert.deepEqual(readdirSync(dir),['tasks.json'])
  for(const value of [access,box]) assert(!readFileSync(file,'utf8').includes(value))
  assert.deepEqual(await restart()({op:'transcript',id},alice),{revision:1,box})
  const c=new CloudTasks(machine,{})
  machine.data.devices=[]
  c.workspace.prune()
  assert(!existsSync(path))
  c.close()
})

test('a verified project move preserves machine ownership, encrypted access and history under the new ACL',async t=>{
  const {config,id:oldId,alice,key,create,link,post,machine,file}=await setup(t,provider)
  const aes=value=>crypto.subtle.importKey('raw',Buffer.from(value,'base64url'),'AES-GCM',false,['encrypt','decrypt'])
  const oldProfile=await caller(identity(config))(null,{...alice,...workspace})
  const original=await aes(oldProfile.poolKey),iv=randomBytes(12),pin=await create()
  const wrapping={name:'AES-GCM',iv,additionalData:Buffer.from('luma.workspace.pool.v1|'+origin)}
  const access=Buffer.from(JSON.stringify({id:machine.data.devices[0].id,pin,token:token()}))
  const sealed=await crypto.subtle.encrypt(wrapping,original,access)
  const {id,expires}=await link(pin,alice,Buffer.concat([iv,Buffer.from(sealed)]).toString('base64url'))
  const verifier=token(),challenge=createHash('sha256').update(verifier).digest('hex')
  await post({op:'verifyDevice',key,id,label:'macos',challenge})
  await post({op:'claimDevice',challenge},alice)
  const computer=await post({op:'finishDevice',verifier})
  const chat=randomUUID(),chats=(call,session,key)=>createChats({pool:id,key,
    load:()=>call({op:'transcript',id},session),save:data=>call({op:'saveTranscript',id,...data},session)})
  await chats(post,alice,original).append(chat,{role:'user',text:'Before moving'})
  const registry=readFileSync(file)

  const url='https://destination.supabase.co',user={id:randomUUID(),email:'changed@example.test',aud:'authenticated',
    role:'authenticated',is_anonymous:false,email_confirmed_at:new Date(Date.now()-10000).toISOString()}
  const options={...config,supabase:{...provider.supabase,url,acl:true,preservedFor:url,
    preservedSubjects:{[user.id]:'supabase:fixture:'+oldId}}}
  const migrated=caller(tasks(options),machine),auth=identity(options)
  let allowed=false
  const jwt=await new SignJWT({sub:user.id,email:user.email,role:user.role,session_id:randomUUID(),is_anonymous:false})
    .setProtectedHeader({alg:'HS256'}).setIssuer(url+'/auth/v1').setAudience('authenticated')
    .setIssuedAt().setExpirationTime('10m').sign(randomBytes(32))
  t.mock.method(globalThis,'fetch',async(address,options)=>{
    const endpoint=new URL(address)
    assert.equal(endpoint.origin,url)
    assert.equal(options.method,'GET')
    assert.ok(options.headers.Authorization==='Bearer '+jwt)
    if(endpoint.pathname==='/auth/v1/user') return Response.json(user)
    assert.equal(endpoint.pathname,'/rest/v1/pool_access')
    return Response.json(allowed?[{grant_id:id,expires_at:new Date(expires).toISOString()}]:[])
  })
  const login=async()=>{
    const res={setHeader(k,v){this[k]=v},end(data){this.data=JSON.parse(data)}}
    await auth({method:'GET',headers},res)
    const cookie=res['Set-Cookie'].split(';')[0]
    await auth({method:'POST',headers:{...headers,cookie,origin},body:{nonce:res.data.nonce,accessToken:jwt}},res)
    assert.equal(res.statusCode,200)
    const current={origin,cookie:res['Set-Cookie'].filter(c=>!c.includes('Max-Age=0;')).map(c=>c.split(';')[0]).join('; ')}
    const profile=await caller(auth)(null,{...current,...workspace})
    assert.equal(profile.user.email,user.email)
    assert.ok(profile.poolKey===oldProfile.poolKey)
    return {session:{...current,'x-luma-binding':profile.binding},key:await aes(profile.poolKey)}
  }
  await migrated(list,alice,401)
  const first=await login()
  assert.deepEqual(await migrated(list,first.session),empty)
  await migrated({op:'transcript',id},first.session,403)
  allowed=true
  assert.deepEqual(await migrated({op:'myComputers'},first.session),{computers:[{id:computer.id,label:'macos',paired:true}]})
  const {pools:[pool]}=await migrated(list,first.session)
  assert.equal(pool.id,id)
  const wrapped=Buffer.from(pool.box,'base64url')
  assert(Buffer.from(await crypto.subtle.decrypt({...wrapping,iv:wrapped.subarray(0,12)},first.key,wrapped.subarray(12))).equals(access))
  const restored=chats(migrated,first.session,first.key)
  await restored.refresh()
  assert.equal(restored.messages(chat)[0].text,'Before moving')
  await restored.append(chat,{role:'user',text:'After moving'})
  const next=await login(),reopened=chats(caller(tasks(options),machine),next.session,next.key)
  await reopened.refresh()
  assert.deepEqual(reopened.messages(chat).map(row=>row.text),['Before moving','After moving'])
  assert(readFileSync(file).equals(registry),'No route or ownership record was rewritten')
  allowed=false
  await migrated({op:'send',pin,box:token(80)},next.session,403)
  await migrated({op:'transcript',id},next.session,403)
})

test('legacy migration keeps an intact copy until durable receipt, then erases both portal ciphertexts',async t=>{
  const {machine,dir,alice,bob,create,link,restart,file,key,config,storage}=await setup(t)
  const pin=await create(),access=token(200),box=token(600)
  const {id}=await link(pin,alice,access)
  const registry=JSON.parse(readFileSync(file))
  const entry=registry.pins[0][4]
  registry.version=2
  delete entry.route
  entry.box=access
  writeFileSync(file,JSON.stringify(registry))
  rmSync(join(storage,'web-workspaces'),{recursive:true})
  mkdirSync(join(dir,'transcripts'))
  const path=join(dir,'transcripts',id+'.json')
  writeFileSync(path,JSON.stringify({revision:7,box}))
  const post=caller(tasks(config))
  assert((await post({op:'receive',key})).migrate)
  await post({op:'legacy',key:token(),pin},{},403)
  await post({op:'legacy',key,pin:route()},{},403)
  await post({op:'migrated',key,pin,id,baseHash:route()},{},409)
  await post({op:'saveTranscript',id,revision:7,box:token()},alice,426)
  assert(existsSync(path))
  const c=new CloudTasks(machine,{},async b=>{
    if(b.op==='migrated') throw Error('connection lost')
    return post(b)
  })
  await c.migrate(key)
  assert(existsSync(path))
  assert.equal(readdirSync(join(storage,'web-workspaces')).length,1)
  const confirmed=restart()
  c.send=payload=>confirmed(payload)
  await c.migrate(key)
  c.close()
  assert(!existsSync(path))
  assert(!readFileSync(file,'utf8').includes(access))
  assert.deepEqual(await restart()({op:'legacy',key,pin}),{})
  assert.equal((await restart()(list,alice)).pools[0].box,access)
  assert.deepEqual(await restart()({op:'transcript',id},alice),{revision:7,box})
  await restart()({op:'transcript',id},bob,403)
})

test('offline coordinator retains a revocable opaque link without a stored machine name or key',async t=>{
  const {create,link,alice,config,restart,expires}=await setup(t)
  const {id}=await link(await create())
  const cold=caller(tasks({...config,sendMs:20}))
  assert.deepEqual(await cold(list,alice),{pools:[{id,expires,offline:true}]})
  await cold({op:'leave',id},alice)
  assert.deepEqual(await restart()(list,alice),empty)
})

test('startup prunes interrupted registry writes, keeping unrelated files and active records',async t=>{
  const {file,dir,restart,alice,create,link}=await setup(t)
  const {id}=await link(await create())
  const interrupted=file+'.'+randomBytes(12).toString('hex'),other=join(dir,'tasks.json.notes')
  writeFileSync(interrupted,'prior registry')
  writeFileSync(other,'keep')
  const after=restart()
  assert(!existsSync(interrupted))
  assert(existsSync(other))
  assert.equal((await after(list,alice)).pools[0].id,id)
})

test('a storage receipt cannot stand in for a command result and late reads lose access',async t=>{
  const {config,key,alice,create,link}=await setup(t)
  const pin=await create(),{id}=await link(pin)
  const post=caller(tasks(config))
  const pending=post({op:'send',pin,box:token(60)},alice)
  const [task]=(await post({op:'receive',key})).tasks
  await post({op:'stored',key,id:task.id,result:{status:200}},{},403)
  await post({op:'result',key,id:task.id,box:token(70)})
  await pending
  const reading=post({op:'transcript',id},alice,403)
  const [read]=(await post({op:'receive',key})).tasks
  assert.equal(read.storage.op,'transcript')
  await post({op:'result',key,id:read.id,box:token(70)},{},403)
  await post({op:'remove',pin,key})
  await reading
  await post({op:'stored',key,id:read.id,result:{status:200,box:null,revision:0}},{},403)
})

test('desktop sign-in discovers one computer without granting access, and reserves owner invitations for that account',async t=>{
  const {alice,bob,post,restart,file}=await setup(t,provider)
  const verifier=token(),challenge=createHash('sha256').update(verifier).digest('hex')
  await post({op:'startDevice',label:'macos',challenge})
  assert.deepEqual(await post({op:'finishDevice',verifier}),{pending:true})
  await post({op:'claimDevice',challenge},{},403)
  await post({op:'finishDevice',verifier:token()},{},403)
  assert.deepEqual(await post({op:'claimDevice',challenge},alice),{ok:true,linked:false})
  await post({op:'claimDevice',challenge},bob,409)
  const {key,id,email}=await post({op:'finishDevice',verifier})
  assert.equal(email,'same@example.test')
  await post({op:'finishDevice',verifier},{},403)
  const load={op:'myComputers'}
  assert.deepEqual(await restart()(load,alice),{computers:[{label:'macos',paired:false,id}]})
  assert.deepEqual(await post(load,bob),{computers:[]})
  assert.deepEqual(await post(list,alice),empty)
  const pin=route()
  await post({op:'createWorkspace',key,pin})
  const packed={op:'send',pin,box:token(80)}
  await post(packed,bob,403)
  await post(packed,{},403)
  for(const value of [email,verifier,challenge,key,pin]) assert(!readFileSync(file,'utf8').includes(value))
  await post({op:'disable',key})
  assert.deepEqual(await post(load,alice),{computers:[]})
  await post({op:'persist',key},{},403)
})
test('pair first then sign in as the same account keeps the same pool, and no other login can claim it',async t=>{
  const {key,alice,bob,create,post,link,restart}=await setup(t)
  const {id}=await link(await create())
  const verifier=token(),challenge=createHash('sha256').update(verifier).digest('hex')
  await post({op:'verifyDevice',key,id,label:'linux',challenge})
  await post({op:'claimDevice',challenge},bob,409)
  assert.deepEqual(await post({op:'claimDevice',challenge},alice),{ok:true,linked:true})
  const finished=await post({op:'finishDevice',verifier})
  assert.equal(finished.key,undefined)
  assert.deepEqual(await restart()({op:'myComputers'},alice),{computers:[{id:finished.id,label:'linux',paired:true}]})
  assert.equal((await post(list,alice)).pools.length,1)
  await post({op:'leave',id},alice)
  assert.deepEqual(await post(list,alice),empty)
})

for(const first of ['sign in','pair']){
  test(first+' first: an invited member gets a separate workspace and revocation leaves the owner intact',async t=>{
    const {machine,storage,config,id,alice,bob,post,restart}=await setup(t,provider)
    // Two different subjects use the same email. A second owner login has a
    // new binding. Only the temporary coordinator knows its local member IDs.
    const otherOwner=await signin(config,id,{email:'changed@example.test'})
    const hub=new Hub(storage,{hostPlatform:'linux'})
    hub.data.cloud=machine.data.cloud
    machine.data=hub.data
    machine.save=()=>hub.save()
    hub.pool={state:()=>({coordinatorId:'mac'})}
    const member=hub.manage({op:'create',name:'Guest'}).account
    let removal
    const cloud=new CloudTasks(hub,{assistance:{status:()=>({})},metrics:{view:()=>({})}},data=>{
      const response=post(data)
      if(data.op==='remove') removal=response
      return response
    })
    t.after(()=>cloud.close())
    async function signInComputer(user,fresh=false){
      const verifier=token(),challenge=createHash('sha256').update(verifier).digest('hex')
      const request=fresh?{op:'startDevice'}:{op:'verifyDevice',key:hub.data.cloud.key,id:cloud.ownerPool()}
      await post({...request,label:'linux',challenge})
      if(!fresh) await post({op:'claimDevice',challenge},bob,409)
      assert.deepEqual(await post({op:'claimDevice',challenge},user),{ok:true,linked:!fresh})
      const result=await post({op:'finishDevice',verifier})
      if(fresh) hub.data.cloud={key:result.key,expires:result.expires}
      else assert.equal(result.key,undefined)
      hub.data.cloud.machineId=result.id
      return result.id
    }
    async function pair(accountId,user){
      const {link}=await cloud.invite(accountId,true)
      const params=new URL(link).searchParams,pin=params.get('pin'),peer={pin}
      let receipt
      const relay=async payload=>{
        const key=hub.data.cloud.key,receiving=post({op:'receive',key})
        const delivery=post(payload,user)
        const {tasks:[task]}=await receiving
        await cloud.process(task,key)
        const reply=await delivery
        receipt=reply.receipt
        return reply
      }
      const body=Buffer.from(JSON.stringify({code:params.get('code'),name:'Browser',platform:'web',capabilities:[]}))
      peer.token=(await cloudExchange(peer,'pair',body,relay)).token
      const read=()=>cloudExchange(peer,'state',undefined,relay)
      assert.equal((await read()).account.id,accountId)
      const grant=await post({op:'link',pin,receipt,box:token(120)},user)
      return {read,pin,id:grant.id}
    }
    if(first==='sign in') await signInComputer(alice,true)
    const owner=await pair('owner',alice)
    const guest=await pair(member.id,bob)
    assert.equal(cloud.ownerPool(),owner.id)
    const computer=await signInComputer(otherOwner)
    const computers={op:'myComputers'}
    assert.deepEqual(await post(computers,alice),{computers:[{id:computer,label:'linux',paired:true}]})
    assert.deepEqual(await post(computers,bob),{computers:[]})
    assert.deepEqual((await post(list,bob)).pools.map(p=>p.id),[guest.id])
    assert.deepEqual((await post(list,otherOwner)).pools.map(p=>p.id),[owner.id])
    await post({op:'send',pin:owner.pin,box:token(70)},bob,403)
    await post({op:'leave',id:owner.id},bob,403)
    await post({op:'transcript',id:guest.id},alice,403)
    const host=async()=> (await guest.read()).devices.find(d=>d.id==='mac')
    assert.equal(await host(),undefined)
    hub.share('mac',{deviceId:'mac',accountId:member.id,capabilities:['note']})
    assert.deepEqual((await host()).capabilities,['note'])
    hub.share('mac',{deviceId:'mac',accountId:member.id,capabilities:[]})
    assert.equal(await host(),undefined)
    hub.manage({op:'remove',accountId:member.id})
    cloud.maintain()
    assert(removal)
    await removal
    await post({op:'send',pin:guest.pin,box:token(70)},bob,403)
    const reopened=restart()
    assert.deepEqual(await reopened(list,bob),empty)
    assert.deepEqual((await reopened(list,otherOwner)).pools.map(p=>p.id),[owner.id])
    assert.equal((await owner.read()).account.role,'owner')
  })
}

test('desktop CloudTasks sign-in and repeat sign-in finish through the portal without granting a workspace',async t=>{
  const {post,alice,bob,config,id,storage,restart}=await setup(t,provider)
  const host={hostPlatform:'macos',file:join(storage,'fixture.json'),data:{devices:[]},saves:0,save(){this.saves++}}
  const messages=[]
  const cloud=new CloudTasks(host,{},async request=>{
    const result=await post(request)
    messages.push([request.op,result.pending===true])
    return result
  })
  t.after(()=>cloud.close())
  const signed=await signin(config,id,{email:'fresh@example.test'})
  for(const user of [alice,signed]){
    const before=host.data.cloud,request=await cloud.setup({op:'signIn'})
    assert.deepEqual(Object.keys(request).sort(),['challenge','expires'])
    await tick() // Let the coordinator's first poll return pending.
    assert.deepEqual(messages.splice(0),[[before?'verifyDevice':'startDevice',false],['finishDevice',true]])
    assert.equal(cloud.status.signInPending,true)
    assert.equal(host.data.cloud,before)
    const claim={op:'claimDevice',challenge:request.challenge}
    if(before) await post(claim,bob,409)
    assert.deepEqual(await post(claim,user),{ok:true,linked:false})
    // Run the next poll directly instead of waiting for its retry timer.
    await cloud.finishSignIn(cloud.signIn)
    assert.deepEqual(messages.splice(0),[['finishDevice',false]])
    assert.equal(cloud.status.signInPending,false)
    assert.equal(cloud.status.signedIn,true)
    assert.equal(cloud.status.paired,false)
    assert.equal(cloud.status.expires,Date.UTC(9999,11,31))
    assert.equal(cloud.status.email,before?'fresh@example.test':'same@example.test')
    if(before){
      assert.equal(host.data.cloud.key,before.key)
      assert.equal(cloud.status.machineId,before.machineId)
    }
    assert.deepEqual(await post(list,user),empty)
  }
  assert.equal(host.saves,2)
  const read=restart()
  assert.deepEqual(await read({op:'myComputers'},signed),{computers:[{id:cloud.status.machineId,label:'macos',paired:false}]})
  assert.deepEqual(await read({op:'myComputers'},bob),{computers:[]})
})

test('note attachment chunks require a signed-in linked owner and stay out of relay storage',async t=>{
  const {post,create,link,key,alice,bob,file}=await setup(t,provider)
  const pin=await create()
  const chunk={op:'noteFile',pin,box:token(526000)}
  await post(chunk,alice,413)
  await link(pin)
  await post(chunk,bob,403)
  await post(chunk,{},403)
  await post({...chunk,box:token(570001)},alice,400)
  const reply=post(chunk,alice)
  const {tasks:[task]}=await post({op:'receive',key})
  assert.ok(task && task.box===chunk.box)
  await post(chunk,alice,429)
  const receipt=token(96)
  await post({op:'result',key,id:task.id,box:receipt})
  assert.equal((await reply).box,receipt)
  const serialized=readFileSync(file,'utf8')
  assert(!serialized.includes(chunk.box.slice(0,96)))
  assert(!serialized.includes(receipt))
})

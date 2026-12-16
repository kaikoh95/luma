// SQLite, synthetic identities and a disposable self-hosted registry. Nothing
// contacts the network or reads a running coordinator's state.
import test from 'node:test'
import assert from 'node:assert/strict'
import {AsyncLocalStorage} from 'node:async_hooks'
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {EncryptJWT} from 'jose'
import {createTaskStore,tasks} from './lib/tasks.js'

const token=(bytes=32)=>randomBytes(bytes).toString('base64url')
const hash=(bytes=32)=>randomBytes(bytes).toString('hex')
const digest=v=>createHash('sha256').update(v).digest('hex')
const secret=token(),origin='https://portal.example.test'
const settings={origin,secret,clientId:'123-test.apps.googleusercontent.com',receiveMs:2000,sendMs:2000}
const proof=(name,value)=>createHmac('sha256',Buffer.from(secret,'base64url')).update('tasks:v1:'+name+':'+value).digest('hex')
function database(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  return {
    sql:{exec:(query,...args)=>db.prepare(query).all(...args)},
    transactionSync(work){
      db.exec('BEGIN IMMEDIATE')
      try{
        const result=work()
        db.exec('COMMIT')
        return result
      }catch(error){db.exec('ROLLBACK'); throw error}
    }
  }
}
const context=new AsyncLocalStorage()
function client(options){
  const handler=tasks({...settings,...options})
  return (body,status=200,session={})=>context.run(Symbol(),async()=>{
    const id=context.getStore()
    const headers={host:new URL(origin).host,'content-type':'application/json',...session}
    const res=new EventEmitter()
    res.setHeader=()=>{}
    res.end=text=>{assert.equal(context.getStore(),id);res.body=JSON.parse(text)}
    res.off=(...args)=>{
      assert.equal(context.getStore(),id)
      return EventEmitter.prototype.off.apply(res,args)
    }
    await handler({body,method:'POST',headers},res)
    assert.equal(res.statusCode,status,body.op)
    if(status!==200) assert.deepEqual(res.body,{error:'Task unavailable.'})
    assert.equal(res.listenerCount('close'),0)
    return res.body
  })
}
async function browser(sub,acl=false){
  const binding=token(),exp=Math.floor(Date.now()/1000)+300
  const cookie=async(name,values)=>name+'='+await new EncryptJWT({sub,binding,...values})
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience(name)
    .setIssuedAt().setExpirationTime(exp).encrypt(Buffer.from(secret,'base64url'))
  const cookies=[await cookie('__Host-luma',acl?{provider:'supabase',parts:1}:{})]
  if(acl) cookies.push(await cookie('__Host-luma-acl',{jwt:'synthetic.test.only'}))
  return {origin,cookie:cookies.join('; '),'x-luma-binding':binding}
}
function fixture(sub='fixture',legacy=false){
  const key=token(),pin=hash(),id=hash(16),expires=Date.UTC(9999,11,31)
  const account=proof('account',sub),coordinator=proof('key',key)
  const link={id,account,...(legacy?{box:token(180)}:{route:digest(pin)})}
  const registry={version:3,keys:[[coordinator,expires]],machines:[[coordinator,account,'macos']],
    pins:[[proof('pin',pin),coordinator,expires,true,link,true]]}
  return {registry,key,pin,id,link,expires}
}

test('readiness is explicit, validation and initialization are atomic, and a restart cannot overwrite enrollment',async t=>{
  const db=database(t),store=createTaskStore(db),f=fixture('fixture',true)
  assert.equal(store.ready(),false)
  await client({store})({op:'peek',key:f.key},503)
  for(const input of ['{not valid','',null,undefined,{...f.registry,version:42},
    {...f.registry,pins:[...f.registry.pins,...f.registry.pins]}, {...f.registry,machines:[]}]){
    assert.throws(()=>store.initialize(input),/^Error: Cannot initialize task routing$/)
  }
  const valid={id:f.id,revision:2,box:token(82)}
  for(const invalid of [{...valid,id:hash(16)},{...valid,box:'not ciphertext'},{...valid,revision:0}]){
    assert.throws(()=>store.initialize(f.registry,[invalid]),/Cannot initialize task routing/)
    assert.equal(store.ready(),false)
    assert.equal(createTaskStore(db).ready(),false)
  }
  store.initialize()
  assert.equal(store.ready(),true)
  assert.equal(createTaskStore(db).ready(),true)
  assert.throws(()=>store.initialize(f.registry),/already initialized/)
  assert.throws(()=>createTaskStore(db).initialize(),/already initialized/)
  await client({store})({op:'peek',key:f.key},403)
})

test('a legacy registry larger than one SQLite row is restored in order, while a missing route rejects startup',t=>{
  const db=database(t),store=createTaskStore(db)
  const expires=Date.UTC(9999,11,31)
  const keys=Array.from({length:9},()=>[hash(),expires])
  const pins=keys.flatMap(([key])=>Array.from({length:64},()=>[
    hash(),key,expires,true,{id:hash(16),account:hash(),box:token(3024)}
  ]))
  const registry={version:2,keys,pins}
  assert(Buffer.byteLength(JSON.stringify(registry))>2*1024*1024)
  store.initialize(registry)
  assert(db.sql.exec('SELECT max(length(payload)) AS n FROM luma_task_routes')[0].n<131072)
  const restored=createTaskStore(db)
  assert.equal(restored.ready(),true)
  assert.equal(digest(JSON.stringify(restored.load().pins)),digest(JSON.stringify(pins)))
  db.sql.exec('DELETE FROM luma_task_routes WHERE id=?',pins[0][0])
  assert.throws(()=>createTaskStore(db),/^Error: Cannot read inbox configuration$/)
})

test('expiry on the next request removes stale grants and legacy history after an idle object wakes',async t=>{
  const db=database(t),store=createTaskStore(db)
  const {registry,id,key}=fixture('fixture',true)
  const expires=Date.now()+5000
  registry.keys[0][1]=expires
  registry.pins[0][2]=expires
  store.initialize(registry,[{id,revision:1,box:token(90)}])
  const request=client({store})
  await request({op:'peek',key})
  t.mock.method(Date,'now',()=>expires+1)
  await request({op:'peek',key},403)
  assert.deepEqual(db.sql.exec('SELECT * FROM luma_legacy_history'),[])
  const clean=createTaskStore(db).load()
  assert.deepEqual(clean,{version:3,keys:[],pins:[]})
})

test('filesystem enrollment survives SQL import, cross-request delivery and restart without storing pending messages',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-storage-fixture-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const local=client({dir}),session=await browser('fixture')
  const {ticket}=await local({op:'issue'},200,session)
  const {key}=await local({op:'register',ticket}),pin=hash()
  await local({op:'create',key,pin})
  await local({op:'activate',key,pin})
  const db=database(t),store=createTaskStore(db)
  store.initialize(readFileSync(join(dir,'tasks.json'),'utf8'))
  const request=client({store}),receive=request({op:'receive',key})
  const box=token(160),send=request({op:'send',pin,box})
  const {tasks:[task]}=await receive
  assert.equal(task.box,box)
  const response=token(320)
  await request({op:'result',key,id:task.id,box:response})
  assert.equal((await send).box,response)
  for(const value of [pin,key,ticket,box,response])
    assert(!JSON.stringify(db.sql.exec('SELECT * FROM luma_task_routes')).includes(value))
  const restart=client({store:createTaskStore(db)})
  await restart({op:'result',key,id:task.id,box:response},403)
  assert.equal((await restart({op:'peek',key})).pending,false)
  const waiting=restart({op:'send',pin,box},403)
  await restart({op:'remove',key,pin})
  await waiting
  const after=client({store:createTaskStore(db)})
  await after({op:'send',pin,box},403)
  await after({op:'disable',key})
  await client({store:createTaskStore(db)})({op:'peek',key},403)
})

test('SQL restores only personal grants for the correct account and still checks the live Supabase ACL',async t=>{
  const db=database(t),store=createTaskStore(db)
  const sub='supabase:fixture:'+randomUUID(),other='supabase:fixture:'+randomUUID()
  const {registry,id,pin}=fixture(sub)
  store.initialize(registry)
  const supabase={url:'https://fixture.supabase.co',publishableKey:'sb_publishable_portal_fixture',acl:true}
  let allowed=false
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(new URL(url).pathname,'/rest/v1/pool_access')
    assert.equal(options.headers.Authorization,'Bearer synthetic.test.only')
    return Response.json(allowed?[{grant_id:id,expires_at:new Date(Date.now()+300000).toISOString()}]:[])
  })
  const owner=await browser(sub,true),guest=await browser(other,true)
  const request=client({store:createTaskStore(db),supabase})
  const send={op:'send',pin,box:token(90)}
  await request(send,403)
  await request(send,403,guest)
  await request(send,403,owner)
  assert.deepEqual((await request({op:'myComputers'},200,guest)).computers,[])
  const mine=async()=>(await request({op:'myComputers'},200,owner)).computers
  assert.equal((await mine())[0].paired,false)
  allowed=true
  assert.equal((await mine())[0].paired,true)
  await request(send,403,guest)
  allowed=false
  await request(send,403,owner)
})

test('legacy history migrates only on a matching receipt and rollback preserves the route and ciphertext together',async t=>{
  const db=database(t),store=createTaskStore(db)
  const {registry,id,pin,key,link}=fixture('fixture',true)
  const revision=4,box=token(500)
  store.initialize(JSON.stringify(registry),[{id,revision,box}])
  const request=client({store:createTaskStore(db)})
  const session=await browser('fixture')
  assert.deepEqual(await request({op:'transcript',id},200,session),{revision,box})
  const receipt={op:'migrated',id,pin,key,baseHash:digest(JSON.stringify([id,link.box,revision,box]))}
  await request({...receipt,baseHash:hash()},409)
  db.sql.exec("CREATE TRIGGER failDelete BEFORE DELETE ON luma_legacy_history BEGIN SELECT RAISE(ABORT,'fixture'); END")
  await request(receipt,503)
  assert.equal((await request({op:'legacy',key,pin})).record.box,box)
  db.sql.exec('DROP TRIGGER failDelete')
  const restart=client({store:createTaskStore(db)})
  assert.equal((await restart({op:'legacy',key,pin})).record.box,box)
  await restart(receipt)
  assert.deepEqual(await restart({op:'legacy',key,pin}),{})
  assert.deepEqual(db.sql.exec('SELECT * FROM luma_legacy_history'),[])
  assert(!JSON.stringify(db.sql.exec('SELECT * FROM luma_task_routes')).includes(link.box))
  await client({store:createTaskStore(db)})({op:'peek',key})
})

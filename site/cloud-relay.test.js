// Run the actual worker and SQLite-backed Durable Object in a local workerd.
// All sessions, identifiers, traffic and storage belong to this test alone.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac,randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {build} from 'esbuild'
import {EncryptJWT} from 'jose'
import {Miniflare} from 'miniflare'
import {origin,screens} from './server.js'

const config=JSON.parse(readFileSync(new URL('./wrangler.json',import.meta.url)))
const version='0123456789abcdef'
const ip={'CF-Connecting-IP':'192.0.2.15'}
const project={url:'https://fixture.supabase.co',publishableKey:'sb_publishable_fixture_only',acl:true}
const token=()=>randomBytes(32).toString('base64url')
const pin=()=>randomBytes(32).toString('hex')
const secret=token()
const proof=(name,value)=>createHmac('sha256',Buffer.from(secret,'base64url')).update('tasks:v1:'+name+':'+value).digest('hex')
const until=Date.UTC(9999,11,31)

async function bundle(){
  const result=await build({
    absWorkingDir:import.meta.dirname,entryPoints:[config.main],bundle:true,write:false,
    format:'esm',platform:'browser',target:'es2022',external:['node:*','cloudflare:*'],
    plugins:[{name:'test-public-routes',setup(plugin){
      plugin.onResolve({filter:/build\/cloud\/generated\.js$/},()=>({path:'routes',namespace:'fixture'}))
      plugin.onLoad({filter:/.*/,namespace:'fixture'},()=>({
        contents:'export const origin='+JSON.stringify(origin)+',version='+JSON.stringify(version)+
          ',screens=new Map('+JSON.stringify([...screens])+')'
      }))
    }}]
  })
  return result.outputFiles[0].text
}
async function runtime(t,acl){
  const dir=mkdtempSync(join(tmpdir(),'luma-workerd-'))
  let mf
  t.after(async()=>{
    await mf?.dispose()
    rmSync(dir,{recursive:true,force:true})
  })
  const manifest={mainModule:'worker.mjs',modulesRoot:dir,modules:{'worker.mjs':{type:'esm',contents:await bundle()}}}
  const {name,compatibility_date:compatibilityDate,compatibility_flags:compatibilityFlags}=config
  const [{name:binding,class_name:exportName}]=config.durable_objects.bindings
  const text=value=>({type:'text',value})
  async function start(seed){
    await mf?.dispose()
    const env={
      [binding]:{type:'durable-object',worker:name,exportName},
      PORTAL_CONFIG:text(JSON.stringify(project)),PORTAL_SECRET:text(secret),
      ...(seed?{PORTAL_SEED:text(JSON.stringify(seed))}:{})
    }
    mf=new Miniflare({cf:false,logRequests:false,telemetry:{enabled:false},resourcePersistencePath:dir,
      workers:[{config:{name,compatibilityDate,compatibilityFlags,manifest,env,
        exports:{[exportName]:{type:'durable-object',storage:'sqlite'}}},
        dev:{stripCfConnectingIp:false,outboundService:{type:'fetcher',handler:acl}}}]})
    await mf.ready
  }
  const get=url=>mf.dispatchFetch(url,{headers:ip})
  async function post(body,status=200,session={}){
    const response=await mf.dispatchFetch(origin+'/api/tasks',{method:'POST',
      headers:{...ip,'content-type':'application/json',...session},body:JSON.stringify(body)})
    assert.equal(response.status,status,body.op)
    assert.match(response.headers.get('cache-control'),/no-store/)
    if(status===503) return response.body?.cancel()
    const value=await response.json()
    if(status!==200) assert.deepEqual(value,{error:'Task unavailable.'})
    return value
  }
  return {start,get,post}
}
async function browser(sub){
  const binding=token(),exp=Math.floor(Date.now()/1000)+300
  const cookie=async(name,value)=>name+'='+await new EncryptJWT({sub,binding,...value})
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience(name)
    .setIssuedAt().setExpirationTime(exp).encrypt(Buffer.from(secret,'base64url'))
  const session=await cookie('__Host-luma',{provider:'supabase',parts:1})
  const proof=await cookie('__Host-luma-acl',{jwt:'synthetic.fixture.test'})
  return {origin,'sec-fetch-site':'same-origin','x-luma-binding':binding,cookie:[session,proof].join('; ')}
}

test('workerd relays concurrent requests once, checks membership and preserves grants and revocations across deployments',
  {timeout:15000}, async t=>{
  const key=token(),other=token(),a=pin(),b=pin(),personal=pin()
  const id=randomBytes(16).toString('hex'),sub='supabase:fixture:'+randomUUID()
  const account=proof('account',sub),first=proof('key',key),second=proof('key',other)
  const seed={version:3,keys:[[first,until],[second,until]],machines:[[first,account,'macos']],
    pins:[[proof('pin',a),first,until,true,null],[proof('pin',b),second,until,true,null],
      [proof('pin',personal),first,until,true,{id,account,route:pin()},true]]}
  let allowed=false,checks=0
  const {start,get,post}=await runtime(t,request=>{
    const target=new URL(request.url)
    if(target.origin!==project.url || target.pathname!=='/rest/v1/pool_access' || request.method!=='GET' ||
      request.headers.get('Authorization')!=='Bearer synthetic.fixture.test') return Response.error()
    checks++
    return Response.json(allowed?[{grant_id:id,expires_at:new Date(Date.now()+60000).toISOString()}]:[])
  })
  // A fresh object without enrollment must fail closed, then accept one
  // operator-provided registry when the next deployment supplies it.
  await start()
  await post({op:'peek',key},503)
  await start(seed)
  const session=await get(origin+'/api/session')
  assert.equal(session.status,200)
  assert.equal(session.headers.get('x-luma-revision'),version)
  assert.equal(session.headers.get('cache-control'),'private, no-store')
  assert.ok(session.headers.getSetCookie().some(v=>v.startsWith('__Host-luma-challenge=') && v.includes('HttpOnly')))
  assert.equal((await session.json()).supabase.url,project.url)
  assert.equal((await get('https://unrelated.invalid/api/session')).status,404)
  const send=(pin,status,headers)=>post({op:'send',pin,box:token()},status,headers)
  const receive=key=>post({op:'receive',key})
  const reply=(key,id,box,status)=>post({op:'result',key,id,box},status)

  // Both receivers wait before either sender arrives. Neither long-poll
  // can hold the Durable Object input gate or resolve the other inbox.
  const pollA=receive(key),pollB=receive(other)
  await delay(25)
  const pendingA=send(a),pendingB=send(b)
  const [{tasks:[taskA]},{tasks:[taskB]}]=await Promise.all([pollA,pollB])
  assert.notEqual(taskA.id,taskB.id)
  assert.equal((await post({op:'peek',key})).pending,false)
  await reply(other,taskA.id,token(),403)
  const resultA=token(),resultB=token()
  await Promise.all([reply(other,taskB.id,resultB),reply(key,taskA.id,resultA)])
  assert.equal((await pendingA).box,resultA)
  assert.equal((await pendingB).box,resultB)
  await reply(key,taskA.id,resultA,403)

  const owner=await browser(sub)
  await send(personal,403)
  await send(personal,403,owner)
  allowed=true
  const pending=send(personal,200,owner)
  const {tasks:[personalTask]}=await receive(key)
  const result=token()
  await reply(key,personalTask.id,result)
  assert.equal((await pending).box,result)
  allowed=false
  await send(personal,403,owner)
  assert.equal(checks,3)

  const extra=pin()
  await post({op:'create',key,pin:extra})
  await post({op:'activate',key,pin:extra})
  const revoked=send(a,403)
  const {tasks:[claimed]}=await receive(key)
  await post({op:'remove',key,pin:a})
  await revoked
  await reply(key,claimed.id,token(),403)
  await start()
  await send(a,403)
  await send(personal,403,owner)
  const later=send(extra)
  const {tasks:[accepted]}=await receive(key)
  await reply(key,accepted.id,result)
  assert.equal((await later).box,result)
  await post({op:'disable',key})
  // A stale seed carried by a newer deployment cannot restore revoked access.
  await start(seed)
  await post({op:'peek',key},403)
  await send(extra,403)
  assert.equal((await post({op:'peek',key:other})).pending,false)
})

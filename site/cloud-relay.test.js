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
import {origin} from './server.js'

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
        contents:'export const origin='+JSON.stringify(origin)+',version='+JSON.stringify(version)
      }))
    }}]
  })
  return result.outputFiles[0].text
}
async function runtime(t,acl,assets){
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
      ...(assets?{[config.assets.binding]:{type:'fetcher',handler:assets}}:{}),
      ...(seed?{PORTAL_SEED:text(JSON.stringify(seed))}:{})
    }
    mf=new Miniflare({cf:false,logRequests:false,telemetry:{enabled:false},resourcePersistencePath:dir,
      workers:[{config:{name,compatibilityDate,compatibilityFlags,manifest,env,
        exports:{[exportName]:{type:'durable-object',storage:'sqlite'}}},
        dev:{stripCfConnectingIp:false,outboundService:{type:'fetcher',handler:acl}}}]})
    await mf.ready
  }
  const get=(url,method='GET')=>mf.dispatchFetch(url,{headers:ip,method,redirect:'manual'})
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

test('plain http pages move to https and the API stays closed',async t=>{
  const {start,get}=await runtime(t,()=>Response.error(),()=>new Response('page',{headers:{'Content-Type':'text/html'}}))
  await start()
  const http=origin.replace('https:','http:')
  for(const method of ['GET','HEAD']) for(const path of ['/','/install/ios','/?x=1','//elsewhere.invalid/a']){
    const res=await get(http+path,method)
    assert.equal(res.status,308,method+' '+path)
    assert.equal(res.headers.get('Location'),origin+path)
  }
  assert.equal((await get(http+'/api/session')).status,404)
  assert.equal((await get(http+'/','POST')).status,404)
  assert.equal((await get('http://unrelated.invalid/')).status,404)
})

test('workerd serves public install guides without redirecting or exposing the workspace',async t=>{
  const assets=[]
  const {start,get}=await runtime(t,()=>Response.error(),request=>{
    assets.push([request.method,request.url])
    return new Response(request.method==='HEAD'?null:'Install Luma',{headers:{'Content-Type':'text/html'}})
  })
  await start()
  const common=await get(origin+'/install')
  assert.equal(await common.text(),'Install Luma')
  assert.deepEqual(assets.shift(),['GET',origin+'/install'])
  for(const method of ['GET','HEAD']){
    for(const device of ['ios','android','macos','windows','linux-x64','linux-arm64']){
      const res=await get(origin+'/install/'+device,method)
      assert.equal(res.status,200,method+' '+device)
      assert.deepEqual(assets.shift(),[method,origin+'/install'])
      assert.equal(await res.text(),method==='HEAD'?'':'Install Luma')
      assert.equal(res.headers.get('Cache-Control'),'no-store, no-transform')
      for(const header of ['Content-Security-Policy','Permissions-Policy','Referrer-Policy'])
        assert.equal(res.headers.get(header),common.headers.get(header))
    }
    for(const path of ['android?pair=example','ios/private','ios/','%69os','unknown']){
      const res=await get(origin+'/install/'+path,method)
      assert.equal(res.status,404,path)
    }
    assert.deepEqual(assets,[])
  }
})

test('workerd serves workspace deep links with the same private shell and headers for GET and HEAD',async t=>{
  const html=readFileSync(new URL('./public/workspace.html',import.meta.url),'utf8')
  const assets=[],outbound=[]
  const {start,get}=await runtime(t,request=>{
    outbound.push(request.url)
    return Response.error()
  },request=>{
    assets.push([request.method,request.url])
    if(request.url!==origin+'/workspace') return new Response(null,{status:404})
    return new Response(request.method==='HEAD'?null:html,{headers:{
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'public, max-age=600'
    }})
  })
  await start()
  const note=randomUUID()
  const pages=['','/chat','/chats','/remotes/browsers','/remotes/desktops','/remotes/beams','/notes','/notes/new','/notes/'+note,'/goals','/schedules',
    '/workflows','/clipboard','/advanced','/usage','/settings','/account','/constellation','/history','/install']
  const aliases=[['/',''],['/home',''],['/organizer','/notes'],['/organizer/note/'+note,'/notes/'+note],
    ['/browsers','/remotes/browsers'],['/remotes','/remotes/browsers'],
    ['/clips','/clipboard'],['/machines','/constellation'],['/settings/account','/account'],['/settings/accounts','/constellation'],
    ['/settings/pool','/constellation'],['/settings/history','/history'],['/settings/install','/install']]
  const invalid=['/unknown','/notes/not-a-note','/notes/'+note+'/edit','/notes/new?bad=1',
    '/settings/unknown','/chat/extra','/chat/','/browsers/new','/browsers?url=example.org','/settings/pool?bad=1',
    '/remotes/desktops?target=mac','/remotes/browsers/new','/remotes/unknown']
  for(const method of ['GET','HEAD']){
    for(const path of pages){
      const res=await get(origin+'/workspace'+path,method)
      assert.equal(res.status,200,method+' '+path)
      assert.deepEqual(assets.shift(),[method,origin+'/workspace'])
      assert.equal(await res.text(),method==='GET'?html:'')
      const headers=res.headers,csp=headers.get('Content-Security-Policy')
      assert.match(headers.get('Content-Type'),/^text\/html/)
      assert.equal(headers.get('Cache-Control'),'no-store, no-transform')
      assert.equal(headers.get('X-Content-Type-Options'),'nosniff')
      assert.equal(headers.get('X-Frame-Options'),'DENY')
      assert.equal(headers.get('Referrer-Policy'),'no-referrer')
      assert.equal(headers.get('Cross-Origin-Opener-Policy'),'same-origin')
      assert.match(headers.get('Permissions-Policy'),/display-capture=\(self\), microphone=\(self\)/)
      for(const directive of ["default-src 'none'","frame-ancestors 'none'","script-src 'self'","worker-src 'self'","media-src blob:"])
        assert.ok(csp.split('; ').includes(directive),directive)
    }
    for(const [alias,path] of aliases){
      const res=await get(origin+'/workspace'+alias,method)
      assert.equal(res.status,302,method+' '+alias)
      assert.equal(res.headers.get('Location'),'/workspace'+path)
      assert.equal(res.headers.get('Cache-Control'),'no-store')
      assert.equal(await res.text(),'')
    }
    for(const path of invalid){
      const res=await get(origin+'/workspace'+path,method)
      assert.equal(res.status,404,method+' '+path)
      assert.equal(res.headers.get('Cache-Control'),'no-store')
      assert.equal(res.headers.get('Location'),null)
      assert.equal(await res.text(),'')
    }
    assert.deepEqual(assets,[],'Aliases and unrecognized paths must not read workspace HTML')
  }
  assert.deepEqual(outbound,[])
})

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
  // The full native clipboard envelope fits the worker and Durable Object.
  // A signed-in owner still cannot use it on their web route.
  const chunk={op:'clipFile',pin:a,box:randomBytes(570000).toString('base64url')}
  await post({...chunk,pin:personal},403)
  await post({...chunk,pin:personal},403,owner)
  await post(chunk,403,owner)
  const upload=post(chunk)
  const {tasks:[part]}=await receive(key)
  assert.ok(part.box===chunk.box)
  const acceptedPart=token()
  await reply(key,part.id,acceptedPart)
  assert.deepEqual(await upload,{box:acceptedPart})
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

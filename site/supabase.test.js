import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {beforeEach, test} from 'node:test'
import {EncryptJWT, SignJWT, jwtDecrypt} from 'jose'
import {identity, publicSupabase, signedInSubject, workspaceSession} from './lib/auth.js'
import {tasks} from './lib/tasks.js'
import {headers as portalHeaders} from './lib/headers.js'

const session='__Host-luma', challenge='__Host-luma-challenge'
const origin='https://example.invalid', secret=randomBytes(32).toString('base64url')
const clientId='123-fixture.apps.googleusercontent.com'
const supabase={url:'https://exampleproject.supabase.co',publishableKey:'sb_publishable_fixture_only',google:true,email:true,passkeys:true}
const options={origin,secret,supabase,sync:true}
const profile={name:'Mira',email:'mira@example.test'}
const id=randomUUID(), sessionId=randomUUID(), testKey=randomBytes(32)
const user={id,role:'authenticated',aud:'authenticated',is_anonymous:false,email:profile.email,
  email_confirmed_at:'2029-12-20T12:00:00Z',user_metadata:{full_name:profile.name}}

// Nothing here uses real provider credentials, the network or a browser.
let remote
beforeEach(t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.UTC(2030,2,1)})
  remote=t.mock.method(globalThis,'fetch',async()=>Response.json(user))
})

function token(changes={}){
  const now=Math.floor(Date.now()/1000)
  return new SignJWT({iss:supabase.url+'/auth/v1',aud:user.aud,role:user.role,sub:id,session_id:sessionId,
    is_anonymous:false,email:profile.email,iat:now,exp:now+3600,...changes})
    .setProtectedHeader({alg:'HS256'}).sign(testKey)
}

function browser(config=options){
  const auth=identity(config), jar=new Map()
  const headers=()=>({host:new URL(config.origin).host,origin:config.origin,'sec-fetch-site':'same-origin','content-type':'application/json',
    cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')})
  const request=async(method='GET',body,extra={},handler=auth)=>{
    const output={}, ages={}
    const res={setHeader(key,value){output[key]=value},end(value){this.data=JSON.parse(value)}}
    await handler({method,body,headers:{...headers(),...extra}},res)
    assert.equal(output['Cache-Control'],'private, no-store')
    assert.equal(output.Vary,'Cookie, Origin')
    for(const item of [output['Set-Cookie']||[]].flat()){
      const [kv,...attrs]=item.split('; '), [key,value]=kv.split('=')
      for(const flag of ['HttpOnly','Secure','Path=/','SameSite=Lax']) assert.ok(attrs.includes(flag))
      assert.ok(!attrs.some(x=>/^domain=/i.test(x)))
      ages[key]=Number(attrs.find(x=>x.startsWith('Max-Age=')).slice(8))
      if(ages[key]) jar.set(key,value)
      else jar.delete(key)
    }
    return {status:res.statusCode,json:res.data,ages}
  }
  const login=async(changes={})=>request('POST',{nonce:(await request()).json.nonce,accessToken:await token(changes)})
  const subject=(current=config)=>signedInSubject({headers:headers()},current)
  return {jar,request,login,subject}
}

test('only canonical pinned project settings and public fields reach the browser',async()=>{
  const extra={...supabase,internal:'private',secret:'server-only'}
  assert.deepEqual(publicSupabase(extra),supabase)
  assert.deepEqual(publicSupabase({...extra,email:'true',passkeys:1}),{...supabase,email:false,passkeys:false})
  const {request}=browser({...options,supabase:extra,clientId})
  const first=await request()
  assert.match(first.json.nonce,/^[\w-]{43}$/)
  assert.deepEqual(first.json,{user:null,nonce:first.json.nonce,supabase})
  assert.deepEqual(first.ages,{[challenge]:600})
  assert.deepEqual((await request()).json,first.json)
  for(const bad of [{publishableKey:'sb_secret_fixture_only'}, {publishableKey:'legacy.jwt.token'},
    ...['http://exampleproject.supabase.co','https://supabase.co','https://user@exampleproject.supabase.co',
      supabase.url+':443',supabase.url+'/',supabase.url+'?param',supabase.url+'#fragment',
      supabase.url+'.example.invalid'].map(url=>({url}))]){
    const invalid={...supabase,...bad}
    assert.equal(publicSupabase(invalid),null)
    const blocked=browser({...options,clientId,supabase:invalid})
    assert.deepEqual((await blocked.request()).json,{user:null})
    assert.equal((await blocked.request('POST',{})).status,503)
  }
  assert.equal(remote.mock.callCount(),0)
})

test('only a fresh token verified by the configured project opens an eight-hour profile',async t=>{
  const {request,jar,subject}=browser()
  const nonce=(await request()).json.nonce, accessToken=await token()
  const signed=await request('POST',{nonce,accessToken})
  assert.equal(signed.status,200)
  assert.deepEqual(signed.ages,{[challenge]:0,[session]:28800})
  assert.deepEqual(signed.json,{user:profile,provider:'supabase',supabase})
  assert.equal(remote.mock.callCount(),1)
  const [endpoint,init]=remote.mock.calls[0].arguments
  assert.equal(endpoint,supabase.url+'/auth/v1/user')
  assert.equal(init.method,'GET')
  assert.equal(init.redirect,'error')
  assert.equal(init.cache,'no-store')
  assert.equal(init.headers.apikey,supabase.publishableKey)
  assert.equal(init.headers.Authorization,'Bearer '+accessToken)
  assert.ok(init.signal instanceof AbortSignal)
  assert.equal(init.body,undefined)
  const {payload}=await jwtDecrypt(jar.get(session),Buffer.from(secret,'base64url'),{issuer:origin,audience:session})
  assert.equal(payload.exp-payload.iat,28800)
  assert.equal(payload.sub,'supabase:exampleproject:'+id)
  assert.equal(await subject(),payload.sub)
  assert.ok(!JSON.stringify(payload).includes(accessToken))
  assert.equal((await request('POST',{nonce,accessToken})).status,401)
  assert.deepEqual((await request()).json,signed.json)
  const workspace=await request('GET',undefined,{'x-luma-workspace':'1'})
  assert.match(workspace.json.binding,/^[\w-]{43}$/)
  assert.equal(workspace.json.sync,true)
  t.mock.timers.tick(28_799_000)
  assert.deepEqual((await request()).json,signed.json)
  t.mock.timers.tick(1000)
  assert.equal(await subject(),undefined)
  assert.equal((await request()).json.user,null)
  assert.equal(remote.mock.callCount(),1)
})

test('Passport renews an expired ACL session with the same workspace binding',async t=>{
  const passportClientId=randomUUID()
  const config={...options,supabase:{...supabase,passportClientId,acl:true}}
  // This test makes its own handler and sends every request to it, so that the renewals below can be watched going in.
  const auth=identity(config), {request:send,jar,subject}=browser(config)
  const request=(method,body,extra,handler=auth)=>send(method,body,extra,handler)
  const workspace={'x-luma-workspace':'1','x-luma-pools':'1'}
  const nonce=(await request()).json.nonce
  const accessToken=await token({client_id:passportClientId})
  const signed=await request('POST',{nonce,accessToken,passportRefresh:'fixture-refresh'})
  assert.equal(signed.status,200)
  assert.equal(signed.ages['__Host-luma-renewal'],30*86400)
  assert.doesNotMatch(JSON.stringify(signed.json),/fixture-refresh/)
  assert.doesNotMatch(jar.get('__Host-luma-renewal'),/fixture-refresh/)
  const {json:before}=await request('GET',undefined,workspace)
  assert.equal(before.renew,undefined)
  t.mock.timers.tick(3_601_000)
  assert.equal(await subject(),undefined)
  assert.equal((await request('GET',undefined,workspace)).json.renew,true)
  assert.equal((await request('POST',{renew:true},{origin:'https://other.invalid'})).status,403)
  assert.equal(remote.mock.callCount(),1)

  let exchanges=0, outcome='unavailable', justRead, need
  const reads=[0,0], began=Promise.withResolvers(), joined=Promise.withResolvers(), held=Promise.withResolvers()
  remote.mock.mockImplementation(async(url,init)=>{
    if(!url.endsWith('/oauth/token')) return Response.json(user)
    exchanges++
    assert.equal(url,supabase.url+'/auth/v1/oauth/token')
    assert.equal(init.body.get('grant_type'),'refresh_token')
    assert.equal(init.body.get('client_id'),passportClientId)
    assert.equal(init.body.get('refresh_token'),outcome==='revoked'?'fixture-rotated':'fixture-refresh')
    if(outcome==='unavailable') return new Response(null,{status:503})
    if(outcome==='revoked') return Response.json({error:'invalid_grant'},{status:400})
    need??=Math.max(...reads)
    began.resolve(justRead)
    await held.promise
    return Response.json({access_token:await token({client_id:passportClientId}),refresh_token:'fixture-rotated'})
  })
  assert.equal((await request('POST',{renew:true})).status,503)
  assert.equal((await request('GET',undefined,workspace)).json.renew,true)
  outcome='success'
  // Only an exchange in flight is shared, so the first exchange is held until the other renewal has read the Cookie
  // header as often as the one that began it: rotate() reads it in the step that looks up the exchange in flight.
  // Counting reads ties this test to how the handler reads headers, and assumes both renewals read alike on the way
  // there. So the test first checks that the exchange began in a step that read the header, with no await between
  // that read and the call to fetch. Each wait ends after 10 s at the latest: setTimeout is not mocked here.
  const renew=i=>request('POST',{renew:true},{},(req,res)=>{
    const {cookie}=req.headers
    Object.defineProperty(req.headers,'cookie',{get(){
      justRead=true
      queueMicrotask(()=>justRead=false)
      reads[i]++
      if(Math.min(...reads)>=need) joined.resolve()
      return cookie
    }})
    return auth(req,res)
  })
  const pair=[renew(0),renew(1)]
  const within=(wait,missing,early=pair)=>{
    const gate=Promise.withResolvers()
    const fail=why=>gate.reject(new Error(why+' '+missing+'. Cookie header reads: '+reads))
    const timer=setTimeout(fail,10_000,'After 10 s')
    wait.then(gate.resolve,gate.reject)
    for(const sent of early) sent.then(({json})=>fail('A renewal answered '+JSON.stringify(json)+' when'),gate.reject)
    return gate.promise.finally(()=>clearTimeout(timer))
  }
  assert.ok(await within(began.promise,'no exchange was being held'),
    'No Cookie header read in the step that began the exchange: the look-up of one in flight is gone or cannot be seen here')
  await within(joined.promise,'the other renewal had not read the Cookie header as often as the one whose exchange is held')
  held.resolve()
  const results=await within(Promise.all(pair),'the two renewals had not both answered',[])
  assert.deepEqual(results.map(result=>result.json),[{ok:true},{ok:true}])
  assert.equal(exchanges,2)
  const {json:after}=await request('GET',undefined,workspace)
  assert.deepEqual(after,before)
  assert.equal((await request('POST',{renew:true})).json.ok,true)
  assert.equal(exchanges,2)

  t.mock.timers.tick(3_601_000)
  outcome='revoked'
  assert.equal((await request('POST',{renew:true})).json.ok,false)
  assert.equal(jar.has('__Host-luma-renewal'),false)
  assert.equal((await request('GET',undefined,workspace)).json.user,null)
  assert.equal((await request('POST',{renew:true})).json.ok,false)
  assert.equal(exchanges,3)
})

test('Passport renewal cannot change identity and local sign-out clears renewal after expiry',async t=>{
  const passportClientId=randomUUID()
  const config={...options,supabase:{...supabase,passportClientId,acl:true}}
  const {request,jar}=browser(config)
  const login=async()=>{
    const nonce=(await request()).json.nonce
    const accessToken=await token({client_id:passportClientId})
    return request('POST',{nonce,accessToken,passportRefresh:'fixture-refresh'})
  }
  assert.equal((await login()).status,200)
  t.mock.timers.tick(3_601_000)
  const wrong=await token({client_id:passportClientId,session_id:randomUUID()})
  remote.mock.mockImplementation(async(url)=>url.endsWith('/oauth/token')
    ?Response.json({access_token:wrong,refresh_token:'fixture-rotated'}):Response.json(user))
  assert.equal((await request('POST',{renew:true})).json.ok,false)
  assert.equal((await request()).json.user,null)
  assert.equal((await login()).status,200)
  t.mock.timers.tick(3_601_000)
  assert.equal((await request('DELETE')).json.ok,true)
  assert.equal(jar.has('__Host-luma-renewal'),false)
  assert.equal((await request('POST',{renew:true})).json.ok,false)
})

test('same-origin challenge and closed login schema are required before contacting Auth',async t=>{
  const {request,jar}=browser({...options,clientId})
  const nonce=(await request()).json.nonce, accessToken=await token()
  const other=browser()
  await other.request()
  assert.equal((await other.request('POST',{nonce,accessToken})).status,401)
  for(const headers of [{origin:'https://other.invalid'},{host:'other.invalid'},{'sec-fetch-site':'cross-site'}]){
    assert.equal((await request('GET',undefined,headers)).status,403)
    assert.equal((await request('POST',{nonce,accessToken},headers)).status,403)
  }
  assert.equal((await request('POST',{nonce,accessToken},{origin:undefined})).status,403)
  for(const data of [null,{nonce},{accessToken},{nonce,credential:accessToken},{nonce,accessToken,refreshToken:'unused'},
    {nonce,accessToken,refresh_token:'unused'},{nonce,accessToken,url:'https://other.invalid'},
    {nonce,accessToken:'invalid'},{nonce,accessToken:'a'.repeat(10001)}]){
    const result=await request('POST',data)
    assert.equal(result.status,401)
    assert.deepEqual(Object.keys(result.json),['error'])
  }
  t.mock.timers.tick(600000)
  assert.equal((await request('POST',{nonce,accessToken:await token()})).status,401)
  assert.equal(jar.has(session),false)
  assert.equal(remote.mock.callCount(),0)
})

test('stale, anonymous, service and different-project claims cannot start a login',async()=>{
  const {login,jar}=browser()
  const now=Math.floor(Date.now()/1000)
  for(const changes of [{iat:now-601},{iat:now+60},{exp:now},{exp:undefined},{iat:undefined},
    {iss:'https://elsewhere.supabase.co/auth/v1'},{role:'service_role'},{role:'anon'},{aud:'other'},
    {aud:['authenticated','other']},{sub:'invalid'},{sub:[id]},{session_id:undefined},{is_anonymous:true}]){
    assert.equal((await login(changes)).status,401,JSON.stringify(changes))
  }
  assert.equal(jar.has(session),false)
  assert.equal(remote.mock.callCount(),0)
})

test('failed remote checks never trust claims or unverified profile metadata',async()=>{
  const {login,jar}=browser()
  for(const changes of [{id:randomUUID()},{email:'another@example.test'},{role:'service_role'},{aud:'anon'},
    {is_anonymous:true},{email_confirmed_at:null,confirmed_at:user.email_confirmed_at,user_metadata:{email_verified:true}},
    {email_confirmed_at:'invalid'},{email_confirmed_at:'2040-01-01T00:00:00Z'}]){
    remote.mock.mockImplementationOnce(async()=>Response.json({...user,...changes}))
    assert.equal((await login()).status,401)
  }
  for(const reply of [()=>Response.json(user,{status:401}),()=>Response.redirect('https://example.invalid'),
    ()=>new Response('invalid'),()=>{throw new Error('private upstream detail')}]){
    remote.mock.mockImplementationOnce(reply)
    const result=await login()
    assert.equal(result.status,401)
    assert.ok(!JSON.stringify(result.json).includes('private upstream detail'))
  }
  assert.equal(jar.has(session),false)
})

test('existing Google profiles retain original binding and expiry without email-based migration',async t=>{
  const legacy=browser(), fresh=browser()
  const binding=randomBytes(32).toString('base64url')
  const old=await new EncryptJWT({...profile,sub:'legacy-google-id',binding})
    .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience(session)
    .setIssuedAt().setExpirationTime('1m').encrypt(Buffer.from(secret,'base64url'))
  legacy.jar.set(session,old)
  const active=await legacy.request('GET',undefined,{'x-luma-workspace':'1'})
  assert.deepEqual(active.json,{user:profile,provider:'google',supabase,binding,sync:true})
  assert.deepEqual(active.ages,{})
  assert.equal(await legacy.subject(),'legacy-google-id')
  assert.equal((await fresh.login()).status,200)
  const signed=await fresh.request('GET',undefined,{'x-luma-workspace':'1'})
  assert.notEqual(signed.json.binding,binding)
  assert.notEqual(await fresh.subject(),await legacy.subject())
  for(const config of [{origin,secret,clientId},{...options,supabase:{...supabase,url:'https://different.supabase.co'}}]){
    const changed=browser(config)
    changed.jar.set(session,fresh.jar.get(session))
    assert.equal((await changed.request()).json.user,null)
    assert.equal(await changed.subject(),undefined)
  }
  t.mock.timers.tick(60000)
  assert.equal((await legacy.request()).json.user,null)
  assert.equal(await legacy.subject(),undefined)
  assert.equal((await fresh.request()).json.provider,'supabase')
})

test('reusing an email on a new account never reuses the original subject or workspace binding',async()=>{
  const first=browser(), second=browser(), replacement=randomUUID()
  assert.equal((await first.login()).status,200)
  remote.mock.mockImplementationOnce(async()=>Response.json({...user,id:replacement}))
  assert.equal((await second.login({sub:replacement})).status,200)
  const workspace=async client=>(await client.request('GET',undefined,{'x-luma-workspace':'1'})).json
  const before=await workspace(first), after=await workspace(second)
  assert.deepEqual(before.user,after.user)
  assert.notEqual(before.binding,after.binding)
  assert.equal(await first.subject(),'supabase:exampleproject:'+id)
  assert.equal(await second.subject(),'supabase:exampleproject:'+replacement)
})

test('preserved identities require a private one-to-one mapping bound to the destination project',async()=>{
  const previous='supabase:previous:'+randomUUID()
  const migration={...supabase,preservedFor:supabase.url,preservedSubjects:{[id]:previous}}
  assert.deepEqual(publicSupabase(migration),supabase)
  for(const invalid of [
    {...migration,preservedFor:undefined},{...migration,preservedFor:'https://other.supabase.co'},
    {...migration,preservedFor:supabase.url+'/'},{...supabase,preservedFor:supabase.url},
    {...supabase,preservedSubjects:migration.preservedSubjects},
    ...[null,[],{},new Map(),previous,{not_a_uuid:previous},{[id]:false},
      {[id]:'supabase:exampleproject:'+randomUUID()},{[id]:'supabase:bad.name:'+randomUUID()},
      {[id]:'supabase:previous:'+profile.email},{[id]:previous+' '},{[id]:'google:'+randomUUID()},
      {[id]:previous,[randomUUID()]:previous}].map(preservedSubjects=>({...migration,preservedSubjects}))
  ]){
    const config={...options,supabase:invalid}
    assert.throws(()=>identity(config),/Invalid preserved/)
    await assert.rejects(workspaceSession({headers:{}},config),/Invalid preserved/)
  }
  assert.equal(remote.mock.callCount(),0)
})

test('only a newly verified destination login may use an alias, never a same-email account or old cookie',async()=>{
  const previous='supabase:previous:'+randomUUID(),subject='supabase:exampleproject:'+id
  const migrated={...supabase,preservedFor:supabase.url,preservedSubjects:{[id]:previous}}
  const config={...options,supabase:migrated}
  const read=async(client,settings=config)=>workspaceSession({headers:{cookie:[...client.jar].map(p=>p.join('=')).join('; ')}},settings)
  const client=browser(config),prior=browser()
  const initial=await client.request()
  assert.deepEqual(initial.json.supabase,supabase)
  assert.equal((await prior.login()).status,200)
  assert.equal(await read(prior),undefined)
  for(const old of [{provider:'supabase',sub:previous},{sub:'old-google'}]){
    const cookie=await new EncryptJWT({...profile,...old,binding:randomBytes(32).toString('base64url')})
      .setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(origin).setAudience(session)
      .setIssuedAt().setExpirationTime('1h').encrypt(Buffer.from(secret,'base64url'))
    client.jar.set(session,cookie)
    assert.equal(await read(client),undefined)
    assert.equal((await client.request()).json.user,null)
  }
  assert.equal((await client.login({iss:'https://previous.supabase.co/auth/v1'})).status,401)
  const login=await client.login()
  assert.equal(login.status,200)
  assert.deepEqual(login.json,{user:profile,provider:'supabase',supabase})
  assert.equal(await client.subject(),subject)
  assert.equal((await read(client)).sub,previous)
  const payload=(await jwtDecrypt(client.jar.get(session),Buffer.from(secret,'base64url'))).payload
  assert.equal(payload.sub,subject)
  assert(!JSON.stringify(payload).includes(previous))
  const keys=async c=>(await c.request('GET',undefined,{'x-luma-workspace':'1','x-luma-pools':'1','x-luma-remember':'1'})).json
  const active=await keys(client),withoutAlias=await keys(prior)
  assert.deepEqual(active.supabase,supabase)
  assert.notEqual(active.poolKey,withoutAlias.poolKey)
  assert.equal(active.rememberKey,withoutAlias.rememberKey)
  assert.equal(await read(client,options),undefined)
  assert.equal(await read(client,{...options,supabase:{...migrated,preservedSubjects:{[id]:'supabase:earlier:'+id}}}),undefined)
  const other=browser(config),otherId=randomUUID()
  remote.mock.mockImplementationOnce(async()=>Response.json({...user,id:otherId}))
  assert.equal((await other.login({sub:otherId})).status,200)
  assert.equal((await read(other)).sub,'supabase:exampleproject:'+otherId)
  assert.notEqual((await keys(other)).poolKey,active.poolKey)
})

test('a portal profile can issue a setup ticket but does not act as a machine grant',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'luma-supabase-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const inbox=tasks({...options,dir})
  const {request,login}=browser()
  const issue=(headers={})=>request('POST',{op:'issue'},headers,inbox)
  assert.equal((await issue()).status,401)
  assert.equal((await issue({cookie:session+'='+await token()})).status,401)
  assert.equal((await login()).status,200)
  assert.equal((await issue({origin:'https://other.invalid'})).status,403)
  const {ticket}= (await issue()).json
  assert.match(ticket,/^[\w-]{43}$/)
  assert.equal((await request('POST',{op:'peek',key:ticket},{},inbox)).status,403)
  assert.equal((await request('POST',{op:'issue',accessToken:await token()},{},inbox)).status,400)
  assert.deepEqual((await request('DELETE')).ages,{[challenge]:0,[session]:0})
  assert.equal((await issue()).status,401)
})

test('Passport publishes only the configured public ID and accepts only its own OAuth client',async()=>{
  const passportClientId=randomUUID()
  const project={...supabase,passportClientId}
  assert.deepEqual(publicSupabase({...project,clientSecret:'private'}),project)
  for(const invalid of [true,null,{},'secret',passportClientId+' '])
    assert.equal(publicSupabase({...project,passportClientId:invalid}),null)
  assert.equal((await browser().login({client_id:passportClientId})).status,401)
  const enabled={...options,supabase:project}
  assert.equal((await browser(enabled).login({client_id:randomUUID()})).status,401)
  assert.equal(remote.mock.callCount(),0)
  assert.equal((await browser(enabled).login({client_id:passportClientId})).status,200)
  assert.equal((await browser(enabled).login()).status,200)
  assert.equal(remote.mock.callCount(),2)
})

test('Passport method status uses only the verified account, on demand, without returning credentials',async()=>{
  const passportClientId=randomUUID()
  const project={...supabase,acl:true,passportClientId}
  const shared=browser({...options,supabase:project})
  const methods={'x-luma-methods':'1'}
  const read=(portal=shared)=>portal.request('GET',undefined,methods)
  assert.equal((await read()).json.user,null)
  assert.equal(remote.mock.callCount(),0)
  assert.equal((await shared.login({client_id:passportClientId})).status,200)
  const authorization=remote.mock.calls[0].arguments[1].headers.Authorization
  assert.equal((await shared.request()).json.methods,undefined)
  assert.equal(remote.mock.callCount(),1)
  const values={passkey:false,password:true,google:false}
  remote.mock.mockImplementation(async()=>Response.json({...values,other:'private'}))
  assert.deepEqual((await read()).json,{user:profile,methods:values})
  const [endpoint,init]=remote.mock.calls[1].arguments
  assert.equal(endpoint,supabase.url+'/rest/v1/rpc/kaikoh_sign_in_methods')
  assert.equal(init.method,'POST')
  assert.equal(init.body,'{}')
  assert.equal(init.cache,'no-store')
  assert.equal(init.redirect,'error')
  assert.equal(init.headers.apikey,supabase.publishableKey)
  assert.equal(init.headers.Authorization,authorization)
  assert.equal((await shared.request('GET',undefined,{...methods,'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await shared.request('GET',undefined,{...methods,'x-luma-binding':'old'})).status,409)
  assert.equal(remote.mock.callCount(),2)
  for(const result of [null,{...values,password:'false'},{}]){
    remote.mock.mockImplementation(async()=>Response.json(result))
    assert.deepEqual((await read()).json,{user:profile,methods:null})
  }
  remote.mock.mockImplementation(async()=>new Response(null,{status:404}))
  assert.deepEqual((await read()).json,{user:profile,methods:null})
  remote.mock.mockImplementation(async()=>{throw new Error('unavailable')})
  assert.deepEqual((await read()).json,{user:profile,methods:null})
  await shared.request('DELETE')
  assert.equal((await read()).json.user,null)
  remote.mock.mockImplementation(async()=>Response.json(user))
  for(const override of [{acl:false},{passportClientId:undefined}]){
    const config={...project,...override}
    if(!config.passportClientId) delete config.passportClientId
    const independent=browser({...options,supabase:config})
    assert.equal((await independent.login()).status,200)
    const before=remote.mock.callCount()
    assert.equal((await read(independent)).json.methods ?? null,null)
    assert.equal(remote.mock.callCount(),before)
  }
})

test('only live hosted Passport sessions authorize shared sign-out',async t=>{
  const host='https://luma.kaikoh.io',url='https://kaikoh.io/api/auth/passport-logout'
  const project={...supabase,acl:true,passportClientId:randomUUID()}
  const csp=(address,config,login,workspace)=>{
    const output={}
    portalHeaders({setHeader(k,v){output[k]=v}},login,config,workspace,address)
    return output['Content-Security-Policy'].split('; ').find(value=>value.startsWith('connect-src'))
  }
  assert.equal(csp(host,project,false,true),"connect-src 'self' blob: "+url)
  assert.equal(csp(host,project,true,false),"connect-src 'self' "+project.url+'/auth/v1/ '+url)
  assert.equal(csp(host,project,false,false),"connect-src 'self'")
  for(const [address,config] of [[host,supabase],[origin,project],[host,project]]){
    const hosted=address===host && !!config.passportClientId
    assert.equal(csp(address,config,false,true).includes(url),hosted)
    const portal=browser({...options,origin:address,supabase:config})
    const logout=async()=>assert.deepEqual((await portal.request('DELETE')).json,{ok:true})
    await logout()
    assert.equal((await portal.login()).status,200)
    assert.deepEqual((await portal.request('DELETE')).json,hosted?{ok:true,passport:true}:{ok:true})
    await logout()
    assert.equal((await portal.login()).status,200)
    t.mock.timers.tick(3600001)
    await logout()
  }
})

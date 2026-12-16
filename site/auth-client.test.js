import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {createAuth,startWorkspacePassport} from './client/auth-client.js'

// Follow the portal's configured domain, including in a self-hosted copy.
const source=readFileSync(new URL('./client/auth-client.js',import.meta.url),'utf8')
const home=source.match(/const home='([^']+)'/)[1]
const config={url:'https://exampleproject.supabase.co',publishableKey:'sb_publishable_fixture_only',google:true}

// Use the installed auth-js client. Keep redirects, browser storage and
// provider replies inside this test process.
function browser(t,failLogout){
  t.mock.timers.enable({apis:['setTimeout']})
  const redirects=[], calls=[]
  const location=Object.assign(new URL(home),{assign:url=>redirects.push(new URL(url))})
  function storage(){
    const entries=new Map()
    return {getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v),
      removeItem:k=>entries.delete(k),get length(){return entries.size}}
  }
  const history={replaceState:(_,__,url)=>{location.href=url}}
  for(const [key,value] of Object.entries({location,history,localStorage:storage(),sessionStorage:storage()})){
    const prior=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>prior?Object.defineProperty(globalThis,key,prior):delete globalThis[key])
  }
  t.mock.method(globalThis,'fetch',async (input,options)=>{
    const url=new URL(input)
    assert.equal(url.origin,config.url)
    assert.equal(options.credentials,'omit')
    calls.push(options.method+' '+url.pathname+url.search)
    if(url.pathname==='/auth/v1/token') return Response.json({
      access_token:'fixture',refresh_token:'fixture',expires_in:3600,user:{id:'fixture'}
    })
    assert.equal(url.pathname,'/auth/v1/logout')
    return failLogout?Response.json({message:'offline'},{status:503}):new Response(null,{status:204})
  })
  return {redirects,calls}
}

for(const failLogout of [false,true]){
  test('Google account choice survives '+(failLogout?'failed':'successful')+' local logout',async t=>{
    const {redirects,calls}=browser(t,failLogout)
    const start=createAuth(config)
    await start.google()
    assert.equal(sessionStorage.length,1)
    assert.equal(localStorage.length,0)
    location.href=home+'?code=fixture'
    const returned=createAuth(config)
    await returned.callback()
    assert.equal(location.href,home)
    assert.equal(sessionStorage.length,0)
    assert.equal(localStorage.length,0)
    if(failLogout) await assert.rejects(returned.signOut(),/Could not confirm sign-out/)
    else await returned.signOut()
    // A second sign-out must not use the cleared provider session.
    await returned.signOut()
    assert.deepEqual(calls,['POST /auth/v1/token?grant_type=pkce','POST /auth/v1/logout?scope=local'])
    await returned.google()
    assert.equal(redirects.length,2)
    for(const url of redirects){
      assert.equal(url.origin+url.pathname,config.url+'/auth/v1/authorize')
      assert.equal(url.searchParams.get('provider'),'google')
      assert.deepEqual(url.searchParams.getAll('prompt'),['select_account'])
      assert.equal(url.searchParams.get('redirect_to'),home)
      assert.equal(url.searchParams.get('code_challenge_method'),'s256')
    }
    assert.notEqual(redirects[0].searchParams.get('code_challenge'),redirects[1].searchParams.get('code_challenge'))
  })
}

const passport={...config,passportClientId:'00000000-0000-4000-8000-000000000123'}

test('Workspace can start shared login but only home can handle credentials or callbacks',async t=>{
  const {redirects,calls}=browser(t)
  location.href=home+'workspace/history'
  assert.throws(()=>createAuth(passport),/unavailable/)
  await assert.rejects(startWorkspacePassport(config,'activity'),/unavailable/)
  await assert.rejects(startWorkspacePassport({...passport,url:'https://example.invalid'},'activity'),/unavailable/)
  await startWorkspacePassport(passport,'activity')
  assert.equal(redirects.length,1)
  assert.equal(redirects[0].searchParams.get('redirect_uri'),home)
  assert(!redirects[0].href.includes('activity'))
  assert.equal(sessionStorage.length,1)
  assert.deepEqual(calls,[])
  location.href=home+'privacy'
  await assert.rejects(startWorkspacePassport(passport,'activity'),/unavailable/)
})

test('Passport requires a public client and keeps local workspace destinations out of the redirect',async t=>{
  const {redirects,calls}=browser(t)
  await assert.rejects(createAuth(config).passport(),/unavailable/)
  assert.equal(redirects.length,0)
  const auth=createAuth(passport,()=> 'machines')
  await auth.passport()
  const url=redirects[0]
  assert.equal(url.origin+url.pathname,config.url+'/auth/v1/oauth/authorize')
  assert.equal(url.searchParams.get('redirect_uri'),home)
  assert.equal(url.searchParams.get('client_id'),passport.passportClientId)
  assert.equal(url.searchParams.get('code_challenge_method'),'S256')
  assert.equal(url.searchParams.has('code_verifier'),false)
  assert.ok(!url.href.includes('machines'))
  assert.equal(sessionStorage.length,1)
  assert.equal(localStorage.length,0)
  await auth.passport()
  for(const field of ['state','code_challenge']){
    assert.match(url.searchParams.get(field),/^[a-zA-Z0-9_-]{43}$/)
    assert.notEqual(redirects[1].searchParams.get(field),url.searchParams.get(field))
  }
  await auth.signOut()
  assert.equal(sessionStorage.length,0)
  assert.deepEqual(calls,[])
})

test('Passport clears invalid callbacks and never sends a mismatched code to Auth',async t=>{
  const {redirects,calls}=browser(t)
  for(const result of ['code=ok','code=ok&state=wrong','code=ok&state=STATE&state=STATE',
    'error=access_denied&state=STATE','code=ok&state=STATE#unexpected','auth=recovery&code=ok&state=STATE']){
    await createAuth(passport).passport()
    const state=redirects.at(-1).searchParams.get('state')
    location.href=home+'?'+result.replaceAll('STATE',state)
    await assert.rejects(createAuth(passport).callback(),/cancelled or expired/)
    assert.equal(location.href,home)
    assert.equal(sessionStorage.length,0)
    location.href=home+'?code=ok&state='+state
    await assert.rejects(createAuth(passport).callback(),/cancelled or expired/)
  }
  assert.deepEqual(calls,[])
})

test('Passport expires in the originating tab and Google keeps its own callback',async t=>{
  const {redirects,calls}=browser(t)
  const auth=createAuth(passport)
  await auth.passport()
  const state=redirects[0].searchParams.get('state')
  t.mock.timers.tick(600000)
  assert.equal(sessionStorage.length,0)
  location.href=home+'?code=expired&state='+state
  await assert.rejects(createAuth(passport).callback(),/cancelled or expired/)
  await auth.passport()
  await auth.google()
  assert.equal(sessionStorage.length,1)
  location.href=home+'?code=example-google'
  await createAuth(passport).callback()
  assert.equal(sessionStorage.length,0)
  assert.deepEqual(calls,['POST /auth/v1/token?grant_type=pkce'])
})

test('Email signup keeps the intended workspace through confirmation and clears the one-time verifier',async t=>{
  const {calls}=browser(t)
  const settings={...config,email:true,signup:true}
  const address='someone@example.test'
  fetch.mock.mockImplementationOnce(async(input,options)=>{
    const url=new URL(input)
    assert.equal(url.origin+url.pathname,config.url+'/auth/v1/signup')
    assert.equal(url.searchParams.get('redirect_to'),home)
    const request=JSON.parse(options.body)
    assert.equal(request.email,address)
    assert.equal(request.code_challenge_method,'s256')
    assert(!input.toString().includes('goals'))
    return Response.json({id:'fixture',email:address})
  })
  const start=createAuth(settings,()=> 'goals')
  assert.deepEqual(await start.signUp(address,'example-passphrase'),{pending:true})
  assert.equal(localStorage.length,1)
  assert.equal(sessionStorage.length,0)
  location.href=home+'?code=example-confirm'
  const result=await createAuth(settings).callback()
  assert.equal(result.workspace,true)
  assert.equal(result.panel,'goals')
  assert.equal(localStorage.length,0)
  assert.equal(location.href,home)
  assert.deepEqual(calls,['POST /auth/v1/token?grant_type=pkce'])
})

test('Disabled registration and delivery errors leave no verifier or provider diagnostics behind',async t=>{
  const {calls}=browser(t)
  const settings={...config,email:true}
  const signup=auth=>auth.signUp('person@example.test','example-passphrase')
  await assert.rejects(signup(createAuth({...settings,signup:false})),/unavailable/)
  for(const [error_code,expected] of [
    ['over_email_send_rate_limit',/Too many emails/],['signup_disabled',/Registration is closed/],
    ['email_address_not_authorized',/Confirmation email is unavailable/],['unknown',/Could not create/]
  ]){
    fetch.mock.mockImplementationOnce(async()=>Response.json({error_code,message:'Private diagnostic'},{status:422}))
    await assert.rejects(signup(createAuth(settings)),error=>{
      assert.match(error.message,expected)
      assert.doesNotMatch(error.message,/Private diagnostic/)
      return true
    })
    assert.equal(localStorage.length,0)
    assert.equal(sessionStorage.length,0)
  }
  assert.deepEqual(calls,[])
})

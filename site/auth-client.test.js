import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {createAuth} from './client/auth-client.js'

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

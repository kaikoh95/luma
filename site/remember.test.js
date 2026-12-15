import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import test from 'node:test'
import {EncryptJWT} from 'jose'
import {identity} from './lib/auth.js'

const origin='https://portal.test'
const options={
  origin,secret:randomBytes(32).toString('base64url'),sync:true,
  supabase:{url:'https://testproject.supabase.co',publishableKey:'sb_publishable_public_fixture',email:true}
}
const workspace={'x-luma-workspace':'1'}
const remember={...workspace,'x-luma-remember':'1'}
const id=randomUUID()
const bytes=()=>randomBytes(32).toString('base64url')

async function signed(subject=id,settings=options,extra={}){
  const project=new URL(settings.supabase.url).hostname.split('.')[0]
  const cookie=await new EncryptJWT({
    sub:'supabase:'+project+':'+subject,provider:'supabase',email:'same@example.test',
    binding:bytes(),name:'Morgan',...extra
  }).setProtectedHeader({alg:'dir',enc:'A256GCM'}).setIssuer(settings.origin).setAudience('__Host-luma')
    .setIssuedAt().setExpirationTime('8h').encrypt(Buffer.from(settings.secret,'base64url'))
  return '__Host-luma='+cookie
}
async function get(cookie,headers=remember,settings=options){
  const handler=identity(settings)
  const out={}
  const res={setHeader(k,v){out[k]=v},end(v){this.json=JSON.parse(v)}}
  await handler({method:'GET',headers:{host:new URL(settings.origin).host,'sec-fetch-site':'same-origin',...headers,cookie}},res)
  assert.equal(out['Cache-Control'],'private, no-store')
  return res.json
}

test('a remembered workspace requires both headers, the same origin and a current Supabase session',async()=>{
  const cookie=await signed()
  const active=await get(cookie)
  assert.match(active.rememberKey,/^[a-zA-Z0-9_-]{43}$/)
  for(const headers of [{},workspace,{'x-luma-remember':'1'},{...remember,'x-luma-remember':'true'},
    {...remember,'sec-fetch-site':'cross-site'},{...remember,origin:'https://elsewhere.test'}]){
    assert.equal((await get(cookie,headers)).rememberKey,undefined)
  }
  assert.equal((await get('')).rememberKey,undefined)
  assert.equal((await get(await signed(id,options,{sub:'legacy',provider:'google'}))).rememberKey,undefined)
  assert.equal((await get(cookie,remember,{...options,sync:false})).rememberKey,undefined)
  assert.equal((await get(cookie,remember,{...options,secret:bytes()})).rememberKey,undefined)
  const renewed=await get(await signed())
  assert.notEqual(active.binding,renewed.binding)
  assert.notEqual(active.binding,active.rememberKey)
  assert.equal(active.rememberKey,renewed.rememberKey)
  assert.equal(active.rememberKey,(await get(await signed(id,options,{email:'changed@example.test'}))).rememberKey)
  assert.notEqual(active.rememberKey,(await get(await signed(randomUUID()))).rememberKey)
  for(const config of [{...options,origin:'https://other.test'},
    {...options,supabase:{...options.supabase,url:'https://other.supabase.co'}}]){
    assert.equal((await get(cookie,remember,config)).rememberKey,undefined)
    const other=await get(await signed(id,config),remember,config)
    assert.ok(other.rememberKey)
    assert.notEqual(active.rememberKey,other.rememberKey)
  }
})

// LUMA_REMEMBER_UI=1 node --test site/remember.test.js
// Uses an isolated browser context, synthetic cookies and a temporary hub.
// The browser runs the real WebCrypto workspace against synthetic grants.
test('browser pairing, reload, account changes, revoked grants and cross-tab removal',
 {skip:process.env.LUMA_REMEMBER_UI!=='1',timeout:45000},async t=>{
  const {chromium}=await import('playwright')
  const {fixture,sha}=await import('../tests/cloud-fixture.js')
  const {unseal}=await import('../hub/cloud.js')
  const f=await fixture()
  t.after(f.close)
  const browser=await chromium.launch({channel:'chrome'})
  t.after(()=>browser.close())
  const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:800}})
  const errors=[], calls=[], replies=[], keyRequests=[]
  let cookie=await signed(), revoked=false
  const local='luma.workspace.remember.v1',tab='luma.workspace.v1'
  const active=page=>page.locator('#machines article').first().waitFor()
  const joinable=page=>page.waitForSelector('#connect:visible')
  async function open(){
    const page=await context.newPage()
    page.setDefaultTimeout(4000)
    page.on('pageerror',err=>errors.push(err.message))
    await page.goto(origin+'/workspace')
    return page
  }
  await context.route('**/*',async r=>{
    const url=new URL(r.request().url())
    if(url.origin!==origin){errors.push('external request');return r.abort()}
    if(url.pathname==='/api/session'){
      const headers=await r.request().allHeaders()
      if(headers['x-luma-remember']==='1'){
        assert.equal(headers['x-luma-workspace'],'1')
        keyRequests.push(true)
      }
      return r.fulfill({json:await get(cookie,headers)})
    }
    if(url.pathname==='/api/tasks'){
      const payload=r.request().postDataJSON()
      calls.push(payload)
      if(revoked) return r.fulfill({status:403,json:{error:'Task unavailable.'}})
      const reply=await f.send(payload)
      replies.push(reply)
      return r.fulfill({json:reply})
    }
    const file=url.pathname==='/assist.js'?'../web/assist.js':
      './public/'+(url.pathname==='/workspace'?'workspace.html':url.pathname.slice(1))
    if(!/^\/[a-z0-9.-]+$/.test(url.pathname)) return r.abort()
    return r.fulfill({path:new URL(file,import.meta.url).pathname})
  })
  const copy=page=>page.evaluate(name=>localStorage.getItem(name),local)
  const session=page=>page.evaluate(name=>sessionStorage.getItem(name),tab)
  async function join(page,save){
    await joinable(page)
    const invitation=new URL((await f.cloud.invite('owner',true)).link)
    invitation.searchParams.set('url',origin)
    await page.fill('#link',invitation.href)
    assert.ok(!await page.isChecked('#remember'))
    if(save) await page.check('#remember')
    await page.click('#join button')
    await active(page)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    return invitation
  }

  const a=await open()
  const invite=await join(a,false)
  assert.equal(await copy(a),null)
  await a.reload()
  await active(a)
  const empty=await open()
  await joinable(empty)
  await empty.close()
  assert.equal(keyRequests.length,0)

  await a.click('#remember-now')
  await a.getByText('Forget this browser',{exact:true}).waitFor()
  const packet=await copy(a), initial=await get(cookie)
  assert.match(packet,/^[a-zA-Z0-9_-]+$/)
  const code=invite.searchParams.get('code')
  const credential=unseal(replies[0].box,sha(code),calls[0].pin,'response').data.token
  assert.ok(credential)
  for(const plain of [initial.rememberKey,initial.binding,initial.user.email,code,calls[0].pin,credential]){
    assert.ok(!packet.includes(plain))
  }
  await a.reload()
  await active(a)
  const b=await open()
  await active(b)
  await a.click('#forget')
  await joinable(b)
  assert.equal(await copy(b),null)
  assert.equal(await session(b),null)
  await b.reload()
  await joinable(b)
  await b.close()

  await join(a,true)
  cookie=''
  await a.click('#refresh')
  await a.waitForSelector('#signin')
  assert.equal(await session(a),null)
  assert.ok(await copy(a))
  cookie=await signed()
  await a.reload()
  await active(a)
  const count=calls.length
  cookie=await signed(randomUUID())
  await a.click('#refresh')
  await a.waitForSelector('#signin')
  assert.equal(await copy(a),null)
  assert.equal(await session(a),null)
  assert.equal(calls.length,count)

  await a.reload()
  await join(a,true)
  const beforeTamper=calls.length
  await a.evaluate(name=>localStorage.setItem(name,'invalid'),local)
  await a.reload()
  await joinable(a)
  assert.equal(await copy(a),null)
  assert.equal(await session(a),null)
  assert.equal(calls.length,beforeTamper)
  await join(a,true)
  const c=await open()
  await active(c)
  c.once('dialog',d=>d.accept())
  await c.click('#disconnect')
  await c.getByText('Workspace unpaired.',{exact:true}).waitFor()
  await joinable(a)
  assert.equal(await copy(a),null)
  assert.equal(await session(a),null)
  await c.close()
  await join(a,true)
  revoked=true
  await a.reload()
  await joinable(a)
  assert.equal(await copy(a),null)
  assert.equal(await session(a),null)
  assert.deepEqual(errors,[])
})

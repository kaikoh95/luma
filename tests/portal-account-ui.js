// Offline end-to-end browser check. Run after npm --prefix site run build.
// Chromium sees the real origin and CSP. Every HTTP request is intercepted,
// with a local server for Luma and an in-memory identity provider.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {request} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {portal} from '../site/server.js'
import {start} from '../hub/server.js'

const host='https://luma.kaikoh.io'
const provider='https://fixtureproject.supabase.co'
const config={url:provider,publishableKey:'sb_publishable_fixture_only',google:true,passkeys:true,email:true}
const path=mkdtempSync(join(tmpdir(),'luma-web-'))
const app=portal({supabase:config,dir:path,secret:randomBytes(32).toString('base64url')})
await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve))
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const ctx=await browser.newContext({viewport:{width:392,height:830},reducedMotion:'reduce'})
const errors=[]
const cloudSend=payload=>new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port:app.address().port,path:'/api/tasks',method:'POST',
    headers:{host:new URL(host).host,'content-type':'application/json'}},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('end',()=>{
        if(res.statusCode!==200)return reject(new Error('Unexpected relay status '+res.statusCode))
        resolve(JSON.parse(Buffer.concat(chunks).toString()))
      })
      res.on('error',reject)
    })
  req.on('error',reject)
  req.end(JSON.stringify(payload))
})
const hub=await start({dir:mkdtempSync(join(path,'hub-')),port:0,lanPort:0,hosts:()=>[],execute:null,think:null,
  cloudSend,sample:()=>({cpuPercent:7})})
const user={id:randomUUID(),aud:'authenticated',role:'authenticated',is_anonymous:false,
  user_metadata:{name:'Cleo'},email:'cleo@example.test',email_confirmed_at:new Date().toISOString()}
const b64=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
const now=Math.floor(Date.now()/1000)
const access=[b64({alg:'ES256'}),b64({...user,sub:user.id,session_id:randomUUID(),iss:provider+'/auth/v1',iat:now,exp:now+3600}),'fixture'].join('.')
let checks=0
const nativeFetch=globalThis.fetch
globalThis.fetch=async(url,init)=>{
  assert.equal(url,provider+'/auth/v1/user')
  assert.equal(init.headers.Authorization,'Bearer '+access)
  checks++
  return Response.json(user)
}
async function proxy(route,r,url){
  const headers=await r.allHeaders()
  // Chromium adds Fetch Metadata after Playwright's interception point.
  // Reconstruct the missing header only for a verified same-origin page fetch.
  if(url.pathname==='/api/session' && r.method()==='GET' && r.resourceType()==='fetch' &&
     headers['sec-fetch-site']===undefined && new URL(r.frame().url()).origin===url.origin){
    headers['sec-fetch-site']='same-origin'
  }
  headers.host='luma.kaikoh.io'
  headers['accept-encoding']='identity'
  for (const key in headers) if(key.startsWith(':')) delete headers[key]
  const answer=await new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:app.address().port,headers,method:r.method(),path:url.pathname+url.search},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('end',()=>{
        const h={...res.headers}
        if(h['set-cookie']) h['set-cookie']=h['set-cookie'].find(x=>x.startsWith('__Host-luma='))||h['set-cookie'][0]
        resolve({status:res.statusCode,headers:h,body:Buffer.concat(chunks)})
      })
    })
    req.on('error',reject)
    req.end(r.postDataBuffer())
  })
  return route.fulfill(answer)
}
const respond=(route,json,status=200)=>route.fulfill({status,json,headers:{
  'access-control-allow-origin':host,'access-control-allow-headers':'*','access-control-allow-methods':'POST, OPTIONS, GET, PUT'
}})
try {
  await ctx.route('**/*',async route=>{
    const r=route.request(), url=new URL(r.url())
    if(url.origin===host) return proxy(route,r,url)
    if(url.origin!==provider || !url.pathname.startsWith('/auth/v1/')){
      errors.push('Unknown host or API')
      return route.abort()
    }
    if(r.method()==='OPTIONS') return respond(route,{})
    const name=url.pathname.split('/').pop()
    if(name==='authorize'){
      assert.equal(url.searchParams.get('provider'),'google')
      assert.equal(url.searchParams.get('redirect_to'),host+'/')
      assert.equal(url.searchParams.get('code_challenge_method'),'s256')
      // Use a separate navigation so Playwright also intercepts the callback.
      return route.fulfill({contentType:'text/html',body:
        '<!doctype html><script>location.replace('+JSON.stringify(host+'/?code=example-google')+')</script>'})
    }
    const data=r.postDataJSON()||{}
    if(name==='signup'||name==='recover'){
      assert.equal(data.code_challenge_method,'s256')
      assert.ok(data.code_challenge)
      return respond(route,name==='signup'?user:{})
    }
    if(name==='token'){
      if(url.searchParams.get('grant_type')==='pkce') assert.ok(data.code_verifier && data.auth_code)
      return respond(route,{access_token:access,refresh_token:'fixture',expires_in:3600,token_type:'bearer',user})
    }
    if(name==='logout') return respond(route,{})
    if(name==='user') return respond(route,user)
    errors.push(name)
    await route.abort()
  })
  const page=await ctx.newPage()
  page.setDefaultTimeout(5500)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,150))})
  await page.goto(host+'/#signin')
  await page.waitForSelector('#auth-dialog[open]')
  assert(await page.isVisible('#auth-google'))
  assert(await page.isVisible('#auth-passkey'))
  await page.click('#change-auth')
  await page.fill('#auth-email',user.email)
  await page.fill('#auth-password','example-passphrase-1')
  await page.click('#auth-submit')
  await page.getByText('Check your email',{exact:true}).waitFor()
  await page.goto(host+'/?code=example-confirm')
  await page.waitForSelector('#member-home:visible')
  assert.equal(page.url(),host+'/')
  assert.equal(await page.textContent('#email'),user.email)
  assert.equal(checks,1)
  assert(await page.isVisible('#register-passkey'))
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[0,0,''])
  await page.click('#signout')
  await page.waitForSelector('#signin:visible')
  await page.goto(host+'/workspace')
  await page.click('#signin a')
  await page.waitForSelector('#auth-dialog[open]')
  await page.fill('#auth-email',user.email)
  await page.fill('#auth-password','example-passphrase-1')
  await page.click('#auth-submit')
  await page.waitForURL(host+'/workspace')
  await page.waitForSelector('#connect:visible')
  assert.equal(checks,2)
  assert(!await page.isVisible('#desk'))
  assert(!await page.isChecked('#remember'))
  await page.click('#issue')
  await page.waitForSelector('#copy:visible')
  const ticket=await page.inputValue('#ticket')
  await hub.cloud.setup({ticket})
  const {link}=await hub.cloud.invite('owner',true)
  await page.fill('#link',link)
  await page.click('#join button')
  await page.waitForSelector('#machines article')
  assert.equal(hub.hub.data.devices.length,1)
  assert.equal(hub.hub.data.shares.length,0)
  assert.equal(await page.evaluate(()=>localStorage.length),0)
  await page.reload()
  await page.waitForSelector('#machines article')
  await page.click('#remember-now')
  await page.getByText('Forget this browser',{exact:true}).waitFor()
  assert.equal(await page.evaluate(()=>localStorage.length),1)
  // A fresh session after a Google redirect recovers only the saved pairing.
  await ctx.clearCookies()
  await page.reload()
  await page.click('#signin a')
  await page.click('#auth-google')
  await page.waitForURL(host+'/workspace')
  await page.waitForSelector('#machines article')
  assert.equal(checks,3)
  assert.equal(hub.hub.data.devices.length,1)
  const reopen=await ctx.newPage()
  reopen.setDefaultTimeout(6000)
  await reopen.goto(host+'/workspace')
  await reopen.waitForSelector('#machines article')
  await reopen.click('#forget')
  await page.waitForSelector('#connect:visible')
  assert.equal(await page.evaluate(()=>localStorage.length),0)
  assert.equal(hub.hub.data.notes.length,0)
  assert.equal(hub.hub.data.jobs.length,0)
  await hub.cloud.setup({disable:true})
  console.log('Passed live local pairing, tab reload, opt-in browser storage and cross-tab removal.')
  assert.deepEqual(errors,[])
  console.log('Passed email registration, confirmation, sign-out, password login and unpaired workspace with the built Supabase client and real portal handlers.')
} finally {
  if(errors.length) console.error(errors)
  globalThis.fetch=nativeFetch
  await browser.close()
  hub.close()
  app.close()
  app.closeAllConnections()
  rmSync(path,{recursive:true,force:true})
}

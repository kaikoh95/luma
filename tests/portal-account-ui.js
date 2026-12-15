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
import {cloudExchange} from '../hub/cloud.js'

const host='https://luma.kaikoh.io'
const provider='https://fixtureproject.supabase.co'
const config={acl:true,url:provider,publishableKey:'sb_publishable_fixture_only',google:true,passkeys:true,email:true}
const path=mkdtempSync(join(tmpdir(),'luma-web-'))
const app=portal({supabase:config,dir:path,secret:randomBytes(32).toString('base64url')})
await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve))
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const ctx=await browser.newContext({viewport:{width:392,height:830},reducedMotion:'reduce'})
const errors=[]
const axeFindings=[]
async function accessibility(page,screen){
  await page.waitForTimeout(100)
  const results=await page.evaluate(async()=>{
    const {violations}=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})
    return violations.map(v=>[v.id,v.nodes.slice(0,8).map(n=>n.target.join(' '))])
  })
  if(results.length) axeFindings.push([screen,results])
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,screen+'.png')})
}
let probe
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
const slowAsk='Which mountains would be fun to paint?',cancelAsk='Why does the sky look blue?'
const resumeAsk='How does rain fall?',delayed=new Map(),cancelled=[]
const think=async({text},args,signal)=>{
  if(args[0]==='--check') return {available:true}
  if(![slowAsk,cancelAsk,resumeAsk].includes(text)) return {action:'chat',reply:'A synthetic answer.'}
  return new Promise(resolve=>{
    delayed.set(text,reply=>{delayed.delete(text);resolve({action:'chat',reply})})
    signal.addEventListener('abort',()=>{cancelled.push(text);delayed.get(text)?.('Obsolete response.')},{once:true})
  })
}
const hub=await start({dir:mkdtempSync(join(path,'hub-')),port:0,lanPort:0,hosts:()=>[],execute:null,think,
  hostPlatform:'macos',cloudSend,sample:()=>({cpuPercent:7})})
hub.hub.readTmux=async()=> '3 tmux sessions · 2 attached'
let user={id:randomUUID(),aud:'authenticated',role:'authenticated',is_anonymous:false,
  user_metadata:{name:'Cleo'},email:'cleo@example.test',email_confirmed_at:new Date().toISOString()}
const b64=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
const now=Math.floor(Date.now()/1000)
const makeAccess=()=>[b64({alg:'ES256'}),b64({...user,sub:user.id,session_id:randomUUID(),iss:provider+'/auth/v1',iat:now,exp:now+3600}),'fixture'].join('.')
let access=makeAccess()
let checks=0
const members=new Map()
const nativeFetch=globalThis.fetch
globalThis.fetch=async(url,init)=>{
  assert.equal(init.headers.Authorization,'Bearer '+access)
  if(url.startsWith(provider+'/rest/v1/pool_access?')){
    assert.equal(init.headers['Accept-Profile'],'luma')
    assert.equal(init.headers['Content-Profile'],'luma')
    if(init.method==='POST'){
      const row=JSON.parse(init.body)
      assert.deepEqual(Object.keys(row).sort(),['expires_at','grant_id'])
      members.set(row.grant_id,{...row,user:user.id})
      return Response.json([row],{status:201})
    }
    if(init.method==='PATCH'){
      const id=new URL(url).searchParams.get('grant_id').slice(3)
      assert.equal(members.get(id)?.user,user.id)
      members.delete(id)
      return Response.json([{grant_id:id}])
    }
    return Response.json([...members.values()].filter(m=>m.user===user.id))
  }
  assert.equal(url,provider+'/auth/v1/user')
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
        if(h['set-cookie']) h['set-cookie']=h['set-cookie'].join('\n')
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
  const intercept=async route=>{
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
  }
  await ctx.addInitScript({path:'node_modules/axe-core/axe.min.js'})
  await ctx.route('**/*',intercept)
  const page=probe=await ctx.newPage()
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
  assert.equal(await page.locator('#remember').count(),0)
  await accessibility(page,'setup')
  await page.click('#issue')
  await page.waitForSelector('#copy:visible')
  const ticket=await page.inputValue('#ticket')
  await hub.cloud.setup({ticket})
  const {link}=await hub.cloud.invite('owner',true)
  await page.fill('#link',link)
  await page.click('#join button')
  await page.waitForSelector('#target option',{state:'attached',timeout:11000})
  assert.equal(members.size,1)
  assert.equal(hub.hub.data.devices.length,1)
  assert.equal(hub.hub.data.shares.length,0)
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[0,0,''])
  await accessibility(page,'phone')
  await page.fill('#text','What can you do?')
  await page.click('#send')
  await page.waitForSelector('#transcript .message.assistant',{timeout:10000})
  await page.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.jobs.length,0)
  const original=await page.locator('#transcript .message.assistant .body').first().textContent()
  assert.ok(original)
  const other=await browser.newContext({viewport:{width:1340,height:850},reducedMotion:'reduce'})
  await other.addInitScript({path:'node_modules/axe-core/axe.min.js'})
  await other.route('**/*',intercept)
  const fresh=await other.newPage()
  fresh.setDefaultTimeout(8500)
  fresh.on('pageerror',e=>errors.push(e.message))
  async function google(){
    await fresh.goto(host+'/workspace')
    await fresh.click('#signin a')
    await fresh.click('#auth-google')
    await fresh.waitForURL(host+'/workspace')
  }
  await google()
  await fresh.waitForSelector('#target option',{state:'attached'})
  assert.equal(checks,3)
  assert.equal(hub.hub.data.devices.length,1)
  assert.equal(await fresh.locator('#transcript .message.assistant .body').first().textContent(),original)
  assert.equal(await fresh.inputValue('#target'),'mac')
  assert.equal(await fresh.locator('#recent-chats button').count(),1)
  assert.deepEqual(await fresh.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[0,0,''])
  await accessibility(fresh,'desktop')
  await fresh.click('#new-chat')
  await accessibility(fresh,'welcome')
  await fresh.click('#command-palette')
  await fresh.waitForSelector('#quick-actions[open]')
  await accessibility(fresh,'quick-actions')
  await fresh.keyboard.press('Escape')
  await fresh.waitForSelector('#quick-actions[open]',{state:'detached'})
  await fresh.fill('#text','Note the account workspace test')
  await fresh.press('#text','Enter')
  await fresh.waitForSelector('#ask:not([aria-busy])')
  await fresh.waitForSelector('#transcript .message.assistant')
  assert.equal(hub.hub.data.jobs[0]?.target,'mac')
  assert.equal(hub.hub.data.jobs[0]?.status,'done')
  assert.equal(hub.hub.data.notes[0].text,'the account workspace test')
  await fresh.locator('#transcript').getByText('Saved in Luma Notes.').waitFor()
  await fresh.fill('#text','Check my tmux sessions')
  await fresh.press('#text','Enter')
  await fresh.locator('#transcript').getByText('3 tmux sessions · 2 attached').waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.jobs.length,1)
  hub.hub.clipboard('mac',{enabled:true})
  hub.hub.clipboard('mac',{text:'Shared example for the owner'})
  await fresh.click('#rail [data-nav=clips]')
  await fresh.locator('#clips').getByText('Shared example for the owner').waitFor()
  await accessibility(fresh,'clips')
  await fresh.setViewportSize({width:360,height:720})
  await accessibility(fresh,'clips-phone')
  await fresh.setViewportSize({width:1340,height:850})
  assert.equal(new URL(fresh.url()).hash,'#clips')
  await fresh.click('#rail [data-nav=organizer]')
  await fresh.locator('#organizer').getByText('the account workspace test').waitFor()
  await accessibility(fresh,'organizer')
  await fresh.click('#rail [data-nav=goals]')
  await fresh.waitForSelector('#new-goal')
  await accessibility(fresh,'goals')
  await fresh.click('#rail [data-nav=chat]')
  async function askLong(text){
    await fresh.fill('#text',text)
    await fresh.press('#text','Enter')
    await fresh.waitForSelector('#session-stop:visible:enabled')
    assert(delayed.has(text))
  }
  await askLong(slowAsk)
  await fresh.reload()
  await fresh.waitForSelector('#session-steer:visible')
  await accessibility(fresh,'background-task')
  await fresh.click('#session-steer')
  await fresh.fill('#text','What is a complementary color?')
  await fresh.press('#text','Enter')
  await fresh.locator('#transcript').getByText('A synthetic answer.').last().waitFor()
  await fresh.waitForSelector('#session-stop',{state:'hidden'})
  assert.deepEqual(cancelled,[slowAsk])
  await askLong(cancelAsk)
  await fresh.click('#session-stop')
  await fresh.locator('#session-detail').filter({hasText:'Stopped.'}).waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  assert.deepEqual(cancelled,[slowAsk,cancelAsk])
  assert(!await fresh.locator('#transcript').getByText('Obsolete response.').count())
  await askLong(resumeAsk)
  await fresh.goto('about:blank')
  delayed.get(resumeAsk)('A recovered reply after leaving.')
  await fresh.goto(host+'/workspace')
  await fresh.locator('#transcript').getByText('A recovered reply after leaving.').waitFor()
  assert.equal(hub.hub.data.chatRuns.filter(t=>t.text===resumeAsk).length,1)
  console.log('Headless turn recovered, steered and interrupted on reload.')
  await fresh.fill('#text','Every day at 9 am, set a 10 minute timer')
  await fresh.press('#text','Enter')
  await fresh.waitForSelector('#schedule-time')
  assert.equal(await fresh.inputValue('#schedule-time'),'09:00')
  await accessibility(fresh,'schedule-dialog')
  await fresh.click('dialog[open] button[type=submit]')
  await fresh.waitForSelector('#schedules:visible')
  await fresh.getByRole('button',{name:'Pause',exact:true}).waitFor()
  assert.equal(hub.hub.data.schedules.length,1)
  assert.equal(hub.hub.data.schedules[0].template.target,'mac')
  assert.equal(hub.hub.data.schedules[0].autoRun,true)
  await accessibility(fresh,'schedules')
  await fresh.reload()
  await fresh.waitForSelector('#schedules:visible #new-schedule')
  await fresh.getByRole('button',{name:'Pause',exact:true}).waitFor()
  await fresh.click('#rail [data-nav=machines]')
  await fresh.waitForSelector('#machines article:visible')
  await accessibility(fresh,'machines')
  await fresh.click('#rail [data-nav=activity]')
  await fresh.waitForSelector('#jobs article:visible')
  await accessibility(fresh,'activity')
  const sender=hub.hub.data.devices.find(d=>d.platform==='web').id
  const {job}=hub.hub.enqueue(sender,hub.hub.device('mac',sender),'A test note',
    {action:'note',value:'Reviewed here',summary:'Save note · Reviewed here'})
  await fresh.click('#refresh')
  const review=fresh.locator('#jobs').getByRole('button',{name:'Run on Mac',exact:true})
  await review.waitFor()
  fresh.once('dialog',async dialog=>{
    assert.match(dialog.message(),/Save note · Reviewed here/)
    await dialog.accept()
  })
  await review.click()
  await review.waitFor({state:'detached'})
  assert.equal(job.status,'done')
  assert.equal(hub.hub.data.notes[0].text,'Reviewed here')
  await fresh.click('#rail [data-nav=usage]')
  await fresh.waitForSelector('#usage details')
  await accessibility(fresh,'usage')
  await fresh.click('#rail [data-nav=settings]')
  await fresh.waitForSelector('#disconnect:visible')
  console.log('Two independent profiles share one grant, synced chats and a completed action, a schedule and a private clipboard.')
  await accessibility(fresh,'settings')
  await fresh.focus('#account-button')
  await fresh.keyboard.press('Enter')
  await fresh.waitForSelector('#account-panel:visible')
  await fresh.keyboard.press('Escape')
  assert(await fresh.locator('#account-button').evaluate(el=>el===document.activeElement))
  await fresh.click('#account-button')
  await fresh.click('#signout')
  await fresh.waitForSelector('#signin a')
  await page.reload()
  await page.waitForSelector('#target option',{state:'attached'})
  assert.equal(await page.locator('#recent-chats button').count(),2)
  const owner=user,ownerAccess=access
  user={...owner,id:randomUUID()}
  access=makeAccess()
  await google()
  await fresh.waitForSelector('#connect:visible')
  assert.equal(await fresh.locator('#machines article').count(),0)
  assert.equal(await fresh.locator('#transcript .message').count(),0)
  await other.close()
  user=owner
  access=ownerAccess
  members.clear()
  await page.reload()
  await page.waitForSelector('#connect:visible')
  assert.equal(await page.locator('#machines article').count(),0)
  assert.equal(await page.locator('#transcript .message').count(),0)
  // Recreate the previous release's remembered record in this disposable profile.
  const oldLink=new URL((await hub.cloud.invite('owner',true)).link).searchParams
  const pin=oldLink.get('pin')
  const linked=await cloudExchange({pin},'pair',Buffer.from(JSON.stringify({
    code:oldLink.get('code'),name:'Web workspace',platform:'web',capabilities:[]
  })),cloudSend)
  await page.evaluate(async peer=>{
    const storage='luma.workspace.remember.v1'
    const {rememberKey}=await (await fetch('/api/session',{headers:{'X-Luma-Workspace':'1','X-Luma-Remember':'1'}})).json()
    const bytes=Uint8Array.from(atob(rememberKey.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
    const key=await crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt'])
    const text=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12))
    const enc=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:text.encode(storage+'|'+location.origin)},
      key,text.encode(JSON.stringify({peer,expires:Date.now()+60000})))
    const box=btoa(String.fromCharCode(...iv,...new Uint8Array(enc))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
    localStorage.setItem(storage,box)
  },{id:linked.deviceId,token:linked.token,pin})
  await page.reload()
  await page.waitForSelector('#legacy-link button')
  assert.equal(members.size,0)
  await page.click('#legacy-link button')
  await page.waitForSelector('#target option',{state:'attached'})
  assert.equal(members.size,1)
  assert.equal(hub.hub.data.devices.length,2)
  assert.equal(await page.evaluate(()=>localStorage.length),0)
  console.log('The prior saved browser grant migrated without creating another device.')
  await hub.cloud.setup({disable:true})
  console.log('Same-email different user denied, and ACL removal blocks the original user.')
  assert.deepEqual(errors,[])
  assert.deepEqual(axeFindings,[])
  console.log('Accessibility checks passed for setup, mobile chat and desktop workspace pages.')
 } catch(error) {
  console.error('Fixture status',await probe?.locator('#status').textContent({timeout:600}).catch(()=>'-'))
  throw error
} finally {
  if(axeFindings.length) console.error(JSON.stringify(axeFindings))
  if(errors.length) console.error(errors)
  globalThis.fetch=nativeFetch
  await browser.close()
  hub.close()
  app.close()
  app.closeAllConnections()
  rmSync(path,{recursive:true,force:true})
}

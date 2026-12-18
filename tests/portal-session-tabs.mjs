import {strict as assert} from 'node:assert'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'

// All pages share a browser origin. No network, provider, machine or account is used.
const origin='https://portal.test', browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const context=await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'})
const errors=[],reads=new Map()
let member='alice', revision=1, fail=false
let renewal='', renewals=0
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
context.setDefaultTimeout(4000)
context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
await context.route('**/*',async route=>{
  const req=route.request(), url=new URL(req.url()), path=url.pathname
  if(url.origin!==origin) return route.abort()
  if(path==='/observer')return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
  if(path==='/api/session'){
    const page=req.frame().page()
    if(req.method()==='GET'){
      reads.set(page,(reads.get(page)||0)+1)
      if(fail) return route.fulfill({status:503,json:{}})
    }
    if(req.method()==='DELETE'){member=null;return route.fulfill({json:{ok:true}})}
    if(req.method()==='POST'){
      if(req.postDataJSON().renew){
        if(renewal==='unavailable') return route.fulfill({status:503,json:{}})
        if(renewal==='expired'){renewal='';renewals++}
        return route.fulfill({json:{ok:true}})
      }
      member='bob';revision++
    }
    const user=member?{name:member,email:member+'@example.test'}:null
    return route.fulfill({json:{user:renewal?null:user,renew:!!renewal,nonce:user?undefined:'test',binding:user && req.headers()['x-luma-workspace']==='1'?'binding'+revision:undefined,
      sync:true,supabase:{google:true,email:true}}})
  }
  if(path==='/auth-client.js')return route.fulfill({contentType:'text/javascript',body:`
    export const createAuth=()=>({
      callback(){if(!location.search)return null; history.replaceState(null,'','/');return {accessToken:'fixture'}},
      emailSignIn(){return {accessToken:'fixture'}},
      signOut(){}
    })`})
  if(path==='/workspace-pools.js')return route.fulfill({contentType:'text/javascript',body:`
    export const accountKey=()=>({}),openPools=()=>[],legacyAccess=()=>null`})
  if(path==='/api/tasks'){
    if(req.postDataJSON().op!=='pools')errors.push('Unexpected task')
    return route.fulfill({json:{pools:[]}})
  }
  const file=path==='/workspace'?'workspace.html':path.slice(1)||'index.html'
  if(/^[a-z0-9.-]+$/.test(file)){
    for(const root of ['site/public/','web/']) if(existsSync(root+file))return route.fulfill({path:root+file})
  }
  errors.push(path)
  return route.abort()
})
async function open(path){
  const page=await context.newPage()
  await page.goto(origin+path)
  return page
}
const email=(page,id,name)=>page.waitForFunction(([id,name])=>document.querySelector(id)?.textContent===name+'@example.test',[id,name])
const event=page=>page.evaluate(()=>{
  const channel=new BroadcastChannel('luma.workspace.sessions')
  for(let i=0;i<4;i++)channel.postMessage({signedOut:true})
  channel.close()
})
try{
  const front=await open('/'),work=await open('/workspace'),other=await open('/workspace')
  await email(front,'#email','alice')
  const trigger=front.getByRole('button',{name:'Account',exact:true}),panel=front.locator('#account-panel')
  assert(await panel.isHidden())
  assert(await front.locator('#email').isHidden())
  assert.equal(await front.locator('#member-home .primary').getAttribute('href'),'/workspace')
  await trigger.press('ArrowDown')
  assert(await panel.locator('a[href="/account"]:focus').isVisible())
  await front.keyboard.press('ArrowUp')
  assert(await panel.locator('#menu-signout:focus').isVisible())
  await front.keyboard.press('Escape')
  assert(await trigger.evaluate(el=>el===document.activeElement && el.getAttribute('aria-expanded')==='false'))
  await trigger.press('Enter')
  assert(await panel.locator('#account-settings-link').isVisible())
  assert(await front.locator('#email').isHidden())
  await front.keyboard.press('Shift+Tab')
  assert(await panel.isHidden())
  for(const [width,height] of [[320,480],[800,360],[1160,800]]){
    await front.setViewportSize({width,height})
    await trigger.click()
    assert(await panel.evaluate(el=>{
      const menu=el.getBoundingClientRect(),button=document.getElementById('account-button').getBoundingClientRect()
      return menu.top>=button.bottom && Math.abs(menu.right-button.right)<1 &&
        menu.left>=0 && menu.bottom<=innerHeight && el.scrollWidth<=el.clientWidth
    }))
    await front.mouse.click(2,2)
    assert(await panel.isHidden())
  }
  await email(work,'#account-name','alice')
  await work.locator('#connect').waitFor()
  await other.locator('#connect').waitFor()
  await work.evaluate(()=>document.querySelector('#link').value='unsent')
  const count=reads.get(front)
  await event(other); await pause(350)
  assert.equal(reads.get(front),count+1)
  assert.equal(await work.locator('#link').inputValue(),'unsent')
  fail=true;await event(other);await pause(350);fail=false
  assert.equal(await work.locator('#link').inputValue(),'unsent')
  await email(front,'#email','alice')
  renewal='unavailable'
  await event(other); await pause(350)
  assert.equal(await work.locator('#link').inputValue(),'unsent')
  assert(await work.locator('#signin').isHidden())
  renewal='expired'
  await event(other); await pause(350)
  assert.equal(renewals,1)
  assert.equal(await work.locator('#link').inputValue(),'unsent')
  await email(front,'#email','alice')
  await email(work,'#account-name','alice')
  const observer=await open('/observer')
  await observer.evaluate(()=>{
    window.messages=[]
    window.channel=new BroadcastChannel('luma.workspace.sessions')
    window.channel.onmessage=event=>messages.push(event.data)
  })
  const start=await open('/?code=fixture')
  await start.getByRole('button',{name:'Continue',exact:true}).click()
  await email(start,'#email','bob')
  await email(front,'#email','bob')
  await email(work,'#account-name','bob')
  assert.deepEqual(await observer.evaluate(()=>messages),[{sessionChanged:true}])
  assert.equal(await work.locator('#link').inputValue(),'')
  await start.locator('#account-button').click()
  await start.locator('#menu-signout').click()
  await work.locator('#signin').waitFor()
  await front.locator('#signin').waitFor()
  assert(await front.locator('#account-button').isHidden())
  const form=await open('/#signin')
  assert(await form.isHidden('#auth-passport'))
  await form.locator('#auth-email').fill('local@example.test')
  const back=await open('/?code=fixture')
  await email(back,'#email','bob')
  await email(work,'#account-name','bob')
  await email(front,'#email','bob')
  assert.equal(await form.locator('#auth-email').inputValue(),'local@example.test')
  await form.locator('#auth-close').click()
  await email(form,'#email','bob')
  await work.locator('#account-button').click()
  await work.locator('#signout').click()
  await front.locator('#signin').waitFor()
  await other.locator('#signin').waitFor()
  assert.deepEqual(await observer.evaluate(()=>messages),[
    {sessionChanged:true},{signedOut:true},{sessionChanged:true},{signedOut:true}
  ])
  await work.waitForURL(origin+'/')
  await work.goto(origin+'/workspace')
  await work.locator('#signin').waitFor()
  member='carol';revision++
  for(const tab of [front,work]) await tab.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await email(front,'#email','carol')
  await email(work,'#account-name','carol')
  // If a browser can't open the channel, a returning tab still needs to
  // notice a different signed-in account. Never replace it from a stale form.
  await context.addInitScript(()=>Object.defineProperty(window,'BroadcastChannel',{value:undefined}))
  const fallback=await open('/workspace')
  await email(fallback,'#account-name','carol')
  await fallback.locator('#connect').waitFor()
  member=null
  const pending=await open('/#signin')
  await pending.locator('#auth-email').fill('bob@example.test')
  await pending.locator('#auth-password').fill('offline-test-only')
  member='dana';revision++
  await fallback.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await email(fallback,'#account-name','dana')
  await pending.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await pending.locator('#auth-submit').click()
  await pending.getByRole('button',{name:'Continue',exact:true}).waitFor()
  assert.equal(member,'dana')
  await pending.locator('#auth-close').click()
  await email(pending,'#email','dana')
  member=null
  for(const tab of [pending,fallback]) await tab.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await pending.locator('#signin').waitFor()
  await fallback.locator('#signin').waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS Luma account switch, sign-out in both directions, queued form, stale/failed nudges and refocus')
}finally{await browser.close()}

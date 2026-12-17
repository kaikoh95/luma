// Synthetic browser profile, encrypted fixture and intercepted requests only.
// Version the real workspace entry point exactly as the portal serves it.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,settled,refresh,history})=>{
  const base='0123456789abcdef',newer='deadbeef12345678'
  const url=site+'/workspace',markup=readFileSync('site/public/workspace.html','utf8')
  const context=page.context(),tabs=[]
  // A noopener tab starts outside the initiating page's request interceptor.
  await context.route('**/*',route=>{
    const request=route.request()
    if(request.isNavigationRequest()) tabs.push([request.url(),request.method(),request.postData()])
    return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Latest workspace</title>'})
  })
  let query=''
  await page.route(url,route=>route.fulfill({contentType:'text/html',
    body:markup.replace('src="/workspace.js"','src="/workspace.js'+query+'"')}))
  await page.addInitScript(value=>{
    window.revision=value
    window.checks=0
    const fetchOriginal=window.fetch.bind(window)
    window.fetch=async(path,options)=>{
      const response=await fetchOriginal(path,options)
      if(path!=='/api/session' || (options?.method||'GET')!=='GET') return response
      window.checks++
      const headers=new Headers(response.headers)
      if(window.revision) headers.set('X-Luma-Revision',window.revision)
      return new Response(response.body,{status:response.status,headers})
    }
  },newer)
  const menu=page.getByRole('button',{name:/Account menu/})
  const card=page.locator('#workspace-update'),link=card.getByRole('link',{name:'Open latest workspace'})
  const dot=()=>menu.evaluate(el=>getComputedStyle(el,'::after').content!=='none')
  const checkBadge=async()=>assert(await menu.evaluate(el=>{
    const style=getComputedStyle(el,'::after')
    const button=el.getBoundingClientRect(),avatar=el.querySelector('#profile-avatar').getBoundingClientRect()
    const left=button.x+parseFloat(style.left),top=button.y+parseFloat(style.top)
    const right=left+parseFloat(style.width),bottom=top+parseFloat(style.height)
    return top>button.top && left>avatar.left && left<avatar.right && right>avatar.right &&
      top<avatar.top && bottom>avatar.top && right<el.querySelector('#profile-name').getBoundingClientRect().left
  }),'The workspace update indicator overlaps the avatar and clears the button edge and name')
  const editor=page.locator('#text')
  const selection=()=>editor.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection])
  const check=async value=>{
    const prior=await page.evaluate(value=>{window.revision=value;return window.checks},value)
    await refresh()
    // One existing session check on either side of a coordinator state read.
    assert.equal(await page.evaluate(()=>window.checks),prior+2)
  }
  for(query of ['','?v=invalid','?v='+base+'&v='+newer]){
    await page.goto(url)
    await settled()
    assert.equal(await dot(),false)
  }
  query='?v='+base
  await page.goto(url)
  await settled()
  assert(await dot())
  await checkBadge()
  await check(base)
  assert.equal(await dot(),false)
  for(const header of ['',newer.toUpperCase(),newer+'0','abcdefgh12345678']){
    await check(header)
    assert.equal(await dot(),false)
  }

  await page.click('#new-chat')
  const saved=history().revision
  await editor.fill('Keep this message in this tab')
  await editor.evaluate(el=>el.setSelectionRange(3,11,'backward'))
  const before=await selection()
  await page.evaluate(()=>{
    window.notices=0
    new MutationObserver(()=>window.notices++).observe(document.querySelector('#update-status'),{childList:true})
  })
  await check(newer)
  await check(newer)
  await check('bad')
  await check('')
  assert.equal(await page.evaluate(()=>window.notices),1)
  assert(await dot())
  assert.match(await menu.getAttribute('title'),/update available/)
  assert.match(await page.textContent('#update-status'),/account menu/)
  assert.equal(await context.pages().length,1)
  assert.equal(await card.isHidden(),true)
  assert.equal(await page.locator('#workspace-update').count(),1)
  await page.setViewportSize({width:320,height:568})
  await page.click('#sidebar-toggle')
  await checkBadge()
  await menu.press('ArrowDown')
  await card.locator('a:focus').waitFor()
  await page.keyboard.press('Tab')
  assert(await page.locator('#account-panel [data-nav=account]:focus').isVisible())
  await page.keyboard.press('Tab')
  assert(await page.locator('#account-panel [data-nav=usage]:focus').isVisible())
  await page.keyboard.press('Tab')
  assert(await page.locator('#account-panel [data-nav=settings]:focus').isVisible())
  await page.keyboard.press('Tab')
  assert(await page.locator('#account-panel [data-nav=advanced]:focus').isVisible())
  // Supported desktops have a native handoff after the workspace actions.
  const native=page.locator('#open-desktop')
  if(await native.isVisible()){
    await page.keyboard.press('Tab')
    assert(await native.evaluate(el=>el===document.activeElement))
    assert.equal(await native.getAttribute('href'),'luma://open/home')
    await page.keyboard.press('Shift+Tab')
  }
  assert.equal(await page.locator('#account-panel a[href="/install"]').count(),0)
  for(let i=0;i<4;i++) await page.keyboard.press('Shift+Tab')
  await card.locator('a:focus').waitFor()
  assert.equal(await link.getAttribute('href'),'/workspace')
  assert.equal(await link.getAttribute('target'),'_blank')
  assert.match(await link.getAttribute('rel'),/\bnoopener\b/)
  assert.match(await page.textContent('#update-hint'),/new tab.*drafts stay here/i)
  assert(await page.locator('#account-panel').evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
    el.getBoundingClientRect().left>=0 && el.getBoundingClientRect().right<=innerWidth+1))
  assert((await link.boundingBox()).height>=44)
  assert.deepEqual(await page.locator('#account').evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])

  // A return to this version while the link is focused leaves a useful focus target.
  await page.evaluate(version=>{window.revision=version;window.dispatchEvent(new Event('online'))},base)
  await settled()
  assert.equal(await dot(),false)
  assert(await menu.evaluate(el=>document.activeElement===el))
  assert.equal(await page.textContent('#update-status'),'')
  await page.keyboard.press('Escape')
  await check(newer)
  await menu.click()
  const opened=context.waitForEvent('page')
  await link.press('Enter')
  const tab=await opened
  await tab.waitForLoadState()
  assert.deepEqual(tabs,[[url,'GET',null]])
  assert.deepEqual(await tab.evaluate(()=>[window.opener===null,document.referrer]),[true,''])
  await tab.close()
  await page.bringToFront()
  await settled()
  assert.equal(page.url(),url+'/chat')
  assert.deepEqual(await selection(),before)
  assert.equal(history().revision,saved)
  assert(await dot())
  // A delayed sign-out message is only a hint. A still-valid session keeps
  // the notice and draft until the portal itself confirms sign-out.
  const signalSignOut=async()=>{
    const prior=await page.evaluate(()=>{
      const changes=new BroadcastChannel('luma.workspace.sessions')
      changes.postMessage({signedOut:true})
      changes.close()
      return window.checks
    })
    await page.waitForFunction(count=>window.checks>count,prior)
  }
  await signalSignOut()
  assert(await dot())
  assert.deepEqual(await selection(),before)
  await page.route(site+'/api/session',route=>route.fulfill({status:401,body:''}))
  await signalSignOut()
  await page.locator('#signin').waitFor()
  assert.equal(await page.textContent('#status'),'')
  assert.equal(await page.isVisible('#status'),false)
  assert(await page.isVisible('#account-login'))
  assert.equal(await menu.count(),0)
  assert.equal(await page.textContent('#update-status'),'')
  assert.equal(await page.locator('#account-button[data-update]').count(),0)
  assert(await card.evaluate(el=>el.hidden))
  console.log('Portal revision notice passed validation, deduplication, keyboard, mobile, safe new tab, drafts and sign-out.')
})

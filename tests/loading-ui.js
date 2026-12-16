// All requests are intercepted. No live workspace, real devices or customer data.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,settled})=>{
  const check=async selector=>{
    const loader=page.locator(selector)
    await loader.waitFor({state:'visible'})
    assert(await loader.evaluate(node=>{
      const rect=node.getBoundingClientRect()
      return rect.width>100 && rect.x>=0 && rect.right<=innerWidth+1 && rect.height>=60 &&
        getComputedStyle(node).animationName==='none' && getComputedStyle(node,'::before').content==='""'
    }),selector+' must reserve room, fit the viewport and respect reduced motion')
  }
  const complete=()=>page.locator('.luma-skeleton:visible').first().waitFor({state:'hidden'})
  const desktop='http://127.0.0.1:19386'
  const account={id:'owner',role:'owner',name:'Ada'}
  const state={self:'mac',profile:{},account,accounts:[account],jobs:[],timers:[],goals:[],schedules:[],notes:[],
    devices:[{id:'mac',platform:'macos',accountId:'owner',capabilities:[],name:'Desk',online:true}],
    managedDevices:[],addresses:[],clips:[],chatSessions:[],
    pool:{id:'studio',coordinatorId:'mac',offers:[],reserve:{},machines:[{id:'mac',coordinator:true,status:'ready'}]}}
  await page.addInitScript(origin=>{
    if(location.origin===origin) sessionStorage.setItem('luma','synthetic')
  },desktop)
  let response
  await page.route(desktop+'/**',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/v1/state') return route.fulfill(await response.promise)
    if(path==='/v1/organizer') return route.fulfill(await response.promise)
    if(path==='/') return route.fulfill({path:'web/index.html'})
    assert.match(path,/^\/[a-z.-]+\.(html|css|js|woff2|png)$/)
    return route.fulfill({path:'web'+path})
  })
  for(const width of [360,1280]){
    await page.setViewportSize({width,height:780})
    await page.emulateMedia({colorScheme:width<500?'dark':'light',reducedMotion:'reduce'})
    response=Promise.withResolvers()
    await page.goto(desktop,{waitUntil:'commit'})
    await check('#desktop-loading')
    assert(!await page.locator('#app').isVisible())
    assert(await page.locator('#desktop-loading [data-mood=sleeping]').isVisible())
    response.resolve({json:state})
    await page.locator('#input').waitFor()
    await complete()
    response=Promise.withResolvers()
    await page.evaluate(()=>window.lumaNavigate('notes'))
    await check('.nl-results .luma-skeleton')
    response.resolve({status:503,json:{error:'Test failure'}})
    await page.locator('.nl-error').waitFor()
    await complete()
  }
  // An authentication check is followed by a transcript, then a coordinator
  // snapshot. A loaded transcript remains accessible during later refreshes.
  for(const width of [360,1280]){
    await page.goto('about:blank')
    await page.setViewportSize({width,height:780})
    await page.emulateMedia({colorScheme:width<500?'dark':'light',reducedMotion:'reduce'})
    const auth=Promise.withResolvers(),history=Promise.withResolvers(),snapshot=Promise.withResolvers()
    await page.route('**/api/session',async route=>{await auth.promise;return route.fallback()},{times:1})
    const reading=Promise.withResolvers(),gettingState=Promise.withResolvers()
    const pending=async route=>{
      const op=route.request().postDataJSON().op
      if(op==='transcript'){reading.resolve();await history.promise}
      if(op==='send'){gettingState.resolve();await snapshot.promise}
      return route.fallback()
    }
    await page.route('**/api/tasks',pending)
    await page.goto(site+'/workspace#chats',{waitUntil:'commit'})
    await check('#portal-loading')
    auth.resolve()
    await reading.promise
    await check('#portal-loading')
    assert(!await page.locator('#account-button').isVisible())
    assert(!await page.locator('#chat-library').isVisible())
    history.resolve()
    await gettingState.promise
    assert(await page.locator('#portal-loading [data-mood=sleeping]').isVisible())
    assert(!await page.locator('#rail').isVisible())
    snapshot.resolve()
    await settled()
    await page.locator('#chat-library').waitFor()
    await complete()
    await page.locator('[data-nav="advanced"]').first().evaluate(node=>node.click())
    await page.locator('#advanced').waitFor()
    // The terminal inventory mounts lazily on Advanced. Return to Chats
    // before checking the background refresh of a fully populated page.
    await page.locator('[data-nav="chats"]').first().evaluate(node=>node.click())
    await page.locator('#chat-library').waitFor()
    await complete()
    await page.unroute('**/api/tasks',pending)
    const refresh=Promise.withResolvers()
    await page.route('**/api/session',async route=>{await refresh.promise;return route.fallback()},{times:1})
    await page.locator('#refresh').evaluate(node=>node.click())
    await page.locator('#refresh[aria-busy=true]').waitFor({state:'attached'})
    assert.equal(await page.locator('.luma-skeleton:visible').count(),0)
    refresh.resolve()
    await settled()
  }
  await page.goto('about:blank')
  await page.emulateMedia({reducedMotion:'no-preference'})
  const waiting=Promise.withResolvers()
  await page.route('**/api/session',async route=>{await waiting.promise;return route.fallback()},{times:1})
  await page.goto(site+'/workspace',{waitUntil:'commit'})
  await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('#portal-loading')).opacity)>.9)
  await page.evaluate(()=>{
    window.awake=false
    new MutationObserver((changes,observer)=>{
      if(document.querySelector('.la-awake [data-mood=awake]')){
        window.awake=true
        observer.disconnect()
      }
    }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-mood']})
  })
  waiting.resolve()
  await page.locator('#overview').waitFor()
  await page.waitForFunction(()=>window.awake && !document.querySelector('.la-splash'))
  await page.goto('about:blank')
  await page.route('**/api/session',route=>route.fulfill({status:500,json:{error:'Unavailable'}}),{times:1})
  await page.goto(site+'/workspace')
  await page.locator('#load-failed').waitFor()
  await complete()
})
console.log('Loading states passed desktop and phone widths, light and dark, reduced motion, first reads, errors and refresh.')

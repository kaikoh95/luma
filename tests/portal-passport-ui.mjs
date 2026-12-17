// Run after npm --prefix site run build. No provider or live account involved.
import {strict as assert} from 'node:assert'
import {randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {assets,origin} from '../site/server.js'

const provider='https://fixtureproject.supabase.co'
const supabase={url:provider,publishableKey:'sb_publishable_fixture_only',passportClientId:randomUUID()}
const {pages}=assets(true)
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const rects=()=>['#auth-dialog','#auth-passport','#auth-passport span','#auth-privacy'].map(selector=>{
  const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect()
  return [x,y,width,height]
})
try{
  for(const [width,reducedMotion] of [[320,'reduce'],[1280,'no-preference']]){
    const page=await browser.newPage({viewport:{width,height:760},reducedMotion})
    page.setDefaultTimeout(5000)
    const errors=[]
    let visits=0,signedIn=false,methodChecks=0
    page.on('pageerror',error=>errors.push(error.message))
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url())
      if(url.origin===provider && url.pathname==='/auth/v1/oauth/authorize'){
        // A delayed no-content response leaves the current document in place
        // so the test can inspect the period after location.assign returned.
        if(++visits===1){
          await delay(200)
          return route.fulfill({status:204})
        }
        return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Account</title>'})
      }
      if(url.origin!==origin) return route.abort()
      if(url.pathname==='/api/session'){
        if(!signedIn) return route.fulfill({json:{user:null,nonce:'fixture',supabase}})
        const user={name:'Mira Harper',email:'mira@example.test'}
        if(route.request().headers()['x-luma-methods']){
          methodChecks++
          return route.fulfill({json:{user,methods:{passkey:true,google:true,password:false}}})
        }
        return route.fulfill({json:{user,supabase,provider:'supabase'}})
      }
      const asset=pages.get(url.pathname)
      if(!asset) return route.abort()
      const contentType={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',woff2:'font/woff2'}[asset.type]
      return route.fulfill({body:asset.files.identity,contentType})
    })
    const button=page.getByRole('button',{name:'Continue with kaikoh.io',exact:true})
    const ready=async()=>{
      await button.waitFor()
      await page.evaluate(async()=>{
        await document.fonts.ready
        await Promise.all(document.querySelector('#auth-dialog').getAnimations().map(a=>a.finished))
      })
      assert(await button.isEnabled())
      assert.equal(await button.getAttribute('aria-busy'),null)
    }
    await page.goto(origin+'/#signin-workspace')
    await ready()
    assert(await page.isHidden('#luma-landing'))
    await page.keyboard.press('Escape')
    await page.waitForSelector('#luma-landing:visible')
    assert(await page.isHidden('#signin-loading'))
    await page.goto(origin+'/#signin-workspace')
    await page.reload()
    await ready()
    const before=await page.evaluate(rects)
    const authorize=r=>r.url().startsWith(provider+'/auth/v1/oauth/authorize?')
    const response=page.waitForResponse(authorize)
    await button.evaluate(el=>el.click())
    assert.equal((await response).status(),204)
    assert.deepEqual(await page.evaluate(rects),before)
    assert.equal(await button.getAttribute('aria-busy'),'true')
    assert(await button.isDisabled())
    assert.equal(await page.textContent('#auth-progress'),'')
    const svg=button.locator('svg')
    assert(await svg.locator('circle').isVisible())
    assert.equal(await svg.evaluate(el=>getComputedStyle(el).animationName),reducedMotion==='reduce'?'none':'passport-spin')
    await button.evaluate(el=>el.click())
    assert.equal(visits,1)
    await page.reload()
    await ready()
    const request=page.waitForRequest(authorize)
    await button.click()
    const state=new URL((await request).url()).searchParams.get('state')
    await page.waitForURL(provider+'/**')
    if(reducedMotion==='reduce'){
      await page.goBack()
      await ready()
    }
    await page.goto(origin+'/?error=access_denied&state='+state)
    await ready()
    assert.match(await page.textContent('#auth-error'),/cancelled/)
    assert(await page.isHidden('#signin-loading'))
    await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new Error('unavailable')}})
    await button.click()
    await page.locator('#auth-error').filter({hasText:'could not start'}).waitFor()
    await ready()
    assert.equal(visits,2)
    const privacy=origin+'/privacy#history'
    await page.goto(privacy)
    await page.locator('#signin').click()
    await page.waitForURL(origin+'/#signin')
    await ready()
    assert.equal(visits,2)
    await page.goto(origin+'/account')
    await page.getByRole('heading',{name:'Account settings'}).waitFor()
    assert.equal(await page.locator('header nav a').first().getAttribute('href'),'/workspace')
    assert.equal(await page.locator('header nav a').filter({hasText:'Downloads'}).getAttribute('href'),'/#downloads')
    await page.getByRole('button',{name:'Login',exact:true}).click()
    await page.waitForURL(origin+'/#signin')
    await ready()
    signedIn=true
    await page.setViewportSize({width,height:width===320?568:760})
    await page.goto(origin+'/')
    const trigger=page.locator('#account-button')
    await trigger.waitFor()
    assert(await page.locator('#account-panel').isHidden())
    assert.equal(methodChecks,0)
    assert(!(await page.innerText('body')).includes('mira@example.test'))
    assert(await page.locator('#member-home .primary').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
    await page.goto(privacy)
    await trigger.waitFor()
    assert.equal(page.url(),privacy)
    assert(await page.locator('#history:target').evaluate(el=>{
      const {top,bottom}=el.getBoundingClientRect()
      return top>=0 && bottom<=innerHeight
    }))
    assert(await page.locator('#account-panel').isHidden())
    assert(await page.locator('#signin').isHidden())
    assert.equal(methodChecks,0)
    await trigger.click()
    const settings = page.locator('#account-panel a[href="/account"]')
    assert(await settings.isVisible())
    assert.equal(await page.locator('#account-panel a').count(),1)
    assert.equal(methodChecks,0)
    await page.keyboard.press('Escape')
    assert(await trigger.evaluate(el=>el===document.activeElement && el.getAttribute('aria-expanded')==='false'))
    assert.equal(page.url(),privacy)
    await trigger.click()
    await settings.click()
    await page.waitForSelector('#passport-settings ul[aria-busy="false"]')
    assert.equal(page.url(),origin+'/account')
    assert.equal(await trigger.getAttribute('aria-expanded'),'false')
    assert.equal(await page.innerText('#email'),'mira@example.test')
    assert.equal(await page.innerText('[data-method="password"] a'),'Set password')
    assert(await page.locator('#signout').isVisible())
    if(process.env.LUMA_SHOTS){
      await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
      await page.evaluate(async()=>{await document.fonts.ready;await Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{})))})
      await page.screenshot({path:process.env.LUMA_SHOTS+'/public-methods-'+page.viewportSize().width+'.png',fullPage:true})
    }
    await page.goto(origin+'/#passport-settings')
    await page.waitForSelector('#passport-settings ul[aria-busy="false"]')
    assert.equal(page.url(),origin+'/account')
    assert.deepEqual(errors,[])
    await page.close()
  }
  console.log('PASS Passport progress, retry and cancellation, signed-in homepage, privacy anchor and account menu on mobile and desktop.')
}finally{await browser.close()}

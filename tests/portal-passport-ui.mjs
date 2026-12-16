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
    let visits=0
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
      if(url.pathname==='/api/session') return route.fulfill({json:{user:null,nonce:'fixture',supabase}})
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
    await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new Error('unavailable')}})
    await button.click()
    await page.locator('#auth-error').filter({hasText:'could not start'}).waitFor()
    await ready()
    assert.equal(visits,2)
    assert.deepEqual(errors,[])
    await page.close()
  }
  console.log('PASS Passport progress stays inside the button on mobile and desktop, prevents duplicate redirects and recovers after Back, cancellation and failure.')
}finally{await browser.close()}

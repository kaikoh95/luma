// Delay both the deferred script and account lookup so the first paint is
// exercised too. Use the same composed, versioned pages served by the site.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {assets,origin} from '../site/server.js'

const browser=await chromium.launch()
const {pages}=assets({passportClientId:'fixture'})
const errors=[]
try{
  for(const [outcome,width,path='/'] of [
    ['member',1280],['member',320],['guest',360],['error',320],['no-js',980],
    ['member',360,'/account'],['guest',1280,'/account']
  ]){
    const account=path==='/account'
    const page=await browser.newPage({viewport:{width,height:820},offline:true,serviceWorkers:'block',
      javaScriptEnabled:outcome!=='no-js',reducedMotion:'reduce',colorScheme:width===360?'dark':'light'})
    page.setDefaultTimeout(4500)
    page.on('pageerror',error=>errors.push(error.message))
    const script=Promise.withResolvers(),initial=Promise.withResolvers(),recheck=Promise.withResolvers()
    const user=outcome==='member'?{name:'Ada Example',email:'ada@example.invalid'}:null
    let reads=0
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url())
      if(url.origin!==origin || request.method()!=='GET') return route.abort()
      if(url.pathname==='/api/session'){
        await (++reads===1?initial:recheck).promise
        return route.fulfill(outcome==='error'?{status:503,json:{}}:
          {json:{user,provider:'supabase',supabase:{passportClientId:'fixture'}}})
      }
      if(url.pathname==='/site.js') await script.promise
      if(url.pathname==='/auth-client.js') return route.fulfill({contentType:'text/javascript',
        body:'export const createAuth=()=>({callback:async()=>null})'})
      const asset=pages.get(url.pathname)
      if(!asset) return route.abort()
      const contentType=({html:'text/html',css:'text/css',js:'text/javascript',woff2:'font/woff2'})[asset.type]||'image/'+asset.type
      return route.fulfill({contentType,body:asset.files.identity})
    })
    const skeleton=page.locator(account?'.settings-skeleton':'#home-skeleton')
    const pending=async()=>{
      assert.equal(await page.locator(':is(#public-home,#member-home,#signin,#account-button,#settings-guest,#settings-member):visible').count(),0,
        'Neither guest nor member actions should flash before the session resolves')
      await skeleton.waitFor()
      assert(await skeleton.evaluate(node=>{
        const rect=node.getBoundingClientRect()
        return rect.width>100 && rect.height>60 && rect.left>=0 && rect.right<=innerWidth &&
          !node.getAnimations({subtree:true}).length
      }),'The skeleton must reserve visible space and respect reduced motion')
    }
    try{
      await page.goto(origin+path,{waitUntil:'commit'})
      await page.locator(account?'#portal-settings h1':'.hero .illustration').waitFor()
      if(outcome==='no-js'){
        assert(await skeleton.isHidden())
        assert(await page.locator('#recommended').isVisible(),'Downloads must remain reachable without JavaScript')
        continue
      }
      await pending()
      const session=page.waitForRequest(origin+'/api/session')
      script.resolve()
      await session
      await pending()
      const layout=()=>page.evaluate(()=>['.bar','#account','.illustration','.hero'].map(selector=>{
        const {x,y,width,height}=document.querySelector(selector).getBoundingClientRect()
        return [x,y,width,height].map(Math.round)
      }))
      await page.evaluate(()=>document.fonts.ready)
      const before=await layout()
      if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/'+(account?'account':'home')+'-loading-'+width+'.png'})
      initial.resolve()
      await skeleton.waitFor({state:'hidden'})
      if(!account && outcome!=='error') assert.deepEqual(await layout(),before,'Keep navigation, illustration and hero bounds stable')
      if(account){
        assert(await page.locator('#luma-landing').isHidden())
        assert.equal(await page.locator('#settings-member').isVisible(),!!user)
        assert.equal(await page.locator('#settings-guest').isVisible(),!user)
        if(user) assert.equal(await page.innerText('#account-name'),user.name)
      }else if(user){
        await page.locator('#account-button').waitFor()
        assert.equal(await page.innerText('#member-title'),'Welcome back, Ada')
        assert(await page.locator('#member-home a[href="/workspace"]').isVisible())
        assert(await page.locator('#public-home').isHidden())
        // A background check must leave the already loaded member view alone.
        const next=page.waitForRequest(origin+'/api/session')
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await next
        assert(await skeleton.isHidden())
        assert(await page.locator('#member-home').isVisible())
        recheck.resolve()
      }else{
        await page.locator(outcome==='guest'?'#signin':'#notice').waitFor()
        assert(await page.locator('#public-home h1').isVisible())
        assert(await page.locator('#recommended').isVisible())
        assert(await page.locator('#member-home').isHidden())
      }
    }finally{
      script.resolve()
      initial.resolve()
      recheck.resolve()
      await page.close()
    }
  }
  assert.deepEqual(errors,[])
  console.log('PASS Public home and account loading · first paint, member, guest, failed lookup, no JS, reduced motion and focus refresh')
}finally{await browser.close()}

// Exercise the public header composed by the portal on each route. No live
// account, external request, session credential or storage is used.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {assets,origin} from '../site/server.js'
import {logoutURL} from '../site/public/passport-session.js'

const browser=await chromium.launch()
const {pages}=assets({passportClientId:'fixture'})
const errors=[]
try{
  for(const [path,width,direct] of [['/',320],['/privacy',1100],['/install',320],['/account',1100],['/account',320,true]]){
    const page=await browser.newPage({viewport:{width,height:740},serviceWorkers:'block',offline:true,
      reducedMotion:'reduce',colorScheme:width===320?'dark':'light'})
    page.setDefaultTimeout(4500)
    page.on('pageerror',e=>errors.push(e.message))
    let signedIn=true,failed=false,local=0,shared=0
    const passport=path==='/'||path==='/privacy'
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url())
      if(url.href===logoutURL && request.method()==='POST'){
        shared++
        return route.fulfill({status:path==='/'?503:204,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true'}})
      }
      if(url.origin!==origin) return route.abort()
      if(url.pathname==='/api/session'){
        if(request.method()==='DELETE'){
          local++
          if(!failed && path==='/install'){
            failed=true
            return route.fulfill({json:{ok:false}})
          }
          signedIn=false
          return route.fulfill({json:{ok:true,passport}})
        }
        const user=signedIn?{name:'Test owner',email:'owner@example.invalid'}:null
        const supabase=passport?{passportClientId:'fixture'}:{email:true}
        return route.fulfill({json:{user,provider:'supabase',supabase}})
      }
      if(url.pathname==='/auth-client.js') return route.fulfill({contentType:'text/javascript',
        body:'export const createAuth=()=>({callback:async()=>null,signOut:async()=>{}})'})
      const asset=pages.get(url.pathname)
      if(!asset) return route.abort()
      const contentType=({html:'text/html',css:'text/css',js:'text/javascript',woff2:'font/woff2'})[asset.type]||'image/'+asset.type
      return route.fulfill({contentType,body:asset.files.identity})
    })
    await page.goto(origin+path)
    await page.locator('#account-button').waitFor()
    const menu=page.locator('#account-panel')
    const signout=page.locator(direct?'#signout':'#menu-signout')
    if(!direct){
      await page.click('#account-button')
      assert.deepEqual(await menu.locator('a,button').allTextContents(),['Settings','Sign out'])
      assert.equal(await menu.locator('#menu-logout-scope').isVisible(),passport)
      await page.keyboard.press('ArrowUp')
      assert(await signout.evaluate(el=>el===document.activeElement))
    }
    assert(await signout.evaluate(el=>{
      const range=document.createRange()
      range.selectNodeContents(el.lastChild)
      const text=range.getBoundingClientRect(),icon=el.querySelector('svg').getBoundingClientRect()
      return icon.width>0 && text.left>icon.right && Math.abs(icon.y+icon.height/2-text.y-text.height/2)<2 &&
        el.getBoundingClientRect().right<=innerWidth
    }),'Sign out icon and label share one row on '+path)
    if(process.env.LUMA_CAPTURE_TEST) await page.screenshot({path:'tmp/signout-'+(path.slice(1)||'home')+'-'+width+'.png'})
    if(path==='/install'){
      await signout.press('Enter')
      await page.locator('#notice').filter({hasText:'Couldn’t sign out'}).waitFor()
      assert(await page.locator('#account-button').evaluate(el=>el===document.activeElement && !document.body.inert))
      await page.click('#account-button')
    }
    await signout.click()
    await page.locator('#signin').waitFor()
    assert.equal(await page.locator('#logout-notice').isVisible(),path==='/')
    assert.equal(page.url(),origin+'/')
    assert.equal(local,failed?2:1)
    assert.equal(shared,passport?1:0)
    assert(await page.locator('#account-button').isHidden())
    assert(!await page.evaluate(()=>document.body.inert))
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('PASS Public sign out · homepage, privacy, install, account, keyboard, shared and failed sign-outs')
}finally{await browser.close()}

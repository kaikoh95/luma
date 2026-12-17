// Exercise the actual page shells with isolated, synthetic forms. No accounts,
// workspaces or device actions are contacted.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='https://dismiss.invalid'
async function surface(name,touch=false){
  const page=await browser.newPage({hasTouch:touch,viewport:touch?{width:380,height:740}:{width:1160,height:860}})
  page.setDefaultTimeout(4000)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),path=url.pathname.slice(1)
    if(url.origin!==origin) return route.abort()
    if(!path) return route.fulfill({path:name})
    if(path==='api/session') return route.fulfill({json:{nonce:'test',supabase:{email:true}}})
    if(path==='auth-client.js') return route.fulfill({contentType:'text/javascript',body:
      'export const createAuth=()=>({callback:async()=>null,emailSignIn:()=>new Promise(()=>{})})'})
    if(path==='site.js' || path==='signin-loading.js' || path.endsWith('.css') && existsSync('site/public/'+path)) return route.fulfill({path:'site/public/'+path})
    if(path==='theme.js' || path.endsWith('.css') && existsSync('web/'+path)) return route.fulfill({path:'web/'+path})
    if(route.request().resourceType()==='script') return route.fulfill({contentType:'text/javascript',body:''})
    return route.abort()
  })
  await page.goto(origin)
  await page.evaluate(()=>{
    window.hits=0
    const button=document.createElement('button')
    button.id='open-fixture'
    button.style.cssText='position:fixed;left:0;top:0;width:32px;height:32px;z-index:1'
    button.onclick=()=>hits++
    document.body.append(button)
  })
  return page
}
async function ring(field,want){
  assert.deepEqual(await field.evaluate(el=>[document.activeElement===el,getComputedStyle(el).outlineStyle!=='none']),
    [true,want],field+' keeps focus with the right ring')
}
try{
  const home=await surface('site/public/index.html',true)
  await home.locator('#signin').tap()
  await ring(home.locator('#auth-title'),false)
  await home.fill('#auth-email','fixture@example.invalid')
  await home.touchscreen.tap(3,3)
  await home.waitForSelector('#auth-dialog',{state:'hidden'})
  await home.waitForFunction(()=>!document.getElementById('auth-email').value)
  assert.equal(await home.evaluate(()=>hits),0)
  await home.locator('#signin').press('Enter')
  await home.keyboard.press('Escape')
  await home.waitForSelector('#auth-dialog',{state:'hidden'})
  await home.locator('#signin').tap()
  await home.fill('#auth-email','fixture@example.invalid')
  await home.fill('#auth-password','Test fixture only')
  await home.press('#auth-password','Enter')
  await home.waitForSelector('#auth-email:disabled')
  await home.touchscreen.tap(3,3)
  assert.ok(await home.locator('#auth-dialog').isVisible(),'An in-progress sign-in must remain open')
  await home.close()
  for(const [file,id] of [['web/index.html','dialog'],['web/peer.html','dialog'],['site/public/workspace.html','agent-config']]){
    const page=await surface(file)
    await page.evaluate(id=>{
      const panel=window.panel=document.getElementById(id)
      panel.style.cssText='padding:22px;background:white;width:320px;height:180px'
      document.body.append(panel)
      panel.innerHTML='<textarea>Draft</textarea><a href="#local">Review</a><button>Cancel</button>'
      window.veto=true
      window.cancels=0
      panel.oncancel=e=>{cancels++;if(veto) e.preventDefault()}
      document.getElementById('open-fixture').onclick=()=>panel.showModal()
    },id)
    const dialog=page.locator('#'+id)
    const open=page.locator('#open-fixture')
    await open.click()
    await ring(dialog.locator('textarea'),false)
    await dialog.locator('a').focus()
    await ring(dialog.locator('a'),false)
    await page.keyboard.press('Tab')
    await ring(dialog.locator('button'),true)
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(()=>cancels),1)
    assert.ok(await dialog.isVisible(),'Escape respects the same cancellation guard as the backdrop')
    await page.evaluate(()=>{veto=false})
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})
    await open.press('Enter')
    await ring(dialog.locator('textarea'),true)
    await page.evaluate(()=>{veto=true;cancels=0})
    const {x,y}=await dialog.boundingBox()
    await page.mouse.click(x+8,y+8)
    await page.mouse.click(3,3,{button:'right'})
    for(const [start,end] of [[[x+8,y+8],[3,3]],[[3,3],[x+8,y+8]],[[3,3],[3,80]]]){
      await page.mouse.move(...start)
      await page.mouse.down()
      await page.mouse.move(...end)
      await page.mouse.up()
    }
    assert.equal(await page.evaluate(()=>cancels),0,'Padding, drags and right clicks leave dialogs alone')
    await page.mouse.click(3,3)
    assert.equal(await page.evaluate(()=>cancels),1)
    assert.ok(await dialog.isVisible())
    assert.equal(await dialog.locator('textarea').inputValue(),'Draft')
    await page.evaluate(()=>{
      window.veto=false
      const child=document.createElement('dialog')
      child.requestClose=undefined // Also cover engines without requestClose.
      document.body.append(child)
      child.showModal()
    })
    await page.mouse.click(3,3)
    assert.equal(await page.locator('dialog[open]').count(),1)
    assert.ok(await dialog.isVisible())
    await page.mouse.click(3,3)
    assert.equal(await page.locator('dialog[open]').count(),0)
    assert.equal(await page.evaluate(()=>cancels),2)
    await page.evaluate(()=>{
      const view=document.querySelector('#live-assist')||document.createElement('section')
      view.id='live-assist'
      view.className='expanded'
      view.style.cssText='position:fixed;inset:20px;z-index:30'
      view.innerHTML='<button data-do="assist-zoom">Shrink</button>'
      view.firstElementChild.onclick=()=>view.classList.remove('expanded')
      document.body.append(view)
    })
    await page.mouse.click(3,3)
    assert.equal(await page.locator('#live-assist.expanded').count(),0,'Clicking outside shrinks the expanded viewer')
    await page.evaluate(()=>{
      const veil=document.querySelector('.veil')
      document.body.append(veil)
      veil.style.cssText='display:block;position:fixed;inset:0;z-index:40'
      veil.onclick=()=>veil.remove()
    })
    await page.mouse.move(3,3)
    await page.mouse.down()
    await page.mouse.move(3,120)
    await page.mouse.up()
    assert.ok(await page.locator('.veil').isVisible(),'Dragging a drawer backdrop does not dismiss it')
    await page.mouse.click(3,3)
    assert.equal(await page.locator('.veil').count(),0)
    assert.equal(await page.evaluate(()=>hits),0,'No click reaches the page underneath')
    await page.close()
  }
  console.log('PASS Outside dismissal · signed-out touch, desktop, linked client, portal, nested dialogs, veto, no click-through')
}finally{await browser.close()}

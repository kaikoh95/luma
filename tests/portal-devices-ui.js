// Only local assets and synthetic, in-memory exchanges. No accounts or real devices.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {fixture} from './cloud-fixture.js'
import {site} from '../hub/cloud.js'

const source=await fixture()
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({serviceWorkers:'block',viewport:{width:320,height:700},reducedMotion:'reduce'})
page.setDefaultTimeout(6000)
const errors=[],claims=[],grants=[],challenge='a13dcfa0'+'e'.repeat(56)
const secret=()=>randomBytes(32).toString('base64url'),key=secret(),receipt=secret()
let login,linked=false,conflict=false,reads=0,sendCount=0,hold
const credential={user:{name:'Alex',email:'test@example.test'},binding:secret(),sync:true,poolKey:key}
const machine={id:'abcd55'+'0'.repeat(26),label:'macos'}
const workspace=site+'/workspace'
const next=hash=>page.goto(workspace+hash)
const dialog=page.locator('#computer-review[open]'),confirm=dialog.locator('#computer-confirm')
const code=dialog.locator('#device-code'),reply=dialog.locator('#computer-reply')
const browserKey=dialog.locator('#pair-private')
const check=async()=>{
  assert(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  const problems=await page.evaluate(async()=>(await axe.run('#computer-review',
    {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(v=>v.id))
  assert.deepEqual(problems,[])
}
page.on('pageerror',error=>errors.push(error.message))
await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
await page.route('**/*',async route=>{
  const r=route.request(),url=new URL(r.url())
  const respond=(json,status=200)=>route.fulfill({json,status})
  try{
    assert.equal(url.origin,site)
    assert(!url.hash && !url.search)
    assert(!Object.values(r.headers()).some(value=>value.includes(challenge)||value.includes('luma://pair?')))
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<h1>Mock sign-in</h1>'})
    if(url.pathname==='/api/session') return respond(login||{user:null})
    if(url.pathname==='/api/tasks'){
      assert.equal(r.headers()['x-luma-binding'],login.binding)
      const p=r.postDataJSON()
      switch(p.op){
        case 'pools':return respond({pools:grants})
        case 'claimDevice':
          claims.push(p)
          if(hold) await hold.promise
          return conflict?respond({},409):respond({ok:true,linked})
        case 'myComputers':
          reads++
          return respond({computers:reads===1?[]:[{...machine,paired:linked},{id:machine.id,label:'INVALID',paired:false}]})
        case 'send':
          sendCount++
          return respond({...await source.send(p),receipt})
        case 'link':{
          assert.equal(p.receipt,receipt)
          const item={id:randomBytes(16).toString('hex'),expires:Date.UTC(9999,11,31),box:p.box}
          grants.push(item)
          return respond({id:item.id,expires:item.expires})
        }
        case 'transcript':return respond({revision:0,box:null})
      }
      throw Error('Unexpected operation')
    }
    const path=url.pathname==='/workspace'?'workspace.html':url.pathname.slice(1)
    assert(/^[a-z0-9.-]+\.(?:html|webp|png|woff2|js|css)$/.test(path))
    const file=['site/public','web'].map(dir=>fileURLToPath(new URL('../'+dir+'/'+path,import.meta.url))).find(f=>existsSync(f))
    assert(file)
    return route.fulfill({path:file})
  }catch(error){errors.push(error.message);return route.abort()}
})
try{
  const raw=(await source.cloud.invite('owner',true)).link
  const pair='#pair='+encodeURIComponent(raw)
  await next(pair)
  await page.locator('#signin-next').waitFor()
  assert.equal(page.url(),workspace)
  assert.equal(await page.textContent('#status'),'')
  assert.match(await page.innerText('#signin-next'),/fresh pairing/)
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0])
  await next('#device='+challenge)
  await page.locator('#signin-next').waitFor()
  assert.equal(page.url(),workspace)
  assert.equal(await page.getAttribute('#workspace-login','href'),'/#signin-workspace')
  await page.click('#account-login')
  await page.waitForURL(site+'/#signin-workspace')
  assert.equal(await page.evaluate(()=>sessionStorage.length),1)
  login=credential
  await page.emulateMedia({reducedMotion:'no-preference'})
  await next('')
  await page.locator('#portal-loading.la-awake').waitFor()
  assert(await dialog.isHidden())
  await code.waitFor()
  assert.equal(await page.locator('[data-luma-pending]').count(),0)
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.equal(await code.textContent(),'A13DCFA0')
  assert.equal(await page.evaluate(()=>sessionStorage.length),0)
  assert.equal(await confirm.innerText(),'Sign in on computer')
  assert(await browserKey.isHidden())
  assert.match(await dialog.innerText(),/test@example\.test/)
  assert.match(await dialog.innerText(),/does not grant control/)
  await check()
  assert.deepEqual([claims.length,sendCount,reads],[0,0,0])
  hold=Promise.withResolvers()
  await confirm.press('Enter')
  await confirm.evaluate(el=>el.click())
  hold.resolve()
  hold=null
  await dialog.getByText('Sign-in approved').waitFor()
  await dialog.getByText('Mac · ABCD55').waitFor()
  assert.deepEqual(claims,[{op:'claimDevice',challenge}])
  assert.match(await dialog.innerText(),/Ready to pair/)
  assert.doesNotMatch(await dialog.innerText(),/INVALID|00000000/)
  assert.equal(grants.length,0)
  await check()
  await page.keyboard.press('Escape')
  const completed=reads
  conflict=true
  await next('#device='+challenge)
  await confirm.click()
  await reply.getByText(/another account/).waitFor()
  assert(!(await confirm.isVisible()))
  assert.equal(claims.length,2)
  assert.equal(reads,completed)
  conflict=false
  // An identity change between review and approval cancels the operation.
  await next('#device='+challenge)
  await confirm.waitFor()
  login={...credential,binding:secret()}
  await confirm.click()
  await page.locator('#signin').waitFor()
  assert.equal(await page.textContent('#status'),'')
  assert(await page.isHidden('#status'))
  assert.equal(claims.length,2)
  // A broken session response still needs a visible error.
  login={...credential,binding:''}
  await page.reload()
  await page.locator('#status').filter({hasText:'Unable to verify sign-in.'}).waitFor()
  assert(await page.isVisible('#signin'))
  assert.equal(claims.length,2)
  login=credential
  await page.reload()
  await page.locator('#connect').waitFor()
  for(const fragment of ['#device='+challenge+'&extra=true','#pair=%INVALID','#pair='+encodeURIComponent(raw+'&more=true')]){
    await next(fragment)
    await dialog.getByText('Open a fresh link').waitFor()
    assert.equal(page.url(),workspace)
    assert(!await confirm.isVisible())
    await page.keyboard.press('Escape')
  }
  await next(pair)
  await confirm.waitFor()
  assert.equal(page.url(),workspace)
  assert.equal(await confirm.innerText(),'Pair this workspace')
  assert(await browserKey.isVisible() && await browserKey.isChecked())
  assert.equal(sendCount,0)
  assert(!await page.evaluate(()=>JSON.stringify([document.body.textContent,localStorage,sessionStorage]).includes('luma://pair?url=')))
  await check()
  await browserKey.uncheck()
  await page.click('#computer-close')
  assert.equal(grants.length,0)
  await next(pair)
  assert(await browserKey.isChecked(),'Cancelling an opt-out must restore the default on the next invitation')
  await confirm.press('Enter')
  await page.waitForSelector('#target option',{state:'attached'})
  assert.equal(grants.length,1)
  assert.equal(await page.textContent('#pool-duration'),'Linked until you disconnect')
  await page.click('#backup-close')
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[1,0])
  linked=true
  await page.setViewportSize({width:1120,height:830})
  await next('#device='+challenge)
  await confirm.click()
  await dialog.getByText(/already paired/).waitFor()
  assert.equal(grants.length,1)
  assert.equal(claims.length,3)
  await dialog.getByText('Paired',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await page.click('#account-button')
  await page.click('#account-panel [data-nav=account]')
  await page.click('#account-computers')
  await dialog.getByText('Mac · ABCD55').waitFor()
  await check()
  assert.deepEqual(errors,[])
  console.log('PASS Computer sign-in, challenge return, stale accounts, conflicts, explicit pairing, access after pairing, desktop & 320px accessibility.')
}finally{await browser.close();source.close()}

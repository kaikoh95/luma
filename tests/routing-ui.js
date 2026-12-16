import {chromium} from 'playwright'
import {start} from './apple-fixture.js'
import {existsSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'luma-links-'))
const app=await start({dir,port:0,lanPort:0,releaseDir:dir,browserOrigin:'loopback',
  hosts:()=>[],execute:null,think:async(input,args)=>args[0]==='--check'?{available:true}:
    input.text==='Note review sample'?{action:'note',value:'review sample'}:{action:'chat',reply:'Here is a test response.'}})
// Fallback chat still honors destination pins and tracks usage.
app.hub.data.agentSettings={...app.hub.agent.settings(),enabled:false}
app.hub.data.profile.name='Alex'
app.hub.manage({op:'rename',accountId:'owner',name:'Alex'})
const mac='http://127.0.0.1:'+app.port
let browser
try{
  const linux=app.hub.pair({code:app.hub.createInvite().code,platform:'linux',name:'Studio Linux',capabilities:['note','timer']})
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const click=key=>page.locator('[data-do="'+key+'"]:visible').first().click()
  const path=()=>new URL(page.url()).pathname
  const shot=async name=>{
    if(!process.env.LUMA_SHOTS) return
    mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
    await page.screenshot({path:join(process.env.LUMA_SHOTS,name+'.png')})
  }
  await page.goto(mac+'/setup/tailscale#token='+app.token)
  await page.locator('#setup-platform').waitFor()
  await page.selectOption('#setup-platform','linux-arm64')
  assert.match(await page.innerText('#guide-body'),/Luma-Linux-arm64/)
  assert(await page.isVisible('[data-do="link-prompt"]'))
  await page.selectOption('#setup-platform','windows')
  await page.selectOption('#setup-audience','guest')
  await shot('setup')
  assert.equal(new URL(page.url()).hash,'')
  await page.keyboard.press('Escape')
  assert.equal(path(),'/pool')
  await click('goals')
  await click('schedules')
  await page.goBack()
  await page.locator('main[data-page="goals"]').waitFor()
  await page.goForward()
  await page.locator('main[data-page="schedules"]').waitFor()
  await page.reload()
  await page.locator('main[data-page="schedules"]').waitFor()
  await click('advanced')
  assert.equal(path(),'/advanced')
  await page.reload()
  await page.locator('#advanced-machine').waitFor()
  assert.equal(await page.locator('dialog.session-view').count(),0)
  await page.setViewportSize({width:1494,height:800})
  const width=async selector=>{
    const box=await page.locator(selector).boundingBox()
    assert(box.width>1150 && box.x>235 && box.x<276,JSON.stringify(box))
  }
  await width('.session-view')
  await page.evaluate(()=>window.lumaNavigate('accounts'))
  await click('dest-edit')
  await page.selectOption('#dest-action','note')
  await page.selectOption('#dest-machine',linux.deviceId)
  await click('dest-save')
  await page.waitForSelector('dialog',{state:'hidden'})
  await click('new')
  await width('#composer')
  const reloadStatus=()=>page.evaluate(()=>window.lumaReloadStatus())
  assert.equal(await reloadStatus(),'ready')
  await page.fill('#input','An unsent message')
  assert.equal(await reloadStatus(),'draft')
  await page.fill('#input','')
  assert.equal(await reloadStatus(),'ready')
  await page.setViewportSize({width:1160,height:800})
  const ask=async text=>{
    await page.fill('#input',text)
    await Promise.all([page.waitForResponse(mac+'/v1/ask'),page.click('#send')])
    await page.waitForFunction(()=>!document.querySelector('#app').classList.contains('thinking'))
  }
  await ask('Note review sample')
  assert.equal(app.hub.data.jobs.at(0).target,linux.deviceId)
  await ask('How are you today?')
  await page.getByText('Here is a test response.').waitFor()
  assert.match(await page.locator('.meter').innerText(),/2 AI calls/)
  await page.locator('.meter').click()
  assert.equal(path(),'/usage')
  const conversation=page.locator('.usage-current')
  await conversation.getByText('Latest turn').waitFor()
  assert.match(await conversation.innerText(),/This conversation[\s\S]+2 AI calls[\s\S]+Latest turn[\s\S]+1 AI call/)
  await page.locator('.usage-row summary').click()
  assert.match(await page.locator('.usage-detail').innerText(),/input/)
  await shot('usage')
  await page.goto(mac+'/install/macos')
  await page.locator('#copy-prompt').waitFor()
  assert.match(await page.locator('#download').getAttribute('href'),/github\.com\/kaikoh95\/luma\/releases\/download\//)
  assert.doesNotMatch(await page.locator('#prompt').textContent(),/Tailscale|127\.0\.0\.1|#join=/)
  await shot('installer')
  const origin=new URL(app.browserURL).origin
  await page.goto(origin+'/install/linux-x64/tailscale')
  await page.waitForSelector('#tailscale-guide[open]')
  assert.match(await page.getAttribute('#download','href'),/Luma-Linux-x64/)
  await page.click('[data-platform="windows"]')
  assert.equal(path(),'/install/windows/tailscale')
  await page.goBack()
  await page.waitForSelector('[data-platform="linux-x64"][aria-pressed="true"]')
  assert(await page.isVisible('#copy-prompt'))
  assert.equal(await page.locator('#tailscale-guide').getAttribute('open'),'')
  const invite=await (await fetch(mac+'/v1/browser/invite',{method:'POST',headers:{Authorization:'Bearer '+app.token,'Content-Type':'application/json'},body:JSON.stringify({accountId:'owner'})})).json()
  await page.goto(origin+'/usage'+new URL(invite.link).hash)
  await page.fill('#name','Test browser')
  await page.click('#pair')
  await page.locator('.usage-row').waitFor()
  assert.equal(new URL(page.url()).hash,'')
  assert.equal(path(),'/usage')
  await click('goals')
  await page.goBack()
  await page.locator('.usage-row').waitFor()
  await page.reload()
  await page.locator('.usage-row').waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS Direct URLs, signed-out return, native routing, back, reload, pinned actions and per-chat usage.')
} finally{
  await browser?.close()
  app.close()
  rmSync(dir,{recursive:true,force:true})
}

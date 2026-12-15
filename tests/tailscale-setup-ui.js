// No real tailnet, network changes, downloads or clipboard. The fake private
// origin is fulfilled from a temporary loopback hub before any request leaves.
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'

const root=mkdtempSync(join(tmpdir(),'luma-setup-ui-'))
const releaseDir=join(root,'releases')
const privateOrigin='http://100.99.99.4:9443'
const builds={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip',android:'Luma-Android-debug.apk',ios:'Luma-iOS-source.zip'}
const digest=name=>createHash('sha256').update(name).digest('hex')
let browser,app
try {
  mkdirSync(releaseDir)
  for(const name of Object.values(builds)) writeFileSync(join(releaseDir,name),name)
  app=await start({dir:join(root,'hub'),releaseDir,port:0,lanPort:0,think:null,execute:null,
    hosts:()=>[],token:randomBytes(32).toString('base64url'),instance:null})
  const mac='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const context=await browser.newContext({viewport:{width:1160,height:800},reducedMotion:'reduce',serviceWorkers:'block'})
  const errors=[]
  let enabled=false
  await context.route('**/*',async route=>{
    const req=route.request()
    const {origin,pathname}=new URL(req.url())
    if(req.method()!=='GET'||![mac,privateOrigin].includes(origin)){
      errors.push('Unexpected request outside the read-only fixture')
      return route.abort()
    }
    if(origin===privateOrigin) {
      // Fetch only public installation assets from the local test server.
      if(pathname.startsWith('/v1/')) {
        errors.push('Installer attempted a stateful API request')
        return route.abort()
      }
      return route.fulfill({response:await context.request.get(mac+pathname,{maxRedirects:0})})
    }
    if(pathname==='/v1/browser/status') return route.fulfill({json:{
      available:enabled,enabled,origin:enabled?privateOrigin:'',reason:enabled?'':'Connect this Mac to Tailscale first.'
    }})
    if(pathname==='/v1/state'){
      const response=await route.fetch()
      return route.fulfill({response,json:{...await response.json(),webOrigin:enabled?privateOrigin:''}})
    }
    return route.continue()
  })
  await context.addInitScript(()=>{
    window.writes=[]
    const reject=()=>{throw new Error('No host clipboard access')}
    // Exercise the private HTTP installer fallback as well as the async API.
    const stub=location.hostname==='127.0.0.1'?Object.freeze({
      writeText:async text=>{window.writes.push(text)},read:reject,readText:reject,write:reject
    }):undefined
    Object.defineProperty(navigator,'clipboard',{value:stub})
    document.execCommand=command=>{
      if(command!=='copy') return false
      const field=document.activeElement
      if(field?.tagName!=='TEXTAREA') return false
      window.writes.push(field.value.slice(field.selectionStart,field.selectionEnd))
      return true
    }
  })
  const page=await context.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror',e=>errors.push(e.message))
  const action=key=>page.locator('[data-do="'+key+'"]:visible').first()
  const copy=async (button,github=false)=>{
    const count=await page.evaluate(()=>window.writes.length)
    await button.click()
    await page.waitForFunction(n=>window.writes.length>n,count)
    const written=await page.evaluate(()=>window.writes)
    assert.equal(written.length,count+1)
    const prompt=written.at(-1)
    assert.ok(typeof prompt==='string' && prompt.length>80)
    assert.ok(!prompt.includes(app.token),'A setup prompt must not contain the owner token')
    assert.ok(!/luma:\/\/|#(?:join|token)=|data:image|authorization:|bearer\s+[\w-]+|cookie:|tskey-|\bundefined\b/i.test(prompt),
      'Expected setup guidance without authentication data')
    if(github){
      assert.match(prompt,/https:\/\/github.com\/kaikoh95\/companion-assistant\/releases\//)
      assert.match(prompt,/SHA256SUMS/)
      assert.doesNotMatch(prompt,/127\.0\.0\.1|100\.99\.99\.4|Tailscale/i)
      return prompt
    }
    assert.match(prompt,/https:\/\/tailscale\.com\/download/i)
    assert.match(prompt,/connect/i)
    assert.match(prompt,/sign[- ]in/i)
    return prompt
  }
  const checkWidth=async width=>{
    await page.setViewportSize({width,height:844})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll('dialog[open]')].every(el=>el.scrollWidth<=el.clientWidth+1)),width+'px viewport')
  }

  for(const connected of [false,true]){
    enabled=connected
    await page.setViewportSize({width:1160,height:800})
    await page.goto('about:blank')
    await page.goto(mac+'/#token='+app.token)
    await page.locator('#target svg').first().waitFor()
    await action('accounts').click()
    await action('link-access').click()
    await copy(action('link-release-prompt'),true)
    await action('link-guide').click()
    const panel=page.locator('#dialog')
    await action('link-prompt').waitFor()
    assert.match(await panel.innerText(),/Tailscale/i)
    await checkWidth(390)
    const prompt=await copy(action('link-prompt'))
    assert.doesNotMatch(prompt,/127\.0\.0\.1|localhost|0\.0\.0\.0/)
    if(enabled) assert.ok(prompt.includes(privateOrigin+'/install'),'Include the active private installer address')
    else assert.ok(!prompt.includes(privateOrigin),'No invented device address when Tailscale is missing')
  }

  for(const origin of [mac,privateOrigin]){
    await page.goto(origin+'/install')
    await page.locator('#copy-prompt').waitFor()
    await checkWidth(390)
    for(const [platform,name] of Object.entries(builds)){
      await page.locator('[data-platform="'+platform+'"]').click()
      const prompt=await copy(page.locator('#copy-prompt'),origin===mac)
      assert.equal(prompt,await page.locator('#prompt').textContent())
      if(origin!==mac) assert.ok(prompt.includes(digest(name)),platform+' checksum')
      else assert.ok((await page.locator('#download').getAttribute('href')).endsWith('/'+name))
      assert.ok(prompt.includes(name),platform+' package')
      if(origin===privateOrigin) {
        assert.ok(prompt.includes(privateOrigin+'/install'),platform+' private setup link')
        assert.ok(prompt.includes(origin+'/releases/'+name),platform+' private download URL')
        assert.doesNotMatch(prompt,/127\.0\.0\.1|localhost/)
      }
    }
  }
  assert.deepEqual(errors,[])
  assert.equal(app.browserURL,'')
  assert.equal(app.hub.data.devices.length,0)
  console.log('PASS Tailscale setup UI · available and unavailable owner guides, installation prompts on four platforms, simulated private URL and clipboard fallback')
} finally {
  await browser?.close()
  app?.close()
  rmSync(root,{recursive:true,force:true})
}

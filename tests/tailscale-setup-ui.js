// No real tailnet, network changes, downloads or clipboard. The fake private
// origin is fulfilled from a temporary loopback hub before any request leaves.
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'

const root=mkdtempSync(join(tmpdir(),'luma-setup-ui-'))
const releaseDir=join(root,'releases')
const privateOrigin='http://100.99.99.4:9443'
const builds={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip'}
const linux={'linux-x64':'Luma-Linux-x64.tar.gz','linux-arm64':'Luma-Linux-arm64.tar.gz'}
const release='https://github.com/kaikoh95/luma/releases/download/v0.6.45/'
const github=release.replace('/download/','/tag/').slice(0,-1)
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
    if(req.url()===github && req.isNavigationRequest()){
      assert.equal(req.headers().referer,undefined)
      return route.fulfill({contentType:'text/html',body:'<title>GitHub fixture</title>'})
    }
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
      available:enabled,enabled,origin:enabled?privateOrigin:'',reason:enabled?'':'Connect this machine to Tailscale first.'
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
      assert.match(prompt,/https:\/\/github.com\/kaikoh95\/luma\/releases\//)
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
    await action('settings').click()
    await action('pool').click()
    await action('link-access').click()
    const panel=page.locator('#dialog')
    const link=panel.getByRole('link',{name:'Visit GitHub'})
    const original=page.url()
    const writes=await page.evaluate(()=>window.writes.length)
    const back=async key=>{
      await panel.getByRole('button',{name:'Back',exact:true}).press('Enter')
      await action(key).waitFor()
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.do),key)
      assert.equal(page.url(),original)
    }
    await link.waitFor()
    await checkWidth(320)
    assert.equal(await link.getAttribute('href'),github)
    const [popup]=await Promise.all([page.waitForEvent('popup'),link.click()])
    await popup.waitForLoadState()
    assert.equal(popup.url(),github)
    assert.equal(await popup.evaluate(()=>window.opener===null),true)
    await popup.close()
    await action('link-release-qr').click()
    await panel.locator('img.qr').waitFor()
    assert.equal(await link.getAttribute('href'),github)
    await checkWidth(320)
    await back('link-release-qr')
    await action('link-release-steps').press('Enter')
    const platform=panel.locator('#release-platform')
    assert.equal(await link.getAttribute('href'),github)
    assert.equal(await platform.evaluate(el=>el.matches(':focus:not([data-quiet-focus])')),true)
    for(const [key,filename] of Object.entries({...builds,...linux})){
      await platform.selectOption(key)
      assert.ok((await panel.locator('#release-steps').innerText()).includes(filename))
      await checkWidth(320)
    }
    await back('link-release-steps')
    await action('link-release-prompt').click()
    await checkWidth(320)
    assert.equal(await page.evaluate(()=>window.writes.length),writes,'Browsing install pages leaves the clipboard alone')
    assert.equal(await platform.evaluate(el=>el.matches(':focus[data-quiet-focus]')),true)
    const preview=panel.locator('.release-preview')
    const publicPrompt=await copy(action('link-release-copy'),true)
    assert.equal(publicPrompt,await preview.textContent())
    for(const file of Object.values({...builds,...linux})) assert.ok(publicPrompt.includes(release+file))
    assert.equal(publicPrompt.split(release).length-1,5,'Four desktop packages and the checksum file')
    assert.match(publicPrompt,/Start coordinator/)
    assert.match(publicPrompt,/\.\/Luma\.sh/)
    await platform.selectOption('windows')
    assert.equal(await panel.locator('#modal-error').textContent(),'')
    const windowsPrompt=await copy(action('link-release-copy'),true)
    assert.equal(windowsPrompt,await preview.textContent())
    assert.ok(windowsPrompt.includes(release+builds.windows))
    assert.ok(!windowsPrompt.includes(release+builds.macos))
    await back('link-release-prompt')
    await action('link-guide').click()
    await action('link-prompt').waitFor()
    assert.match(await panel.innerText(),/Tailscale/i)
    assert.deepEqual(await page.locator('#setup-platform option').evaluateAll(opts=>opts.map(o=>o.value)),['',...Object.keys({...builds,...linux})])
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
    for(const [platform,name] of Object.entries({...linux,...builds})){
      await page.locator('[data-platform="'+platform+'"]').click()
      const prompt=await copy(page.locator('#copy-prompt'),origin===mac)
      assert.equal(prompt,await page.locator('#prompt').textContent())
      for(const name of ['Scan this computer','Mac permissions','Codex','Gemini','Claude','LM Studio','llama.cpp','Ollama'])
        assert.ok(prompt.includes(name),'Prompt includes '+name)
      const publicFile=origin===mac || platform in linux
      const download=page.locator('#download')
      assert.equal(await download.getAttribute('href'),(publicFile?release:'/releases/')+name)
      if(publicFile) assert.ok(prompt.includes(release+'SHA256SUMS'))
      else {
        assert.ok(prompt.includes(digest(name)),platform+' checksum')
        assert.equal(await download.getAttribute('download'),name)
        assert.equal(await download.getAttribute('target'),null)
      }
      assert.ok(prompt.includes(name),platform+' package')
      if(platform==='windows') assert.match(prompt,/Start coordinator/)
      if(platform in linux){
        assert.match(prompt,/\.\/Luma\.sh/)
        assert.ok(await page.locator('#native-link').isHidden())
        assert.ok(prompt.includes(release+name))
        await checkWidth(320)
        await checkWidth(390)
      }
      if(origin===privateOrigin) {
        assert.ok(prompt.includes(privateOrigin+'/install'),platform+' private setup link')
        if(!publicFile) assert.ok(prompt.includes(origin+'/releases/'+name),platform+' private download URL')
        assert.doesNotMatch(prompt,/127\.0\.0\.1|localhost/)
      }
    }
    assert.deepEqual(await page.locator('[data-platform]').evaluateAll(opts=>opts.map(o=>o.dataset.platform)),Object.keys({...builds,...linux}))
  }
  // On a touch tablet that reports a desktop user agent, stay in the browser
  // until a computer is explicitly selected, including on history navigation.
  const tablet=await context.newPage()
  await tablet.addInitScript(()=>{
    Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Macintosh; Intel Mac OS X)'})
    Object.defineProperty(navigator,'maxTouchPoints',{value:5})
  })
  await tablet.goto(privateOrigin+'/install')
  const workspace=tablet.getByRole('link',{name:'Open web workspace'})
  assert.equal(await workspace.getAttribute('href'),'/')
  assert(await tablet.isHidden('.package'))
  await tablet.click('[data-platform="windows"]')
  await tablet.waitForSelector('#copy-prompt')
  assert.equal(await tablet.getAttribute('#download','href'),'/releases/'+builds.windows)
  await tablet.goBack()
  await workspace.waitFor()
  assert(await tablet.isHidden('.package'))
  await tablet.close()
  const phone=await browser.newPage({userAgent:'Mozilla/5.0 (Mobile; like Mac OS X) Mobile/15',
    viewport:{width:390,height:844},reducedMotion:'reduce',serviceWorkers:'block'})
  phone.on('pageerror',e=>errors.push(e.message))
  const landing='https://landing.invalid'
  let signedIn=false
  await phone.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  const allow=['index.html','site.css','auth.css','site.js','inter.woff2','orb.webp','favicon.ico','manifest.webmanifest']
  await phone.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url())
    if(origin!==landing || route.request().method()!=='GET') return route.abort()
    if(pathname==='/api/session') return signedIn?
      route.fulfill({json:{user:{name:'Mira',email:'mira@example.test'}}}):route.fulfill({status:503,json:{}})
    const name=pathname.slice(1)||'index.html'
    if(['theme.css','theme.js'].includes(name)) return route.fulfill({path:join('web',name)})
    return allow.includes(name)?route.fulfill({path:join('site','public',name)}):route.abort()
  })
  await phone.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copiedPrompt=text}}))
  await phone.goto(landing)
  await phone.waitForSelector('#unavailable')
  const installers={...builds,...linux,macos:'Luma-macOS-arm64.dmg'}
  const latest='https://github.com/kaikoh95/luma/releases/latest/download/'
  const assertHome=async()=>{
    const links=await phone.locator('#downloads a').evaluateAll(items=>items.map(a=>[a.id,a.href]))
    assert.equal(links.length,4)
    assert.deepEqual(Object.fromEntries(links),Object.fromEntries(Object.entries(installers).map(([id,name])=>[id,latest+name])))
    assert.doesNotMatch(await phone.locator('#downloads').innerText(),/checksum|source|icons|Tailscale|GitHub|setup prompt/i)
    assert.equal(await phone.locator('a[href*="SHA256"],a[href*="source.zip"],a[href*="App-Icons"],a[href*="arm64.zip"]').count(),0)
    assert.match(await phone.locator('#windows').innerText(),/unsigned/i)
    assert.equal(await phone.locator('#downloads .build').count(),4)
    assert.ok(await phone.locator('#faq #copy-setup').isHidden())
  }
  const fits=async width=>{
    await phone.setViewportSize({width,height:844})
    assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll('.build,.intro,.setup-helper,#setup-prompt')].every(el=>el.scrollWidth<=el.clientWidth+1)),
      'Homepage fits '+width+'px')
  }
  const accessible=async()=>assert.deepEqual(await phone.evaluate(async()=>(await window.axe.run(document,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[])
  await assertHome()
  const headline='Coordinate AI agents across your machines'
  assert.equal(await phone.locator('#public-home h1').textContent(),headline+'.')
  assert.match(await phone.locator('#public-home p').first().innerText(),/Talk or type to Luma Agent.*desktop or web.*delegate multi-step tasks.*paired machines.*schedule recurring work/)
  assert.equal(await phone.title(),'Luma Companion | '+headline)
  for(const [attribute,format] of [['property','og'],['name','twitter']]){
    const meta=key=>phone.locator(`meta[${attribute}="${format}:${key}"]`).getAttribute('content')
    assert.equal(await meta('title'),await phone.title())
    assert.ok((await meta('image:alt')).includes(headline))
  }
  const description=await phone.locator('meta[name=description]').getAttribute('content')
  assert.match(description,/multiple AI agents across paired machines.*multi-step tasks in separate chats at the same time.*schedule recurring work/)
  assert.equal(await phone.locator('meta[property="og:description"]').getAttribute('content'),description)
  assert.equal(await phone.locator('meta[name="twitter:description"]').getAttribute('content'),description)
  const appInfo=JSON.parse(await phone.locator('script[type="application/ld+json"]').textContent())['@graph'].find(node=>node['@type']==='SoftwareApplication')
  assert.equal(appInfo.description,description)
  assert.equal(appInfo.isAccessibleForFree,true)
  assert.equal(appInfo.license,'https://github.com/kaikoh95/luma/blob/main/LICENSE')
  assert.equal(await phone.locator('.hero img[fetchpriority=high]').evaluate(async img=>{await img.decode();return img.naturalWidth}),600)
  assert.equal(await phone.evaluate(()=>performance.getEntriesByType('resource').filter(r=>/\/orb\./.test(r.name)).length),1)
  assert.ok(appInfo.featureList.some(text=>/Multiple AI agents.*separate chats/.test(text)))
  await phone.evaluate(()=>document.fonts.ready)
  for(const width of [390,768,1160,320]){
    await fits(width)
    assert.equal(await phone.locator('#public-home h1').evaluate(el=>Math.round(el.offsetHeight/parseFloat(getComputedStyle(el).lineHeight))),2,'Balanced headline at '+width+'px')
  }
  await phone.click('#setup a[href="#installation"]')
  await phone.waitForSelector('#installation[open]')
  assert.match(await phone.locator('#installation').innerText(),/ad hoc.*notarization.*unsigned.*web workspace/is)
  await phone.locator('#setup-assistant > summary').press('Enter')
  await phone.waitForSelector('#copy-setup')
  await phone.locator('#setup-guide > summary').press('Space')
  assert.ok(await phone.locator('#setup-prompt').isVisible())
  await fits(320)
  await accessible()
  await phone.locator('#setup-guide > summary').press('Enter')
  await phone.click('#copy-setup')
  const copied=await phone.evaluate(()=>window.copiedPrompt)
  assert.equal(copied,(await phone.locator('#setup-prompt').textContent()).trim())
  assert.match(copied,/Scan this computer/)
  assert.match(copied,/Ollama, LM Studio or llama.cpp/)
  assert.match(copied,/DMG.*Windows.*Linux.*workspace/is)
  assert.doesNotMatch(copied,/Tailscale|source ZIP/i)
  assert.ok(copied.includes('v0.6.45'))
  await phone.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied')}})
  await phone.click('#copy-setup')
  assert.ok(await phone.locator('#setup-prompt').isVisible())
  assert.ok((await phone.evaluate(()=>getSelection().toString())).includes('Scan this computer'))
  assert.ok(await phone.locator('#setup-prompt:focus').count())
  assert.equal(await phone.getAttribute('#recommended','href'),'/workspace')
  assert.match(await phone.innerText('#recommended'),/Open web workspace/)
  assert.ok(await phone.isVisible('#all-platforms'))
  assert.match(await phone.innerText('#build-note'),/No installation needed/i)
  signedIn=true
  await phone.goto(landing+'/?member')
  await phone.waitForSelector('#member-home')
  await assertHome()
  assert.match(await phone.locator('#member-home').innerText(),/Mira.*multiple AI agents.*paired machines.*separate chats.*multi-step tasks at the same time.*schedule recurring work/s)
  assert.equal(await phone.locator('#member-home .primary').getAttribute('href'),'/workspace')
  assert(await phone.isHidden('#open-app'))
  for(const width of [320,390,768,1160]) await fits(width)
  await accessible()
  signedIn=false
  await phone.addInitScript(()=>{
    const ua=new URL(location.href).searchParams.get('fixture')
    if(ua) Object.defineProperty(navigator,'userAgent',{value:ua})
  })
  for(const [id,ua] of Object.entries({macos:'Macintosh',windows:'Windows NT 10.0','linux-x64':'X11; Linux x86_64','linux-arm64':'X11; Linux aarch64'})){
    await phone.goto(landing+'/?fixture='+encodeURIComponent(ua))
    await phone.waitForSelector('#unavailable')
    assert.equal(await phone.getAttribute('#recommended','href'),latest+installers[id])
  }
  await phone.close()
  assert.deepEqual(errors,[])
  assert.equal(app.browserURL,'')
  assert.equal(app.hub.data.devices.length,0)
  console.log('PASS Four desktop installers, phone and tablet browser access, Agent intro, FAQ prompt, sign-in, keyboard, axe and mobile. Private setup, signing, Linux, links and clipboard fallback passed.')
} finally {
  await browser?.close()
  app?.close()
  rmSync(root,{recursive:true,force:true})
}

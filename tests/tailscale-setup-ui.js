// No real tailnet, network changes, downloads or clipboard. The fake private
// origin is fulfilled from a temporary loopback hub before any request leaves.
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import QRCode from 'qrcode'
import {start} from '../hub/server.js'
import {releasePrompt,phoneSetup,installOrigin} from '../web/release.js'

const root=mkdtempSync(join(tmpdir(),'luma-setup-ui-'))
const releaseDir=join(root,'releases')
const privateOrigin='http://100.99.99.4:9443'
const builds={macos:'Luma-macOS-arm64.zip',windows:'Luma-Windows-x64.zip'}
const linux={'linux-x64':'Luma-Linux-x64.tar.gz','linux-arm64':'Luma-Linux-arm64.tar.gz'}
const installers={...builds,...linux,macos:'Luma-macOS-arm64.dmg'}
const github='https://github.com/kaikoh95/luma/releases/latest'
const release=github+'/download/'
function checkLatestPrompt(prompt){
  assert.match(prompt,/https:\/\/github\.com\/kaikoh95\/luma\/releases\/latest\s/)
  assert.equal(prompt.split(github).length-1,1,'Resolve the latest release once')
  assert.match(prompt,/record the published tag.*same tag.*SHA-256.*exact filename/is)
  assert.doesNotMatch(prompt,/\/releases\/(?:download|tag)\/|\bv\d+\.\d+\.\d+/)
}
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
      const file=pathname==='/install'?'/install.html':pathname
      return route.fulfill({response:await context.request.get(mac+file,{maxRedirects:0})})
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
      writeText:async text=>{
        if(window.copyDenied) reject()
        window.writes.push(text)
      },read:reject,readText:reject,write:reject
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
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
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
      checkLatestPrompt(prompt)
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
    assert.deepEqual(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],#install-page')]
      .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.id||el.tagName,el.clientWidth,el.scrollWidth])),[],width+'px viewport')
  }
  const accessibleInstall=async()=>{
    const pageRoot=page.locator('#install-page')
    assert.deepEqual(await pageRoot.evaluate(host=>[host,...host.querySelectorAll('[id]')]
      .map(el=>el.id).filter(id=>document.querySelectorAll('#'+CSS.escape(id)).length!==1)),[])
    const issues=await pageRoot.evaluate(async host=>{
      await document.fonts.ready
      const result=await axe.run(host,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})
      return result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])
    })
    assert.deepEqual(issues,[])
  }
  const checkSetup=prompt=>{
    for(const name of ['Scan this computer','Scan coordinator','Models by feature','Mac permissions','Codex','Gemini',
      'Claude','LM Studio','llama.cpp','Ollama','Check connection','Select the Luma mascot'])
      assert.ok(prompt.includes(name),'Prompt includes '+name)
  }
  const publicOptions=async()=>{
    const choices=page.locator('button[data-platform]:visible')
    await choices.first().waitFor()
    assert.match(await page.locator('#install-page').innerText(),/Scan this computer.*Scan coordinator/)
    assert.deepEqual(await choices.evaluateAll(buttons=>buttons.map(el=>el.dataset.platform)),[...Object.keys(installers),'ios','android'])
    const review=page.locator('#review-prompt'),preview=page.locator('#prompt')
    assert(await preview.isHidden())
    const count=await page.evaluate(()=>window.writes.length)
    await review.click()
    assert.equal(await review.getAttribute('aria-expanded'),'true')
    assert(!await review.evaluate(el=>el.matches(':focus-visible')))
    assert(await preview.isVisible())
    assert.equal(await page.evaluate(()=>window.writes.length),count)
    for(const [platform,name] of Object.entries(installers)){
      const pick=page.locator('button[data-platform="'+platform+'"]:visible')
      const writes=await page.evaluate(()=>window.writes.length)
      await pick.press('Enter')
      assert(await pick.evaluate(el=>el===document.activeElement && el.matches(':focus-visible')))
      assert.equal(await pick.getAttribute('aria-pressed'),'true')
      assert.equal(await page.locator('button[data-platform][aria-pressed=true]:visible').count(),1)
      assert.equal(await page.locator('#link-release').getAttribute('href'),github)
      assert.equal(await page.locator('#download').getAttribute('href'),release+name)
      assert.equal(await page.locator('#download').getAttribute('rel'),'noopener noreferrer')
      assert.ok((await page.locator('#release-steps').textContent()).includes(name))
      assert.equal(await page.locator('#install-status').textContent(),'')
      assert.equal(await page.locator('#native-link').count(),0)
      await checkWidth(320)
      if(platform==='macos') await accessibleInstall()
      await checkWidth(390)
      assert.equal(await page.evaluate(()=>window.writes.length),writes,'Changing platform leaves the clipboard alone')
      const prompt=await copy(page.locator('#copy-prompt'),true)
      assert.equal(prompt,await preview.textContent())
      assert.equal(prompt,releasePrompt(platform,{dmg:true}))
      checkSetup(prompt)
      const sums=platform==='macos'?'Luma-Extras-SHA256SUMS':'SHA256SUMS'
      assert.ok(prompt.includes(name+' · '+sums),platform+' installer and checksum')
      for(const other of [...Object.values(installers),builds.macos])
        if(name!==other) assert(!prompt.includes(other),'No unrelated installer in '+platform+' prompt')
      if(platform==='macos') assert.match(prompt,/Open the DMG/)
      if(platform==='windows') assert.match(prompt,/Start coordinator/)
      if(platform in linux) assert.match(prompt,/\.\/Luma\.sh/)
    }
    await review.press('Enter')
    assert(await preview.isHidden())
    assert(await review.evaluate(el=>el===document.activeElement && el.matches(':focus-visible')))
    await page.evaluate(()=>{window.copyDenied=true})
    await page.locator('#copy-prompt').click()
    await preview.waitFor()
    assert(await preview.evaluate(el=>el===document.activeElement))
    assert.match(await page.locator('#install-status').textContent(),/Select the prompt/)
    await page.evaluate(()=>{window.copyDenied=false})
    await page.locator('#copy-release').click()
    const copied=await page.evaluate(()=>window.writes)
    assert.equal(copied.length,count+Object.keys(installers).length+1)
    assert.equal(copied.at(-1),github)
    for(const key of ['ios','android']){
      const info=phoneSetup(key)
      await page.locator('#install-page [data-platform='+key+']').press('Enter')
      assert(await page.isHidden('#download'))
      assert(await page.isHidden('#show-qr'))
      assert.equal(await page.getAttribute('#phone-source','href'),info.source)
      assert.deepEqual(await page.locator('#release-steps li').allTextContents(),info.steps)
      assert.equal(await page.locator('#phone-pairing p').innerText(),info.pairing)
      await page.click('#copy-prompt')
      assert.equal(await page.evaluate(()=>window.writes.at(-1)),info.prompt)
      await page.click('#copy-release')
      assert.equal(await page.evaluate(()=>window.writes.at(-1)),installOrigin+'/'+key)
      await checkWidth(320)
      await accessibleInstall()
    }
    await page.locator('#install-page [data-platform=macos]').click()
    assert(await page.isVisible('#download'))
    assert(await page.isHidden('#phone-source'))
  }

  for(const connected of [false,true]){
    enabled=connected
    await page.emulateMedia({colorScheme:connected?'dark':'light'})
    await page.setViewportSize({width:1160,height:800})
    await page.goto('about:blank')
    await page.goto(mac+'/#token='+app.token)
    await page.locator('#target svg').first().waitFor()
    await page.click('#account-button')
    await action('settings').click()
    await action('pool').click()
    await action('install').click()
    const panel=page.locator('#dialog')
    const setup=page.locator('#install-page')
    await page.waitForURL(mac+'/setup')
    const link=setup.getByRole('link',{name:'Visit GitHub'})
    const writes=await page.evaluate(()=>window.writes.length)
    await link.waitFor()
    assert.equal(await link.getAttribute('id'),'link-release')
    assert(await panel.isHidden(),'Installation opens in the workspace')
    await checkWidth(320)
    assert.equal(await link.getAttribute('href'),github)
    const [popup]=await Promise.all([page.waitForEvent('popup'),link.click()])
    await popup.waitForLoadState()
    assert.equal(popup.url(),github)
    assert.equal(await popup.evaluate(()=>window.opener===null),true)
    await popup.close()
    const qr=setup.locator('#show-qr')
    const [imageResponse]=await Promise.all([page.waitForResponse(mac+'/release-qr.png'),qr.press('Enter')])
    const code=setup.locator('img.qr')
    await code.waitFor()
    assert.equal(await qr.getAttribute('aria-expanded'),'true')
    assert(await code.evaluate(async image=>{await image.decode();return image.naturalWidth>0}))
    const expected=await QRCode.toBuffer(github,{margin:2,width:500,errorCorrectionLevel:'M'})
    assert(expected.equals(await imageResponse.body()),'QR must contain only the public GitHub release URL')
    assert.equal(await link.getAttribute('href'),github)
    await checkWidth(320)
    await qr.press('Enter')
    await code.waitFor({state:'hidden'})
    assert.equal(await qr.getAttribute('aria-expanded'),'false')
    assert(await qr.evaluate(el=>el===document.activeElement))
    assert.equal(page.url(),mac+'/setup')
    assert.equal(await page.evaluate(()=>window.writes.length),writes,'Browsing install pages leaves the clipboard alone')
    await publicOptions()
    await action('link-private').click()
    await panel.waitFor()
    await action('link-guide').click()
    await action('link-prompt').waitFor()
    assert.match(await panel.innerText(),/Tailscale/i)
    assert.deepEqual(await page.locator('#setup-platform option').evaluateAll(opts=>opts.map(o=>o.value)),['',...Object.keys({...builds,...linux})])
    await checkWidth(390)
    const prompt=await copy(action('link-prompt'))
    assert.doesNotMatch(prompt,/127\.0\.0\.1|localhost|0\.0\.0\.0/)
    if(enabled) assert.ok(prompt.includes(privateOrigin+'/install'),'Include the active private installer address')
    else assert.ok(!prompt.includes(privateOrigin),'No invented device address when Tailscale is missing')
    await page.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
    assert.equal(page.url(),mac+'/setup')
    await setup.locator('#install-pool').press('Enter')
    await action('install').waitFor()
    assert(await setup.isHidden())
  }

  await page.goto(mac+'/install')
  await publicOptions()
  assert(!await action('link-private').isVisible())
  await page.goto(privateOrigin+'/install')
  await page.locator('#copy-prompt').waitFor()
  await checkWidth(390)
  for(const [platform,name] of Object.entries({...linux,...builds})){
    await page.locator('[data-platform="'+platform+'"]').click()
    const prompt=await copy(page.locator('#copy-prompt'))
    assert.equal(prompt,await page.locator('#prompt').textContent())
    checkSetup(prompt)
    const download=page.locator('#download')
    if(platform in linux){
      assert.equal(await download.getAttribute('href'),release+name)
      assert.equal(await page.locator('#public-sums').getAttribute('href'),release+'SHA256SUMS')
      assert.ok(prompt.includes(release+'SHA256SUMS'))
      assert.match(prompt,/\.\/Luma\.sh/)
      assert.ok(await page.locator('#native-link').isHidden())
      assert.ok(prompt.includes(release+name))
      await checkWidth(320)
      await checkWidth(390)
    }else{
      assert.equal(await download.getAttribute('href'),'/releases/'+name)
      assert.ok(prompt.includes(privateOrigin+'/releases/'+name),platform+' private download URL')
      assert.ok(prompt.includes(digest(name)),platform+' checksum')
      assert.equal(await download.getAttribute('download'),name)
      assert.equal(await download.getAttribute('target'),null)
    }
    assert.ok(prompt.includes(name),platform+' package')
    if(platform==='windows') assert.match(prompt,/Start coordinator/)
    assert.ok(prompt.includes(privateOrigin+'/install'),platform+' private setup link')
    assert.doesNotMatch(prompt,/127\.0\.0\.1|localhost/)
  }
  assert.deepEqual(await page.locator('[data-platform]').evaluateAll(opts=>opts.map(o=>o.dataset.platform)),Object.keys({...builds,...linux}))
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
  const allow=['index.html','site.css','auth.css','site.js','signin-loading.js','inter.woff2','orb.webp','favicon.ico','manifest.webmanifest']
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
  const assertHome=async()=>{
    const downloads=phone.locator('#downloads')
    const links=await downloads.locator('a.build').evaluateAll(items=>items.map(a=>a.href))
    assert.deepEqual(links,[...Object.keys(installers),'ios','android'].map(key=>landing+'/install/'+key))
    assert.equal(await downloads.locator('a[download]').count(),0)
    assert.equal(await downloads.getByRole('link',{name:'Instructions',exact:true}).getAttribute('href'),'/install')
    assert.doesNotMatch(await phone.locator('#downloads').innerText(),/checksum|source|icons|Tailscale|GitHub|setup prompt/i)
    assert.equal(await phone.locator('a[href*="SHA256"],a[href*="source.zip"],a[href*="App-Icons"],a[href*="arm64.zip"]').count(),0)
    assert.match(await phone.locator('#windows').innerText(),/unsigned/i)
    assert.deepEqual(await phone.locator('#downloads a.mobile-source strong').allTextContents(),['iOS','Android'])
    assert.ok(await phone.locator('#faq #copy-setup').isHidden())
  }
  const fits=async width=>{
    await phone.setViewportSize({width,height:844})
    assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll('.build,.intro,.providers li,.setup-helper,#setup-prompt')].every(el=>el.scrollWidth<=el.clientWidth+1)),
      'Homepage fits '+width+'px')
  }
  const accessible=async()=>assert.deepEqual(await phone.evaluate(async()=>(await window.axe.run(document,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[])
  await assertHome()
  const headline='Your AI. Your machines. One Luma'
  assert.equal(await phone.locator('#public-home h1').textContent(),headline+'.')
  assert.match(await phone.locator('#public-home p').first().innerText(),
    /Use Luma to take notes, delegate multi-step tasks, schedule recurring work, and share your clipboard across paired machines\./)
  assert.match(await phone.locator('#multiple-agents p').first().textContent(),/New chat.*select the Luma mascot.*Chat settings/)
  assert.equal(await phone.title(),'Luma Companion | Coordinate AI agents across your machines')
  for(const [attribute,format] of [['property','og'],['name','twitter']]){
    const meta=key=>phone.locator(`meta[${attribute}="${format}:${key}"]`).getAttribute('content')
    assert.equal(await meta('title'),await phone.title())
    assert.ok((await meta('image:alt')).includes(headline))
  }
  const description=await phone.locator('meta[name=description]').getAttribute('content')
  assert.match(description,/your own AI.*across paired machines.*multiple agents.*schedule recurring work.*No Luma subscription required/)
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
  await phone.locator('.providers a[href="#pricing"]').press('Enter')
  await phone.waitForSelector('#pricing[open]')
  assert.match(await phone.locator('#pricing').innerText(),/Luma charges no subscription or AI fees.*your own AI account.*Your provider’s rates and limits still apply/s)
  for(const key of ['ios','android']){
    const info=phoneSetup(key)
    const anchor=phone.locator('#setup a[href="#install-'+key+'"]')
    const guide=phone.locator('#install-'+key)
    await anchor.click()
    await guide.locator('.setup-copy').waitFor()
    assert.equal(new URL(phone.url()).hash,'#install-'+key)
    assert.deepEqual(await guide.locator('ol li').allTextContents(),info.steps)
    await guide.locator('.setup-copy').click()
    await phone.waitForFunction(text=>window.copiedPrompt===text,info.prompt)
    await guide.locator('details summary').click()
    await fits(320)
    await accessible()
    await guide.locator(':scope > summary').click()
    await anchor.press('Enter')
    await guide.locator('pre').waitFor()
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
  assert.match(copied,/Select the Luma mascot.*voice controls without starting\s+the microphone/)
  assert.match(copied,/Ollama, LM Studio or llama.cpp/)
  assert.match(copied,/DMG.*Windows.*Linux.*workspace/is)
  assert.doesNotMatch(copied,/Tailscale|source ZIP/i)
  checkLatestPrompt(copied)
  assert.equal(copied,releasePrompt('',{dmg:true}))
  for(const [platform,file] of Object.entries(installers)){
    const sums=platform==='macos'?'Luma-Extras-SHA256SUMS':'SHA256SUMS'
    assert(copied.includes(file+' · '+sums))
  }
  await phone.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied')}})
  await phone.click('#copy-setup')
  assert.ok(await phone.locator('#setup-prompt').isVisible())
  assert.ok((await phone.evaluate(()=>getSelection().toString())).includes('Scan this computer'))
  assert.ok(await phone.locator('#setup-prompt:focus').count())
  assert.equal(await phone.getAttribute('#recommended','href'),'/workspace')
  assert.match(await phone.innerText('#recommended'),/Open web workspace/)
  assert.ok(await phone.isVisible('#all-platforms'))
  assert.equal(await phone.innerText('#build-note'),'Use Luma in your browser. No installation needed, you just need to pair the machines you want to control.')
  signedIn=true
  await phone.goto(landing+'/?member')
  await phone.waitForSelector('#member-home')
  await assertHome()
  assert.match(await phone.locator('#member-home').innerText(),/Mira.*multi-step tasks across paired machines.*separate chats.*schedule recurring work.*your own AI.*No Luma subscription required/s)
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
    await assertHome()
    assert.equal(await phone.getAttribute('#recommended','href'),'/install/'+id)
    assert.equal(await phone.getAttribute('#all-platforms','href'),'#downloads')
  }
  await phone.close()
  assert.deepEqual(errors,[])
  assert.equal(app.browserURL,'')
  assert.equal(app.hub.data.devices.length,0)
  console.log('PASS Public and in-app installer pages, desktop packages, private setup, QR, prompt and clipboard fallback, phone and tablet access, sign-in, keyboard and axe.')
} finally {
  await browser?.close()
  app?.close()
  rmSync(root,{recursive:true,force:true})
}

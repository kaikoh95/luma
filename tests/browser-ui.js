// Run with LUMA_SHOTS=tmp/screens node tests/browser-ui.js for desktop and phone captures.
// A temporary hub serves both origins on loopback. The browser clipboard is a test double.
import assert from 'node:assert/strict'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'

const dir=mkdtempSync(join(tmpdir(),'luma-browser-ui-'))
const desktop={width:1160,height:800}
const phone={width:390,height:844}
const png={name:'Glass orb.png',mimeType:'image/png',buffer:readFileSync(new URL('../web/orb.png',import.meta.url))}
let app,browser
try {
  app=await start({dir,sample:()=>({cores:8,cpuPercent:21,memoryTotalBytes:16*2**30,memoryAvailableBytes:8*2**30}),port:0,lanPort:0,hosts:()=>[],think:null,execute:null,browserOrigin:'loopback'})
  const hub=app.hub
  hub.ai.enabled=()=>true
  hub.think=async query=>{
    assert(query.modelFirst)
    return {action:'note',value:query.text.slice(5),reply:''}
  }
  hub.manage({op:'rename',accountId:'owner',name:'Mira'})
  const mac='http://127.0.0.1:'+app.port
  const origin=new URL(app.browserURL).origin
  assert.notEqual(origin,mac)
  assert.equal(new URL(origin).hostname,'127.0.0.1')
  async function invite(accountId){
    const response=await fetch(mac+'/v1/browser/invite',{method:'POST',
      headers:{Authorization:'Bearer '+app.token,'Content-Type':'application/json'},
      body:JSON.stringify({accountId})})
    assert.ok(response.ok,'Create browser invitation on Mac')
    const data=await response.json()
    const link=new URL(data.link)
    assert.equal(link.origin,origin)
    assert.ok(link.hash.startsWith('#join=') && data.qr && data.expires>Date.now())
    return link
  }

  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const context=await browser.newContext({viewport:desktop,reducedMotion:'reduce',acceptDownloads:true,
    locale:'en-US',timezoneId:'Asia/Singapore',serviceWorkers:'block'})
  const errors=[]
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin===origin || url.protocol==='data:') return route.continue()
    errors.push('Unexpected request outside the peer origin')
    return route.abort()
  })
  await context.addInitScript(()=>{
    window.copies=[]
    const reject=()=>{throw new Error('Host clipboard disabled')}
    Object.defineProperty(navigator,'clipboard',{value:Object.freeze({
      read:reject,readText:reject,write:reject,writeText:async text=>{window.copies.push(text)}
    })})
    document.execCommand=reject
  })
  const page=await context.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(9500)
  const visible=selector=>page.locator(selector+':visible').first()
  const action=key=>'[data-do="'+key+'"]'
  const click=key=>visible(action(key)).click()
  const job=id=>visible('.job[data-job="'+id+'"]')
  const copies=()=>page.evaluate(()=>window.copies)
  const navigation=async key=>{
    if(!await visible('aside '+action(key)).isVisible()) await click('sidebar')
    await visible('aside '+action(key)).click()
  }
  const viewport=async size=>{
    await page.setViewportSize(size)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),size.width+'px viewport')
  }
  const capture=async name=>{
    if(!process.env.LUMA_SHOTS) return
    mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
    await page.mouse.move(1,1)
    await page.evaluate(()=>document.fonts.ready)
    await page.locator('#toast').waitFor({state:'hidden'})
    await page.screenshot({path:join(process.env.LUMA_SHOTS,name+'.png'),animations:'disabled'})
  }
  const joinBrowser=async name=>{
    await page.fill('#name',name)
    await page.click('#pair')
    await page.locator('#target').waitFor()
    assert.equal(await page.evaluate(()=>location.hash),'')
    assert.equal(await page.evaluate(()=>document.cookie),'')
    const device=hub.data.devices.find(d=>d.name===name)
    assert.ok(device)
    return device.id
  }
  const unpair=async id=>{
    await navigation('settings')
    await click('unpair')
    await click('confirm-unpair')
    await page.locator('#join-form').waitFor()
    assert.ok(!hub.data.devices.some(d=>d.id===id))
    await page.reload()
    await page.locator('#join-form').waitFor()
    assert.equal(await page.locator('#input').isVisible(),false)
  }
  const send=async (text,status)=>{
    await page.selectOption('#target','mac')
    await page.fill('#input',text)
    const [response]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/v1/ask'),page.click('#send')
    ])
    assert.ok(response.ok())
    const {job:requested}=await response.json()
    assert.equal(requested.status,status)
    await job(requested.id).locator('.status.'+status).waitFor()
    return requested
  }
  const enableSync=async()=>{
    await navigation('clipboard')
    await click('clip-settings')
    await page.check('#clip-sync')
    await click('save-clips')
    await page.locator('#dropbox').waitFor()
  }

  const link=await invite('owner')
  await page.goto(link.href)
  await page.locator('#join-form').waitFor()
  await viewport(phone)
  await viewport(desktop)
  const id=await joinBrowser('Studio browser')
  assert.equal(hub.state(id).clipSync,false)
  await capture('browser')
  await viewport(phone)
  await capture('browser-phone')
  await navigation('settings')
  const appearance=page.locator('#modal luma-appearance')
  await appearance.getByRole('button',{name:'Dark',exact:true}).press('Enter')
  assert.equal(await page.getAttribute('html','data-theme'),'dark')
  assert.ok(await page.locator('#dialog').evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.keyboard.press('Escape')
  await viewport(desktop)
  assert.equal(await page.locator('aside luma-appearance').count(),0)
  await navigation('settings')
  assert.equal(await appearance.getByRole('button',{name:'Dark'}).getAttribute('aria-pressed'),'true')
  await appearance.getByRole('button',{name:'System'}).click()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('[data-do=actions],#quick').count(),0)

  // The browser sends typed requests through a confirmed same-account session.
  const request=await send('Note Collect the gallery prints before lunch','done')
  assert.equal(request.from,id)
  assert.equal(request.target,'mac')
  await assert.rejects(hub.resolve('mac',request.id,{status:'running'}),{status:409})
  await job(request.id).locator('.status.done').waitFor()
  assert.match(await job(request.id).locator('.result').innerText(),/Saved in Luma Notes/)
  assert.equal(hub.data.notes[0].text,'Collect the gallery prints before lunch')
  // A web session sends requests. It never receives machine control.
  assert.equal(await page.locator('#target option[value="'+id+'"]').count(),0)
  assert.equal((await hub.ask('mac',{text:'Copy First draft',target:id}).catch(()=>({job:null}))).job,null)
  assert.equal(hub.data.jobs.some(j=>j.target===id),false)
  assert.deepEqual(await copies(),[])

  // Only opted-in devices see the shared account history.
  hub.clipboard('mac',{enabled:true})
  const phrase='The opening starts at 3 pm.'
  await enableSync()
  await click('share-clip')
  await page.fill('#clip-text',phrase)
  await click('send-clip')
  await page.getByText(phrase,{exact:true}).first().waitFor()
  assert.equal(hub.state('mac').clips[0].from,id)
  assert.equal(hub.state('mac').clips[0].text,phrase)
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),click('files-add')])
  await chooser.setFiles([png])
  const image=page.locator('#clip-results .clip-entry').filter({hasText:png.name})
  await image.locator('img').waitFor()
  assert.deepEqual(hub.state('mac').clips.map(c=>c.kind),['image','text'])
  await image.locator('.clip-name').click()
  await page.locator('.media-stage img').evaluate(img=>img.decode())
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#dialog '+action('files-save')).click()])
  assert.equal(download.suggestedFilename(),png.name)
  assert.ok(readFileSync(await download.path()).equals(png.buffer))
  await download.delete()
  await page.keyboard.press('Escape')
  await viewport(phone)
  await page.reload()
  await page.locator('#clip-results').waitFor()
  assert.equal(new URL(page.url()).pathname,'/clipboard')
  assert.equal(hub.data.devices.length,1)
  await navigation('clipboard')
  await image.locator('img').waitFor()
  await page.getByText(phrase,{exact:true}).first().waitFor()
  await unpair(id)

  // A separate household account can enter its invite manually without a Mac grant.
  await viewport(desktop)
  const {account}=hub.manage({op:'create',name:'Ari'})
  const other=await invite(account.id)
  await page.fill('#code',new URLSearchParams(other.hash.slice(1)).get('join'))
  const member=await joinBrowser('Reading room')
  assert.equal(await page.inputValue('#target'),'')
  assert.equal(await page.locator('#target option[value="mac"]').count(),0)
  await enableSync()
  assert.equal(await page.locator('#clip-results .clip-entry').count(),0)
  assert.equal(hub.state('mac').clips.length,2)
  hub.share('mac',{deviceId:'mac',accountId:account.id,capabilities:['note']})
  await navigation('new')
  await page.waitForSelector('#target option[value="mac"]',{state:'attached'})
  const cancelled=await send('Note Bring a frame','pending')
  assert.equal(cancelled.accountRun,undefined)
  await job(cancelled.id).locator(action('cancel')).click()
  await job(cancelled.id).locator('.status.cancelled').waitFor()
  assert.equal(hub.data.notes.length,1)
  await unpair(member)
  assert.deepEqual(errors,[])
  console.log('PASS Browser UI · invite, own Mac execution, shared review and cancellation, sender-only browser, text and image sync, refresh, unpair and isolated member')
} finally {
  await browser?.close()
  app?.close()
  rmSync(dir,{force:true,recursive:true})
}

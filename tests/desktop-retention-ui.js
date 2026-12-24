import {randomUUID} from 'node:crypto'
// Isolated desktop, linked account and direct browser. Synthetic clipboard only.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='http://127.0.0.1:19387',errors=[]
const tick=page=>page.clock.runFor(3200)
async function open(mode){
  const page=await browser.newPage({offline:true,viewport:{width:320,height:790},serviceWorkers:'block',reducedMotion:'reduce'})
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin) {errors.push('Unexpected network request');return route.abort()}
    const name=route.request().isNavigationRequest()?(mode==='host'?'index.html':'peer.html'):url.pathname.slice(1)
    if(!/^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)) return route.abort()
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.clock.install({time:new Date('2026-04-01T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-04-01T10:00:01Z'))
  await page.addInitScript(({mode})=>{
    const linked=mode==='linked',self=mode==='host'?'mac':'bc52f2ea-01a2-471b-971d-ef931fb43c39',base=linked?'/v1/linked/':'/v1/'
    const device={accountId:'owner',name:'Desk',id:'mac',online:true,platform:'macos',capabilities:['note']}
    const clip={id:'latest',accountId:'owner',from:'mac',kind:'text',text:'Recent',createdAt:new Date().toISOString()}
    const data={self,account:{id:'owner',name:'Example',role:'owner'},profile:{autoClip:true,autoMedia:false},
      devices:self==='mac'?[device]:[device,{...device,id:self,platform:linked?'macos':'web'}],
      managedDevices:[],accounts:[],clipSync:true,clipRevision:1,clipCursor:'latest',clipRetentionDays:90,clips:[clip],
      jobs:[],timers:[],goals:[],schedules:[],notes:[],addresses:[],shares:[],chatSessions:[],
      pool:{id:'pool',machines:[],offers:[],reserve:{}}}
    const f=window.fixture={data,posts:[],bridge:[],copied:[],media:[]}
    window.webkit={messageHandlers:{lumaClipboard:{postMessage:m=>f.bridge.push(m)},lumaMedia:{postMessage:m=>f.media.push(m)}}}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:value=>f.copied.push(value)}})
    window.fetch=async(path,options)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'test'})
      if(path===base+'state' && options.method==='GET') return Response.json(data)
      if(path!==base+'clipboard') throw Error('Unexpected request')
      const body=JSON.parse(options.body)
      f.posts.push(body)
      if(body.before){
        if(f.delay) await new Promise(resolve=>f.resume=resolve)
        return Response.json(body.before==='latest'?{clips:[{...clip,id:'older',text:'Earlier <b>words</b>'}],clipCursor:'older'}:
          {clips:[{...clip,id:'attachment',text:undefined,kind:'file',size:1,name:'Memo.txt',mime:'text/plain'}]})
      }
      if(typeof body.enabled==='boolean') data.clipSync=body.enabled
      if(body.localCapture) data.linkedCapture=body.localCapture
      if(body.retentionDays!==undefined) data.clipRetentionDays=body.retentionDays
      return Response.json({ok:true})
    }
  },{mode})
  if(mode!=='browser') await withKey(page,'test')
  await page.goto(origin+(mode==='linked'?'/linked':'')+'/clipboard')
  await page.locator('#clip-results .clip-entry').waitFor()
  return page
}
try{
  for(const mode of ['host','linked','browser']){
    const page=await open(mode)
    const more=page.locator('#clip-more')
    const manage=page.locator('.sync [data-do=clip-settings]')
    const save=page.locator('[data-do=save-clips]')
    assert.match(await page.innerText('#clip-summary'),/3 months/)
    await page.fill('#search','earlier')
    assert.equal(await page.locator('.clip-entry').count(),0)
    assert.deepEqual(await page.evaluate(()=>fixture.posts),[])
    await more.press('Enter')
    await page.locator('#clip-older').waitFor()
    assert.equal(await page.locator('#clip-older b').count(),0)
    await page.click('[data-do=copy-clip]')
    assert.deepEqual(await page.evaluate(()=>fixture.copied),['Earlier <b>words</b>'])
    await page.fill('#search','')
    await more.click()
    await page.locator('#clip-attachment').waitFor()
    assert.ok(!await more.isVisible())
    assert.equal(await page.locator('.clip-entry').count(),3)
    assert.deepEqual(await page.evaluate(()=>fixture.posts),[{before:'latest'},{before:'older'}])
    if(mode!=='browser'){
      await page.click('[data-do=files-save]')
      assert.equal(await page.evaluate(()=>fixture.media.at(-1).id),'attachment')
    }
    await page.evaluate(()=>fixture.data.clipRevision++)
    await tick(page)
    await more.waitFor()
    assert.equal(await page.locator('.clip-entry').count(),1)
    await manage.press('Enter')
    if(mode==='browser'){
      assert.equal(await page.locator('#clip-retention,#automatic').count(),0)
      assert.match(await page.innerText('#clip-policy'),/3 months/)
      await page.uncheck('#clip-sync')
      await save.click()
      await page.locator('#clip-results').waitFor({state:'hidden'})
      assert.deepEqual(await page.evaluate(()=>fixture.posts.at(-1)),{enabled:false})
      assert.deepEqual(await page.evaluate(()=>fixture.bridge),[])
      await page.close()
      continue
    }
    const select=page.locator('#clip-retention')
    assert.deepEqual(await select.locator('option').allTextContents(),['1 week','1 month','3 months','Unlimited'])
    await select.selectOption('7')
    assert.ok(await save.isDisabled())
    assert.match(await page.innerText('#clip-policy'),/older than 7 days/)
    await page.check('#clip-confirm')
    await select.selectOption('30')
    assert.ok(await save.isDisabled())
    await page.check('#clip-confirm')
    assert.ok(await page.locator('#dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if(mode==='host') await page.check('#automatic-media')
    else assert.equal(await page.locator('#automatic,#automatic-media').count(),0)
    await save.press('Enter')
    await page.locator('#dialog').waitFor({state:'hidden'})
    assert.deepEqual(await page.evaluate(()=>fixture.posts.at(-1)),{enabled:true,retentionDays:30,
      ...(mode==='host'?{auto:true,autoMedia:true}:{})})
    assert.match(await page.innerText('#clip-summary'),/1 month/)
    await manage.click()
    await select.selectOption('0')
    assert.ok(!await page.isVisible('#clip-confirm'))
    await save.click()
    await page.locator('#dialog').waitFor({state:'hidden'})
    assert.match(await page.innerText('#clip-summary'),/Unlimited/)
    await page.evaluate(()=>fixture.delay=true)
    await more.click()
    await page.waitForFunction(()=>fixture.resume)
    await page.evaluate(()=>fixture.data.clipRevision++)
    await tick(page)
    await page.evaluate(()=>{fixture.resume();fixture.delay=false})
    await tick(page)
    assert.equal(await page.locator('#clip-older').count(),0)
    if(mode==='linked'){
      assert.deepEqual(await page.evaluate(()=>fixture.bridge),[{enabled:false,media:false}])
      await page.evaluate(()=>dispatchEvent(new CustomEvent('lumaClipboard',{detail:{text:'manual only'}})))
      assert.equal(await page.evaluate(()=>fixture.posts.some(p=>p.text)),false)
      const policy={id:'bc52f2ea-01a2-471b-971d-ef931fb43c39',key:randomUUID(),auto:true,autoMedia:true}
      await page.evaluate(p=>fixture.data.linkedCapture=p,policy)
      await tick(page)
      assert.deepEqual(await page.evaluate(()=>fixture.bridge.at(-1)),{enabled:false,media:false,linked:policy})
      await manage.click()
      await page.uncheck('#linked-media')
      await save.click()
      await page.locator('#dialog').waitFor({state:'hidden'})
      assert.deepEqual(await page.evaluate(()=>fixture.posts.at(-1)),{enabled:true,retentionDays:0,localCapture:{...policy,autoMedia:false}})
      await page.evaluate(()=>{fixture.data.linkedCapture.id='changed'})
      await tick(page)
      assert.deepEqual(await page.evaluate(()=>fixture.bridge.at(-1)),{enabled:false,media:false})
      assert.ok(await page.evaluate(()=>fixture.bridge.every(p=>!p.enabled && !p.media)))
    }
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('PASS Clipboard · host, linked and browser, manual older pages, search, copy, files, 320px, expiry, stale response and explicit shortening')
}finally{await browser.close()}

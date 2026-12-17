// Exercise the real panel against an isolated coordinator. No network,
// machine actions, personal files or system clipboard access.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {existsSync,mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomBytes} from 'node:crypto'
import {Hub} from '../hub/core.js'
import {handleClips} from '../hub/remote-clips.js'

const dir=mkdtempSync(join(tmpdir(),'luma-remote-clips-ui-')),base='https://fixture.invalid'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const hub=new Hub(dir,{hostPlatform:'linux'})
  hub.data.cloud={expires:Date.now()+100000}
  hub.data.pool={name:'Drawing desk'}
  const invitation=hub.createInvite()
  invitation.browser=true
  invitation.cloudPin=randomBytes(32).toString('hex')
  const {deviceId}=hub.pair({code:invitation.code,name:'Test workspace',platform:'web',capabilities:[]},true)
  const upload=(name,type,bytes)=>hub.files.upload(hub,'mac',Object.assign([bytes],{
    complete:true,headers:{'x-luma-filename':encodeURIComponent(name),'content-type':type}
  }))
  const page=await browser.newPage({viewport:{width:1040,height:800},acceptDownloads:true,serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  const errors=[],calls=[]
  let corrupt=false
  page.on('pageerror',e=>errors.push(e.message))
  await page.exposeFunction('panelTask',async(op,data)=>{
    assert.equal(op,'clips')
    calls.push(data.op)
    const response=handleClips(hub,deviceId,data)
    if(corrupt && data.op==='read') response.bytes=(response.bytes[0]==='A'?'B':'A')+response.bytes.slice(1)
    return response
  })
  await page.exposeFunction('snapshot',()=>hub.state(deviceId))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==base) return route.abort()
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',headers:{
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src blob:; font-src 'self'"
    },body:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/workspace-clips.css"><main class="stage"><section id="clips" class="page" hidden></section></main><script type="module" src="/test.js"></script>'})
    if(url.pathname==='/test.js') return route.fulfill({contentType:'text/javascript',body:
      "import {clipboardPanel} from '/workspace-clips.js'\n"+
      "window.reads=0;window.copied=[];Object.defineProperty(navigator,'clipboard',{value:{"+
      "read(){reads++},readText(){reads++},async write(items){for(const item of items){const type=item.types[0],data=await item.getType(type);copied.push(type==='text/plain'?await data.text():[data.type,data.size])}}}})\n"+
      "window.panel=clipboardPanel({task:panelTask,run:async fn=>{try{await fn()}catch{}},go(){},status(){}});panel.render(await snapshot());window.ready=true"})
    if(!/^\/(workspace(-clips)?\.css|workspace-clips\.js|inter\.woff2)$/.test(url.pathname)) return route.abort()
    return route.fulfill({path:(url.pathname.startsWith('/workspace-clips.')?'web':'site/public')+url.pathname})
  })
  await page.goto(base)
  await page.waitForFunction(()=>window.ready)
  assert.equal(calls.length,0)
  await page.evaluate(()=>{document.querySelector('#clips').hidden=false;return panel.open()})
  await page.getByText('Shared clipboard is off').waitFor()
  const button=name=>page.getByRole('button',{name,exact:true})
  const refresh=()=>button('Refresh').click()
  hub.clipboard('mac',{enabled:true})
  await refresh()
  await page.getByText('No shared clips yet').waitFor()
  const sample='Meet at the studio. <img src="no-request" onerror="bad()">'
  const image=readFileSync(new URL('../site/public/orb.png',import.meta.url))
  const bytes=randomBytes(891133)
  const wav=Buffer.alloc(44+16000)
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16)
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28)
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(16000,40)
  await upload('Notes.pdf','application/pdf',bytes)
  await upload('Silence.wav','audio/wav',wav)
  await upload('Artboard.png','image/png',image)
  hub.clipboard('mac',{text:sample})
  await refresh()
  await page.getByText(sample,{exact:true}).waitFor()
  assert.equal(await page.locator('.clip-row').count(),4)
  assert.equal(await page.locator('#clips img,#clips iframe').count(),0)
  assert.ok(calls.every(op=>op==='list'))
  await button('Copy').click()
  await page.getByText('Text copied.').waitFor()
  assert.equal(await page.evaluate(()=>copied[0]),sample)
  const search=page.getByRole('searchbox')
  await search.fill('drawing desk')
  assert.equal(await page.locator('.clip-row').count(),4)
  await search.fill('artboard')
  assert.equal(await page.locator('.clip-row').count(),1)
  await button('Preview').click()
  await page.waitForFunction(()=>document.querySelector('.clip-stage img')?.naturalWidth>0)
  await button('Copy image').click()
  await page.getByText('Image copied.').waitFor()
  assert.deepEqual(await page.evaluate(()=>copied[1]),['image/png',image.length])
  for(const width of [375,320,1040]){
    await page.setViewportSize({width,height:800})
    assert(await page.locator('#clips').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  await button('Close preview').click()
  assert.equal(await page.locator('#clips img').count(),0)
  await search.fill('')
  await button('Audio').click()
  await button('Preview').click()
  await page.waitForFunction(()=>document.querySelector('#clips audio')?.duration===1)
  await button('Files').click()
  assert.equal(await page.locator('audio').count(),0)
  assert.equal(await button('Preview').count(),0)
  const [download]=await Promise.all([page.waitForEvent('download'),button('Download').click()])
  assert.equal(download.suggestedFilename(),'Notes.pdf')
  assert.deepEqual(readFileSync(await download.path()),bytes)
  await button('Images').click()
  corrupt=true
  await button('Preview').click()
  await page.locator('.clip-info.problem').waitFor()
  assert.equal(await page.locator('#clips img').count(),0)
  corrupt=false
  await button('Preview').click()
  await page.locator('#clips img').waitFor()
  hub.clipboard('mac',{enabled:false})
  await refresh()
  await page.getByText('Shared clipboard is off').waitFor()
  assert.equal(await page.locator('#clips img').count(),0)
  assert.equal(await page.evaluate(()=>reads),0)
  await page.evaluate(()=>panel.reset())
  assert.equal(await page.locator('.clip-row').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS Read-only clipboard panel, search, responsive layout, explicit copy, media, chunked download, digest verification and revocation')
}finally{
  await browser.close()
  rmSync(dir,{recursive:true,force:true})
}

// User-picked local previews and verified, opt-in shared media never enter a chat.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID,createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

const photo=readFileSync(new URL('../web/orb.png',import.meta.url))
const name='Private fixture.png'
function chime(){
  const samples=160000,pcm=Buffer.alloc(samples+44)
  pcm.write('RIFF')
  pcm.writeUInt32LE(samples+36,4)
  pcm.write('WAVEfmt ',8)
  pcm.writeUInt32LE(16,16)
  pcm.writeUInt16LE(1,20)
  pcm.writeUInt16LE(1,22)
  pcm.writeUInt32LE(8000,24)
  pcm.writeUInt32LE(16000,28)
  pcm.writeUInt16LE(2,32)
  pcm.writeUInt16LE(16,34)
  pcm.write('data',36)
  pcm.writeUInt32LE(samples,40)
  return pcm
}
async function preview(page,pdf){
  const more=page.getByRole('button',{name:'More actions',exact:true})
  const menu=page.getByRole('menu',{name:'More actions',exact:true})
  const initial=page.locator('#preview-open')
  const button=label=>page.getByRole('button',{name:label,exact:true})
  const pick=async (name,mimeType,buffer)=>{
    await page.locator('#work-preview input').setInputFiles({name,mimeType,buffer})
  }
  const root=page.locator('#work-preview')
  assert.equal(await page.locator('header #preview-open,.topbar #preview-open').count(),0)
  await more.press('ArrowUp')
  assert(await menu.getByRole('menuitem',{name:'Preview file'}).evaluate(e=>document.activeElement===e))
  await page.keyboard.press('Enter')
  assert(await menu.isHidden())
  await button('Choose file').waitFor()
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Choose file')
  await pick('Preview.wav','audio/wav',chime())
  const audio=page.locator('.wp-stage audio')
  await audio.evaluate(async el=>{el.muted=true;await el.play();el.currentTime=3})
  await button('Expand').click()
  await page.locator('dialog.wp-dialog[open] audio').waitFor()
  assert.ok(await audio.evaluate(el=>el.currentTime>=3 && !el.paused))
  await page.keyboard.press('Escape')
  await root.locator('audio').waitFor()
  await button('Choose another').click()
  assert.equal(await audio.count(),0)
  await pick('Unsupported.svg','image/svg+xml',Buffer.from('<svg/>'))
  await root.getByText(/Choose a supported/).waitFor()
  assert.equal(await root.locator('img,iframe,embed').count(),0)
  await button('Choose another').click()
  await pick('Data.csv','text/csv',Buffer.from('City,Total\nSydney,3\nParis,2'))
  await root.locator('table').getByText('Sydney').waitFor()
  await button('Choose another').click()
  await pick('Readme.md','text/markdown',Buffer.from('# Example\n\n**Bold** <img src=x>'))
  await root.locator('strong').getByText('Bold').waitFor()
  assert.equal(await root.locator('img').count(),0)
  await button('Choose another').click()
  await pick('Draft.pdf','application/pdf',pdf)
  await root.locator('canvas[aria-label="Page 1 of 2"]').waitFor()
  await button('Read text').click()
  await root.locator('.wp-text').getByText(/One/).waitFor()
  await button('Page view').click()
  await button('Next').click()
  await root.locator('canvas[aria-label="Page 2 of 2"]').waitFor()
  assert.equal(await button('Next').isDisabled(),true)
  await button('Expand').click()
  await button('Zoom in').click()
  await page.locator('.wp-paper.zoomed canvas').waitFor()
  await button('Close preview').click()
  assert.ok(await root.isHidden())
  assert.equal(await page.locator('canvas').count(),0)
  assert.equal(await initial.getAttribute('aria-expanded'),'false')
  assert(await more.evaluate(e=>document.activeElement===e))
  await page.setViewportSize({width:320,height:710})
  await more.click()
  await initial.click()
  await button('Choose file').waitFor()
  await more.click()
  await menu.getByRole('menuitem',{name:'Close preview'}).click()
  await root.waitFor({state:'hidden'})
  assert(await more.evaluate(e=>document.activeElement===e))
  await more.click()
  await initial.click()
  await button('Shared clipboard').click()
  await root.getByRole('button',{name:/Private fixture/}).click()
  await root.locator('img').waitFor()
  assert.ok(await root.locator('img').evaluate(async el=>{await el.decode();return el.naturalWidth>0}))
  assert.ok(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('Private fixture')),false)
}
const dir=mkdtempSync(join(tmpdir(),'luma-previews-'))
let app,browser,pdf
try{
  app=await start({dir,port:0,execute:null,think:null,hosts:()=>[]})
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage()
  const errors=[],resources=[]
  page.setDefaultTimeout(6500)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>resources.push(new URL(r.url()).pathname))
  await page.setContent('<p style="break-after:page">One</p>Two')
  pdf=await page.pdf()
  app.hub.data.profile.clipSync=true
  const url='http://127.0.0.1:'+app.port
  const upload=await fetch(url+'/v1/clips',{method:'POST',headers:{Authorization:'Bearer '+app.token,
    'Content-Type':'image/png','X-Luma-Filename':encodeURIComponent(name)},body:photo})
  assert.equal(upload.status,200)
  await withKey(page,app.token)
  await page.goto(url+'/')
  await page.waitForSelector('#composer .la-more[aria-haspopup=menu]:visible')
  assert.equal(resources.includes('/pdf-core.js'),false)
  await preview(page,pdf)
  assert.ok(resources.includes('/pdf-worker.js'))
  await page.close()
  assert.deepEqual(errors,[])
}finally{
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}
await portalFixture(async({page,settled,hub,history})=>{
  const id=randomUUID()
  hub.data.profile.clipSync=true
  hub.data.clips.push({id,from:'mac',accountId:'owner',kind:'image',name,mime:'image/png',size:photo.length,
    fingerprint:createHash('sha256').update(photo).digest('hex'),createdAt:new Date().toISOString()})
  const {writeFileSync}=await import('node:fs')
  writeFileSync(join(hub.files.root,id),photo)
  hub.files.saved.add(id)
  await page.route('**/pdf-*.js',r=>r.fulfill({path:'site/node_modules/pdfjs-dist/build/pdf'+
    (r.request().url().endsWith('worker.js')?'.worker':'')+'.min.mjs',contentType:'text/javascript'}))
  await page.goto(site+'/workspace#chat')
  await settled()
  const revision=history().revision
  await preview(page,pdf)
  await page.evaluate(()=>location.hash='machines')
  await page.locator('#work-preview img').waitFor({state:'detached'})
  assert.equal(history().revision,revision)
})
console.log('PDF, audio playback, expanded handback, shared media and chat isolation passed.')

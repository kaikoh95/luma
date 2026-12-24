// Run with LUMA_SHOTS=tmp/screens node tests/media-ui.js for a 1160 × 800 capture.
// The hub, peer and all media are fixtures. Never read or write the host clipboard.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'
import {withKey} from './dashboard-key.js'

function chime() {
  const rate=16000, samples=rate*1.5, bytes=2*samples
  const wav=Buffer.alloc(44+bytes)
  wav.write('RIFF',0)
  wav.writeUInt32LE(36+bytes,4)
  wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16)
  wav.writeUInt16LE(1,20)
  wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(rate,24)
  wav.writeUInt32LE(rate*2,28)
  wav.writeUInt16LE(2,32)
  wav.writeUInt16LE(16,34)
  wav.write('data',36)
  wav.writeUInt32LE(bytes,40)
  for(let i=0;i<samples;i++){
    const t=i/rate
    const signal=Math.sin(2*Math.PI*523.25*t)+0.5*Math.sin(2*Math.PI*784*t)
    wav.writeInt16LE(Math.round(12500*signal*Math.min(1,t*50)*Math.exp(-4*t)),44+i*2)
  }
  return wav
}

const png={name:'Luma · Glass orb.png',mimeType:'image/png',buffer:readFileSync(new URL('../web/orb.png',import.meta.url))}
const audio={name:'Morning chime.wav',mimeType:'audio/wav',buffer:chime()}
const sheet={name:'Studio palette.csv',mimeType:'text/csv',buffer:Buffer.from('Name,Hex\r\nLagoon,#087F73\r\nPaper,#F8F8F5\r\n')}
const documentFile={name:'Exhibition notes — '+ 'edition-'.repeat(12)+'02.txt',mimeType:'text/plain',
  buffer:Buffer.from('Installation notes\n\nPlace the lamp on the left side of the table.\n')}
const phrase='Meet at the gallery at 3 pm. Bring the new prints.'
const size={width:1160,height:800}
const dir=mkdtempSync(join(tmpdir(),'luma-media-ui-'))
const errors=[]
let app,browser

try {
  app=await start({dir,port:0,lanPort:0,execute:null,think:null,hosts:()=>[]})
  app.hub.manage({op:'rename',accountId:'owner',name:'Mira'})
  const laptop=app.hub.pair({name:'Mira’s laptop',platform:'windows',clipSync:false,capabilities:['clipboard'],code:app.hub.createInvite().code})
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:size,reducedMotion:'reduce',acceptDownloads:true,locale:'en-US',timezoneId:'Asia/Singapore'})
  page.setDefaultTimeout(8000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(()=>{
    window.clipboardCalls=[]
    const reject=name=>()=>{window.clipboardCalls.push(name);throw new Error('System clipboard disabled in this test')}
    Object.defineProperty(navigator,'clipboard',{value:Object.freeze({
      read:reject('read'),readText:reject('readText'),writeText:reject('writeText'),
      async write(items){
        for(const item of items){
          const blob=await item.getType('image/png')
          const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())
          window.clipboardCalls.push([blob.type,Array.from(new Uint8Array(digest))])
        }
      }
    })})
  })

  const selector=action=>'[data-do="'+action+'"]'
  const click=action=>page.locator(selector(action)+':visible').first().click()
  const waitText=text=>page.getByText(text,{exact:true}).first().waitFor()
  const rows=page.locator('#clip-results .clip-entry')
  const row=file=>rows.filter({has:page.getByText(file.name,{exact:true})})
  const button=(file,action)=>row(file).locator(selector(action)).first()
  const filter=async id=>{
    const item=page.locator(selector('files-filter')+'[data-id="'+id+'"]')
    await item.click()
    assert.equal(await item.getAttribute('aria-pressed'),'true')
  }
  const close=async()=>{
    await page.keyboard.press('Escape')
    await page.locator('#dialog').waitFor({state:'hidden'})
  }
  const choose=async files=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),click('files-add')])
    assert.equal(chooser.isMultiple(),true)
    await chooser.setFiles(files)
    for(const f of files) await row(f).waitFor()
  }
  const transfer=async (type,file)=>{
    const result=await page.evaluate(({type,name,mimeType,encoded})=>{
      const payload=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))
      const data=new DataTransfer()
      data.items.add(new File([payload],name,{type:mimeType}))
      const target=document.querySelector('#dropbox')||document.body
      const drag=kind=>new DragEvent(kind,{bubbles:true,cancelable:true,dataTransfer:data})
      let highlighted=false
      if(type==='drop') {
        target.dispatchEvent(drag('dragover'))
        highlighted=target.classList.contains('dragging')
      }
      const event=type==='paste'?new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}):drag('drop')
      const handled=!target.dispatchEvent(event)
      return {highlighted,handled,stillHighlighted:target.classList.contains('dragging')}
    },{type,name:file.name,mimeType:file.mimeType,encoded:file.buffer.toString('base64')})
    return result
  }
  const save=async (file,fromDialog=false)=>{
    const trigger=fromDialog?page.locator('#dialog '+selector('files-save')):button(file,'files-save')
    const [download]=await Promise.all([page.waitForEvent('download'),trigger.click()])
    assert.equal(download.suggestedFilename(),file.name)
    assert.equal(await download.failure(),null)
    const actual=readFileSync(await download.path())
    assert.ok(actual.equals(file.buffer),file.name+' download must preserve every byte')
    await download.delete()
  }
  const remove=async file=>{
    await button(file,'delete-clip').click()
    await waitText('Delete this clip?')
    assert.equal(app.hub.state('mac').clips.some(c=>c.name===file.name),true)
    await click('erase-clip')
    await row(file).waitFor({state:'detached'})
    assert.equal(app.hub.state('mac').clips.some(c=>c.name===file.name),false)
  }
  const checkWidth=async width=>{
    await page.setViewportSize({width,height:844})
    const overflow=await page.evaluate(()=>{
      const failures=[]
      if(document.documentElement.scrollWidth>innerWidth) failures.push('document')
      for (const el of document.querySelectorAll('#content,#clip-results,.clip-entry,#dropbox,.list-title,#dialog[open],.media-stage')){
        if(el.scrollWidth>el.clientWidth+1) failures.push([el.id||el.className,el.scrollWidth,el.clientWidth])
      }
      return failures
    })
    assert.deepEqual(overflow,[],width+'px viewport overflow '+JSON.stringify(overflow))
  }
  const checkImage=async image=>{
    await image.waitFor()
    const dimensions=await image.evaluate(async img=>{
      await img.decode()
      return [img.naturalWidth,img.naturalHeight,img.src.startsWith('blob:')]
    })
    assert.deepEqual(dimensions,[png.buffer.readUInt32BE(16),png.buffer.readUInt32BE(20),true])
  }

  await withKey(page,app.token)
  await page.goto('http://127.0.0.1:'+app.port+'/')
  await page.waitForSelector('#target svg')
  await page.evaluate(()=>document.fonts.ready)
  await click('clipboard')
  await waitText('Shared history is off')
  assert.equal((await transfer('paste',png)).handled,false)
  assert.deepEqual(app.hub.state('mac').clips,[])
  await click('clip-settings')
  await page.check('#enabled')
  await click('save-clips')
  await waitText('No shared clips yet')

  await choose([documentFile,sheet])
  assert.equal(await rows.count(),2)
  await row(documentFile).locator('.clip-name').click()
  await page.locator('#dialog .media-stage svg').waitFor()
  assert.equal((await transfer('paste',png)).handled,false,'Ignore file paste during a dialog')
  await checkWidth(320)
  await page.setViewportSize(size)
  await save(documentFile,true)
  await close()
  await save(sheet)
  for (const width of [320,390,780]) await checkWidth(width)
  await page.setViewportSize(size)
  await remove(documentFile)

  assert.deepEqual(await transfer('drop',audio),{highlighted:true,handled:true,stillHighlighted:false})
  await row(audio).waitFor()
  await row(audio).locator('.clip-name').click()
  await page.waitForFunction(()=>document.querySelector('.media-stage audio')?.readyState>=1)
  const audioState=await page.locator('.media-stage audio').evaluate(a=>[a.controls,a.paused,a.duration])
  assert.deepEqual(audioState,[true,true,1.5])
  await checkWidth(320)
  await page.setViewportSize(size)
  await close()
  await save(audio)
  app.hub.clipboard(laptop.deviceId,{enabled:true})
  app.hub.clipboard(laptop.deviceId,{text:phrase})
  assert.equal((await transfer('paste',png)).handled,true)
  await row(png).waitFor()
  await waitText(phrase)
  await checkImage(row(png).locator('img'))
  assert.equal(await rows.count(),4)
  assert.deepEqual(app.hub.state('mac').clips.map(c=>c.kind),['image','text','audio','file'])

  await row(png).locator('.clip-thumb').click()
  await checkImage(page.locator('.media-stage img'))
  await save(png,true)
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),[])
  await page.locator('#dialog '+selector('files-copy')).click()
  await page.waitForFunction(()=>window.clipboardCalls.length===1)
  const expectedWrites=[['image/png',Array.from(createHash('sha256').update(png.buffer).digest())]]
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),expectedWrites)
  for (const width of [320,390]) await checkWidth(width)
  await page.setViewportSize(size)
  await close()

  for (const [id,text] of [['image',png.name],['text',phrase],['media',audio.name],['file',sheet.name]]) {
    await filter(id)
    await waitText(text)
    assert.equal(await rows.count(),1,id+' filter')
  }
  await filter('all')
  const search=page.getByRole('searchbox',{name:'Search clipboard'})
  for(const [query,match] of [['iMaGe/pNg',png.name],['CHIME',audio.name],['PaLetTe',sheet.name],['gallery',phrase]]) {
    await search.fill(query)
    await waitText(match)
    assert.equal(await rows.count(),1,query)
  }
  await filter('image')
  await waitText('No matching clips')
  await search.fill('')
  await row(png).waitFor()
  await filter('all')
  await page.mouse.move(1,1)
  await page.locator('#content').evaluate(el=>{el.scrollTop=0})
  await checkImage(row(png).locator('img'))
  if(process.env.LUMA_SHOTS){
    mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
    await page.locator('#toast').waitFor({state:'hidden'})
    await page.screenshot({path:join(process.env.LUMA_SHOTS,'clipboard.png'),animations:'disabled'})
  }

  await remove(png)
  await remove(audio)
  await remove(sheet)
  assert.equal(await rows.count(),1)
  await rows.locator(selector('delete-clip')).click()
  await click('erase-clip')
  await waitText('No shared clips yet')
  assert.deepEqual(app.hub.state(laptop.deviceId).clips,[])
  assert.deepEqual(await page.evaluate(()=>window.clipboardCalls),expectedWrites)
  assert.deepEqual(errors,[])
  console.log('PASS Clipboard UI · uploads, synthetic paste and drag/drop, image and audio preview, byte-exact downloads, filters, deletion and responsive layout')
} finally {
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}

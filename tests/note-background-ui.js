// The real app and encrypted portal, a held local file read and a synthetic
// recording. No actual microphone, external services or permanent files.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

function fakeMedia(){
  window.showSaveFilePicker=undefined
  Object.defineProperty(navigator,'mediaDevices',{value:{async getUserMedia(){
    const track=window.testMic={kind:'audio',enabled:true,readyState:'live',stop(){this.readyState='ended'}}
    return {getTracks:()=>[track],getAudioTracks:()=>[track]}
  }}})
  window.MediaRecorder=class{
    constructor(stream,options){this.stream=stream;this.mimeType=options?.mimeType||'audio/mp4'}
    start(){this.state='recording'}
    stop(){
      this.state='inactive'
      queueMicrotask(()=>{
        this.ondataavailable?.({data:new Blob([new Uint8Array(300)],{type:this.mimeType})})
        this.onstop?.()
      })
    }
  }
  // Keep the fake recording out of the media decoder.
  Object.defineProperty(HTMLMediaElement.prototype,'src',{get(){return this.url||''},set(url){this.url=url}})
  const read=Blob.prototype.arrayBuffer
  Blob.prototype.arrayBuffer=async function(){
    if(this.size===1789 && !window.releaseFile) await new Promise(resolve=>window.releaseFile=resolve)
    return read.call(this)
  }
}

await portalFixture(async({page:portal,local,settled,hub,cloud})=>{
  cloud.services.metrics.install(async()=>{throw Error('Unexpected AI request')})
  hub.ai.info=()=>({name:'Test writer',enabled:true,local:true,provider:'apple'})
  const desktop=await portal.context().browser().newPage({viewport:{width:1180,height:810},reducedMotion:'reduce'})
  const errors=[]
  desktop.on('pageerror',error=>errors.push(error.message))
  desktop.setDefaultTimeout(6000)
  await desktop.route('**/*',route=>new URL(route.request().url()).origin===local.origin?route.continue():route.abort())
  for(const page of [portal,desktop]){
    const web=page===portal
    await page.addInitScript(fakeMedia)
    if(web){
      await page.goto(site+'/workspace#organizer')
      await settled()
      await page.getByRole('button',{name:'Write a note'}).click()
    }else{
      await withKey(desktop,local.token)
      await page.goto(local.origin+'/')
      await page.waitForSelector('#target svg')
      await page.locator('[data-do=notes]:visible').first().click()
      await page.locator('[data-do=edit-note]:visible').first().click()
    }
    const header=page.locator('#alerts .ne-background')
    const back=header.getByRole('button',{name:'Return to note'})
    const editor=page.locator('.note-page')
    const rich=editor.locator('.ne-rich')
    const leave=async()=>{
      await page.locator(web?'#rail [data-nav=goals]':'[data-do=goals]:visible').first().click()
      await page.waitForURL('**/goals')
      await back.waitFor()
      assert(await editor.evaluate(node=>node.hidden && node.inert && node.isConnected))
    }
    const command=async name=>{
      await rich.click({position:{x:30,y:22}})
      await page.keyboard.type('/'+name)
      await page.getByRole('listbox',{name:'Note commands'}).waitFor()
      await page.keyboard.press('Enter')
    }
    const file=web?'portal.txt':'desktop.txt'
    await editor.locator('.ne-attach').setInputFiles({name:file,mimeType:'text/plain',buffer:Buffer.alloc(1789,65)})
    await page.waitForFunction(()=>!!window.releaseFile)
    await leave()
    await page.evaluate(()=>window.releaseFile())
    await header.getByText('Note ready').waitFor()
    assert.equal(hub.data.notes.filter(n=>n.attachments?.some(a=>a.name===file)).length,1)
    assert(page.url().endsWith('/goals'))
    await back.click()
    await editor.locator('.nf-row').getByText(file).waitFor()
    await header.waitFor({state:'detached'})
    const route=page.url()
    assert.match(route,/\/notes\/[\da-f-]{36}$/)
    if(!web){
      const release=Promise.withResolvers()
      await page.route('**/v1/organizer',async request=>{
        if(request.request().postDataJSON().op!=='previewStart') return request.fallback()
        await release.promise
        await request.fulfill({status:409,json:{error:'Refresh the preview settings.'}})
      })
      await rich.fill('Test a rejected preview')
      await editor.locator('.ne-write summary').click()
      try{
        await Promise.all([
          page.waitForRequest(req=>req.url().endsWith('/v1/organizer') && req.postDataJSON()?.op==='previewStart'),
          editor.locator('.ne-generate').click()
        ])
        await page.locator('[data-do=goals]:visible').first().click()
      }finally{release.resolve()}
      await editor.locator('.ne-status').filter({hasText:'Refresh the preview settings.'}).waitFor()
      assert.equal(page.url(),route,'Keep the editor open when the coordinator rejected the request')
      assert.equal(await editor.locator('.ne-draft').inputValue(),'Test a rejected preview')
      await rich.fill('')
    }
    await command('transcript')
    const source=editor.locator('.ne-source textarea')
    await source.fill('Local transcript only')
    await leave()
    assert.doesNotMatch(await header.innerText(),/Local transcript/)
    await page.goBack()
    await source.waitFor()
    assert.equal(await source.inputValue(),'Local transcript only')
    assert.equal(page.url(),route)
    await command('record audio')
    await editor.locator('[data-nr=consent]').check()
    await editor.locator('[data-nr=start]').click()
    await editor.locator('.note-recorder[data-state=recording]').waitFor()
    await leave()
    assert.equal(await page.evaluate(()=>window.testMic.readyState),'live')
    assert.match(await header.innerText(),/Microphone/)
    assert.match(await header.getByRole('timer').innerText(),/\d+:\d\d/)
    await page.setViewportSize({width:320,height:710})
    assert(await header.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
    await header.getByRole('button',{name:'Stop recording'}).click()
    await header.getByText('Recording ready').waitFor()
    assert.equal(await page.evaluate(()=>window.testMic.readyState),'ended')
    assert(page.url().endsWith('/goals'))
    await back.click()
    await editor.locator('.note-recorder[data-state=ready]').waitFor()
    assert.equal(page.url(),route)
    await page.setViewportSize({width:1180,height:810})
    await editor.locator('[data-nr=discard]').click()
    await editor.locator('[data-nr=confirm]').click()
    await editor.locator('[data-nr=record]').click()
    await editor.locator('[data-nr=consent]').check()
    await editor.locator('[data-nr=start]').click()
    await editor.locator('.note-recorder[data-state=recording]').waitFor()
    await leave()
    assert.equal(await page.evaluate(()=>window.testMic.readyState),'live')
    await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
    await header.waitFor({state:'detached'})
    await editor.waitFor({state:'detached'})
    assert.equal(await page.evaluate(()=>window.testMic.readyState),'ended')
  }
  assert.deepEqual(errors,[])
})

console.log('Desktop and portal kept attachments, transcripts and recordings across navigation, stopped in place and cleared on unload.')

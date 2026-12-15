// Real dashboard, temporary local coordinator and synthetic model. No mic access.
import {chromium} from 'playwright'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {start} from '../hub/server.js'

const dir=mkdtempSync(join(tmpdir(),'luma-notes-'))
const calls=[]
const app=await start({dir,catalog:{apps:[],browsers:[]},port:0,lanPort:0,hosts:()=>[],execute:null,
  hostPlatform:'macos',think:async(payload,args)=>{
    if(args[0]==='--check') return {available:true}
    assert.equal(args[0],'--write')
    calls.push(payload)
    return {reply:'Decision\nReview the first draft on Tuesday.\n\nAction items\nMira will prepare the map.',usage:{input:78,output:20}}
  }})
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({viewport:{width:1220,height:870},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5000)
  const root=page.locator('main[data-page=notes] .note-editor')
  const click=selector=>page.locator(selector).first().click()
  const drafts=root.locator('.ne-draft')
  await page.goto('http://127.0.0.1:'+app.port+'/#token='+app.token)
  await page.waitForSelector('#target svg')
  await click('[data-do=notes]:visible')
  await click('[data-do=edit-note]:visible')
  await drafts.waitFor()
  assert(await drafts.evaluate(e=>document.activeElement===e && e.hasAttribute('data-quiet-focus')))
  await drafts.press('ArrowLeft')
  assert(await drafts.evaluate(e=>!e.hasAttribute('data-quiet-focus')))
  await drafts.fill('Field guide review\nWe agreed to review the draft on Tuesday. Mira will prepare the map.')
  await click('.ne-write summary')
  assert.equal(calls.length,0)
  if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,'note-editor.png')})
  await page.check('.ne-consent input')
  await click('.ne-generate')
  await root.locator('.ne-result textarea').waitFor()
  assert.equal(app.hub.data.notes.length,0)
  assert.equal(calls.length,1)
  assert.equal(app.hub.data.chatRuns.length,0)
  await click('.ne-append')
  const saved=await drafts.inputValue()
  assert.match(saved,/Action items/)
  await click('.ne-save')
  await page.waitForSelector('main .note p')
  assert.equal(app.hub.data.notes[0].text,saved)
  await click('[data-do=edit-note][data-id]:not([data-id=""])')
  assert.equal(await drafts.inputValue(),saved)
  await page.setViewportSize({width:320,height:650})
  assert(await root.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,'note-phone.png')})
  await drafts.fill('An unsaved correction')
  app.hub.data.notes[0].text='Updated from the other device'
  app.hub.save()
  await click('.ne-save')
  await root.getByText(/changed on another device/).waitFor()
  assert.equal(await drafts.inputValue(),'An unsaved correction')
  assert.equal(app.hub.data.notes[0].text,'Updated from the other device')
  await page.keyboard.press('Escape')
  await click('.ne-accept')
  await root.waitFor({state:'detached'})
  await click('[data-do=edit-note]:visible')
  await root.waitFor()
  await page.goBack()
  await root.waitFor({state:'detached'})
  assert.equal(await page.locator('.note-recorder').count(),0)
  assert.equal((await page.evaluate(()=>JSON.stringify(localStorage))).includes('Mira will prepare'),false)
  assert.deepEqual(errors,[])
  console.log('Desktop Notes passed real local routing, model consent, review, edit conflicts, teardown and 320px checks.')
}finally{
  await browser.close()
  app.close()
  rmSync(dir,{recursive:true,force:true})
}

// Headless browser test with a temporary hub, stub Mac and no live actions.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { start } from '../hub/server.js'
import { Goals } from '../hub/goals.js'

const dir=mkdtempSync(join(tmpdir(),'luma-schedule-ui-'))
let app,browser
try {
  const calls=[],errors=[]
  app=await start({dir,port:0,lanPort:0,hosts:()=>[],think:null,catalog:{apps:[],browsers:[]},
    execute:async request=>{calls.push(request);return {ok:false}}})
  const goals=new Goals(app.hub)
  goals.handle({op:'create',mode:'routine',brief:'Set volume to 20%'})
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:1160,height:800},timezoneId:'Asia/Singapore',reducedMotion:'reduce'})
  page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  const click=action=>page.locator('[data-do="'+action+'"]:visible').first().click()
  const closed=()=>page.locator('#dialog').waitFor({state:'hidden'})
  const update=async()=>{await click('sched-update');await closed()}
  const time=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10)+'T14:35'
  const first=time(3),second=time(4)
  await page.goto('http://127.0.0.1:'+app.port+'/#token='+app.token)
  await page.waitForSelector('#target svg')
  await click('schedules')
  await click('sched-add')
  await page.locator('#dialog [data-do="sched-add"]').click()
  await page.fill('#schedule-name','Studio')
  await page.fill('#first-run',first)
  await page.selectOption('#repeat-type','daily')
  assert.equal(await page.isChecked('#auto-run'),false)
  await click('sched-create')
  await closed()
  await click('sched-pause')
  await page.getByText('Paused',{exact:true}).waitFor()
  const [s]=app.hub.data.schedules
  const original=structuredClone(s)
  goals.handle({op:'cancel',id:s.goalId})
  goals.handle({op:'remove',id:s.goalId})
  await click('sched-edit')
  assert.equal(await page.inputValue('#schedule-name'),'Studio')
  assert.equal(await page.inputValue('#first-run'),first)
  assert.equal(await page.inputValue('#repeat-type'),'daily')
  assert.match(await page.locator('.plan-preview').innerText(),/20/)
  await page.fill('#schedule-name','Discard me')
  await page.keyboard.press('Escape')
  await closed()
  assert.deepEqual(s,original)

  await click('sched-edit')
  await page.fill('#schedule-name','Evening studio')
  await page.selectOption('#repeat-type','interval')
  await page.fill('#minutes','3')
  await page.fill('#first-run',second)
  await page.check('#auto-run')
  await click('sched-update')
  await page.locator('#modal-error').getByText(/5 to 10,080 minutes/).waitFor()
  assert.deepEqual(s,original)
  await page.fill('#minutes','45')
  await update()
  await page.getByText('Evening studio',{exact:true}).waitFor()
  const next=new Date(second+':00+08:00').toISOString()
  assert.deepEqual(s,{...original,firstAt:next,nextAt:next,name:'Evening studio',cadence:'interval',minutes:45,autoRun:true})
  await click('sched-edit')
  assert.equal(await page.isChecked('#auto-run'),true)
  assert.equal(await page.inputValue('#minutes'),'45')
  await page.uncheck('#auto-run')
  await page.selectOption('#repeat-type','weekly')
  await update()
  assert.equal(s.autoRun,false)
  assert.equal(s.minutes,0)
  assert.equal(s.status,'paused')
  await click('sched-resume')
  await page.getByText('Active',{exact:true}).waitFor()
  assert.equal(s.nextAt,next)
  assert.equal(app.hub.data.schedules.length,1)
  assert.deepEqual(errors,[])
  assert.deepEqual(calls,[])
  console.log('PASS Schedule UI · create, cancel, edit, validate, opt in, revoke, pause and resume')
} finally {
  await browser?.close()
  app?.close()
  rmSync(dir,{force:true,recursive:true})
}

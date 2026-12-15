// Run with node tests/panels.js. Set LUMA_SHOTS to a directory for the two panel previews.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { start } from '../hub/server.js'

const dir = mkdtempSync(join(tmpdir(), 'luma-panels-'))
const actions = []
let app, browser
try {
  app = await start({
    dir, port:0, lanPort:0, hosts:() => [{name:'Wi-Fi',host:'127.0.0.1'}],
    catalog:{apps:['Safari','Calendar'],browsers:['Safari']},
    execute:async payload => {
      actions.push(payload)
      return {ok:true,result:payload.action === 'launch' ? 'Opened Calendar.' : 'Volume adjusted.'}
    },
    think:null
  })
  browser = await chromium.launch({channel:existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined})
  const page = await browser.newPage({viewport:{width:1160,height:800}, timezoneId:'Asia/Singapore', reducedMotion:'reduce'})
  page.setDefaultTimeout(12_000)
  const errors = []
  page.on('pageerror',error => errors.push(error.message))
  page.on('response',response => {
    if (response.url().includes('/v1/') && response.status() >= 400) {
      errors.push(response.status() + ' ' + new URL(response.url()).pathname)
    }
  })
  const action = (name, scope=page) => scope.locator('[data-do="' + name + '"]:visible').first()
  const click = (name, scope) => action(name,scope).click()
  const modal = page.locator('#modal')
  const closed = () => page.locator('dialog').waitFor({state:'hidden'})
  const shot = async name => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (!process.env.LUMA_SHOTS) return
    await page.locator('#toast').waitFor({state:'hidden'})
    await page.mouse.move(1158,798)
    mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
    await page.screenshot({path:join(process.env.LUMA_SHOTS,name+'.png'),animations:'disabled'})
  }

  await page.goto('http://127.0.0.1:' + app.port + '/#token=' + app.token)
  await page.locator('#target svg').first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  await click('accounts')
  await click('people-edit')
  await page.fill('#account-name','Alex')
  await click('people-commit',modal)
  await closed()
  await click('people-add')
  await page.fill('#account-name','Mira')
  await click('people-commit',modal)
  await page.locator('#pair-account').waitFor()
  const member = app.hub.state('mac').accounts.find(a => a.name === 'Mira')
  assert.equal(member.role,'member')
  assert.equal(await page.inputValue('#pair-account'),member.id)
  await click('invite',modal)
  await page.locator('img.qr').waitFor()
  assert.equal(app.hub.invite.accountId,member.id)
  const laptop = app.hub.pair({
    code:app.hub.invite.code,name:'Mira’s laptop',platform:'windows',capabilities:['note','timer','clipboard']
  })
  await closed()
  const person = page.locator('.person').filter({hasText:'Mira’s laptop'})
  await person.waitFor()
  const visibleMac = () => app.hub.state(laptop.deviceId).devices.find(d => d.id === 'mac')
  assert.equal(visibleMac(),undefined)
  await click('people-grant',person)
  assert.equal(await page.inputValue('#grant-account'),member.id)
  assert.equal(await page.inputValue('#grant-device'),'mac')
  assert.equal(await modal.locator('input[name=allow]:checked').count(),0)
  await modal.locator('input[name=allow][value=note]').check()
  await modal.locator('input[name=allow][value=timer]').check()
  await click('people-save',modal)
  await closed()
  await person.locator('.grant').waitFor()
  assert.equal(visibleMac().shared,true)
  assert.deepEqual(visibleMac().capabilities.sort(),['note','timer'])
  await shot('accounts')
  await person.locator('.grant').click()
  assert.equal(await modal.locator('input[name=allow]:checked').count(),2)
  await click('people-revoke',modal)
  await closed()
  assert.equal(visibleMac(),undefined)
  assert.equal(await person.locator('.grant').count(),0)

  await click('schedules')
  await click('sched-add')
  await click('sched-goal',modal)
  await page.selectOption('#mode','routine')
  await page.selectOption('#goal-device','mac')
  await page.fill('#brief','Set volume to 20%\nOpen Calendar\nNote Review the day’s priorities')
  await click('create-goal',modal)
  await page.locator('#schedule-name').waitFor()
  assert.equal(await modal.locator('.plan-line').count(),3)
  assert.equal(await page.isChecked('#auto-run'),false)
  await page.fill('#schedule-name','Morning focus')
  const tomorrow = await page.evaluate(() => {
    const date = new Date()
    do { date.setDate(date.getDate()+1) } while ([0,6].includes(date.getDay()))
    date.setHours(9,0,0,0)
    return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16)
  })
  await page.fill('#first-run',tomorrow)
  await page.selectOption('#repeat-type','weekdays')
  await page.check('#auto-run')
  await click('sched-create',modal)
  await closed()
  const card = page.locator('.scheduled').filter({hasText:'Morning focus'})
  await card.waitFor()
  const schedule = app.hub.state('mac').schedules[0]
  assert.equal(schedule.timeZone,'Asia/Singapore')
  assert.equal(schedule.cadence,'weekdays')
  assert.equal(schedule.autoRun,true)
  assert.equal(schedule.nextAt,new Date(tomorrow + ':00+08:00').toISOString())
  assert.deepEqual(actions,[])

  await click('sched-pause',card)
  await action('sched-resume',card).waitFor()
  assert.equal(schedule.status,'paused')
  await click('sched-resume',card)
  await action('sched-pause',card).waitFor()
  assert.equal(schedule.status,'active')
  await click('sched-run',card)
  await card.locator('summary').click()
  await card.locator('.run-entry').filter({hasText:'Ready for review'}).waitFor()
  assert.deepEqual(actions,[{action:'volume',value:'20'},{action:'launch',value:'Calendar'}])
  assert.equal(app.hub.state('mac').notes[0].text,'Review the day’s priorities')
  assert.equal(schedule.history.length,1)
  await shot('schedules')
  const runId = schedule.lastGoalId
  await click('sched-view',card.locator('.run-entry'))
  const run = page.locator('#goal-' + runId)
  await run.waitFor()
  assert.equal(await run.locator('.step.done').count(),3)
  await click('g-accept',run)
  await run.getByText('Complete',{exact:true}).waitFor()
  await click('schedules')
  await click('sched-remove',card)
  await click('sched-delete',modal)
  await closed()
  await page.getByText('Choose what to run',{exact:true}).waitFor()
  const final = app.hub.state('mac')
  assert.deepEqual(final.schedules,[])
  assert.equal(final.goals.find(g => g.id === runId).state,'complete')
  assert.deepEqual(errors,[])
  console.log('Passed account creation, member pairing, grants, revocation, routine scheduling, approval, pause, resume, run history and deletion.')
} finally {
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}

// Run with node tests/panels.js. Set LUMA_SHOTS to a directory for the two panel previews.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {fileURLToPath} from 'node:url'
import { chromium } from 'playwright'
import {start} from './apple-fixture.js'
import {withKey} from './dashboard-key.js'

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
    think:async(_,options)=>options.includes('--check')?{available:true}:
      {tool:'finish',input:'{}',answer:'The synthetic morning report is ready.'},
    providerKey:null,providerFetch:async()=>{throw Error('No external provider')}
  })
  app.hub.data.agentSettings={...app.hub.agent.settings(),enabled:true}
  browser = await chromium.launch({channel:existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined})
  const page = await browser.newPage({viewport:{width:1160,height:800}, timezoneId:'Asia/Singapore', reducedMotion:'reduce'})
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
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

  await withKey(page,app.token)
  await page.goto('http://127.0.0.1:' + app.port + '/')
  await page.locator('#target svg').first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.click('#account-button')
  await click('settings')
  await page.locator('#settings-links').getByRole('button',{name:/^Constellation/}).click()
  await page.locator('#pool-machines').getByRole('heading',{name:'Constellation',exact:true}).waitFor()
  await page.locator('#pool-members').getByRole('heading',{name:'People',exact:true}).waitFor()
  await page.locator('#pool-machines').getByRole('button',{name:'Add a computer',exact:true}).click()
  assert.equal(new URL(page.url()).pathname,'/pair')
  assert(await modal.getByRole('button',{name:/^My computer/}).isVisible())
  assert(await modal.getByRole('button',{name:/^I have a code/}).isVisible())
  assert.equal(await modal.getByRole('button',{name:/^Someone else’s computer/}).count(),0)
  await modal.getByText('More options').click()
  await modal.getByRole('button',{name:/^Someone else’s computer/}).click()
  assert.equal(await modal.locator('#pair-account').count(),0)
  assert.equal(await modal.locator('[data-do=invite]').isVisible(),false)
  await page.keyboard.press('Escape')
  await closed()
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

  // A portal link belongs to a person and never adds a computer. Revoking
  // the link requires confirmation and must leave the laptop paired.
  app.hub.invite={code:'test',accountId:member.id,browser:true,cloudPin:'f'.repeat(64),expires:Date.now()+60000}
  const portal=app.hub.pair({code:'test',name:'Web workspace',capabilities:[],platform:'web'},true)
  app.hub.invite={code:'direct',accountId:'owner',browser:true,expires:Date.now()+60000}
  const profile=app.hub.pair({code:'direct',name:'Browser profile',capabilities:[],platform:'web'},true)
  await page.evaluate(()=>dispatchEvent(new Event('focus')))
  const web=person.locator('.person-connection').filter({hasText:'Linked portal account'})
  await web.waitFor()
  const direct=page.locator('.person-connection').filter({hasText:'Private browser'})
  await direct.waitFor()
  assert.equal(await page.locator('.person-name .meta').first().innerText(),'Owner · You · 1 computer')
  assert.equal(await person.locator('.person-name .meta').innerText(),'Member · 1 computer')
  assert.match(await web.innerText(),/signed-in browsers/)
  for(const width of [320,1160]){
    await page.setViewportSize({width,height:800})
    assert.ok(await page.locator('#pool-members').evaluate(el=>{
      const cards=el.querySelector('.machines')
      return el.scrollWidth<=el.clientWidth && cards.nextElementSibling.getBoundingClientRect().top-cards.getBoundingClientRect().bottom>=12
    }))
    assert.deepEqual(await page.evaluate(async()=> (await axe.run('#pool-members')).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[])
  }
  await web.getByRole('button',{name:'Disconnect portal for Mira'}).click()
  assert.match(await modal.innerText(),/Every browser/)
  assert.match(await modal.innerText(),/Sign out/)
  await modal.getByRole('button',{name:'Cancel'}).click()
  await closed()
  assert.ok(app.hub.clipOwner(portal.deviceId))
  await click('people-disconnect',web)
  await click('people-confirm-disconnect',modal)
  await closed()
  assert.equal(app.hub.clipOwner(portal.deviceId),undefined)
  assert.ok(app.hub.clipOwner(laptop.deviceId))
  await click('people-disconnect',direct)
  assert.match(await modal.innerText(),/Only the private browser/)
  await page.keyboard.press('Escape')
  await closed()
  assert.ok(app.hub.clipOwner(profile.deviceId))

  await click('schedules')
  await click('sched-add')
  await page.fill('#schedule-task','Summarize yesterday’s notes and suggest a focus for today.')
  await page.locator('#schedule-options summary').click()
  assert.equal(await modal.locator('input[type=checkbox]').count(),0)
  await page.fill('#schedule-name','Morning focus')
  const tomorrow = await page.evaluate(() => {
    const date = new Date()
    do { date.setDate(date.getDate()+1) } while ([0,6].includes(date.getDay()))
    date.setHours(9,0,0,0)
    return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16)
  })
  await page.fill('#first-run',tomorrow)
  await page.selectOption('#repeat-type','weekdays')
  await page.click('#schedule-agent-save')
  await closed()
  const card = page.locator('.scheduled').filter({hasText:'Morning focus'})
  await card.waitFor()
  const schedule = app.hub.state('mac').schedules[0]
  assert.equal(schedule.timeZone,'Asia/Singapore')
  assert.equal(schedule.cadence,'weekdays')
  assert.equal(schedule.autoRun,false)
  assert.equal(schedule.template.mode,'agent')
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
  await card.locator('.run-entry').filter({hasText:'Complete'}).waitFor()
  assert.deepEqual(actions,[])
  assert.equal(schedule.history.length,1)
  await shot('schedules')
  await click('sched-chat',card.locator('.run-entry'))
  await page.locator('.answer').filter({hasText:'The synthetic morning report is ready.'}).waitFor()
  await click('schedules')
  await click('sched-remove',card)
  await click('sched-delete',modal)
  await closed()
  await page.getByText('No schedules yet',{exact:true}).waitFor()
  const final = app.hub.state('mac')
  assert.deepEqual(final.schedules,[])
  assert.equal(final.goals.length,0)
  assert.deepEqual(errors,[])
  console.log('Passed account creation, member pairing, grants, revocation, Agent scheduling, pause, resume, run history and deletion.')
} finally {
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}

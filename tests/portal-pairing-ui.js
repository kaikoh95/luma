// Synthetic local coordinator, signed-in browser and encrypted task fixture.
// Keep the one-use link inside the page and never write to the system clipboard.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,web,cloud,settled,refresh})=>{
  const member=hub.manage({op:'create',name:'Test member'}).account
  assert.ok(cloud.workspace.restore(hub.clipOwner(web.id),{
    pool:randomBytes(16).toString('hex'),access:randomBytes(42).toString('base64url'),revision:0,box:null}))
  await page.goto(site+'/workspace#settings/accounts')
  await settled()
  const pool=page.locator('[data-page="machines"]')
  await pool.getByRole('heading',{name:'Machine pool'}).waitFor()
  await pool.locator('.settings-back').click()
  await page.waitForURL('**/workspace#settings')
  assert.deepEqual(await page.locator('#settings-links [data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),['machines','activity','install'])
  await page.click('#settings-links [data-nav=install]')
  const install=page.locator('#install-page')
  await install.getByRole('link',{name:'Visit GitHub'}).waitFor()
  await page.waitForURL('**/workspace#install')
  assert(await page.locator('#rail [data-nav=settings][aria-current=page]').count())
  await install.locator('[data-platform=windows]').click()
  assert.match(await install.locator('#download').getAttribute('href'),/releases\/latest\/download\/Luma-Windows-x64.zip$/)
  await install.locator('#review-prompt').click()
  assert.match(await install.locator('#prompt').innerText(),/Luma-Windows-x64.zip/)
  assert(!hub.invite)
  for(const width of [1280,320]){
    await page.setViewportSize({width,height:780})
    await page.evaluate(()=>document.getElementById('install-style').sheet || new Promise(r=>document.getElementById('install-style').onload=r))
    assert(await install.evaluate(el=>el.scrollWidth<=el.clientWidth))
    if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/portal-install-'+width+'.png'})
    assert.deepEqual(await page.evaluate(async()=> (await axe.run('#install-page')).violations.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary])])),[])
  }
  await page.setViewportSize({width:1280,height:760})
  await page.click('#install-pool')
  await pool.getByRole('heading',{name:'Machine pool'}).waitFor()
  await pool.getByRole('link',{name:'Install on another device'}).click()
  await install.waitFor()
  await page.click('[data-page=install] button.settings-back')
  await page.click('#settings-links [data-nav=machines]')
  await pool.locator('#accounts-pair').click()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#rail [aria-label="Pair device"]').count(),1)
  await page.click('#pair-device-add')
  await page.selectOption('#wa-member',member.id)
  await page.setViewportSize({width:320,height:660})
  await page.click('#wa-create')
  await page.waitForSelector('#wa-copy:visible')
  assert.equal(hub.invite.accountId,member.id)
  assert.ok(await page.locator('#wa-link').evaluate(el=>el.type==='password' && el.readOnly &&
    el.value.startsWith('luma://pair?') && ![location.href,document.body.outerHTML,JSON.stringify(localStorage),
      JSON.stringify(sessionStorage)].some(v=>v.includes(el.value))))
  assert.ok(await page.locator('#wa-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth && document.body.scrollWidth<=innerWidth))
  assert.deepEqual(await page.evaluate(async()=> (await axe.run('#wa-dialog')).violations.map(v=>v.id)),[])
  await page.click('#wa-close')
  for(let i=0;hub.invite && i<200;i++) await delay(10)
  assert.ok(!hub.invite)
  assert.ok(await page.locator('#wa-link').evaluate(el=>!el.value))
  await page.click('#accounts-pair')
  await page.click('#wa-create')
  await page.waitForSelector('#wa-copy:visible')
  assert.equal(hub.invite.accountId,'owner')
  await refreshBehindDialog()
  hub.invite=null
  await refreshBehindDialog()
  await page.waitForSelector('#wa-dialog',{state:'hidden'})
  assert.ok(await page.locator('#wa-link').evaluate(el=>!el.value))
  await refresh()
  async function refreshBehindDialog(){
    await settled()
    await page.evaluate(()=>document.getElementById('refresh').click())
    await settled()
  }
})
console.log('Passed signed-in owner pairing, private member links, cancellation, legacy routing and 320px layout.')

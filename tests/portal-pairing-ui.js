// Synthetic local coordinator, signed-in browser and encrypted task fixture.
// Keep the one-use link inside the page and never write to the system clipboard.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {phoneSetup} from '../web/release.js'
import {pairingSecrets} from '../hub/pairing-code.js'
import {portalFixture} from './portal-outbound-ui.js'
import {checkMachineRail} from './sidebar-layout.js'

await portalFixture(async({page,hub,web,desk,cloud,settled,refresh})=>{
  Object.assign(hub.data.devices.find(d=>d.id===desk.id),{name:'Studio Mac',platform:'macos'})
  const monitor=count=>hub.pool.record(desk.id,{cpuPercent:20,virtualDisplay:{count,automatic:true}})
  monitor(1)
  const member=hub.manage({op:'create',name:'Test member'}).account
  const pair=cloud.devicePairing.bind(cloud)
  let format='legacy'
  cloud.devicePairing=async(self,data)=>{
    const result=await pair(self,data)
    if(data.op!=='create' || format==='current') return result
    return {...result,shortCode:format==='legacy'?undefined:'invalid'}
  }
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      window.copied=text===document.querySelector('#wa-link').value?'link':text===document.querySelector('#wa-code').value?'code':undefined
    }}})
  })
  assert.ok(cloud.workspace.restore(hub.clipOwner(web.id),{
    pool:randomBytes(16).toString('hex'),access:randomBytes(42).toString('base64url'),revision:0,box:null}))
  await page.goto(site+'/workspace#settings/accounts')
  await settled()
  const pool=page.locator('[data-page="machines"]')
  await pool.getByRole('heading',{name:'Constellation',level:1}).waitFor()
  assert.equal(await page.locator('.machine-links [aria-current=page]').getAttribute('data-nav'),'machines')
  assert.equal(await page.locator('#account-button.selected').count(),0)
  assert.equal(await pool.locator('[data-constellation]').count(),1)
  const displays=pool.getByRole('region',{name:'Virtual displays'})
  await displays.waitFor()
  assert.equal(await displays.locator('.cs-display-total').innerText(),'1 active')
  assert.match(await displays.innerText(),/Studio Mac/)
  assert.match(await displays.innerText(),/Advanced → Screen sharing → Virtual display/)
  assert.equal(await displays.getByRole('button').count(),0)
  assert.equal(await pool.locator('#wa-list #wa-email').innerText(),'alex@example.test')
  assert.match(await pool.locator('#wa-list .wa-linked').innerText(),/Signing out leaves this link in place/)
  assert.equal(await pool.locator('#wa-list li').filter({hasText:'Test member'}).locator('.wa-linked').count(),0)
  for(const width of [320,1160]){
    await page.setViewportSize({width,height:780})
    assert.ok(await displays.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.deepEqual(await page.evaluate(async()=> (await axe.run('.cs-displays')).violations.map(v=>v.id)),[])
    if(process.env.LUMA_SHOTS) await displays.screenshot({path:process.env.LUMA_SHOTS+'/portal-displays-'+width+'.png'})
    assert.ok(await pool.locator('#account-details').evaluate(el=>el.scrollWidth<=el.clientWidth &&
      el.lastElementChild.getBoundingClientRect().top-el.firstElementChild.getBoundingClientRect().bottom>=12))
    assert.deepEqual(await page.evaluate(async()=> (await axe.run('#accounts')).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[])
  }
  monitor(0)
  await refresh()
  await displays.getByText('0 active · Automatic on').waitFor()
  assert.equal(await displays.locator('.cs-display-total').innerText(),'0 active')
  assert.equal(await pool.locator('.settings-back').count(),0)
  await page.locator('#rail [data-nav=settings]').evaluate(button=>button.click())
  await page.waitForURL('**/workspace/settings')
  assert.deepEqual(await page.locator('#settings-links [data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),['account','activity','install'])
  await page.click('#settings-links [data-nav=install]')
  const install=page.locator('#install-page')
  await install.getByRole('link',{name:'Visit GitHub'}).waitFor()
  await page.waitForURL('**/workspace/install')
  assert(await page.locator('#rail [data-nav=settings][aria-current=page]').count())
  await install.locator('[data-platform=windows]').click()
  assert.match(await install.locator('#download').getAttribute('href'),/releases\/latest\/download\/Luma-Windows-x64.zip$/)
  await install.locator('#review-prompt').click()
  assert.match(await install.locator('#prompt').innerText(),/Luma-Windows-x64.zip/)
  for(const key of ['ios','android']){
    await install.locator('[data-platform='+key+']').click()
    assert.equal(await install.locator('#prompt').textContent(),phoneSetup(key).prompt)
    assert.equal(await install.locator('#phone-source').getAttribute('href'),phoneSetup(key).source)
    assert(await install.locator('#phone-pairing').isVisible())
    assert.equal(new URL(page.url()).pathname,'/workspace/install')
  }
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
  await pool.getByRole('heading',{name:'Constellation',level:1}).waitFor()
  await pool.getByRole('link',{name:'Install on another device'}).click()
  await install.waitFor()
  await page.click('[data-page=install] button.settings-back')
  await page.click('#rail .machine-links [data-nav=machines]')
  await pool.locator('#accounts-pair').click()
  const dialog=page.getByRole('dialog',{name:'Add a computer'})
  await dialog.getByRole('button',{name:'My computer'}).waitFor()
  assert(!hub.invite)
  const audit=async()=>{
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && document.body.scrollWidth<=innerWidth))
    assert.deepEqual(await page.evaluate(async()=> (await axe.run('#wa-dialog')).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[])
  }
  await audit()
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#rail #pair-device-add').count(),1)
  await checkMachineRail(page)
  await page.click('#pair-device-add')
  await page.setViewportSize({width:320,height:660})
  await page.emulateMedia({colorScheme:'dark'})
  await audit()
  await dialog.getByRole('button',{name:'Someone else’s computer'}).click()
  assert(await page.locator('#wa-send').isDisabled())
  assert.equal(await page.locator('#wa-member option[value=owner]').count(),0)
  await page.selectOption('#wa-member',member.id)
  await page.click('#wa-back')
  assert(!hub.invite)
  await page.click('#wa-other')
  assert.equal(await page.inputValue('#wa-member'),'')
  await page.selectOption('#wa-member',member.id)
  await audit()
  await page.click('#wa-send')
  await page.waitForSelector('#wa-copy:visible')
  assert.equal(hub.invite.accountId,member.id)
  assert(await page.locator('#wa-code').isHidden())
  assert.equal(await page.innerText('#wa-copy'),'Copy link')
  assert.match(await page.innerText('#wa-access'),/Test member/)
  assert.ok(await page.locator('#wa-link').evaluate(el=>el.type==='password' && el.readOnly &&
    el.value.startsWith('luma://pair?') && ![location.href,document.body.outerHTML,JSON.stringify(localStorage),
      JSON.stringify(sessionStorage)].some(v=>v.includes(el.value))))
  await audit()
  await page.click('#wa-copy')
  assert.equal(await page.evaluate(()=>window.copied),'link')
  await page.click('#wa-close')
  for(let i=0;hub.invite && i<200;i++) await delay(10)
  assert.ok(!hub.invite)
  assert.ok(await page.locator('#wa-link').evaluate(el=>!el.value))
  format='current'
  await page.click('#accounts-pair')
  await dialog.getByRole('button',{name:'My computer'}).click()
  await page.waitForSelector('#wa-copy:visible')
  assert.equal(hub.invite.accountId,'owner')
  assert.match(await page.innerText('#wa-access'),/owner access/)
  assert(await page.locator('#wa-member').isHidden())
  const code=dialog.getByLabel('Pairing code')
  assert(await code.evaluate(el=>el.value.length===29 && el.readOnly && el.autocomplete==='off' &&
    el.scrollWidth<=el.clientWidth+1 && ![location.href,document.body.outerHTML,JSON.stringify(localStorage),JSON.stringify(sessionStorage)]
      .some(v=>v.includes(el.value))))
  assert(await page.locator('#wa-link').isHidden())
  await audit()
  await dialog.getByRole('button',{name:'Copy code'}).click()
  assert.equal(await page.evaluate(()=>window.copied),'code')
  await dialog.getByRole('button',{name:'Copy link'}).click()
  assert.equal(await page.evaluate(()=>window.copied),'link')
  await refreshBehindDialog()
  hub.pair({name:'Office PC',platform:'windows',capabilities:['note'],code:pairingSecrets(await code.inputValue()).code})
  await refreshBehindDialog()
  await page.waitForSelector('#wa-dialog',{state:'hidden'})
  await pool.locator('#machines').getByText('Office PC',{exact:true}).waitFor()
  assert.ok(await page.locator('#wa-link').evaluate(el=>!el.value))
  assert(!await page.inputValue('#wa-code'))
  await refresh()
  // A short-lived grant can be used before the next poll sees it.
  format='invalid'
  await page.click('#accounts-pair')
  await page.click('#wa-create')
  await page.waitForSelector('#wa-copy:visible')
  assert(!await page.inputValue('#wa-code'))
  assert.equal(await page.innerText('#wa-copy'),'Copy link')
  hub.pair({name:'New laptop',platform:'windows',capabilities:['note'],code:hub.invite.code})
  await refreshBehindDialog()
  await dialog.waitFor({state:'hidden'})
  await pool.locator('#machines').getByText('New laptop',{exact:true}).waitFor()
  assert(!await page.inputValue('#wa-link'))
  // A stale member selection must never become an owner invitation.
  await page.click('#accounts-pair')
  await page.click('#wa-other')
  await page.selectOption('#wa-member',member.id)
  hub.manage({op:'remove',accountId:member.id})
  await refreshBehindDialog()
  await dialog.waitFor({state:'hidden'})
  await page.click('#accounts-pair')
  await page.click('#wa-other')
  assert(await page.locator('#wa-send').isHidden())
  assert(await page.locator('#wa-member').isDisabled())
  assert.match(await page.innerText('#wa-member-info'),/Add a member/)
  assert(!hub.invite)
  await page.click('#wa-back')
  // Cancel during creation. The response must revoke only its own grant.
  const issue=cloud.devicePairing.bind(cloud),started=Promise.withResolvers(),release=Promise.withResolvers()
  let created=0
  cloud.devicePairing=async(self,data)=>{
    const result=await issue(self,data)
    if(data.op==='create'){created++;started.resolve();await release.promise}
    return result
  }
  await page.click('#wa-create')
  try{
    assert(await Promise.race([started.promise.then(()=>true),delay(5000,false,{ref:false})]))
    assert(await page.locator('#wa-create').isDisabled())
    await page.mouse.click(2,2)
    await dialog.waitFor({state:'hidden'})
  }finally{release.resolve()}
  for(let i=0;hub.invite && i<200;i++) await delay(10)
  assert(!hub.invite)
  assert.equal(created,1)
  assert(!await page.inputValue('#wa-link'))
  async function refreshBehindDialog(){
    await settled()
    await page.evaluate(()=>document.getElementById('refresh').click())
    await settled()
  }
})
console.log('Passed signed-in owner pairing, private member links, cancellation, legacy routing and 320px layout.')

const catalog={apps:['Safari','Google Chrome','Visual Studio Code','System Settings','Calendar'],browsers:['Safari','Google Chrome']}
import {chromium} from 'playwright'
import {mkdtempSync,rmSync,existsSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {start} from './apple-fixture.js'

const dir=mkdtempSync(join(tmpdir(),'luma-ui-'))
const app=await start({dir,agentOptions:{scanCLI:async()=>[]},sample:()=>({cores:8,cpuPercent:21,memoryTotalBytes:16*2**30,memoryAvailableBytes:8*2**30}),catalog,port:0,lanPort:0,hosts:()=>[{host:'127.0.0.1',name:'Test'}],
  execute:async()=>({ok:true,result:'App opened.'}),think:async(payload,args)=>args[0]==='--check'?{available:true}:args[0]==='--outline'?{commands:['Note Hello','Set a 25 minute timer']}:({
    'Note Pick up tea':{action:'note',value:'Pick up tea'},
    'Set a timer for 5 minutes':{action:'timer',value:'300'},
    'Note Directions home':{action:'note',value:'Directions home'},
    'Open Safari':{action:'launch',value:'Safari'}
  }[payload.text]||{action:'chat',reply:'A local answer.'})})
// Goal discovery must only use the model configured by this fixture.
app.hub.ai.discoverServers=async()=>({servers:[],providers:[]})
// Exercise the fallback provider and its local review flow.
app.hub.data.agentSettings={...app.hub.agent.settings(),enabled:false}
app.hub.data.profile.name='Alex'
app.hub.manage({op:'rename',accountId:'owner',name:'Alex'})
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'reduce'})
const errors=[]
const shot=async name=>{
  if(process.env.LUMA_SHOTS) {
    mkdirSync(process.env.LUMA_SHOTS,{recursive:true})
    await page.screenshot({path:join(process.env.LUMA_SHOTS,name+'.png')})
  }
}
page.on('pageerror',e=>{console.error(e);errors.push(e.message)})
page.setDefaultTimeout(8000)
const click=s=>page.locator(s).first().click()
const doIt=action=>click('[data-do="'+action+'"]:visible')
const see=async s=>page.getByText(s,{exact:true}).first().waitFor()
const prompt=async text=>{
  await page.fill('#input',text)
  await page.press('#input','Enter')
}
try{
  await page.goto('http://127.0.0.1:'+app.port+'/#token='+app.token)
  await page.waitForSelector('#target svg')
  await page.evaluate(()=>document.fonts.ready)
  await shot('welcome')
  const checkSidebar=async()=>{
    const rows=await page.locator('aside button.settings').evaluateAll(buttons=>buttons.map(button=>{
      const box=button.getBoundingClientRect(),icon=button.querySelector('#profile-avatar,svg').getBoundingClientRect()
      const css=getComputedStyle(button)
      return {name:button.dataset.do||button.id,top:css.paddingTop,bottom:css.paddingBottom,left:icon.left,centered:Math.abs((box.top+box.bottom)-(icon.top+icon.bottom))<=1}
    }))
    assert.deepEqual(rows.map(row=>row.name),['usage','account-button'])
    assert.ok(rows.every(row=>row.centered && row.top===row.bottom && parseFloat(row.top)>=8 && Math.abs(row.left-rows[0].left)<=5))
    assert.ok(await page.locator('aside').evaluate(el=>el.scrollWidth<=el.clientWidth))
    assert.deepEqual(await page.locator('aside nav button').evaluateAll(list=>list.map(b=>b.dataset.do)),
      ['new','chats','notes','goals','schedules','workflows','clipboard','advanced'])
    assert.equal(await page.locator('aside #account-panel luma-appearance').count(),1)
    assert.equal(await page.locator('aside [data-do=pair]').count(),1)
  }
  const checkMenu=async()=>{
    assert.equal(await page.locator('header #privacy,header #account-button').count(),0)
    assert.ok(await page.locator('#privacy').isHidden())
    const compact=!await page.isVisible('#account-button')
    if(compact) await click('header [data-do=sidebar]')
    // Reproduce a composited WebKit sidebar clipping its fixed descendants.
    const sidebar=page.locator('#app > aside')
    await sidebar.evaluate(el=>{el.style.contain='paint'})
    await click('#account-button')
    assert.ok(await page.locator('#account-panel #workspace-link + #privacy').isVisible())
    assert.ok(await page.locator('#account-panel').getByRole('button',{name:/Chat and profile/}).isVisible())
    assert.ok(await page.locator('#account-panel').evaluate(el=>{
      const rect=el.getBoundingClientRect()
      return rect.left>=0 && rect.top>=0 && rect.right<=innerWidth && rect.bottom<=document.getElementById('account-button').getBoundingClientRect().top &&
        el.scrollWidth<=el.clientWidth && [...el.querySelectorAll('button')].every(b=>b.scrollWidth<=b.clientWidth)
    }))
    assert.deepEqual(await page.locator('#account-panel luma-appearance span:visible').allTextContents(),['Light','Dark','System'])
    // A fixed menu can report its full box even when a sidebar ancestor
    // clips it. Probe and click the end of System beyond that boundary.
    const system=page.locator('#account-panel [data-theme-choice=system]')
    await system.scrollIntoViewIfNeeded()
    const point=await system.evaluate(button=>{
      const box=button.getBoundingClientRect(),x=box.right-6,y=box.top+box.height/2
      const edge=document.querySelector('#app > aside').getBoundingClientRect().right
      if(x>edge && button.contains(document.elementFromPoint(x,y))) return {x,y}
    })
    assert(point,'System is clickable beyond the sidebar at '+page.viewportSize().width+'px')
    await page.mouse.click(point.x,point.y)
    assert.equal(await system.getAttribute('aria-pressed'),'true')
    await page.keyboard.press('Escape')
    assert(await page.locator('#account-button:focus').isVisible())
    if(compact) await page.keyboard.press('Escape')
    await sidebar.evaluate(el=>el.style.removeProperty('contain'))
  }
  await checkSidebar()
  assert.equal(await page.evaluate(()=>location.hash),'')
  for(const [width,height] of [[390,844],[320,640],[780,600],[1360,880]]) {
    await page.setViewportSize({width,height})
    await shot('home-'+width)
    if(width>760) await checkSidebar()
    await checkMenu()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  await page.setViewportSize({width:1160,height:800})
  await prompt('Note Pick up tea')
  await doIt('run')
  await see('Saved in Luma Notes.')
  await shot('chat')
  await doIt('notes')
  await see('Pick up tea')
  await doIt('new')
  await prompt('Set a timer for 5 minutes')
  await doIt('run')
  await see('Timer started.')
  await doIt('stop-timer')
  await doIt('pair')
  await page.click('#pair-options > summary')
  await doIt('invite')
  await page.waitForSelector('img.qr')
  const peer=app.hub.pair({code:app.hub.invite.code,name:'Studio PC',platform:'windows',capabilities:['note','timer','clipboard']})
  await page.waitForSelector('dialog',{state:'hidden'})
  await doIt('new')
  await doIt('target')
  await click('#target-menu [data-id="'+peer.deviceId+'"]')
  await prompt('Note Directions home')
  await see('Approved. Waiting for a receipt from the destination.')
  const id=app.hub.state(peer.deviceId).jobs[0].id
  await app.hub.resolve(peer.deviceId,id,{status:'running'})
  await app.hub.resolve(peer.deviceId,id,{status:'done',result:'Saved on Studio PC.'})
  await see('Saved on Studio PC.')
  const opened=await app.hub.ask(peer.deviceId,{text:'open Safari',target:'mac'})
  assert.equal(opened.job.status,'done')
  await app.hub.ask(peer.deviceId,{text:'run shortcut Studio',target:'mac'})
  await click('#account-button')
  await doIt('settings')
  await doIt('activity')
  await see('Open · Safari')
  await see('Run Apple Shortcut · Studio')
  await shot('dashboard')
  await doIt('decline')
  await see('Declined')
  await doIt('clipboard')
  await doIt('clip-settings')
  await page.check('#enabled')
  await doIt('save-clips')
  await doIt('share-clip')
  await page.fill('#clip','Meet at 3 pm')
  await doIt('share')
  await see('Meet at 3 pm')
  await doIt('delete-clip')
  await doIt('erase-clip')
  await see('No shared clips yet')
  app.hub.data.agentSettings.enabled=true
  app.hub.ai.agentCompletion=async()=>({text:JSON.stringify({tool:'finish',input:{},answer:'Task finished in fixture.'})})
  await click('#account-button')
  assert.equal(await page.locator('#account-panel [data-do=accounts]').count(),0)
  await click('#account-panel [data-do=pool]')
  assert.equal(await page.locator('#page').innerText(),'Constellation')
  await doIt('pool-move')
  await page.getByRole('button',{name:'Check readiness'}).click()
  await page.locator('#host-move .hm-readout li').first().waitFor()
  await doIt('close')
  await doIt('workflows')
  await page.getByRole('button',{name:'New workflow'}).click()
  await page.locator('.wf-edit input').fill('Daily review')
  await page.locator('.wf-edit textarea').fill('Highlight open decisions.')
  await page.getByRole('button',{name:'Save workflow'}).click()
  const library=page.locator('.wf-library')
  await library.getByText('Daily review').waitFor()
  await library.getByRole('button',{name:'Use in chat'}).click()
  assert.equal(await page.inputValue('#input'),'Highlight open decisions.')
  await page.fill('#input','')
  await doIt('goals')
  await doIt('goal')
  await page.waitForSelector('#goal-provider:enabled')
  assert.equal(await page.inputValue('#goal-provider'),'')
  await page.fill('#brief','Compare the notes.')
  await page.selectOption('.wf-picker select','0')
  assert.equal(await page.inputValue('#brief'),'Highlight open decisions.\n\nCompare the notes.')
  await click('#goal-agent-save')
  await page.locator('.goal .badge').getByText('Complete',{exact:true}).or(page.locator('.goal .badge').filter({hasText:'Complete'})).first().waitFor()
  await shot('goals')
  await doIt('goal-chat')
  await page.getByText('Task finished in fixture.',{exact:false}).first().waitFor()
  await page.locator('#account-button').press('ArrowDown')
  await page.locator('#account-panel #privacy').press('Enter')
  assert.ok(await page.locator('#account-panel').isHidden())
  await page.fill('#name','Mira')
  await doIt('save-settings')
  await doIt('new')
  assert.match(await page.locator('#greeting').innerText(),/Mira/)
  await doIt('target')
  await click('#target-menu [data-id="mac"]')
  app.hub.data.agentSettings.enabled=false
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await page.locator('#agent-context').waitFor({state:'hidden'})
  await page.locator('#composer .la-options[hidden]').waitFor({state:'attached'})
  await prompt('Open Safari')
  await see('Open · Safari')
  app.hub.data.agentSettings.enabled=true
  await doIt('decline')
  await doIt('goals')
  await doIt('goal-schedule')
  assert.equal(await page.inputValue('#schedule-task'),'Highlight open decisions.\n\nCompare the notes.')
  assert.equal(await page.locator('#schedule-agent-consent,#mode').count(),0)
  await doIt('close')
  assert.equal(app.hub.state('mac').schedules.length,0)
  await page.evaluate(()=>window.dispatchEvent(new Event('lumaSchedules')))
  await page.waitForSelector('[data-do="sched-add"]')
  await page.evaluate(()=>window.dispatchEvent(new Event('lumaHistory')))
  await page.waitForSelector('#search')
  await page.emulateMedia({colorScheme:'dark'})
  const theme=(root,name)=>page.locator(root+' luma-appearance').getByRole('button',{name,exact:true})
  await click('#account-button')
  await theme('#account-panel','Light').press('Enter')
  assert.equal(await page.getAttribute('html','data-theme'),'light')
  assert.equal(await theme('#account-panel','Light').getAttribute('aria-pressed'),'true')
  await theme('#account-panel','System').press('Space')
  assert.equal(await page.getAttribute('html','data-theme'),'dark')
  await page.emulateMedia({colorScheme:'light'})
  await page.waitForSelector('html[data-theme="light"]')
  await theme('#account-panel','Dark').click()
  assert.equal(await page.getAttribute('html','data-theme'),'dark')
  await click('#account-panel [data-do=settings]')
  await click('#settings-index [data-do=preferences]')
  await doIt('save-settings')
  await click('#account-button')
  assert.equal(await theme('#account-panel','Dark').getAttribute('aria-pressed'),'true')
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(()=>localStorage.getItem('appearance')),'dark')
  await doIt('usage')
  await page.locator('aside button.settings.selected').waitFor()
  await checkSidebar()
  await doIt('new')
  await page.waitForSelector('html[data-theme="dark"]')
  await shot('evening')
  await page.setViewportSize({width:390,height:844})
  await click('header [data-do="sidebar"]')
  await click('#account-button')
  await doIt('settings')
  await doIt('activity')
  await see('Device requests')
  assert.equal(await page.locator('#page').innerText(),'History')
  assert.equal(await page.locator('[data-do=target-list],.stats').count(),0)
  await shot('activity')
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.deepEqual(errors,[])
  console.log('Passed responsive dashboard, chat, actions, timer, notes, pairing, peer approvals, clips, reusable workflows, goal chat and schedule review and preferences.')
} finally{
  await browser.close()
  app.close()
  rmSync(dir,{recursive:true,force:true})
}

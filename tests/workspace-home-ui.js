// The hosted workspace uses the intercepted portal fixture. The desktop
// coordinator is disposable, with a synthetic account and local history.
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {start} from './apple-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

function addLinkedAutomation(hub){
  const snapshot=hub.state.bind(hub)
  hub.state=(...args)=>({...snapshot(...args),linkedWork:{
    goals:[{id:'sample',title:'Outline the event & <b>agenda</b>',state:'active'}],
    schedules:[{id:'sample',title:'Weekly round-up',status:'active',nextAt:'2030-01-01T00:00:00.000Z'}]
  }})
}

async function check({page,refresh,origin,hub,self='mac'}){
  const portal=!origin,home=page.locator('.workspace-home')
  const map=home.locator('.cs-map'),first=home.locator('li button').first()
  const logo=page.getByRole(portal?'link':'button',{name:'Luma workspace home'})
  const editor=page.locator(portal?'#text':'#input')
  const checkMachines=async()=>{
    const group=page.locator('aside .devices')
    await group.locator('.machine-choice .dot').first().waitFor()
    const offsets=await group.evaluate(group=>{
      const center=node=>{const r=node.getBoundingClientRect();return r.x+r.width/2}
      const x=center(group.querySelector('.side-heading .icon svg'))
      return Array.from(group.querySelectorAll('.machine-choice .dot'),dot=>Math.abs(x-center(dot)))
    })
    assert(offsets.length && offsets.every(delta=>delta<1),JSON.stringify({portal,offsets}))
    assert.equal(await page.locator('aside').getByText('Recent chats').count(),0)
  }
  await map.waitFor()
  await checkMachines()
  assert.equal(page.url(),portal?site+'/workspace':origin+'/overview')
  await page.waitForFunction(()=>document.getElementById('workspace-home-css')?.sheet)
  assert.equal(await home.locator('h1').count(),1)
  assert.deepEqual(await home.locator('.library-head button').allTextContents(),['New chat'])
  const usage=home.locator('.wh-usage'),chart=usage.locator('.uc-card')
  await usage.getByText('No activity yet.').waitFor()
  assert.equal(await chart.count(),0)
  assert.deepEqual(await home.locator('.wh-summary span').allTextContents(),
    ['Reviews needed','Active goals','Enabled schedules','Machines online'])
  assert.deepEqual(await home.locator('.wh-summary strong').allTextContents(),
    ['0','1','1',portal?'2 of 2':'1 of 1'])
  assert.equal(await home.locator('li button').count(),portal?2:4)
  assert(await editor.isHidden())
  if(!portal){
    await page.goto(origin+'/overview')
    await map.waitFor()
  }

  // A snapshot refresh must keep keyboard focus and the user's map selection.
  const height=await map.evaluate(el=>el.offsetHeight)
  await map.locator('.cs-node').first().click()
  await map.getByRole('dialog').waitFor()
  assert.equal(await map.evaluate(el=>el.offsetHeight),height)
  await home.evaluate(el=>{
    window.beforeRefresh=[document.activeElement,el.querySelector('.cs-map'),el.querySelector('.cs-node[aria-pressed=true]')]
  })
  const today=new Date().toISOString().slice(0,10)
  const day={date:today,requests:2,calls:3,measured:3,input:100,output:37}
  const records=hub.data.usage[hub.identity(self).id]={
    total:{requests:5,calls:8,measured:8,input:212,output:57},sessions:[],
    timeline:{since:today,days:[day]}
  }
  await refresh()
  assert(await home.evaluate(el=>{
    const [button,chart,node]=window.beforeRefresh
    return document.activeElement===button && chart===el.querySelector('.cs-map') &&
      node && node===el.querySelector('.cs-node[aria-pressed=true]')
  }))
  await map.getByRole('button',{name:'Close',exact:true}).click()
  assert.equal(await map.getByRole('dialog').count(),0)
  await first.focus()
  await usage.getByText('All time · 5 requests · 8 model calls').waitFor()
  assert.equal(await chart.locator('.uc-amount').textContent(),'137 tokens')
  assert.equal(await chart.locator('.uc-export').isVisible(),false)
  await chart.getByRole('button',{name:'30 days'}).click()
  await chart.getByRole('button',{name:'Calls'}).click()
  const plot=chart.getByRole('slider')
  await plot.press('ArrowLeft')
  await plot.evaluate(el=>{window.usagePlot=el})
  records.total.calls++
  day.calls++
  await refresh()
  await chart.getByText('4 calls',{exact:true}).waitFor()
  assert(await plot.evaluate(el=>el===window.usagePlot && el===document.activeElement))
  assert.equal(await plot.getAttribute('aria-valuenow'),'29')
  assert.equal(await chart.locator('.uc-column').count(),30)
  await usage.getByRole('button',{name:'Full usage'}).click()
  const full=page.locator(portal?'#usage .uc-card':'#usage-chart .uc-card')
  await full.getByRole('button',{name:'Export CSV'}).waitFor()
  assert.equal(page.url(),portal?site+'/workspace/usage':origin+'/usage')
  await page.goBack()
  await map.waitFor()
  const timeline=records.timeline
  delete records.timeline
  await refresh()
  await usage.getByText('Daily activity unavailable.').waitFor()
  assert.equal(await chart.count(),0)
  records.timeline=timeline
  await refresh()
  await chart.waitFor()
  await home.getByRole('button',{name:'Open Constellation'}).click()
  await page.locator(portal?'[data-page=machines] .cs-map':'#pool-machines .cs-map').waitFor()
  assert.equal(await page.locator('.cs-map').count(),1)
  await page.goBack()
  await map.waitFor()
  assert.equal(await page.locator('.cs-map').count(),1)
  await home.getByRole('button',{name:'View all chats'}).click()
  await page.locator('#chat-library').waitFor()
  assert.equal(await page.locator('#chat-library [aria-pressed=true]').getAttribute('data-filter'),'all')
  await logo.click()
  await map.waitFor()
  await first.click()
  await editor.waitFor()
  await page.locator(portal?'#transcript':'#content').getByText('Organize a note',{exact:true}).first().waitFor()
  await logo.click()
  await map.waitFor()

  await page.setViewportSize({width:320,height:720})
  await chart.waitFor()
  assert(await home.evaluate(el=>{
    const box=selector=>el.querySelector(selector).getBoundingClientRect()
    return Math.abs(box('.library-create').left-box('h1').left)<1 &&
      box('.wh-usage').top>=box('.wh-columns').bottom && box('.uc-plot').width>120
  }))
  assert(await home.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  const issues=await home.evaluate(async el=>(await axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(issue=>issue.id))
  assert.deepEqual(issues,[])
  await home.getByRole('button',{name:'0 Reviews needed'}).press('Enter')
  const library=page.locator('#chat-library')
  await library.getByText('No chats need your review.').waitFor()
  assert.equal(await library.locator('[aria-pressed=true]:focus').getAttribute('data-filter'),'attention')
  assert.equal(await library.getByRole('listitem').count(),0)
  await page.goBack()
  await home.waitFor()
  for(const [name,title,status] of [['Active goals','Outline the event & <b>agenda</b>','In progress'],['Enabled schedules','Weekly round-up','Active · Next']]){
    await home.getByRole('button',{name:new RegExp(name)}).click()
    const shared=page.locator('.linked-automation:visible')
    await shared.getByText(title,{exact:true}).waitFor()
    assert((await shared.innerText()).includes(status))
    assert.equal(await shared.locator('button,b,a,input').count(),0)
    assert(await shared.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.equal(await page.locator('.library-blank:visible').count(),0)
    await page.goBack()
    await home.waitFor()
  }
  await page.click(portal?'#sidebar-toggle':'header [data-do=sidebar]')
  await checkMachines()
  await page.click(portal?'#sidebar-close':'.close-nav')
  await home.getByRole('button',{name:'New chat'}).click()
  await editor.waitFor()
  assert.equal(await editor.inputValue(),'')
  assert(await home.isHidden())
  console.log('PASS '+(portal?'Portal':'Desktop')+' workspace overview, map, usage, focus, navigation, recent chats and narrow layout')
}

await portalFixture(async({page,settled,refresh,hub,cloud,web})=>{
  assert.ok(cloud.workspace.restore(hub.clipOwner(web.id),{
    pool:randomBytes(16).toString('hex'),access:randomBytes(42).toString('base64url'),revision:0,box:null}))
  addLinkedAutomation(hub)
  await page.goto(site+'/workspace')
  await settled()
  await check({page,refresh,hub,self:web.id})
},{hasTouch:true})

const dir=mkdtempSync(join(tmpdir(),'luma-overview-')),none=async()=>[]
let app,browser
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,providerKey:null,
    catalog:{apps:[],browsers:[]},sample:()=>({cores:4}),think:async()=>({available:false}),
    providerFetch:async()=>Response.json({models:[]}),
    agentOptions:{scanApps:none,scanCLI:none,scanWorkers:none,scanInstalled:none}})
  addLinkedAutomation(app.hub)
  Object.defineProperty(app.cloud,'status',{value:{signedIn:true,email:'fixture@example.test'}})
  const origin='http://127.0.0.1:'+app.port,errors=[]
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(6500)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.addInitScript(()=>{
    const chats=Array.from({length:5},(_,i)=>({id:crypto.randomUUID(),target:'mac',title:i?'Project '+i:'Organize a note',
      items:[{text:'Organize a note',reply:'Saved.',target:'mac',phase:'complete',turnId:crypto.randomUUID()}]}))
    localStorage.setItem('chats',JSON.stringify(chats))
  })
  await withKey(page,app.token)
  await page.goto(origin+'/')
  const refresh=async()=>{
    app.hub.data.profile.name='Avery'
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await page.locator('.workspace-home h1').filter({hasText:'Avery'}).waitFor()
  }
  await check({page,origin,refresh,hub:app.hub})
  assert.deepEqual(errors,[])
}finally{
  await browser?.close()
  await app?.close()
  rmSync(dir,{recursive:true,force:true})
}

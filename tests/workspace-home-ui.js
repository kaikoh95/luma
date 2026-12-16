// The hosted workspace uses the intercepted portal fixture. The desktop
// coordinator is disposable, with a synthetic account and local history.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {start} from './apple-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'

function addLinkedAutomation(hub){
  const snapshot=hub.state.bind(hub)
  hub.state=(...args)=>({...snapshot(...args),linkedWork:{
    goals:[{id:'sample',title:'Outline the event & <b>agenda</b>',state:'active'}],
    schedules:[{id:'sample',title:'Weekly round-up',status:'active',nextAt:'2030-01-01T00:00:00.000Z'}]
  }})
}

async function check({page,refresh,origin}){
  const portal=!origin,home=page.locator('.workspace-home')
  const map=home.locator('.cs-map'),first=home.locator('li button').first()
  const logo=page.getByRole(portal?'link':'button',{name:'Luma workspace home'})
  const editor=page.locator(portal?'#text':'#input')
  await map.waitFor()
  assert.equal(page.url(),portal?site+'/workspace':origin+'/overview')
  await page.waitForFunction(()=>document.getElementById('workspace-home-css')?.sheet)
  assert.equal(await home.locator('h1').count(),1)
  assert.deepEqual(await home.locator('.wh-summary span').allTextContents(),
    ['Active chats','Active goals','Enabled schedules','Machines online'])
  assert.deepEqual(await home.locator('.wh-summary strong').allTextContents(),
    ['0','1','1',portal?'2 of 2':'1 of 1'])
  assert.equal(await home.locator('li button').count(),portal?2:4)
  assert(await editor.isHidden())
  if(!portal){
    await page.goto(origin+'/overview')
    await map.waitFor()
  }

  // A snapshot refresh must keep keyboard focus and the user's map selection.
  await map.locator('.cs-node').first().click()
  await first.focus()
  await home.evaluate(el=>{
    window.beforeRefresh=[document.activeElement,el.querySelector('.cs-map'),el.querySelector('.cs-node[aria-pressed=true]')]
  })
  await refresh()
  assert(await home.evaluate(el=>{
    const [button,chart,node]=window.beforeRefresh
    return document.activeElement===button && chart===el.querySelector('.cs-map') &&
      node && node===el.querySelector('.cs-node[aria-pressed=true]')
  }))
  await home.getByRole('button',{name:'Open Constellation'}).click()
  await page.locator(portal?'[data-page=machines] .cs-map':'#pool-machines .cs-map').waitFor()
  assert.equal(await page.locator('.cs-map').count(),1)
  await page.goBack()
  await map.waitFor()
  assert.equal(await page.locator('.cs-map').count(),1)
  await home.getByRole('button',{name:'View all chats'}).click()
  await page.locator('#chat-library').waitFor()
  await logo.click()
  await map.waitFor()
  await first.click()
  await editor.waitFor()
  await page.locator(portal?'#transcript':'#content').getByText('Organize a note',{exact:true}).first().waitFor()
  await logo.click()
  await map.waitFor()

  await page.setViewportSize({width:320,height:720})
  assert(await home.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  const issues=await home.evaluate(async el=>(await axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(issue=>issue.id))
  assert.deepEqual(issues,[])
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
  await home.getByRole('button',{name:'New chat'}).click()
  await editor.waitFor()
  assert.equal(await editor.inputValue(),'')
  assert(await home.isHidden())
  console.log('PASS '+(portal?'Portal':'Desktop')+' workspace overview, map, focus, navigation, recent chats and narrow layout')
}

await portalFixture(async({page,settled,refresh,hub})=>{
  addLinkedAutomation(hub)
  await page.goto(site+'/workspace')
  await settled()
  await check({page,refresh})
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
  await page.goto(origin+'/#token='+app.token)
  const refresh=async()=>{
    app.hub.data.profile.name='Avery'
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await page.locator('.workspace-home h1').filter({hasText:'Avery'}).waitFor()
  }
  await check({page,origin,refresh})
  assert.deepEqual(errors,[])
}finally{
  await browser?.close()
  await app?.close()
  rmSync(dir,{recursive:true,force:true})
}

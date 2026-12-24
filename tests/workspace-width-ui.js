// One disposable coordinator and its intercepted portal. Use a real machine
// alert as the reference even when a route has its own scrollable container.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {site} from '../hub/cloud.js'
import {reading} from './cloud-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

// Check the visible content inside the page, including the overview cards.
// Measuring only the outer scroll area would miss nested width constraints.
const screens=[
  ['overview','.wh-summary'],
  ['chats','.library-head'],
  ['chat','.chat','#transcript:not(:empty)'],
  ...['browsers','desktops','notes','goals','schedules','workflows'].map(name=>[name,'.library-head']),
  ['clipboard','.library-head'],
  ['advanced','.advanced-tools','.advanced-picker'],
  ['usage','#usage-totals','#usage'],
  ['settings','#settings-links'],
  ['account','.workspace-profile'],
  ['pool','#pool-machines','#machines'],
  ['activity','.library-head'],
  ['install','#install-page .install-grid'],
  ['home','#composer','#ask']
]
const aliases={notes:'organizer',clipboard:'clips',pool:'machines',home:'chat'}
function action(screen,portal){
  if(screen==='desktops') return '#browsers .remote-tabs a[href$=desktops]'
  if(screen==='overview') return portal?'#workspace-home':'[data-do=overview]'
  if(screen==='home') return portal?'#new-chat':'aside [data-do=new]'
  if(screen==='chat') return '#chat-library [data-chat]'
  if(screen==='account' && !portal) return '[data-do=account-page]'
  return portal?'[data-nav='+(aliases[screen]||screen)+']':'[data-do='+screen+']'
}
async function check(page,portal){
  const shell=portal?'portal':'desktop'
  const rail=page.locator('aside').first()
  const toggle=page.locator(portal?'#sidebar-toggle':'header [data-do=sidebar]')
  const warning=page.locator('#alerts .pool-warning')
  await warning.waitFor()
  for(const [width,expanded] of [[1920,true],[1505,true],[1505,false],[810,false],[780,false],[320,false]]){
    await page.setViewportSize({width,height:820})
    await page.emulateMedia({colorScheme:expanded?'light':'dark'})
    if(await rail.isVisible()!==expanded) await toggle.click()
    await rail.waitFor({state:expanded?'visible':'hidden'})
    const layout=[shell,width,expanded?'open':'closed'].join('-')
    const frame=await page.locator(portal?'#desk':'main').boundingBox()
    const banner=await warning.boundingBox()
    // Preserve the desktop cap and allow up to 36px of gutter on each side.
    assert(banner.width>=Math.min(1440,frame.width-72)-1 && banner.width<=1441,layout)
    assert(Math.abs(2*(banner.x-frame.x)+banner.width-frame.width)<=1,layout)
    let browserHeader
    for(const [screen,appSelector,webSelector=appSelector] of screens){
      const key=portal?aliases[screen]||screen:screen
      // Invoke the same actions with the rail folded, without reopening it.
      await page.locator(action(screen,portal)).first().evaluate(button=>button.click())
      const body=page.locator((portal?'section':'main')+'[data-page='+key+']')
      const content=body.locator(portal?webSelector:appSelector)
      await content.waitFor()
      const box=await content.evaluate(async node=>{
        await document.fonts.ready
        const alert=document.querySelector('#alerts .pool-warning').getBoundingClientRect()
        const {left,right}=node.getBoundingClientRect()
        return {left,right,start:alert.left,end:alert.right,overflow:node.scrollWidth-node.clientWidth}
      })
      assert(Math.abs(box.left-box.start)<=1 && Math.abs(box.right-box.end)<=1 && box.overflow<=1,
        layout+' '+screen+' '+JSON.stringify(box))
      if(screen==='browsers' || screen==='desktops'){
        const positions=await content.locator('h1,.remote-tabs a').evaluateAll(nodes=>nodes.map(node=>{
          const {x,y,width,height}=node.getBoundingClientRect()
          return [x,y,width,height]
        }))
        assert.equal(positions.length,3)
        if(screen==='browsers') browserHeader=positions
        else assert.deepEqual(positions,browserHeader,layout+' Remotes title and tabs should stay in place')
      }
      if(screen==='overview' && process.env.LUMA_SHOTS)
        await page.screenshot({path:join(process.env.LUMA_SHOTS,'width-'+layout+'.png')})
    }
    assert.equal(await rail.isVisible(),expanded,layout)
  }
  console.log('PASS',shell,'banner edges across',screens.length,'screens, open and folded sidebar, tablet and phone')
}

await portalFixture(async({page,local,hub,settled})=>{
  const desktop=await page.context().browser().newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  const errors=[],none=async()=>[]
  desktop.setDefaultTimeout(6000)
  desktop.on('pageerror',error=>errors.push(error.message))
  await desktop.route('**/*',route=>new URL(route.request().url()).origin===local.origin?route.continue():route.abort())
  Object.assign(hub.agent,{scanCLI:none,scanApps:none,scanWorkers:none,scanInstalled:none})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
  hub.pool.sample=()=>({...reading,cpuPercent:31,diskAvailableBytes:8*2**30})
  hub.pool.refresh()
  await desktop.addInitScript(()=>localStorage.setItem('chats',JSON.stringify([{
    id:crypto.randomUUID(),target:'mac',title:'Sample',
    items:[{text:'A draft',reply:'Saved.',target:'mac',phase:'complete',turnId:crypto.randomUUID()}]
  }])))
  await withKey(desktop,local.token)
  await desktop.goto(local.origin+'/')
  await desktop.waitForSelector('#target svg')
  await page.goto(site+'/workspace')
  await settled()
  await check(desktop,false)
  await check(page,true)
  await desktop.close()
  assert.deepEqual(errors,[])
})

// Exercise the actual workspace shell with synthetic machine capabilities.
// The fixture can only look up synthetic names. No portal requests or native actions.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const controller=`
import {quickActions} from '/workspace-actions.js'
import {view} from '/workspace-view.js'
const $=id=>document.getElementById(id)
const state=window.state={account:{id:'owner'},self:'web',destinations:[],pool:{coordinatorId:'mac',machines:[
  {id:'mac',coordinator:true,usage:{cpu:21,memory:61}},
  {id:'member',coordinator:false},{id:'linux',coordinator:false}]},devices:[
  {id:'mac',name:'Studio Mac',accountId:'owner',shared:false,platform:'macos',capabilities:['timer','note','maps','volume','window','browse','launch','open_url'],online:true},
  {id:'linux',name:'Workshop',accountId:'owner',shared:false,platform:'linux',capabilities:['note','timer'],online:true},
  {id:'member',name:'Shared laptop',accountId:'friend',accountName:'Member',shared:true,platform:'macos',capabilities:['timer','launch'],online:true},
  {id:'gone',name:'Sleeping computer',accountId:'owner',shared:false,platform:'windows',capabilities:['launch'],online:false}
]}
state.goals=[{id:'goal2',owner:'web',brief:'Check the Zürich itinerary',state:'active',index:0,steps:[{title:'Open calendar'}]},
  {id:'goal3',owner:'phone',brief:'Other owner private',steps:[]}]
state.schedules=[{id:'schedule1',owner:'web',name:'Résumé reminders',status:'paused',template:{steps:[{title:'Pack documents'}]}},
  {id:'schedule2',owner:'phone',name:'Other owner private',template:{steps:[]}}]
window.visits=[]
window.changes=[]
window.calls=[]
window.submits=0
$('ask').onsubmit=e=>{e.preventDefault();window.submits++}
$('target').onchange=()=>window.changes.push($('target').value)
$('account-name').textContent='alex@example.test'
$('status').textContent='Up to date'
$('desk').hidden=false
$('target').replaceChildren(...state.devices.filter(d=>d.online).map(d=>new Option(d.name,d.id)))
$('pool-picker').append(new Option('My machines','owner'))
const palette=window.palette=quickActions({
  history:()=>({list:()=>[{id:'trip',title:'Afternoon train'},{id:'notes',title:'Workshop'}],
    messages:id=>id==='trip'?[{role:'assistant',text:'Meet at the opera house at 10'}]:[]}),
  visit:(kind,id)=>window.visits.push([kind,id]),
  run:async fn=>fn(),
  task:async(name,data)=>{
    window.calls.push([name,data])
    if(name!=='catalog' || data.target!=='mac') throw new Error('Invalid fixture task.')
    if(window.delay) await new Promise(r=>window.release=r)
    if(window.fail) throw new Error('Offline')
    return {apps:['Studio Editor','Pixel Studio','Example Browser','bad/path','Split then open Mail','<img src=x>'],
      browsers:['Example Browser']}
  },
  go:view.go,status:value=>$('status').textContent=value
})
$('command-palette').onclick=()=>palette.open()
view.render(state,{name:'Alex'})
palette.render(state)
window.ready=true
`
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({viewport:{width:1180,height:790},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(3500)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!=='https://fixture.test')return route.abort()
    if(url.pathname==='/workspace.js')return route.fulfill({contentType:'text/javascript',body:controller})
    if(['/usage-chart.js','/usage-chart.css','/usage-search.js','/agent-files.js','/agent-routing.js','/agent-routing.css','/tmux-card.js','/session-view.js','/chat-rich.js','/chat-rich.css','/work-preview.css','/work-preview.js','/session-view.css','/schedule-time.js','/usage-report.js','/table-data.js','/table-preview.js','/table-preview.css','/note-source.css','/note-source.js','/note-passages.js','/note-library.js','/note-library.css','/note-lines.js','/note-recorder.css','/note-editor.css','/note-recorder.js','/note-editor.js','/note-rich.js'].includes(url.pathname))return route.fulfill({path:'web'+url.pathname})
    const asset=url.pathname==='/'?'workspace.html':url.pathname.slice(1)
    if(!/^(workspace(-[a-z]+)?\.(css|html|js)|inter\.woff2|orb\.png|icon-96\.png)$/.test(asset))return route.abort()
    return route.fulfill({path:fileURLToPath(new URL('../site/public/'+asset,import.meta.url))})
  })
  await page.goto('https://fixture.test')
  await page.waitForFunction(()=>window.ready)
  const search=page.locator('#action-search')
  const options=page.locator('#action-list [role=option]')
  const dialog=page.locator('#quick-actions')
  const chat=page.locator('#text')
  const shortcut=async()=>{await page.keyboard.press('Control+/');await search.waitFor()}
  const choose=async text=>options.filter({hasText:text}).first().click()
  const selected=()=>page.locator('#action-list [aria-selected=true]').textContent()
  await shortcut()
  assert(await search.evaluate(e=>document.activeElement===e))
  assert.equal(await page.locator('#action-machine option').count(),3)
  assert.match(await selected(),/Set a timer/)
  await search.press('ArrowDown')
  assert.match(await selected(),/Save a note/)
  await search.press('ArrowUp')
  assert.match(await selected(),/Set a timer/)
  await search.fill('pixel')
  await options.filter({hasText:'Pixel Studio'}).waitFor()
  assert.equal(await options.count(),1)
  await search.press('Enter')
  assert.equal(await chat.inputValue(),'Open Pixel Studio')
  assert(!await dialog.isVisible())
  assert.equal(await page.evaluate(()=>window.submits),0)
  await page.keyboard.press('Meta+/')
  await search.fill('12 min')
  await search.press('Enter')
  assert.equal(await chat.inputValue(),'Open Pixel Studio')
  await page.getByRole('button',{name:'Add to draft'}).click()
  assert.equal(await chat.inputValue(),'Open Pixel Studio\nSet a 12 minute timer')
  await shortcut()
  await page.selectOption('#action-machine','member')
  await choose('Set a timer')
  await page.getByRole('button',{name:'Return to draft'}).click()
  assert.equal(await page.inputValue('#target'),'mac')
  assert.equal(await chat.inputValue(),'Open Pixel Studio\nSet a 12 minute timer')
  await chat.fill('')
  await shortcut()
  await page.selectOption('#action-machine','member')
  assert.equal(await page.inputValue('#target'),'member')
  assert(!/tmux|Check resources|Save a note|Pixel Studio/.test(await page.innerText('#action-list')))
  await page.selectOption('#action-machine','linux')
  assert(!/tmux|Open an app/.test(await page.innerText('#action-list')))
  await page.selectOption('#action-machine','mac')
  await options.filter({hasText:'Pixel Studio'}).waitFor()
  assert.equal(await dialog.locator('img').count(),0)
  assert(!/bad\/path|Split then/.test(await page.innerText('#action-list')))
  await search.fill('example browser')
  await choose('Browse with Example Browser')
  assert.equal(await chat.inputValue(),'Open Example Browser and go to https://')
  await chat.fill('')
  await shortcut()
  await choose('List tmux sessions')
  assert.equal(await chat.inputValue(),'List tmux sessions')
  await chat.fill('')
  await shortcut()
  await choose('Check resources')
  assert.equal(await chat.inputValue(),'Show machine resources')
  await chat.fill('')
  await shortcut()
  await choose('Schedules')
  assert(await page.locator('#schedules').evaluate(el=>!el.hidden))
  await page.evaluate(()=>{window.delay=true})
  await shortcut()
  await page.waitForFunction(()=>window.release)
  await page.selectOption('#action-machine','member')
  await page.evaluate(()=>window.release())
  await page.waitForTimeout(140)
  assert(!/Pixel Studio/.test(await page.innerText('#action-list')))
  await search.press('Escape')
  assert(!await dialog.isVisible())
  assert(await page.evaluate(()=>window.calls.every(([name,data])=>name==='catalog' && data.target==='mac')))
  assert.deepEqual(await page.evaluate(()=>window.changes),['member','linux','mac','member'])
  await page.evaluate(()=>{window.delay=false;window.fail=true})
  await page.setViewportSize({width:320,height:600})
  await page.click('#sidebar-toggle')
  await page.click('#command-palette')
  assert(!await page.isVisible('#rail'))
  await page.selectOption('#action-machine','mac')
  await dialog.getByText('Try again').waitFor()
  assert(await search.isVisible())
  await page.evaluate(()=>{window.fail=false})
  await dialog.getByText('Try again').click()
  await options.filter({hasText:'Pixel Studio'}).waitFor()
  await page.addScriptTag({path:'node_modules/axe-core/axe.min.js'})
  const violations=await page.evaluate(async()=>(await axe.run(document.querySelector('#quick-actions'))).violations.map(v=>[v.id,v.nodes[0].failureSummary]))
  assert.deepEqual(violations,[])
  for(const [width,height] of [[320,390],[320,580],[375,810],[760,820],[1150,800]]){
    await page.setViewportSize({width,height})
    assert(await page.evaluate(()=>[...document.querySelectorAll('#quick-actions,.qa-list,.qa-top,.qa-panel')].every(e=>e.clientWidth>0 && e.scrollWidth<=e.clientWidth+1)))
  }
  // Filter already available work without changing the draft or sending
  // anything to a provider or machine. Re-check accessibility on mobile.
  const calls=await page.evaluate(()=>window.calls.length)
  await page.setViewportSize({width:320,height:600})
  await search.fill('other owner')
  assert.equal(await options.count(),0)
  await search.fill('zurich')
  assert.equal(await options.count(),1)
  assert.match(await selected(),/Zürich itinerary/)
  await page.click('.qa-filter[data-scope="chat"]')
  assert.equal(await options.count(),0)
  await search.fill('opera house')
  assert.match(await selected(),/Afternoon train/)
  assert(await page.evaluate(()=>[...document.querySelectorAll('#quick-actions,.qa-list,.qa-top,.qa-filters')].every(e=>e.scrollWidth<=e.clientWidth+1)))
  assert.deepEqual(await page.evaluate(async()=>(await axe.run(document.getElementById('quick-actions'))).violations.map(v=>v.id)),[])
  await page.evaluate(()=>{
    window.result=document.querySelector('#action-list [aria-selected=true]')
    window.palette.sync()
  })
  assert(await page.evaluate(()=>window.result.isConnected))
  assert.equal(await page.evaluate(()=>window.calls.length),calls)
  await search.press('Enter')
  await shortcut()
  await page.click('.qa-filter[data-scope="schedule"]')
  await search.fill('resume')
  assert.match(await selected(),/Résumé reminders/)
  assert.equal(await options.count(),1)
  await search.press('Enter')
  await shortcut()
  await page.click('.qa-filter[data-scope="goal"]')
  await search.fill('calendar')
  assert.equal(await options.count(),1)
  await search.press('Enter')
  assert.deepEqual(await page.evaluate(()=>window.visits),[['chat','trip'],['schedule','schedule1'],['goal','goal2']])
  await shortcut()
  assert.equal(await search.inputValue(),'')
  await page.evaluate(()=>{window.palette.reset()})
  assert(!await dialog.isVisible())
  assert.equal(await options.count(),0)
  await page.keyboard.press('Control+/')
  assert(!await dialog.isVisible())
  assert.equal(await page.evaluate(()=>window.submits),0)
  assert.deepEqual(errors,[])
  console.log('Passed isolated Quick actions shortcuts, catalog isolation, draft protection, accessibility and responsive layouts.')
}finally{await browser.close()}

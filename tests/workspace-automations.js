// A synthetic workspace with an in-memory coordinator. Never connects to a portal or device.
// Run with node tests/workspace-automations.js.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const html=`<!doctype html><html><head><link rel="stylesheet" href="/workspace.css">
<link rel="stylesheet" href="/workspace-automations.css"></head>
<body>
<main class="stage"><p id="status"></p><section class="page" id="goals"></section><section class="page" id="schedules" hidden></section></main>
<script type="module">
import {automations} from '/workspace-automations.js'
const state=window.state={self:'me',goals:[],schedules:[],jobs:[],canThink:true,canAutoRun:true,unattended:['timer','note'],
  devices:[{id:'mac',name:'Studio',platform:'macos',shared:false,online:true,capabilities:['note','timer','maps']},
    {id:'another',name:'Tablet',platform:'android',shared:true,accountName:'Member',online:true,capabilities:['timer','note']}]}
const go=page=>document.querySelectorAll('section').forEach(e=>e.hidden=e.id!==page)
const calls=window.calls=[]
let sequence=0
const goal=(brief,target,mode)=>({id:'g'+(++sequence),brief,target,mode,owner:'me',state:'planned',createdAt:new Date().toISOString(),
  index:0,steps:brief.split('\\n').map((text,i)=>({kind:'action',state:'queued',title:'Action '+(i+1),text,action:i?'timer':'note'}))})
const task=async(kind,data)=>{
  calls.push([kind,data])
  const {op,id}=data
  if(window.fail) throw new Error('Machine offline.')
  if(kind==='outline')return {commands:['Set a 25 minute timer','Note: session'],skipped:1}
  if(kind==='goals'){
    const item=op==='create'?goal(data.brief,data.target,data.mode):state.goals.find(g=>g.id===id)
    if(op==='create') state.goals.unshift(item)
    if(op==='retarget') item.steps[data.index].target=data.target
    if(op==='remove') state.goals=state.goals.filter(g=>g!==item)
    item.state=({start:'active',cancel:'cancelled',accept:'complete',retry:'active',revise:'active'})[op]||item.state
    return {goal:item}
  }
  if(op==='create'){
    const template=structuredClone(state.goals.find(g=>g.id===data.goalId))
    state.schedules=[{...data,owner:'me',id:'s1',status:'active',nextAt:data.firstAt,template,history:[]}]
  }else{
    const s=state.schedules[0]
    if(op==='edit') Object.assign(s,data,{nextAt:data.firstAt})
    if(op==='pause') s.status='paused'
    if(op==='resume') s.status='active'
    if(op==='remove') state.schedules=[]
    if(op==='run'){
      const item=state.goals[0]
      s.history=[{id:item.id,at:s.nextAt,result:'Stopped'}]
      s.lastGoalId=item.id
    }
  }
  return {ok:true}
}
const run=async action=>{try{await action();ui.render(state)}catch(e){status(e.message)}}
const status=message=>document.getElementById('status').textContent=message
const ui=window.ui=automations({task,run,go,status,chatId:()=>'session-id'})
ui.render(state)
</script></body></html>`
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({reducedMotion:'reduce',timezoneId:'Asia/Singapore',viewport:{width:1180,height:810}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(3000)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!=='https://fixture.test') return route.abort()
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:html})
    if(!['workspace.css','workspace-automations.js','workspace-automations.css','inter.woff2'].includes(url.pathname.slice(1))) return route.abort()
    return route.fulfill({path:fileURLToPath(new URL('../site/public'+url.pathname,import.meta.url))})
  })
  await page.goto('https://fixture.test')
  const button=name=>page.getByRole('button',{name,exact:true})
  const submit=()=>page.click('dialog[open] button[type=submit]')
  const last=()=>page.evaluate(()=>window.calls.at(-1))
  const checkWidth=async()=>{
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('body,.page,.auto-dialog,.auto-card,.auto-field')].filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
  }
  await page.click('#new-goal')
  const brief='Note: <img src=x onerror=alert()>\nSet a 25 minute timer'
  await page.fill('#goal-brief',brief)
  await page.evaluate(()=>{window.fail=true})
  await submit()
  await page.waitForSelector('.auto-error:visible')
  assert.equal(await page.inputValue('#goal-brief'),brief)
  await page.evaluate(()=>{window.fail=false})
  await submit()
  assert.deepEqual(await last(),['goals',{op:'create',mode:'routine',brief,target:'mac'}])
  assert.equal(await page.locator('.auto-card img').count(),0)
  assert(await page.isChecked('.auto-card input[type=checkbox]'))
  await button('Change machine').last().click()
  await page.selectOption('#step-machine','another')
  await submit()
  assert.equal(await page.locator('.auto-card input[type=checkbox]').count(),0)
  await button('Start goal').click()
  assert.deepEqual(await last(),['goals',{op:'start',id:'g1',autoRun:false}])
  await button('Stop goal').click()
  await submit()
  assert.equal((await last())[1].op,'cancel')
  await page.evaluate(()=>{
    const goal=structuredClone(window.state.goals[0])
    Object.assign(goal,{state:'planned',id:'g2'})
    delete goal.steps[1].target
    window.state.goals.unshift(goal)
    window.ui.review(goal,{cadence:'weekly',timeZone:'America/New_York',firstAt:'2099-03-04T17:00:00.000Z'})
  })
  assert.equal(await page.inputValue('#schedule-time'),'12:00')
  await page.fill('#schedule-date','2099-03-08')
  await page.fill('#schedule-time','02:30')
  assert(await page.isDisabled('dialog button[type=submit]'),'Nonexistent local time must be rejected')
  await page.fill('#schedule-date','2099-11-01')
  await page.fill('#schedule-time','01:30')
  assert.equal(await page.locator('#schedule-occurrence option').count(),2)
  await page.selectOption('#schedule-occurrence',{index:1})
  await page.selectOption('#schedule-repeat','interval')
  await page.fill('#schedule-minutes','4')
  assert(await page.isDisabled('dialog button[type=submit]'))
  await page.fill('#schedule-minutes','30')
  for(const width of [320,375,768,1180]){
    await page.setViewportSize({width,height:680})
    await checkWidth()
  }
  await submit()
  const [type,schedule]=await last()
  assert.equal(type,'schedules')
  assert.equal(schedule.autoRun,true)
  assert.equal(schedule.timeZone,'America/New_York')
  assert.equal(schedule.minutes,30)
  assert.equal(schedule.firstAt,'2099-11-01T06:30:00.000Z')
  await button('Pause').click()
  await button('Edit').click()
  await page.fill('#schedule-name','Daily test')
  await page.selectOption('#schedule-repeat','daily')
  await submit()
  assert.deepEqual((await last())[1],{op:'edit',id:'s1',name:'Daily test',cadence:'daily',timeZone:schedule.timeZone,firstAt:schedule.firstAt,autoRun:true,minutes:0})
  await button('Resume').click()
  await button('Run now').click()
  await submit()
  if(!await page.isVisible('#schedules .auto-plan[open]')) await page.click('#schedules .auto-plan>summary')
  await button('View run').click()
  assert(await page.isVisible('#goals'))
  await page.evaluate(()=>{
    window.state.goals.push({...window.state.goals[0],id:'x',owner:'other',brief:'not mine'})
    window.state.schedules.push({...window.state.schedules[0],id:'y',owner:'other',name:'not mine'})
    window.ui.render(window.state)
  })
  assert.equal(await page.getByText('not mine').count(),0)
  await page.setViewportSize({width:320,height:550})
  await checkWidth()
  await page.click('#new-goal')
  await page.selectOption('#goal-mode','suggest')
  await page.fill('#goal-brief','Start focus mode.')
  await submit()
  assert.deepEqual(await last(),['outline',{target:'mac',brief:'Start focus mode.',chatId:'session-id'}])
  assert.equal(await page.inputValue('#goal-brief'),'Set a 25 minute timer\nNote: session')
  assert.equal(await page.inputValue('#goal-mode'),'routine')
  await page.selectOption('#goal-mode','write')
  await page.fill('#goal-brief','Draft a short paragraph.')
  await submit()
  assert.equal((await last())[1].target,'me')
  await page.evaluate(()=>{
    const g=window.state.goals[0]
    g.state='review'
    g.steps=[{title:'Final text',kind:'revise',detail:'Example',state:'done'}]
    window.ui.render(window.state)
  })
  await button('Request changes').click()
  await page.fill('#goal-feedback','Make it shorter.')
  await submit()
  assert.equal((await last())[1].op,'revise')
  await page.evaluate(()=>window.ui.reset())
  assert.equal(await page.locator('article, dialog[open]').count(),0)
  assert.deepEqual(errors,[])
  console.log('Passed isolated workflow previews, permissions, times, DST, history, feedback, scope, responsive layout and reset.')
}finally{await browser.close()}

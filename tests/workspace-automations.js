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
window.schedulesPage=()=>go('schedules')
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
    if(op==='skip'){
      if(window.conflict || s.nextAt!==data.expectedNextAt) throw Object.assign(new Error('The schedule changed. Check the times again.'),{status:409})
      Object.assign(s,{skippedSlot:s.nextAt,nextAt:data.expectedFollowingAt})
    }
    if(op==='remove') state.schedules=[]
    if(op==='run'){
      const item={...structuredClone(s.template),id:'r1',owner:'me',state:'active',scheduleId:s.id,scheduleName:s.name}
      state.goals.unshift(item)
      s.history=[{id:item.id,at:s.nextAt,result:'Stale status',manual:true}]
      s.lastGoalId=item.id
    }
  }
  return {ok:true}
}
const run=async action=>{try{await action();if(window.hold) await new Promise(r=>window.resume=r);ui.render(state)}catch(e){status(e.message)}}
const status=message=>document.getElementById('status').textContent=message
const ui=window.ui=automations({task,run,go,status,chatId:()=>'session-id'})
ui.render(state)
</script></body></html>`
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({reducedMotion:'reduce',locale:'en-US',timezoneId:'Asia/Singapore',viewport:{width:1180,height:810}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(3000)
  await page.clock.install()
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!=='https://fixture.test') return route.abort()
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:html})
    if(['/schedule-time.js','/usage-report.js'].includes(url.pathname))
      return route.fulfill({path:fileURLToPath(new URL('../web'+url.pathname,import.meta.url))})
    if(!['workspace.css','workspace-automations.js','workspace-automations.css','inter.woff2'].includes(url.pathname.slice(1))) return route.abort()
    return route.fulfill({path:fileURLToPath(new URL('../site/public'+url.pathname,import.meta.url))})
  })
  await page.goto('https://fixture.test')
  const button=name=>page.getByRole('button',{name,exact:true})
  const submit=()=>page.click('dialog[open] button[type=submit]')
  const last=()=>page.evaluate(()=>window.calls.at(-1))
  const checkWidth=async()=>{
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('body,.page,.auto-dialog,.auto-card,.auto-field,.auto-slots')].filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+1).map(e=>e.className)),[])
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
  const preview=page.getByRole('status')
  const slots=()=>preview.locator('time').evaluateAll(nodes=>nodes.map(n=>n.dateTime))
  const beforePreview=await page.evaluate(()=>window.calls.length)
  assert.deepEqual(await slots(),['2099-03-04T17:00:00.000Z','2099-03-11T16:00:00.000Z','2099-03-18T16:00:00.000Z'])
  assert.match(await preview.innerText(),/America\/New_York.*12:00 PM EST.*Your time · Thu, Mar 5.*1:00 AM.*12:00 PM EDT.*Your time · Thu, Mar 12.*12:00 AM/s)
  await page.selectOption('#schedule-repeat','once')
  await page.selectOption('#schedule-zone','Asia/Singapore')
  assert.deepEqual(await slots(),['2099-03-04T04:00:00.000Z'])
  assert.equal(await preview.locator('li small').count(),0)
  await page.selectOption('#schedule-zone','America/New_York')
  await page.fill('#schedule-date','2099-03-07')
  await page.fill('#schedule-time','02:30')
  await page.selectOption('#schedule-repeat','weekdays')
  assert.deepEqual(await slots(),['2099-03-09T06:30:00.000Z','2099-03-10T06:30:00.000Z','2099-03-11T06:30:00.000Z'])
  await page.selectOption('#schedule-repeat','daily')
  assert.deepEqual(await slots(),['2099-03-07T07:30:00.000Z','2099-03-08T07:30:00.000Z','2099-03-09T06:30:00.000Z'])
  await page.fill('#schedule-date','2099-03-08')
  assert(await page.isDisabled('dialog button[type=submit]'),'Nonexistent local time must be rejected')
  assert.deepEqual(await slots(),[])
  assert.match(await preview.textContent(),/does not exist/)
  await page.fill('#schedule-date','2099-11-01')
  await page.fill('#schedule-time','01:30')
  assert.equal(await page.locator('#schedule-occurrence option').count(),2)
  await page.selectOption('#schedule-repeat','interval')
  await page.fill('#schedule-minutes','4')
  assert(await page.isDisabled('dialog button[type=submit]'))
  assert.deepEqual(await slots(),[])
  await page.fill('#schedule-minutes','30')
  assert.match(await preview.innerText(),/1:30 AM EDT.*1:00 AM EST.*1:30 AM EST/s)
  await page.focus('#schedule-occurrence')
  await page.keyboard.press('s') // Select “Second” with the native picker’s type-ahead.
  assert(await page.isVisible('#schedule-occurrence:focus'))
  assert.deepEqual(await slots(),['2099-11-01T06:30:00.000Z','2099-11-01T07:00:00.000Z','2099-11-01T07:30:00.000Z'])
  assert.equal(await page.evaluate(()=>window.calls.length),beforePreview)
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
  const skip=button('Skip next')
  assert.equal(await skip.count(),0,'Older coordinators cannot skip slots')
  const changeSchedule=changes=>page.evaluate(patch=>{
    window.state.canSkipNext=true
    Object.assign(window.state.schedules[0],patch)
    window.ui.render(window.state)
  },changes)
  await changeSchedule({cadence:'once'})
  assert.equal(await skip.count(),0)
  await changeSchedule({cadence:'interval',nextAt:'2000-01-01T00:00:00.000Z'})
  assert.equal(await skip.count(),0)
  const skipConfirm=button('Skip next run')
  await changeSchedule({nextAt:await page.evaluate(()=>new Date(Date.now()+60000).toISOString())})
  await skip.click()
  await page.clock.fastForward(65000)
  assert(await skipConfirm.isDisabled())
  assert.match(await page.textContent('.auto-error'),/slot is due/)
  await button('Cancel').click()
  assert.equal(await skip.count(),0)
  assert.deepEqual(await last(),['schedules',schedule])
  await changeSchedule({nextAt:schedule.firstAt})
  assert.equal(await skip.count(),1)
  await button('Pause').click()
  assert.equal(await skip.count(),0)
  await button('Edit').click()
  await page.fill('#schedule-name','Daily test')
  await page.selectOption('#schedule-repeat','daily')
  await submit()
  assert.deepEqual((await last())[1],{op:'edit',id:'s1',name:'Daily test',cadence:'daily',timeZone:schedule.timeZone,firstAt:schedule.firstAt,autoRun:true,minutes:0})
  const precise='2099-11-01T06:30:15.125Z'
  await changeSchedule({firstAt:precise,nextAt:precise})
  await button('Edit').click()
  assert.equal((await slots())[0],precise)
  await submit()
  assert.equal((await last())[1].firstAt,precise)
  // The next run falls in the spring gap. Renaming must preserve the original 02:30 anchor.
  await page.evaluate(()=>{
    Object.assign(window.state.schedules[0],{firstAt:'2099-03-07T07:30:00.000Z',nextAt:'2099-03-08T07:30:00.000Z'})
    window.ui.render(window.state)
  })
  await button('Edit').click()
  await page.fill('#schedule-name','Renamed')
  assert.equal(await page.inputValue('#schedule-time'),'03:30')
  assert.deepEqual(await slots(),['2099-03-08T07:30:00.000Z','2099-03-09T06:30:00.000Z','2099-03-10T06:30:00.000Z'])
  await page.fill('#schedule-time','03:45')
  assert.equal((await slots())[1],'2099-03-09T07:45:00.000Z')
  await button('Close').click()
  console.log('Passed local schedule previews for zone conversion, weekdays, DST changes, repeat choices and edit anchors.')
  await button('Resume').click()
  await page.evaluate(()=>window.hold=true)
  await button('Run now').click()
  await submit()
  await page.getByText('Starting run…').waitFor()
  assert.equal(await button('Run now').count(),0)
  await page.evaluate(()=>{window.hold=false;window.resume()})
  const current=page.locator('#schedules .auto-current')
  await current.waitFor()
  const runStatus=()=>current.locator('.auto-pill').textContent()
  assert.equal(await runStatus(),'Running')
  assert.match(await current.textContent(),/Manual run.*Step 1 of 2.*Studio/)
  assert.equal(await button('Run now').count(),0)
  const beforeSkip=await page.evaluate(()=>window.calls.length)
  const expectedNextAt='2099-03-08T07:30:00.000Z',expectedFollowingAt='2099-03-09T06:30:00.000Z'
  await skip.press('Enter')
  assert.match(await page.textContent('dialog'),/in progress is unaffected.*continue.*Daily test.*America\/New_York.*Skip this slot.*3:30 AM EDT.*Following slot.*2:30 AM EDT/s)
  assert.deepEqual(await page.locator('dialog time').evaluateAll(nodes=>nodes.map(n=>n.dateTime)),[expectedNextAt,expectedFollowingAt])
  assert(await page.isVisible('#auto-title:focus'))
  await page.setViewportSize({width:320,height:580})
  await checkWidth()
  await button('Cancel').click()
  assert.equal(await page.evaluate(()=>window.calls.length),beforeSkip)
  await skip.click()
  // A re-anchored cadence can change the following slot while leaving the next one intact.
  await changeSchedule({firstAt:expectedNextAt})
  assert(await skipConfirm.isDisabled())
  assert.match(await page.textContent('.auto-error'),/schedule changed/)
  await button('Cancel').click()
  assert(await page.isVisible('#schedules article[data-id=s1]:focus'))
  await changeSchedule({firstAt:'2099-03-07T07:30:00.000Z'})
  await skip.click()
  await changeSchedule({nextAt:expectedFollowingAt})
  assert(await skipConfirm.isDisabled())
  await button('Cancel').click()
  assert.equal(await page.evaluate(()=>window.calls.length),beforeSkip)
  await changeSchedule({nextAt:expectedNextAt})
  await page.evaluate(()=>window.conflict=true)
  await skip.click()
  await skipConfirm.click()
  assert(await skipConfirm.isDisabled())
  assert.match(await page.textContent('.auto-error'),/schedule changed/)
  await page.evaluate(()=>window.conflict=false)
  await button('Cancel').click()
  assert.equal(await page.evaluate(()=>window.calls.length),beforeSkip+1)
  await skip.click()
  await skipConfirm.click()
  assert.deepEqual(await last(),['schedules',{op:'skip',id:'s1',expectedNextAt,expectedFollowingAt}])
  assert.equal(await page.evaluate(()=>window.calls.length),beforeSkip+2)
  assert.equal(await runStatus(),'Running')
  assert.match(await page.textContent('#schedules'),/Last skipped slot · Mar 8, 2099, 3:30 AM · America\/New_York/)
  assert.equal(await page.locator('#schedules .auto-run').count(),1)
  await checkWidth()
  await page.setViewportSize({width:1180,height:810})
  console.log('Passed opt-in skip review, both DST-aware timestamps, cancel, stale edits, conflict handling and uninterrupted run history.')
  if(!await page.isVisible('#schedules .auto-plan[open]')) await page.click('#schedules .auto-plan>summary')
  assert.equal(await page.locator('#schedules [data-run=r1]').count(),1)
  assert(!/Stale status/.test(await page.textContent('#schedules')))
  await button('Open run').press('Enter')
  assert(await page.isVisible('#goals'))
  assert(await page.isVisible('#goals article[data-id=r1]:focus .auto-plan[open]'))
  await page.evaluate(()=>{
    const {goals,schedules,jobs}=window.state
    Object.assign(schedules[0],{status:'finished',nextAt:'',cadence:'once',lastResult:'Stale status'})
    jobs.push({id:'j1',from:'me',status:'pending'})
    Object.assign(goals[0].steps[0],{jobId:'j1',state:'running'})
    window.ui.render(window.state)
  })
  assert(await page.isVisible('#goals article[data-id=r1]:focus'))
  await page.evaluate(()=>window.schedulesPage())
  assert.equal(await runStatus(),'Waiting for approval')
  assert.equal(await page.textContent('#schedules .auto-bar .auto-pill'),'No future runs')
  assert(!/Stale status|Finished/.test(await page.textContent('#schedules')))
  assert.equal(await button('Run now').count(),0)
  await button('Open run').focus()
  await page.evaluate(()=>{
    window.state.jobs[0].approvedUntil=Date.now()+30000
    window.ui.render(window.state)
  })
  assert.equal(await runStatus(),'Waiting for device')
  assert.equal(await page.textContent('button:focus'),'Open run')
  await page.evaluate(()=>{
    const {goals,schedules}=window.state
    goals[0].state='review'
    goals[0].mode='write'
    Object.assign(schedules[0],{status:'active',nextAt:'2099-11-02T06:30:00.000Z',cadence:'daily'})
    window.ui.render(window.state)
  })
  assert.equal(await runStatus(),'Ready for review')
  assert.equal(await page.textContent('button:focus'),'Review run')
  assert.equal(await button('Review run').count(),1)
  const count=await page.evaluate(()=>window.calls.length)
  await button('Run now').click()
  // An earlier draft may have been reopened in another browser. No overlapping runs.
  await page.evaluate(()=>{
    const {goals,schedules}=window.state
    const old=structuredClone(goals[0])
    Object.assign(old,{id:'r0',state:'blocked',createdAt:'2099-10-29T07:30:00.000Z'})
    old.steps=[{kind:'revise',title:'Revise draft',state:'blocked',detail:'Offline'}]
    // A linked run can be beyond the first page of results.
    for(let n=0;n<15;n++) goals.push({...goals[1],id:'prior-'+n,state:'complete'})
    goals.push(old)
    schedules[0].history.push({id:'r0',at:old.createdAt,scheduledAt:'2099-10-29T06:30:00.000Z',skippedAt:'2099-10-30T06:30:00.000Z',result:'Complete'})
    window.ui.render(window.state)
  })
  assert(await page.isDisabled('dialog button[type=submit]'))
  assert.match(await page.textContent('.auto-error'),/schedule changed/)
  await button('Cancel').click()
  assert(await page.isVisible('#schedules article[data-id=s1]:focus'))
  assert.equal(await page.evaluate(()=>window.calls.length),count)
  assert.equal(await runStatus(),'Needs attention')
  assert.match(await current.textContent(),/Revise draft.*retry or stop.*Scheduled for.*Skipped.*unfinished/)
  assert.equal(await button('Run now').count(),0)
  assert.equal(await page.locator('#schedules [data-run=r0]').count(),1)
  assert.equal(await page.locator('#schedules [data-run=r1]').count(),1)
  for(const width of [320,375,768,1180]){
    await page.setViewportSize({width,height:680})
    await checkWidth()
  }
  await button('Open run').press('Enter')
  assert(await page.isVisible('#goals article[data-id=r0]:focus .auto-plan[open]'))
  await page.evaluate(()=>{
    window.state.goals.find(g=>g.id==='r0').state='complete'
    window.state.goals[0].state='cancelled'
    window.ui.render(window.state)
    window.schedulesPage()
  })
  assert.equal(await runStatus(),'Stopped')
  assert.equal(await button('Run now').count(),1)
  assert.match(await page.textContent('#schedules .auto-plan'),/Scheduled for.*Skipped.*unfinished/)
  await button('View run').press('Enter')
  assert(await page.isVisible('#goals article[data-id=r0]:focus'))
  console.log('Passed schedule cadence, waiting, review, blocked older draft, skipped times, overlap protection and run focus.')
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

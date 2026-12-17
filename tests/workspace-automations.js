// A synthetic workspace with an in-memory coordinator. Never connects to a portal or device.
// Run with node tests/workspace-automations.js.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const html=`<!doctype html><html><head><link rel="stylesheet" href="/workspace.css">
<link rel="stylesheet" href="/workflows.css">
<link rel="stylesheet" href="/workspace-automations.css"></head>
<body>
<main class="stage"><p id="status"></p><section class="page" id="goals"></section><section class="page" id="schedules" hidden></section></main>
<script type="module">
import {automations} from '/workspace-automations.js'
const state=window.state={self:'me',account:{role:'owner',id:'owner'},goals:[],schedules:[],chatSessions:[],
  agent:{name:'Example',enabled:true,canSchedule:true,canConfigure:true,revision:'v1'},
  workflows:[{id:'wf1',name:'Research',prompt:'Prepare a report.',version:1}],
  devices:[{id:'mac',name:'Studio',platform:'macos',accountId:'owner',shared:false,online:true,capabilities:['note','timer','maps']},
    {id:'workstation',name:'Workstation',platform:'linux',accountId:'owner',shared:false,online:true,capabilities:['note']},
    {id:'another',name:'Tablet',platform:'windows',shared:true,accountName:'Member',online:true,capabilities:['timer','note']}]}
const go=page=>document.querySelectorAll('section').forEach(e=>e.hidden=e.id!==page)
window.schedulesPage=()=>go('schedules')
const calls=window.calls=[]
let sequence=0
const goal=(brief,target)=>({id:'g'+(++sequence),brief,target,mode:'agent',owner:'me',state:'active',createdAt:new Date().toISOString(),
  chatId:'c1',turnId:'t1',index:0,steps:[{kind:'agent',state:'active',title:'Agent',detail:'Preparing a report.'}]})
const task=async(kind,data)=>{
  if(kind==='agent' && data.op==='goalProviders'){
    if(window.discoveryError) throw Error('Machine offline.')
    if(data.target==='workstation')
      return {providers:[{id:'local',name:'Studio model',external:false}],defaultProvider:'local',revision:'second-v1'}
    return {providers:window.noProviders?[]:[{id:'example',name:'Example',external:false},{id:'external',name:'External <img>',external:true}],
      defaultProvider:'example',revision:'machine-v1'}
  }
  calls.push([kind,data])
  const {op,id}=data
  if(window.fail) throw new Error('Machine offline.')
  if(kind==='goals'){
    const item=op==='createAgent'?goal(data.brief,data.target):state.goals.find(g=>g.id===id)
    if(op==='createAgent') state.goals.unshift(item)
    if(op==='remove') state.goals=state.goals.filter(g=>g!==item)
    if(op==='cancel') item.state='cancelled'
    return {goal:item}
  }
  if(op==='createAgent'){
    const template={mode:'agent',brief:data.prompt,target:data.target,agent:structuredClone(state.agent)}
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
      state.chatSessions=[{scheduleId:s.id,chatId:'c2',turnId:'r1',state:'running',agent:{}}]
      s.history=[{id:'r1',chatId:'c2',at:s.nextAt,result:'Stale status',manual:true}]
      s.lastGoalId='r1'
    }
  }
  return {ok:true}
}
const run=async action=>{try{await action();if(window.hold) await new Promise(r=>window.resume=r);ui.render(state)}catch(e){status(e.message)}}
const status=message=>document.getElementById('status').textContent=message
const ui=window.ui=automations({task,run,go,status,openScheduled:ref=>window.opened=ref})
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
    if(['/sidebar.js','/icons.js','/agent-routing.js','/workflows.css','/workflows.js','/workflow-plan.js','/diagram-export.js','/diagram.js','/schedule-time.js','/usage-report.js'].includes(url.pathname))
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
  await page.evaluate(()=>{window.discoveryError=true})
  await page.click('#new-goal')
  const provider=page.locator('#goal-provider')
  assert(await provider.isDisabled())
  assert(await button('Start goal').isDisabled())
  await page.fill('#goal-brief','Draft')
  assert(await button('Start goal').isDisabled())
  await page.evaluate(()=>{window.discoveryError=false;window.noProviders=true})
  await button('Try again').click()
  assert.match(await page.innerText('#goal-disclosure'),/Set up a provider/)
  assert(await button('Start goal').isDisabled())
  await page.evaluate(()=>window.noProviders=false)
  await button('Try again').click()
  assert.equal(await page.inputValue('#goal-brief'),'Draft')
  assert.equal(await provider.inputValue(),'')
  assert(await button('Start goal').isEnabled())
  await provider.selectOption('external')
  assert.match(await page.innerText('#goal-disclosure'),/External <img>.*Charges/)
  assert.equal(await page.locator('dialog img').count(),0)
  await page.selectOption('#goal-device','workstation')
  assert.equal(await provider.inputValue(),'')
  assert.equal(await provider.locator('option:checked').innerText(),'Machine default · Studio model')
  assert.match(await page.innerText('#goal-disclosure'),/^Studio model/)
  assert.doesNotMatch(await page.innerText('#goal-disclosure'),/External|Charges/)
  await page.selectOption('#goal-device','mac')
  assert.match(await page.innerText('#goal-disclosure'),/External <img>.*Charges/)
  await page.evaluate(()=>window.ui.render(window.state))
  assert.equal(await provider.inputValue(),'external')
  await page.fill('#goal-brief','')
  assert.equal(await page.inputValue('#goal-device'),'mac')
  assert.deepEqual(await page.locator('#goal-device option').evaluateAll(rows=>rows.map(row=>row.value)),['mac','workstation'])
  await page.getByLabel('Add workflow').selectOption('0')
  assert.equal(await page.inputValue('#goal-brief'),'Prepare a report.')
  assert.equal(await page.evaluate(()=>window.calls.length),0)
  const brief='Note: <img src=x onerror=alert()>\nSet a 25 minute timer'
  await page.fill('#goal-brief',brief)
  await page.evaluate(()=>{window.fail=true})
  await submit()
  await page.waitForSelector('.auto-error:visible')
  assert.equal(await page.inputValue('#goal-brief'),brief)
  const first=await last()
  assert.match(first[1].requestId,/^[0-9a-f-]{36}$/)
  assert.deepEqual(first,['goals',{op:'createAgent',brief,target:'mac',requestId:first[1].requestId,revision:'v1',provider:'external',providerRevision:'machine-v1'}])
  await page.evaluate(()=>{window.fail=false})
  await submit()
  assert.deepEqual(await last(),first)
  assert.equal(await page.locator('.auto-card img').count(),0)
  await button('View chat').click()
  assert.deepEqual(await page.evaluate(()=>window.opened),{id:'c1',turnId:'t1',agentGoalId:'g1'})
  await button('Schedule again').click()
  assert.equal(await page.inputValue('#schedule-prompt'),brief)
  await button('Close').click()
  await button('Stop goal').click()
  await submit()
  assert.equal((await last())[1].op,'cancel')
  await button('Delete').click()
  await submit()
  assert.equal((await last())[1].op,'remove')
  await page.evaluate(()=>window.schedulesPage())
  await button('New schedule').click()
  await page.getByLabel('Add workflow').selectOption('0')
  assert.equal(await page.inputValue('#schedule-prompt'),'Prepare a report.')
  assert.equal(await page.inputValue('#schedule-target'),'mac')
  assert(await page.locator('dialog form').evaluate(form=>form.checkValidity()))
  await button('Close').click()
  await page.evaluate(()=>{
    const goal={owner:'me',mode:'routine',id:'g2',target:'mac',brief:'Review machine availability'}
    window.ui.review(goal,{cadence:'weekly',timeZone:'America/New_York',firstAt:'2099-03-04T17:00:00.000Z'})
  })
  assert.equal(await page.inputValue('#schedule-time'),'12:00')
  const preview=page.locator('.auto-preview[role=status]')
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
  assert.equal(schedule.name,'Review machine availability')
  assert.equal(schedule.prompt,schedule.name)
  assert.equal(schedule.op,'createAgent')
  assert.equal(schedule.consent,true)
  assert.equal(schedule.revision,'v1')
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
  assert.deepEqual((await last())[1],{op:'edit',id:'s1',name:'Daily test',cadence:'daily',timeZone:schedule.timeZone,firstAt:schedule.firstAt,revision:'v1',consent:true,useDevicePolicy:true,minutes:0})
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
  assert.match(await current.textContent(),/Manual run.*Open the chat/)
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
  assert.equal(await page.locator('#schedules [data-run=r1]').count(),2)
  assert(!/Stale status/.test(await page.textContent('#schedules')))
  await current.locator('[data-run]').press('Enter')
  assert.deepEqual(await page.evaluate(()=>window.opened),{id:'c2',turnId:'r1',scheduleId:'s1'})
  const setTurn=patch=>page.evaluate(patch=>{
    Object.assign(window.state.chatSessions[0],patch)
    window.ui.render(window.state)
  },patch)
  await setTurn({state:'waiting',agent:{pending:true}})
  assert.equal(await runStatus(),'Waiting for review')
  assert.equal(await button('Run now').count(),0)
  await setTurn({state:'complete',agent:{}})
  assert.equal(await runStatus(),'Complete')
  await button('Run now').click()
  await setTurn({state:'running'})
  assert(await page.isDisabled('dialog button[type=submit]'))
  await button('Close').click()
  await page.evaluate(()=>window.ui.review({owner:'me',brief:'Editable draft',mode:'routine',provider:'retired'}))
  assert.equal(await page.inputValue('#goal-brief'),'Editable draft')
  assert.equal(await provider.inputValue(),'retired')
  assert(await button('Start goal').isDisabled())
  await provider.selectOption('')
  assert(await button('Start goal').isEnabled())
  await page.evaluate(()=>{window.state.agent.revision='v2';window.ui.render(window.state)})
  assert(await button('Start goal').isDisabled())
  assert.match(await page.textContent('.auto-error'),/settings changed/)
  await page.evaluate(()=>{window.state.account.role='member';window.ui.render(window.state)})
  assert.equal(await page.locator('dialog[open], article, #new-goal, #new-schedule').count(),0)
  await page.evaluate(()=>window.ui.reset())
  assert.deepEqual(errors,[])
  console.log('Passed prompt-first workflows, goal and chat links, exact retry, schedule history, stale permissions and scope.')
}finally{await browser.close()}

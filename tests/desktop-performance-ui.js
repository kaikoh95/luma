// Deterministic workload with a simulated clock, in-memory requests and native
// bridge stubs. No live coordinator, system clipboard, model or screen access.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'

const origin='http://127.0.0.1:19382'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
async function open(native){
  const page=await browser.newPage({offline:true,viewport:{width:1160,height:800},reducedMotion:'reduce',serviceWorkers:'block'})
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)||'index.html'
    if(url.origin!==origin || !/^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({path:'web/'+name})
  })
  await page.clock.install({time:new Date('2026-01-02T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-01-02T10:00:01Z'))
  await page.addInitScript(native=>{
    const items=(n,f)=>Array.from({length:n},(_,i)=>f(i))
    const now=new Date().toISOString()
    const chats=items(35,i=>({
      id:'c'+i,title:'Chat '+i,target:'mac',
      items:items(60,j=>({text:'Turn '+i+' / '+j,reply:'Result '+j+' · '+'word '.repeat(60),phase:'complete',
        received:true,target:'mac',assigned:'mac',turnId:'t'+i+'-'+j}))
    }))
    const sessions=chats.map((chat,i)=>{
      const msg=chat.items.at(-1)
      if(native && i<=12){
        msg.phase='running'
        delete msg.received
        delete msg.reply
        if(!i) msg.agent={provider:'Fixture',autoSteps:true,steps:items(31,j=>({state:'done',title:'Step '+j})),files:[]}
      }
      return {chatId:chat.id,turnId:msg.turnId,state:msg.phase,target:'mac',agent:msg.agent}
    })
    localStorage.setItem('chats',JSON.stringify(chats))
    const data={
      self:'mac',account:{id:'owner',name:'Fixture'},profile:{intelligence:true,autoClip:true},clipSync:true,
      clips:items(50,i=>({id:'clip'+i,kind:'text',text:'needle '+i+' '+('x'.repeat(890)),from:'mac',createdAt:now})),
      jobs:items(100,i=>({id:'j'+i,action:'note',target:'mac',from:'mac',createdAt:now,summary:'Note '+i,status:'done'})),
      timers:[],goals:[],schedules:[],notes:[],accounts:[],managedDevices:[],shares:[],addresses:[],
      devices:[{id:'mac',name:'Fixture Mac',platform:'macos',online:true,capabilities:['note','timer']}],
      metrics:{sessions:chats.map(chat=>({id:chat.id,here:true,calls:2,input:20,updatedAt:now}))},
      pool:{machines:[{id:'mac',status:'ready',series:[]}],offers:[],reserve:{cpu:15,memory:15,disk:15}},
      chatSessions:sessions,agent:{enabled:true,name:'Fixture',tools:[],maxSteps:12},
      appCatalog:{apps:items(1000,i=>'App '+i)},canThink:true,unattended:['note','timer']
    }
    const metrics={reads:0,writes:0,inFlight:0,peak:0,turns:0,waiting:0,maxWaiting:0,clips:[],timers:[],posts:0}
    const run=window.fixture={data,metrics,hidden:false}
    Object.defineProperty(document,'hidden',{get:()=>run.hidden})
    const write=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){if(k==='chats') metrics.writes++;return write.call(this,k,v)}
    if(native) window.webkit={messageHandlers:{
      lumaClipboard:{postMessage:msg=>metrics.clips.push(msg)},
      lumaTimer:{postMessage:msg=>metrics.timers.push(msg)}
    }}
    window.fetch=async(path,init)=>{
      if(path==='/v1/state'){
        metrics.peak=Math.max(metrics.peak,++metrics.inFlight)
        data.pool.machines[0].series=[++metrics.reads,42]
        const reply=Response.json(data)
        if(run.block) await new Promise(resolve=>{run.release=resolve})
        metrics.inFlight--
        if(run.fail) throw Error('Synthetic connection interruption')
        return reply
      }
      const body=JSON.parse(init.body)
      if(path==='/v1/sessions' && body.op==='status'){
        metrics.turns++
        metrics.maxWaiting=Math.max(metrics.maxWaiting,++metrics.waiting)
        const session=sessions.find(s=>s.turnId===body.turnId && s.chatId===body.chatId)
        await new Promise(resolve=>setTimeout(resolve,5))
        metrics.waiting--
        return Response.json({session,result:{reply:'Recovered '+session.chatId}})
      }
      if(path==='/v1/clipboard' && body.text==='Synthetic event'){
        metrics.posts++
        data.clips.unshift({...data.clips[0],id:'fresh'+metrics.posts,text:'needle fresh'})
        data.clips.pop()
        return Response.json({ok:true})
      }
      throw Error('Unexpected operation')
    }
    run.observe=()=>{
      const areas=['content','recents','devices','target-menu','quick','alerts','privacy']
      run.mutations=0
      const obs=new MutationObserver(changes=>run.mutations+=changes.length)
      for(const id of areas) obs.observe(document.getElementById(id),{childList:true,subtree:true,characterData:true})
      run.disconnect=()=>obs.disconnect()
    }
    run.hide=value=>{
      run.hidden=value
      document.dispatchEvent(new Event('visibilitychange'))
    }
  },native)
  await page.goto(origin+'/#token=fixture')
  assert.equal(await page.locator('#recents button').count(),35)
  return page
}
async function usageTimeline(){
  const page=await open(false)
  const tick=()=>page.clock.runFor(2100)
  const chart=page.locator('#usage-chart')
  const slider=chart.getByRole('slider')
  await page.evaluate(()=>document.querySelector('aside [data-do="usage"]').click())
  assert.equal(await page.locator('.usage-row').count(),35)
  assert.ok(await chart.isHidden(),'Older coordinators retain totals and the session log')
  await page.evaluate(()=>{
    const m=fixture.data.metrics
    m.total={requests:7,input:620,output:15,calls:5,external:2,cost:0.00016,unpriced:1}
    m.timeline={today:'2026-01-02',since:'2025-12-19',days:[
      {date:'2025-12-31',requests:3,calls:2,measured:1,input:420,output:10,external:1,cost:0.00016},
      {date:'2026-01-01',requests:2,calls:1,failed:1,missingUsage:1,external:1,unpriced:1},
      {date:'2026-01-02',requests:2,calls:2,measured:2,input:200,output:5}
    ]}
  })
  await tick()
  assert.ok(await chart.isVisible())
  assert.ok(await chart.locator('[data-period="7"][aria-pressed="true"]').count())
  assert.ok(await chart.locator('[data-metric="tokens"][aria-pressed="true"]').count())
  assert.ok(await slider.getAttribute('aria-valuetext'))
  assert.ok(await slider.getAttribute('aria-label') || await slider.getAttribute('aria-labelledby'))
  await page.setViewportSize({width:320,height:740})
  await chart.locator('[data-period="30"]').press('Enter')
  await chart.locator('[data-metric="cost"]').press('Space')
  await slider.focus()
  await page.keyboard.press('ArrowLeft')
  assert.ok(await chart.locator('[data-selected][data-date="2026-01-01"]').count())
  assert.match(await slider.getAttribute('aria-valuetext'),/unknown/i)
  assert.ok(await page.evaluate(()=>['#content','#usage-chart'].every(selector=>{
    const el=document.querySelector(selector)
    return el.scrollWidth<=el.clientWidth+1
  })))
  await page.evaluate(()=>{
    fixture.host=document.querySelector('#usage-chart')
    fixture.slider=document.activeElement
    fixture.observe()
  })
  const reads=await page.evaluate(()=>fixture.metrics.reads)
  await tick()
  assert.equal(await page.evaluate(()=>fixture.metrics.reads),reads+1)
  assert.equal(await page.evaluate(()=>fixture.mutations),0,'Unrelated polls leave Usage untouched')
  await page.evaluate(()=>{
    fixture.disconnect()
    fixture.data.metrics.sessions[0].input++
    fixture.data.metrics.total.input++
  })
  await tick()
  assert.ok(await page.evaluate(()=>document.activeElement===fixture.slider && fixture.host.isConnected))
  await page.evaluate(()=>{
    fixture.row=document.querySelector('.usage-row')
    fixture.row.open=true
    fixture.data.metrics.timeline.days.at(-1).cost=0.02
  })
  await tick()
  assert.ok(await page.evaluate(()=>fixture.host.isConnected && fixture.row.isConnected && fixture.row.open &&
    document.activeElement===document.querySelector('#usage-chart [role="slider"]')))
  assert.ok(await chart.locator('[data-selected][data-date="2026-01-01"]').count())
  assert.ok(await chart.locator('[data-period="30"][aria-pressed="true"]').count())
  assert.ok(await chart.locator('[data-metric="cost"][aria-pressed="true"]').count())
  await page.keyboard.press('End')
  assert.ok(await chart.locator('[data-selected][data-date="2026-01-02"]').count())
  await page.evaluate(()=>{delete fixture.data.metrics.timeline})
  await tick()
  assert.ok(await chart.isHidden())
  assert.equal(await chart.locator('button,[role="slider"]').count(),0)
  assert.ok(await page.isVisible('.usage-summary'))
  await page.close()
  console.log('PASS Desktop usage · sparse UTC days, no extra polls, keyboard, 320px fit, stable focus and session disclosures')
}

async function scheduledRuns(){
  const page=await open(true)
  const go=name=>page.evaluate(name=>document.querySelector('nav [data-do="'+name+'"]').click(),name)
  const tick=()=>page.clock.runFor(2100)
  await page.evaluate(()=>{
    const {data}=fixture
    const stamp=delta=>new Date(Date.now()+delta*60000).toISOString()
    data.devices.push({id:'phone',name:'Studio phone',platform:'ios',online:false,capabilities:['note']})
    const create=(id,status,state,target='mac')=>{
      const step={kind:'action',action:'note',title:'Save '+id,state:state==='active'?'running':state}
      const goal={scheduleId:id,scheduleName:id+' schedule',createdAt:stamp(-10),state,owner:'mac',target,
        brief:'Test '+id,id:'run-'+id,index:['active','blocked'].includes(state)?0:1,steps:[step],mode:'routine'}
      const entry={id:goal.id,at:goal.createdAt,result:'Running · 0 of 1'}
      const schedule={id,status,name:goal.scheduleName,owner:'mac',lastGoalId:goal.id,history:[entry],
        template:{mode:'routine',target,steps:[{...step}]},cadence:status==='finished'?'once':'daily',
        nextAt:status==='finished'?'':stamp(90),timeZone:'UTC'}
      data.goals.push(goal)
      data.schedules.push(schedule)
      return {step,goal,schedule,entry}
    }
    const phone=create('remote','finished','active','phone')
    phone.step.jobId='j0'
    phone.entry.scheduledAt=stamp(-19)
    Object.assign(data.jobs[0],{status:'pending',target:'phone'})
    const blocked=create('missed','active','blocked')
    blocked.entry.skippedAt=stamp(-2)
    blocked.step.detail='Check network <em>before retrying</em>'
    const earlier=create('reopened','paused','active')
    earlier.entry.manual=true
    earlier.schedule.lastGoalId='newer'
    earlier.schedule.history.unshift({id:'newer',at:stamp(-3),result:'Complete'})
    data.goals.unshift({...earlier.goal,id:'newer',state:'complete',index:1})
    create('closed','finished','complete')
    for(let i=0;i<5;i++) create('draft'+i,'active','review')
  })
  await tick()
  await go('schedules')
  const remote=page.locator('#schedule-remote'),missed=page.locator('#schedule-missed')
  const state=card=>card.locator('.run-state').innerText()
  assert.equal(await state(remote),'Waiting for device')
  assert.match(await remote.innerText(),/Studio phone is offline/)
  assert.match(await remote.innerText(),/Scheduled for/)
  assert.match(await remote.innerText(),/No future runs/)
  assert.equal(await remote.locator('[data-do=sched-run]').count(),0)
  assert.equal(await state(missed),'Needs attention')
  assert.match(await missed.innerText(),/Skipped .*while this run was unfinished/)
  assert.equal(await missed.locator('em').count(),0)
  assert.equal(await missed.locator('[data-do=sched-run]').count(),0)
  assert.equal(await page.locator('#open-run-reopened').getAttribute('data-id'),'run-reopened')
  assert.match(await page.locator('#schedule-reopened').innerText(),/Started manually/)
  assert.equal(await page.locator('#schedule-reopened [data-do=sched-run]').count(),0)
  assert.equal(await page.locator('#schedule-closed [data-do=sched-run]').count(),1)
  await page.evaluate(()=>{
    fixture.card=document.querySelector('#schedule-missed')
    fixture.card.querySelector('details').open=true
    document.querySelector('#open-run-remote').focus()
    fixture.data.devices[1].online=true
    fixture.data.goals=fixture.data.goals.filter(g=>g.id!=='run-closed')
    fixture.data.schedules.find(s=>s.id==='closed').history[0].result='Complete'
  })
  await tick()
  assert.equal(await state(remote),'Waiting for approval')
  assert.match(await page.locator('#schedule-closed').innerText(),/goal is no longer available/)
  assert.equal(await page.locator('#schedule-closed [data-do=sched-view]').count(),0)
  assert.ok(await page.evaluate(()=>fixture.card.isConnected && fixture.card.querySelector('details').open &&
    document.activeElement.id==='open-run-remote'))
  await page.evaluate(()=>{fixture.data.jobs[0].status='running'})
  await tick()
  assert.equal(await state(remote),'Awaiting receipt')
  await page.evaluate(()=>{
    const {data}=fixture
    const g=data.goals.find(g=>g.id==='run-remote')
    data.jobs[0].status='done'
    g.state='review'
    g.steps[0].state='done'
    g.index=1
  })
  await tick()
  assert.equal(await state(remote),'Ready for review')
  assert.equal(await remote.locator('[data-do=sched-run]').count(),1)
  await page.evaluate(()=>document.querySelector('#open-run-remote').click())
  assert.equal(await page.evaluate(()=>document.activeElement.id),'goal-run-remote')
  assert.ok(await page.locator('#goal-run-remote [data-do=g-accept]').count())
  await go('activity')
  assert.equal(await page.locator('#scheduled-work .scheduled-link').count(),8)
  assert.equal(await page.locator('#scheduled-next [data-id=missed]').count(),0)
  assert.ok(await page.locator('#scheduled-work details').count())
  await page.evaluate(()=>{
    fixture.monitor=document.querySelector('#work-panel .live-sessions')
    document.querySelector('#scheduled-work details').open=true
    document.querySelector('#scheduled-link-run-missed').focus()
    fixture.data.goals.find(g=>g.id==='run-missed').state='active'
  })
  await tick()
  assert.ok(await page.evaluate(()=>fixture.monitor.isConnected && document.querySelector('#scheduled-work details').open &&
    document.activeElement.id==='scheduled-link-run-missed'))
  await page.setViewportSize({width:330,height:698})
  const fits=()=>page.evaluate(()=>document.querySelector('#content').scrollWidth<=document.querySelector('#content').clientWidth+1)
  assert.ok(await fits(),'Scheduled dashboard fits narrow screens')
  await page.evaluate(()=>document.querySelector('#scheduled-next [data-id=missed]').click())
  assert.equal(await page.evaluate(()=>document.activeElement.id),'schedule-missed')
  assert.ok(await fits(),'Scheduled run details fit narrow screens')
  await page.evaluate(()=>{
    document.querySelector('#schedule-reopened details').open=true
    document.querySelector('#schedule-reopened .run-entry [data-do=sched-view]').click()
  })
  assert.equal(await page.evaluate(()=>document.activeElement.id),'goal-newer')
  await page.close()
  console.log('PASS Desktop schedules · offline recovery, active and reopened runs, blocked slots, catch-up, history, focus and dashboard links')
}
try{
  await usageTimeline()
  await scheduledRuns()
  const page=await open(true)
  const stats=()=>page.evaluate(()=>fixture.metrics)
  await page.evaluate(()=>{
    document.querySelector('#recents button').click()
    const input=document.querySelector('#input')
    input.value='keep this draft'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    input.focus()
    input.setSelectionRange(2,6,'backward')
    document.querySelector('.agent-trace details').open=true
    fixture.answer=document.querySelector('.answer')
    fixture.last=document.querySelector('.chat-turn:last-child .answer')
    document.querySelector('#content').scrollTop=80
    fixture.observe()
  })
  await page.clock.runFor(6100)
  assert.equal((await stats()).reads,4,'Initial read and three foreground polls')
  assert.equal((await stats()).writes,0,'Unchanged sessions never rewrite the transcript')
  assert.equal(await page.evaluate(()=>fixture.mutations),0,'Pool changes must leave all chat regions untouched')
  await page.evaluate(()=>{
    fixture.disconnect()
    const {data}=fixture
    data.chatSessions[0].agent.steps.push({state:'running',title:'Checking the latest change'})
    for(const s of data.chatSessions.slice(1,13)) s.state='complete'
    data.metrics.sessions[0].input=99
    data.jobs[0].status='pending'
    data.assistance={session:{name:'Test device',id:'request',active:false,until:Date.now()+8000}}
  })
  await page.clock.runFor(2100)
  assert.deepEqual(await page.evaluate(()=>[
    fixture.answer===document.querySelector('.answer'),fixture.last.isConnected,
    document.querySelector('.agent-trace details').open,document.querySelector('#content').scrollTop,
    document.activeElement.id,document.activeElement.selectionStart,document.activeElement.selectionEnd,
    document.activeElement.selectionDirection
  ]),[true,false,true,80,'input',2,6,'backward'])
  assert.match(await page.locator('.agent-trace').innerText(),/Checking the latest change/)
  assert.match(await page.locator('.agent-trace').innerText(),/Auto · 32 steps/)
  assert.match(await page.locator('.meter').innerText(),/99 tokens/)
  assert.match(await page.locator('#live-assist').innerText(),/Test device/)
  assert.equal(await page.locator('#count').innerText(),'1')
  const batch=await stats()
  assert.equal(batch.turns,12)
  assert.ok(batch.maxWaiting>0 && batch.maxWaiting<=4)
  assert.ok(batch.writes<=2,'Persist the summary and one batch of replies')
  assert.ok(await page.evaluate(()=>JSON.parse(localStorage.chats).slice(1,13).every(c=>c.items.at(-1).reply==='Recovered '+c.id)))
  await page.evaluate(()=>{
    document.querySelector('[data-do=clipboard]').click()
    const search=document.querySelector('#search')
    search.focus()
    search.value='needle'
    search.dispatchEvent(new Event('input',{bubbles:true}))
    search.setSelectionRange(1,4,'backward')
    search.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))
    fixture.selected=search.getAttribute('aria-activedescendant')
    fixture.search=search
    fixture.row=document.getElementById(fixture.selected)
    fixture.block=true
    fixture.hide(true)
  })
  await page.clock.runFor(4500)
  await page.evaluate(()=>{
    for(let i=0;i<12;i++) dispatchEvent(new Event('focus'))
    for(let i=0;i<3;i++) dispatchEvent(new CustomEvent('lumaClipboard',{detail:{text:'Synthetic event'}}))
  })
  assert.equal((await stats()).reads,batch.reads+1)
  assert.equal((await stats()).posts,3,'Each native capture is posted once')
  await page.evaluate(()=>{
    fixture.data.timers=[{id:'T1',endsAt:Date.now()+65000}]
    fixture.data.assistance={}
    fixture.block=false
    fixture.release()
  })
  await page.clock.runFor(60)
  const merged=await stats()
  assert.equal(merged.reads,batch.reads+2,'One fresh state after mutation')
  assert.equal(merged.peak,1,'No overlapping state reads')
  assert.equal(merged.timers.length,1)
  assert.equal(await page.locator('.clip-entry').count(),50)
  assert.match(await page.locator('.clip-entry').first().innerText(),/needle fresh/)
  assert.equal(await page.locator('#live-assist').innerText(),'')
  assert.ok(await page.evaluate(()=>{
    const input=fixture.search
    return document.activeElement===input && input.selectionStart===1 && input.selectionEnd===4 &&
      input.selectionDirection==='backward' && input.getAttribute('aria-activedescendant')===fixture.selected &&
      fixture.row===document.querySelector('.clip-entry.highlight')
  }),'Search selection, highlight and row survived a remote insert')
  const beforeTick=await page.locator('#alerts time').innerText()
  await page.clock.runFor(1100)
  assert.notEqual(await page.locator('#alerts time').innerText(),beforeTick,'Native countdown keeps ticking while hidden')
  await page.evaluate(()=>{fixture.data.timers=[];fixture.data.profile.autoClip=false})
  await page.clock.runFor(2100)
  assert.deepEqual((await stats()).timers[1],{id:'T1',cancel:true})
  assert.deepEqual((await stats()).clips,[{enabled:true,media:false},{enabled:false,media:false}])
  assert.equal((await stats()).turns,12)
  await page.evaluate(()=>{fixture.data.clipSync=false;fixture.data.clips=[];fixture.hide(false)})
  await page.clock.runFor(30)
  assert.equal(await page.locator('#search').count(),0)
  assert.match(await page.locator('#content').innerText(),/Shared history is off/)
  await page.close()

  const busy=await open(true)
  await busy.evaluate(()=>{
    document.querySelector('[data-do=activity]').click()
    document.querySelector('#work-panel details').open=true
    document.querySelector('#live-c7').focus()
    fixture.job=document.querySelector('.job')
    fixture.live=document.querySelector('#live-c7')
  })
  assert.equal(await busy.locator('#work-panel .badge').innerText(),'13')
  await busy.clock.runFor(2100)
  assert.ok(await busy.evaluate(()=>document.activeElement===fixture.live && fixture.job.isConnected))
  await busy.evaluate(()=>{fixture.data.chatSessions[7].detail='Reading notes'})
  await busy.clock.runFor(2100)
  assert.ok(await busy.evaluate(()=>document.activeElement.id==='live-c7' &&
    document.querySelector('#work-panel details').open && fixture.job.isConnected))
  assert.match(await busy.locator('#live-c7').innerText(),/Reading notes/)
  await busy.setViewportSize({width:330,height:698})
  assert.ok(await busy.evaluate(()=>{
    const page=document.querySelector('#content')
    return page.scrollWidth<=page.clientWidth+1
  }))
  await busy.evaluate(()=>document.querySelector('#live-c7').click())
  assert.equal(await busy.locator('#page').innerText(),'Chat 7')
  await busy.close()

  const idle=await open(false)
  const initialPrivacy=await idle.locator('#privacy').innerText()
  await idle.evaluate(()=>fixture.hide(true))
  await idle.clock.runFor(9900)
  assert.equal(await idle.evaluate(()=>fixture.metrics.reads),1)
  await idle.clock.runFor(200)
  assert.equal(await idle.evaluate(()=>fixture.metrics.reads),2)
  await idle.evaluate(()=>{fixture.data.profile.name='Mira';fixture.hide(false)})
  await idle.clock.runFor(20)
  assert.match(await idle.locator('#greeting').innerText(),/Mira/)
  await idle.evaluate(()=>{fixture.fail=true})
  await idle.clock.runFor(2100)
  assert.match(await idle.locator('#privacy').innerText(),/Disconnected/)
  await idle.evaluate(()=>{fixture.fail=false})
  await idle.clock.runFor(2100)
  assert.equal(await idle.locator('#privacy').innerText(),initialPrivacy)
  assert.deepEqual(errors,[])
  console.log('PASS Desktop · 2,100 turns, 100 tasks, 50 clips · 0 unrelated DOM mutations, 1 state read at a time, 12 recoveries with peak '+batch.maxWaiting+' and '+batch.writes+' chat writes · selection, Agent, hidden tabs, timer and clipboard bridges')
} finally { await browser.close() }

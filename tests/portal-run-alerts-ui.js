// The portal fixture intercepts every request. Browser permission, focus,
// visibility and notification delivery are synthetic, including error cases.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {reading} from './cloud-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,web,desk,settled,refresh,chatId,turnId,history,chats})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),calls=[]
  const turn={chatId,turnId,state:'running',target:desk.id,detail:'Private information',updatedAt:new Date().toISOString(),
    agent:{provider:'Private model',steps:[],maxSteps:8}}
  const old={...turn,chatId:randomUUID(),turnId:randomUUID(),state:'complete'}
  const job={id:randomUUID(),target:desk.id,from:web.id,status:'pending',summary:'Private task'}
  let owner=true,wrongSession=false,pauseState,attempts=0,transcripts=0,failed=0,schedule,scheduled
  hub.state=id=>{
    const snap=state(id)
    if(!owner) snap.account={...snap.account,role:'member'}
    return {...snap,agent:{...snap.agent,enabled:true,canConfigure:true},chatSessions:[old,turn,...(scheduled?[scheduled]:[])],
      schedules:schedule?[schedule]:[],
      jobs:turn.agent.pending?[job]:[]}
  }
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    calls.push(op)
    assert.equal(self,web.id)
    if(op==='state'){
      attempts++
      if(pauseState){
        const gate=pauseState
        pauseState=null
        gate.enter.resolve()
        await gate.release.promise
      }
    }
    if(op==='sessions' && data.op==='status'){
      if(turn.agent.handoff) return {session:{...turn,agent:{...turn.agent,
        handoff:{...turn.agent.handoff,message:'Private handoff',origin:'https://fixture.invalid'}}}}
      return {session:turn,result:{reply:'Private answer'}}
    }
    return handle(self,request,signal)
  }
  await page.route(site+'/api/session',route=>wrongSession?
    route.fulfill({json:{binding:'different',sync:true,user:{name:'Another person',email:'other@example.test'}}}):route.fallback())
  await page.route(site+'/api/tasks',route=>{
    if(failed && route.request().postDataJSON().op==='send'){
      failed--
      return route.fulfill({status:503,json:{}})
    }
    return route.fallback()
  })
  page.on('request',req=>{
    if(req.url()===site+'/api/tasks' && ['transcript','saveTranscript'].includes(req.postDataJSON().op)) transcripts++
  })
  await page.addInitScript(()=>{
    const log=window.alertTest={list:[],requests:0,permission:'default',answer:'granted',focused:0,hidden:false}
    Object.defineProperty(document,'hidden',{get:()=>log.hidden})
    Object.defineProperty(document,'visibilityState',{get:()=>log.hidden?'hidden':'visible'})
    window.focus=()=>log.focused++
    // Keep the real clock used by authenticated envelope timestamps. Only
    // long, hidden background checks are advanced explicitly by this test.
    let id=-1
    const pending=new Map(),set=window.setTimeout,clear=window.clearTimeout
    window.setTimeout=(fn,ms,...args)=>{
      if(!log.hidden || ms<12000 || ms>300000) return set(fn,ms,...args)
      pending.set(--id,{ms,run:()=>fn(...args)})
      return id
    }
    window.clearTimeout=id=>pending.delete(id)||clear(id)
    log.delay=()=>[...pending.values()].map(t=>t.ms)
    log.tick=async()=>{
      if(pending.size!==1) throw new Error('Expected one background check. Got '+pending.size)
      const [[key,timer]]=pending
      pending.delete(key)
      await timer.run()
    }
    if(location.search==='?unsupported') return Object.defineProperty(window,'Notification',{value:undefined})
    Object.defineProperty(window,'Notification',{value:class FakeNotification{
      static get permission(){return log.permission}
      static async requestPermission(){log.requests++;return log.permission=log.answer}
      constructor(title,options){
        if(log.permission!=='granted' || !log.hidden) throw new Error('Unexpected notification')
        this.title=title
        this.options=options
        this.closed=false
        log.list.push(this)
      }
      close(){this.closed=true}
    }})
  })
  const toggle=page.getByRole('switch',{name:'Agent task alerts'})
  const info=page.locator('#run-alert-state')
  const visible=async hidden=>page.evaluate(value=>{
    window.alertTest.hidden=value
    document.dispatchEvent(new Event('visibilitychange'))
  },hidden)
  const tick=()=>page.evaluate(()=>window.alertTest.tick())
  const delays=()=>page.evaluate(()=>window.alertTest.delay())
  const notices=()=>page.evaluate(()=>window.alertTest.list.map(({title,options,closed})=>({title,options,closed})))
  const enable=async()=>{
    await toggle.press('Space')
    await page.locator('#run-alert-toggle[aria-checked=true]').waitFor()
    assert(await toggle.evaluate(el=>el===document.activeElement))
  }
  let visit=0
  const enter=async(extra='?visit='+(++visit))=>{await page.goto(site+'/workspace'+extra+'#settings');await settled();await page.click('#workspace-chat-profile')}
  await enter('?unsupported')
  assert(await toggle.isDisabled())
  assert.match(await info.innerText(),/can’t show/)
  await enter()
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  assert.equal(await page.evaluate(()=>window.alertTest.requests),0)
  await visible(true)
  assert.deepEqual(await delays(),[])
  await visible(false)
  await settled()
  await page.evaluate(()=>window.alertTest.answer='denied')
  await toggle.click()
  assert(await toggle.isDisabled())
  assert.match(await info.innerText(),/blocked/)
  assert.equal(await page.evaluate(()=>window.alertTest.requests),1)
  await enter()
  await enable()
  assert.equal(await page.evaluate(()=>window.alertTest.requests),1)
  await page.setViewportSize({width:320,height:650})
  const card=page.locator('#run-alert-settings')
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(await card.evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  await page.setViewportSize({width:1160,height:820})
  const popup=page.waitForEvent('popup')
  await page.evaluate(()=>{window.open('about:blank','_blank')})
  const local=await popup
  const name=await local.evaluate(async()=>(await navigator.locks.query()).held.find(l=>l.name.startsWith('luma.agent-alerts.')).name)
  assert.equal(await local.evaluate(n=>navigator.locks.request(n,{ifAvailable:true},lock=>!!lock),name),false)
  await toggle.click()
  await local.evaluate(n=>new Promise(ready=>{
    navigator.locks.request(n,()=>new Promise(resolve=>{window.release=resolve;ready()}))
  }),name)
  await toggle.click()
  await info.filter({hasText:'Another tab'}).waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  await local.evaluate(()=>window.release())
  await local.close()
  await enable()
  assert.equal(await page.evaluate(()=>window.alertTest.requests),1)
  const before=transcripts
  calls.length=0
  await visible(true)
  await tick()
  assert.deepEqual(await notices(),[],'No notification for an earlier result')
  turn.agent.pending=job.id
  turn.updatedAt=new Date().toISOString()
  job.approvedUntil=Date.now()+60000
  await tick()
  assert.deepEqual(await notices(),[],'No review on an approved action')
  delete job.approvedUntil
  await tick()
  await tick()
  assert.deepEqual(await notices(),[{title:'Luma',options:{body:'An Agent task needs review.'},closed:false}])
  delete turn.agent.pending
  turn.state='complete'
  turn.updatedAt=new Date().toISOString()
  await tick()
  assert.deepEqual(await delays(),[],'No reads when all work has finished')
  assert.deepEqual(await notices(),[{title:'Luma',options:{body:'An Agent task needs review.'},closed:true},
    {title:'Luma',options:{body:'An Agent task finished.'},closed:false}])
  assert.equal(history().revision,2)
  assert.equal(transcripts,before)
  assert.deepEqual(new Set(calls),new Set(['state']))
  await page.evaluate(()=>window.alertTest.list.at(-1).onclick())
  assert.equal(await page.evaluate(()=>window.alertTest.focused),1)
  await visible(false)
  await page.waitForSelector('#chat:visible')
  await page.locator('#transcript .assistant .body').filter({hasText:'Private answer'}).waitFor()
  await settled()
  await page.keyboard.press('Control+,')
  // A short scheduled task may start and finish between two reads.
  const at=new Date().toISOString()
  schedule={owner:web.id,id:randomUUID(),name:'Private schedule',template:{mode:'agent',target:desk.id,brief:'Private',
    agent:{name:'Private provider',autoSteps:true,tools:[]},steps:[]},cadence:'once',firstAt:at,nextAt:at,timeZone:'UTC',
    status:'active',lastGoalId:'',history:[]}
  await refresh()
  await visible(true)
  scheduled={...turn,chatId:randomUUID(),turnId:randomUUID(),scheduleId:schedule.id,updatedAt:new Date().toISOString()}
  Object.assign(schedule,{status:'finished',lastGoalId:scheduled.turnId,nextAt:'',
    history:[{id:scheduled.turnId,chatId:scheduled.chatId,at,result:'Complete'}]})
  await tick()
  assert.equal((await notices()).length,3)
  assert.deepEqual(await delays(),[])
  await page.evaluate(()=>window.alertTest.list.at(-1).onclick())
  await visible(false)
  await page.waitForSelector('#schedules:visible details[open]')
  await settled()
  assert.equal(history().revision,3,'Opening a schedule does not create a transcript')
  schedule=scheduled=null
  await page.keyboard.press('Control+,')
  turn.state='running'
  turn.updatedAt=new Date().toISOString()
  await refresh()
  await visible(true)
  const [base]=await delays()
  failed=2
  await tick()
  assert.deepEqual(await delays(),[2*base])
  await tick()
  assert.deepEqual(await delays(),[4*base])
  await tick()
  assert.deepEqual(await delays(),[base])
  turn.state='failed'
  turn.updatedAt=new Date(Date.now()-120000).toISOString()
  await tick()
  assert.equal((await notices()).length,3,'Stale completions are silent')
  turn.state='running'
  turn.updatedAt=new Date().toISOString()
  await visible(false)
  await settled()
  await visible(true)
  turn.state='complete'
  const gate=pauseState={enter:Promise.withResolvers(),release:Promise.withResolvers()}
  const pending=tick()
  await gate.enter.promise
  wrongSession=true
  gate.release.resolve()
  await pending
  assert.equal((await notices()).length,3)
  assert.deepEqual(await delays(),[])
  await visible(false)
  await page.waitForSelector('#signin:visible')
  wrongSession=false
  turn.state='running'
  await enter()
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  await enable()
  await visible(true)
  owner=false
  await tick()
  assert.deepEqual(await delays(),[])
  assert.deepEqual(await notices(),[])
  await visible(false)
  await settled()
  assert.equal(await toggle.count(),0)
  owner=true
  await refresh()
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  await enable()
  await visible(true)
  await page.evaluate(()=>window.alertTest.permission='denied')
  const reads=attempts
  await tick()
  assert.equal(attempts,reads)
  assert.deepEqual(await delays(),[])
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  // A changing question ID is the only trigger, even across foreground
  // transitions. A stale click must never open the replacement request.
  turn.turnId=randomUUID()
  await chats.refresh()
  await chats.append(chatId,{role:'user',turnId:turn.turnId,text:'Next private task'})
  const revision=history().revision
  await enter()
  await enable()
  const baseline=transcripts
  calls.length=0
  await visible(true)
  const first={kind:'question',id:randomUUID()}
  turn.agent.handoff=first
  turn.updatedAt=new Date().toISOString()
  await tick()
  await tick()
  const generic={title:'Luma',options:{body:'An Agent task needs your input.'},closed:false}
  assert.deepEqual(await notices(),[generic])
  assert.equal(transcripts,baseline)
  assert.deepEqual(new Set(calls),new Set(['state']))
  await page.evaluate(()=>window.alertTest.list.at(-1).onclick())
  turn.agent.handoff={kind:'approval',id:randomUUID()}
  await visible(false)
  await settled()
  assert(await toggle.isVisible())
  assert(await page.locator('#agent-handoff').isHidden())
  await visible(true)
  turn.agent.handoff=first
  await tick()
  assert.equal((await notices()).length,1)
  turn.agent.handoff={kind:'browser',id:randomUUID()}
  turn.updatedAt=new Date().toISOString()
  await tick()
  await tick()
  assert.deepEqual(await notices(),[{...generic,closed:true},generic])
  assert.equal(await page.evaluate(()=>window.alertTest.requests),1)
  await page.evaluate(()=>window.alertTest.list.at(-1).onclick())
  await visible(false)
  await page.waitForSelector('#handoff-title:focus')
  await page.locator('#handoff-confirm').filter({hasText:'Continue'}).waitFor()
  assert.equal(history().revision,revision)
  delete turn.agent.handoff
  await enter()
  await enable()
  await visible(true)
  // Session changes are hints. A hidden tab checks the portal on return.
  await page.route(site+'/api/session',route=>route.fulfill({json:{user:null}}))
  await page.evaluate(()=>{
    const account=new BroadcastChannel('luma.workspace.sessions')
    account.postMessage({signedOut:true})
    account.close()
  })
  await visible(false)
  await page.waitForSelector('#signin:visible')
  assert.deepEqual(await delays(),[])
  assert.deepEqual(await notices(),[])
  console.log('Portal task alerts passed explicit permission, support, keyboard, axe, phone, locks, transitions, privacy, click and revocation checks.')
})

// Workspace notices are repeatable status, not a way to act on a job.
// Distinguish changes to a request from polls of the same machine metrics.
await portalFixture(async({page,hub,web,pair,chatId,turnId,history,refresh,settled})=>{
  const initial=hub.state.bind(hub),calls=[]
  const study=await pair('owner','macos','Study Mac')
  const turn={chatId,turnId,target:'mac',state:'running',updatedAt:new Date().toISOString(),
    agent:{provider:'Model',steps:[],serial:1,handoff:{kind:'question',id:randomUUID()}}}
  hub.state=id=>{
    const base=initial(id)
    return id===web.id?{...base,agent:{...base.agent,enabled:true,name:'Model',canConfigure:true},
      chatSessions:[structuredClone(turn)]}:base
  }
  hub.sessions.handle=(id,data)=>{
    calls.push(data)
    return {session:{...turn,agent:{...turn.agent,handoff:{...turn.agent.handoff,message:'Private question'}}}}
  }
  const record=cpuPercent=>hub.pool.record('mac',{...reading,cpuPercent,diskAvailableBytes:8*2**30})
  record(24)
  hub.pool.record(study.id,{...reading,macPermissionReview:'both'})
  await page.goto(site+'/workspace/usage')
  await settled()
  const alerts=page.locator('#alerts')
  const visible=()=>alerts.locator('.alert:visible').evaluateAll(rows=>rows.map(row=>row.id))
  const button=name=>page.getByRole('button',{name})
  const toggle=button('Show all 3 notifications')
  const saved=history().revision
  await toggle.waitFor()
  assert.equal(await toggle.innerText(),'3 notifications')
  assert.deepEqual(await visible(),[])
  await toggle.press('Enter')
  assert.deepEqual(await visible(),['waiting-input','mac-warning','machine-warning'])
  await button('Collapse notifications').press('Space')
  assert.deepEqual(await visible(),[])
  await page.setViewportSize({width:320,height:680})
  await toggle.click()
  assert(await alerts.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(await alerts.evaluate(async el=>(await axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  await button(/Dismiss notification.*Check Mac permissions/).click()
  assert.deepEqual(await visible(),['waiting-input','machine-warning'])
  for(let n=await alerts.locator('.banner-dismiss').count();n;n--) await alerts.locator('.banner-dismiss').first().press('Enter')
  assert(await page.locator('#alerts').isHidden())
  record(31)
  await refresh()
  assert(await page.locator('#alerts').isHidden(),'Changed readings must not restore a dismissed warning')
  assert.equal(history().revision,saved)
  assert.deepEqual(calls,[])
  // The original request remains available through Chats after dismissal.
  await page.keyboard.press('Control+1')
  await page.locator('#chat-library [data-state=attention]').waitFor()
  assert.deepEqual(calls,[])
  await page.keyboard.press('Control+0')
  turn.agent.handoff.id=randomUUID()
  turn.agent.serial++
  await refresh()
  assert.deepEqual(await visible(),[])
  await button('Show 1 notification').click()
  assert.deepEqual(await visible(),['waiting-input'])
  await alerts.locator('#waiting-input').click()
  await page.locator('#handoff-answer').waitFor()
  assert(await alerts.locator('#waiting-input').isHidden())
  assert.equal(calls.at(-1)?.chatId,chatId)
  await page.goto(site+'/workspace/usage')
  await settled()
  await page.locator('[data-notification-control] .banner-toggle').click()
  for(let n=await alerts.locator('.banner-dismiss').count();n;n--) await alerts.locator('.banner-dismiss').first().press('Enter')
  calls.length=0
  hub.pool.record(study.id,{...reading,macPermissionReview:'accessibility'})
  await refresh()
  assert.deepEqual(await visible(),[])
  await page.locator('[data-notification-control] .banner-toggle').click()
  assert.deepEqual(await visible(),['mac-warning'])
  await button('Review permissions').click()
  await page.locator('#mac-guide[open]').waitFor()
  await page.keyboard.press('Escape')
  assert.deepEqual(calls,[])
})
console.log('Portal banners passed collapse, narrow-screen accessibility, dismissal, polling and request isolation checks.')

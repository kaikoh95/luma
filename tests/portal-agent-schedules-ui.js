// All requests are intercepted by portalFixture. Exercise real scheduling,
// encrypted history and session controls with a synthetic, tool-free Agent.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,web,desk,settled,refresh,open,chatId,history,chats})=>{
  const settings={enabled:true,name:'Test model',provider:'current',external:true,autoSteps:true,modelLed:true,
    tools:['files.read','math.calculate','mcp.12345678hidden'],revision:randomUUID(),canConfigure:true,canSchedule:true}
  let owner=true,wrongTurn=false,waiting
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  const calls=[],launched=[]
  hub.agent.state=()=>({...settings})
  hub.agent.authorize=()=>settings
  hub.agent.goalProviders=async()=>({providers:[{id:settings.provider,name:settings.name,external:settings.external}],
    defaultProvider:settings.provider,revision:settings.revision})
  hub.agent.run=async(self,{text},turn)=>{
    launched.push({self,text,id:turn.chatId})
    turn.agent={provider:settings.name,steps:[],files:[],stepCount:0,
      usage:{calls:1,measured:1,input:100,output:30,missingUsage:0,external:1,unpriced:0,cost:0.005}}
    if(launched.length===1) await new Promise(resolve=>hub.sessions.active.get(turn).signal.addEventListener('abort',resolve,{once:true}))
    return {reply:'A verified report.'}
  }
  hub.state=id=>{
    hub.seen.set(desk.id,Date.now())
    const snapshot=state(id)
    if(!owner) snapshot.account={...snapshot.account,role:'member'}
    if(waiting) snapshot.schedules=snapshot.schedules.map(s=>({...s,status:waiting,waitingForChat:true,
      nextAt:new Date(Date.now()-60000).toISOString()}))
    snapshot.devices.push({...snapshot.devices[0],name:'Shared device',shared:true,id:'shared'},
      {...snapshot.devices[0],name:'Old phone',online:false,id:'offline'})
    return snapshot
  }
  cloud.handle=(self,request,signal)=>{
    const {op,data}=request
    if(op!=='state') calls.push([op,data])
    if(wrongTurn && op==='sessions' && data.op==='status'){
      const r=hub.sessions.handle(self,data)
      return {...r,session:{...r.session,turnId:randomUUID()},scheduledPrompt:'Unrelated prompt'}
    }
    return handle(self,request,signal)
  }
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const dialog=page.locator('dialog.auto-dialog[open]'),schedules=page.locator('#schedules')
  const start=button(schedules,'New schedule'),save=button(dialog,'Create schedule')
  const consent=dialog.getByRole('checkbox'),card=schedules.locator('article.auto-card')
  const latest=card.locator('.auto-current [data-run]'),callsOf=type=>calls.filter(([op])=>op===type).map(([,data])=>data)
  const nav=async route=>{await settled();await page.click('#rail [data-nav='+route+']')}
  const layout=async el=>{
    assert(await el.evaluate(node=>node.scrollWidth<=node.clientWidth+1 && node.getBoundingClientRect().right<=innerWidth+1))
    assert.deepEqual(await el.evaluate(async node=>(await window.axe.run(node,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>v.id)),[])
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await page.fill('#text','Keep this draft')
  await nav('schedules')
  for(const key of ['canSchedule','canConfigure','enabled','revision']){
    const old=settings[key]
    delete settings[key]
    await refresh()
    assert(await start.isDisabled())
    settings[key]=old
  }
  owner=false
  await refresh()
  assert.equal(await start.count(),0)
  assert(await page.locator('#agent-management').evaluate(el=>el.hidden))
  owner=true
  await refresh()
  await start.press('Enter')
  await dialog.locator('#schedule-prompt:focus').waitFor()
  await page.keyboard.press('Escape')
  assert(await start.evaluate(el=>el===document.activeElement))
  await page.setViewportSize({width:320,height:660})
  await layout(schedules)
  await start.click()
  assert.equal(await dialog.locator('#schedule-target').inputValue(),'mac')
  assert.deepEqual(await dialog.locator('#schedule-target option').evaluateAll(list=>list.map(o=>o.value)),['mac',desk.id])
  const prompt='Prepare a <literal> machine report'
  await page.fill('#schedule-prompt',' Agent: '+prompt+' ')
  await page.selectOption('#schedule-target',desk.id)
  await page.fill('#schedule-name','Weekly report')
  const date=new Date(Date.now()+3*86400000).toISOString().slice(0,10)
  await page.fill('#schedule-date',date)
  await page.fill('#schedule-time','09:30')
  await page.selectOption('#schedule-zone','UTC')
  await page.selectOption('#schedule-repeat','weekly')
  assert.equal(await dialog.locator('.auto-slots time').count(),3)
  assert.match(await dialog.innerText(),/Test model[\s\S]*External provider[\s\S]*offline[\s\S]*Eligible instructions run automatically[\s\S]*need review[\s\S]*Charges/)
  assert.doesNotMatch(await dialog.innerText(),/12345678|Read text, Calculate/)
  await layout(dialog)
  assert.equal(await consent.count(),0)
  assert.equal(await save.getAttribute('aria-describedby'),'auto-terms')
  await page.fill('#schedule-name','Weekly review')
  await save.evaluate(el=>{el.click();el.click()})
  await card.waitFor()
  await settled()
  assert.deepEqual(callsOf('schedules'),[{op:'createAgent',prompt,target:desk.id,name:'Weekly review',
    firstAt:date+'T09:30:00.000Z',cadence:'weekly',timeZone:'UTC',minutes:0,revision:settings.revision,consent:true,useDevicePolicy:true}])
  const [schedule]=hub.data.schedules
  const runNow=async()=>{
    await button(card,'Run now').click()
    await button(dialog,'Run now').click()
    await dialog.waitFor({state:'detached'})
    await settled()
  }
  assert.equal(schedule.autoRun,false)
  waiting='active'
  await refresh()
  const due=card.getByText(/Due · Waiting for a chat slot/)
  assert(await due.isVisible())
  assert.equal(await latest.count(),0)
  assert.equal(await button(card,'Run now').count(),0)
  waiting='paused'
  await refresh()
  assert.equal(await due.count(),0)
  waiting=undefined
  await refresh()
  await runNow()
  await latest.waitFor()
  assert.equal(await due.count(),0)
  const [first]=schedule.history
  assert.deepEqual(launched,[{self:web.id,text:prompt,id:first.chatId}])
  assert.equal(await button(card,'Run now').count(),0)
  await layout(schedules)
  await page.setViewportSize({width:1160,height:820})
  await settled()
  await page.keyboard.press('Control+,')
  await page.click('#settings-links [data-nav=activity]')
  const activity=page.locator('#work-progress button').filter({hasText:'Weekly review'})
  await activity.waitFor()
  assert.equal(history().revision,2)
  assert.deepEqual(callsOf('sessions'),[])
  wrongTurn=true
  await activity.click()
  await page.locator('#status').filter({hasText:'no longer available'}).waitFor()
  assert.equal(history().revision,2)
  wrongTurn=false
  await activity.press('Enter')
  await page.waitForSelector('#session-stop:visible:enabled')
  assert.equal(await page.inputValue('#target'),desk.id)
  assert.equal(await page.locator('#transcript .user .body').textContent(),prompt)
  await page.click('#session-stop')
  await page.waitForSelector('#session-stop',{state:'hidden'})
  await settled()
  assert.deepEqual(callsOf('sessions').find(r=>r.op==='stop'),{op:'stop',chatId:first.chatId,turnId:first.id})
  await open(chatId)
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  await nav('schedules')
  await runNow()
  const [second]=schedule.history
  assert.notEqual(second.chatId,first.chatId)
  const before=history().revision
  await card.locator('summary').click()
  const entry=id=>card.locator('.auto-plan [data-run="'+id+'"]')
  await entry(second.id).click()
  await page.locator('#transcript .assistant .body').filter({hasText:'A verified report.'}).waitFor()
  await settled()
  await chats.refresh()
  assert.deepEqual(chats.messages(second.chatId).map(m=>m.text),[prompt,'A verified report.'])
  assert.equal(history().revision,before+2)
  await nav('schedules')
  assert.match(await card.locator('.auto-current').innerText(),/0 steps · 130 tokens · ~\$0.005/)
  await entry(first.id).click()
  await page.waitForSelector('#chat:visible')
  assert.equal(history().revision,before+2)
  assert.deepEqual(callsOf('sessions').filter(r=>r.op==='status').at(-1),{op:'status',chatId:first.chatId,turnId:first.id})
  await nav('schedules')
  // Another browser continued this conversation. Keep its new turn and
  // transcript intact when the user follows the original schedule link.
  const next=randomUUID()
  await chats.append(second.chatId,{role:'user',turnId:next,text:'Follow-up request'})
  await chats.append(second.chatId,{role:'assistant',turnId:next,text:'Follow-up result'})
  hub.data.chatRuns.unshift({chatId:second.chatId,turnId:next,account:'owner',self:web.id,target:desk.id,
    state:'complete',updatedAt:new Date().toISOString(),text:'Follow-up request',reply:'Follow-up result',hadAgent:true})
  const committed=history().revision
  await refresh()
  await entry(second.id).click()
  await page.locator('#transcript .assistant .body').filter({hasText:'Follow-up result'}).waitFor()
  assert.equal(await page.locator('#transcript .user .body').count(),2)
  assert.equal(history().revision,committed)
  await nav('schedules')
  hub.data.chatRuns=hub.data.chatRuns.filter(row=>row.turnId!==first.id)
  await refresh()
  await entry(first.id).click()
  await page.locator('#status').filter({hasText:'no longer available'}).waitFor()
  assert.equal(history().revision,committed)
  await button(card,'Edit').click()
  settings.revision=randomUUID()
  settings.name='Updated model'
  schedule.status='paused'
  schedule.needsConsent=true
  // Simulate the normal background snapshot while the dialog is modal.
  await page.locator('#refresh').evaluate(button=>button.click())
  await settled()
  assert(await button(dialog,'Save changes').isDisabled())
  await dialog.locator('[role=alert]').filter({hasText:'changed'}).waitFor()
  assert(!callsOf('schedules').some(r=>r.op==='edit'))
  await page.keyboard.press('Escape')
  for(const label of ['Resume','Run now']) assert.equal(await button(card,label).count(),0)
  await button(card,'Edit').click()
  assert.equal(await dialog.locator('#schedule-prompt,#schedule-target,literal').count(),0)
  assert.match(await dialog.innerText(),/Updated model[\s\S]*External provider/)
  assert.equal(await consent.count(),0)
  await button(dialog,'Save changes').click()
  await dialog.waitFor({state:'detached'})
  await settled()
  const edit=callsOf('schedules').at(-1)
  assert.equal(edit.op,'edit')
  assert.equal(edit.consent,true)
  assert.equal(edit.revision,settings.revision)
  assert.equal(edit.prompt??edit.target??edit.autoRun,undefined)
  assert(!schedule.needsConsent && schedule.status==='paused')
  await button(card,'Resume').click()
  await button(card,'Pause').waitFor()
  settings.enabled=false
  await refresh()
  assert.equal(await button(card,'Run now').count(),0)
  assert(await latest.isVisible() && await button(card,'Delete').isVisible() && await button(card,'Pause').isVisible())
  assert.deepEqual(callsOf('ask'),[])
  assert.equal(launched.length,2)
  settings.enabled=true
  hub.data.workflows=[{id:randomUUID(),version:randomUUID(),name:'Weekly briefing',prompt:'Prepare a weekly briefing.'}]
  await refresh()
  await nav('goals')
  const goals=page.locator('#goals'),goalCard=goals.locator('article.auto-card')
  await button(goals,'New goal').click()
  await dialog.locator('#goal-brief:focus').waitFor()
  assert.equal(await dialog.locator('#goal-device').inputValue(),'mac')
  await dialog.getByLabel('Add workflow').selectOption('0')
  assert.equal(await dialog.locator('#goal-brief').inputValue(),'Prepare a weekly briefing.')
  const brief='Prepare my weekly briefing.'
  await dialog.locator('#goal-brief').fill(brief)
  assert.equal(callsOf('goals').length,0)
  await dialog.locator('#goal-provider:enabled').waitFor()
  assert.equal(await dialog.locator('#goal-provider').inputValue(),'')
  assert.deepEqual(callsOf('agent').filter(d=>d.op==='goalProviders'),[{op:'goalProviders',target:'mac'}])
  await button(dialog,'Start goal').evaluate(el=>{el.click();el.click()})
  await goalCard.waitFor()
  await settled()
  const goal=hub.data.goals.find(g=>g.mode==='agent')
  assert.deepEqual(callsOf('goals'),[{op:'createAgent',brief,target:'mac',requestId:goal.turnId,revision:settings.revision,providerRevision:settings.revision}])
  assert.equal(launched.length,3)
  await button(goalCard,'Schedule again').click()
  assert.equal(await dialog.locator('#schedule-prompt').inputValue(),brief)
  assert.equal(await dialog.locator('#schedule-target').inputValue(),'mac')
  await page.keyboard.press('Escape')
  await button(goalCard,'View chat').click()
  await page.locator('#transcript').getByText(brief,{exact:true}).waitFor()
  assert.equal(launched.length,3)
  assert(callsOf('sessions').some(r=>r.op==='status' && r.chatId===goal.chatId && r.turnId===goal.turnId))
  console.log('Portal Agent schedules passed owner, timing, consent, History, exact history, Stop, draft, 320px and accessibility checks.')
})

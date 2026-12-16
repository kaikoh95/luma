// Synthetic encrypted portal. Exercise real parsing, turn receipts and
// single-use schedule creation without running a provider or any tools.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {scheduleDraft,proposedDraft} from '../hub/agent-drafts.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,desk,chatId,other,open,settled,refresh})=>{
  const settings={enabled:true,name:'Test model',provider:'current',external:true,autoSteps:true,modelLed:true,
    tools:['files.read','math.calculate'],revision:randomUUID(),canConfigure:true,canSchedule:true}
  const calls=[],state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  let owner=true,online=true,wrong=false,replace=false
  hub.agent.state=()=>({...settings})
  hub.agent.authorize=()=>settings
  hub.agent.run=async(self,{text},row)=>{
    row.agent={provider:settings.name,steps:[],files:[]}
    return scheduleDraft(hub,self,text,row.requestedTarget,settings)
  }
  hub.state=id=>{
    if(online) hub.seen.set(desk.id,Date.now())
    else hub.seen.delete(desk.id)
    const snapshot=state(id)
    if(!owner) snapshot.account={...snapshot.account,role:'member'}
    if(replace) snapshot.chatSessions=snapshot.chatSessions.filter(t=>t.chatId!==chatId)
    return snapshot
  }
  cloud.handle=(self,request,signal)=>{
    const {op,data}=request
    if(op!=='state') calls.push([op,data])
    if(wrong && op==='sessions' && data.op==='status'){
      const r=hub.sessions.handle(self,data)
      return {...r,session:{...r.session,turnId:randomUUID()}}
    }
    return handle(self,request,signal)
  }
  const requests=op=>calls.filter(([kind])=>kind===op).map(([,data])=>data)
  const review=page.getByRole('button',{name:'Review schedule',exact:true})
  const dialog=page.locator('dialog.auto-dialog[open]'),consent=dialog.getByRole('checkbox')
  const save=dialog.getByRole('button',{name:'Create schedule',exact:true})
  const close=async()=>{
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'detached'})
    assert(await review.evaluate(el=>el===document.activeElement))
  }
  const layout=async scope=>{
    assert(await scope.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
    assert.deepEqual(await scope.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>v.id)),[])
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await page.selectOption('#target','mac')
  const brief='Prepare a <literal> report'
  await page.fill('#text','On Desk PC, every Monday at 09:30 Asia/Singapore, '+brief)
  await page.click('#send')
  await review.waitFor()
  await settled()
  const row=hub.data.chatRuns[0],{timing,turnId}=row
  assert.equal(row.chatId,chatId)
  assert.equal(row.requestedTarget,'mac')
  assert.equal(timing.target,desk.id)
  assert.equal(await dialog.count(),0)
  await open(other)
  assert(await review.isHidden())
  await open(chatId)
  await page.reload()
  await settled()
  await open(chatId)
  await review.waitFor()
  assert.equal(await dialog.count(),0)
  assert.equal(hub.data.schedules.length,0)

  owner=false
  await refresh()
  assert(await review.isHidden())
  owner=true
  settings.canSchedule=false
  await refresh()
  assert(await review.isHidden())
  settings.canSchedule=true
  await refresh()
  await page.fill('#text','Keep this unsent draft')
  await page.locator('#text').evaluate(el=>el.setSelectionRange(3,8,'backward'))
  wrong=true
  await review.click()
  await page.locator('#status').filter({hasText:'no longer available'}).waitFor()
  assert.equal(await dialog.count(),0)
  wrong=false
  replace=true
  await review.click()
  await review.waitFor({state:'hidden'})
  assert.equal(await dialog.count(),0)
  replace=false
  online=false
  await refresh()
  await review.click()
  await page.locator('#status').filter({hasText:'Reconnect the original machine'}).waitFor()
  assert.equal(await dialog.count(),0)
  online=true
  await refresh()
  await review.press('Enter')
  await dialog.locator('#schedule-prompt:focus').waitFor()
  assert.deepEqual(requests('sessions').at(-1),{op:'status',chatId,turnId})
  await close()
  assert.deepEqual(await page.locator('#text').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['Keep this unsent draft',3,8,'backward'])
  assert.equal(await page.inputValue('#target'),'mac')

  // A model proposal must still match this exact turn and provider.
  row.engine={type:'model',name:'Other'}
  await review.click()
  await page.locator('#status').filter({hasText:'no longer available'}).waitFor()
  assert.equal(await dialog.count(),0)
  row.engine={type:'model',name:row.agent.provider}

  // A provider outage keeps the owner's unsaved edits available to copy.
  // Restoring that provider must not restore the previous authorization.
  const syncOpen=async()=>{
    await page.evaluate(()=>window.dispatchEvent(new Event('online')))
    await settled()
  }
  await review.click()
  await page.fill('#schedule-prompt','Unfinished private edit')
  await page.fill('#schedule-name','Edited name')
  settings.enabled=false
  await syncOpen()
  await dialog.locator('.auto-error').filter({hasText:'Copy your edits'}).waitFor()
  assert.equal(await page.inputValue('#schedule-prompt'),'Unfinished private edit')
  assert.equal(await page.inputValue('#schedule-name'),'Edited name')
  assert(await save.isDisabled())
  settings.enabled=true
  await syncOpen()
  await page.fill('#schedule-time','10:00')
  assert(await save.isDisabled())
  assert.equal(requests('schedules').length,0)
  settings.canConfigure=false
  await syncOpen()
  await dialog.waitFor({state:'detached'})
  assert.equal(await page.locator('#schedule-prompt').count(),0)
  settings.canConfigure=true
  await refresh()

  // A consent given before a disconnect never queues a write. Losing
  // access while the form is open clears the private prompt and closes it.
  await review.click()
  await dialog.waitFor()
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')))
  await save.click()
  await dialog.locator('.auto-error').filter({hasText:'Refresh the chat'}).waitFor()
  assert.equal(requests('schedules').length,0)
  owner=false
  await page.evaluate(()=>window.dispatchEvent(new Event('online')))
  await dialog.waitFor({state:'detached'})
  await settled()
  assert(await review.isHidden())
  assert.equal(await page.locator('#schedule-prompt').count(),0)
  assert.equal(requests('schedules').length,0)
  owner=true
  await refresh()

  // Neither a missed start nor a request with no clock can default to a
  // guessed time, including at narrow widths.
  await page.setViewportSize({width:320,height:660})
  await layout(page.locator('#chat-session'))
  row.timing={...timing,firstAt:new Date(Date.now()-60000).toISOString()}
  await review.click()
  assert.equal(await dialog.locator('#schedule-time').inputValue(),'')
  assert(await save.isDisabled())
  await close()
  const date=new Date(Date.now()+3*86400000).toISOString().slice(0,10)
  row.timing={...timing,firstAt:undefined,date,needsTime:true,cadence:'interval',minutes:35}
  await review.click()
  assert.equal(await dialog.locator('#schedule-time').inputValue(),'')
  assert.equal(await page.inputValue('#schedule-date'),date)
  assert.equal(await page.inputValue('#schedule-minutes'),'35')
  assert(await save.isDisabled())
  await page.fill('#schedule-time','11:45')
  assert(await save.isEnabled())
  await close()

  row.timing=timing
  await review.click()
  assert.equal(await dialog.locator('#schedule-prompt').inputValue(),brief)
  assert.equal(await page.inputValue('#schedule-target'),desk.id)
  assert(await page.isDisabled('#schedule-target'))
  assert.equal(await page.inputValue('#schedule-zone'),'Asia/Singapore')
  assert.equal(await page.inputValue('#schedule-time'),'09:30')
  assert.equal(await page.inputValue('#schedule-date'),timing.firstAt.slice(0,10))
  assert.equal(await page.inputValue('#schedule-repeat'),'weekly')
  assert.equal(await dialog.locator('.auto-slots time').count(),3)
  await layout(dialog)
  assert.equal(await consent.count(),0)
  assert.equal(await dialog.locator('.wf-picker').count(),0)
  await page.fill('#schedule-prompt','Edited task')
  await page.fill('#schedule-name','Weekly review')
  assert.equal(requests('schedules').length,0)
  await save.evaluate(el=>{el.click();el.click()})
  await page.locator('#schedules article.auto-card').waitFor()
  await page.setViewportSize({width:1160,height:820})
  await settled()
  assert.deepEqual(requests('schedules'),[{op:'createAgent',prompt:'Edited task',target:desk.id,draft:{chatId,turnId},
    name:'Weekly review',firstAt:timing.firstAt,cadence:'weekly',timeZone:'Asia/Singapore',minutes:0,revision:settings.revision,consent:true,useDevicePolicy:true}])
  assert.equal(hub.data.schedules.length,1)
  assert.equal(requests('ask').length,1)
  await page.click('#recent-chats [aria-current=page]')
  assert.equal(await page.inputValue('#text'),'Keep this unsent draft')
  await refresh()
  assert(await review.isHidden())

  // A model-selected schedule follows the same review path in an existing chat.
  hub.agent.run=async(self,query,row)=>{
    assert(query.modelFirst)
    row.agent={provider:settings.name,steps:[],files:[]}
    return proposedDraft(hub,self,{brief:'set a 10 minute timer',when:'every day at 9 am'},row.requestedTarget,
      {type:'model',name:settings.name})
  }
  await page.fill('#text','Every day at 9 am, set a 10 minute timer')
  await page.press('#text','Enter')
  await review.click()
  assert.equal(requests('ask').at(-1).agent,true)
  assert.equal(await dialog.locator('#schedule-time').inputValue(),'09:00')
  assert.match(await dialog.locator('#schedule-prompt').inputValue(),/timer/i)
  assert.equal(hub.data.schedules.length,1)
  console.log('Verified owner schedule draft review, stale and offline guards, accessible mobile editing and a single confirmed save.')
})

// Synthetic owner, encrypted portal transport and in-memory desktop turns.
// No machine agents, active browser profiles or public endpoints.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,web,cloud,open,other,chats,history,refresh,settled})=>{
  const bridge=cloud.handle.bind(cloud),asks=[],operations=[]
  hub.data.cloud.machineId=randomBytes(16).toString('hex')
  assert(cloud.workspace.restore(hub.clipOwner(web.id),{
    pool:randomBytes(16).toString('hex'),access:randomBytes(42).toString('base64url'),revision:0,box:null}))
  const desktop=(text,reply)=>({chatId:randomUUID(),turnId:randomUUID(),self:'mac',account:'owner',text,reply,luma:true,target:'mac',
    updatedAt:new Date().toISOString(),state:reply?'complete':'running'})
  const first=desktop('Outline my workshop','Review the agenda.')
  const second=desktop('Plan a short trip','Visit the gardens.')
  const active=desktop('Organize my desk','')
  hub.sessions.rows.push(active,second,first)
  let loads=0,beforeLinked
  cloud.handle=async(self,request,signal)=>{
    assert.equal(self,web.id)
    const {op,data}=request
    if(op==='state'){
      const state=await bridge(self,request,signal)
      return {...state,agent:{...state.agent,enabled:true,lumaAgent:true,chatProviders:true}}
    }
    if(op==='sessions' && data.op==='history'){
      loads++
      return bridge(self,request,signal)
    }
    if(op==='ask'){
      asks.push(data)
      if(data.linked){
        beforeLinked?.()
        beforeLinked=undefined
        return bridge(self,request,signal)
      }
      const {chatId,turnId,target,luma}=data
      const session={chatId,turnId,target,luma,updatedAt:new Date().toISOString(),state:'complete'}
      const reply='Portal answer '+asks.length
      hub.sessions.rows.unshift({...session,self:web.id,account:'owner',text:data.text,reply})
      return {session,reply}
    }
    if(op==='sessions') operations.push(data)
    return bridge(self,request,signal)
  }
  const transcript=page.locator('#transcript')
  const before=history().revision
  await page.goto(site+'/workspace')
  await settled()
  await page.locator('.workspace-home').getByText(active.text).waitFor({timeout:5000})
  await open(other)
  await page.fill('#text','Save my draft')
  await page.click('#rail [data-nav=chats]')
  const library=page.locator('#chat-library')
  const tab=name=>library.getByRole('button',{name,exact:true})
  await tab('Archive chat · '+first.text).click()
  await library.getByText(first.text).waitFor({state:'hidden'})
  await refresh()
  assert.deepEqual(hub.state('mac').archivedChatIds,[first.chatId])
  assert.equal(history().revision,before)
  await tab('Archived').click()
  await library.getByText(first.text).waitFor()
  assert(!await library.getByText(second.text).isVisible())
  await tab('Restore chat · '+first.text).click()
  await library.getByText('No archived chats yet.').waitFor()
  await tab('All').click()
  assert.deepEqual(operations.splice(0),[true,false].map(archived=>({op:'archive',chatId:first.chatId,archived})))
  await page.locator('#chat-library').getByText(first.text).click()
  await transcript.getByText(first.reply).waitFor()
  assert(await page.isDisabled('#clear-chat'))
  await open(active.chatId)
  await page.locator('#session-detail').filter({hasText:/linked computer/}).waitFor()
  assert(await page.isHidden('#session-steer') && await page.isHidden('#session-stop'))
  assert(await page.isDisabled('#send'))
  await page.fill('#text','Later')
  await page.locator('#ask').evaluate(form=>form.requestSubmit())
  await open(other)
  assert.equal(await page.inputValue('#text'),'Save my draft')
  await page.click('.la-launch')
  const panel=page.locator('#la-panel')
  const choose=async name=>{
    await panel.locator('.la-chats').click()
    await panel.locator('#la-list').getByRole('button',{name:new RegExp(name)}).click()
  }
  await choose(active.text)
  assert(await panel.locator('.la-stop').isHidden() && await panel.locator('.la-steer').isHidden())
  await panel.locator('.la-compose textarea').fill('Check this request')
  assert(await panel.getByRole('button',{name:'Queue follow-up'}).isHidden())
  assert(await panel.getByRole('button',{name:'Send to Luma'}).isDisabled())
  await panel.locator('.la-compose textarea').fill('')
  assert(!operations.length && !asks.length)
  assert.equal(history().revision,before)
  await choose(second.text)
  await panel.locator('.la-preview').getByText(second.reply).waitFor()
  await panel.locator('textarea').fill('Make it a day trip')
  await panel.getByRole('button',{name:'Send to Luma'}).click()
  await panel.getByText('Portal answer 1').first().waitFor()
  assert.equal(asks[0].chatId,second.chatId)
  assert.equal(asks[0].luma,true)
  assert(asks[0].context.includes(second.reply))
  assert.equal(await page.inputValue('#text'),'Save my draft')
  await panel.locator('.la-collapse').click()
  await open(first.chatId)
  await page.fill('#text','Add one question')
  await page.click('#send')
  await transcript.getByText('Portal answer 2').waitFor()
  assert.equal(asks[1].chatId,first.chatId)
  assert(asks[1].context.includes(first.text) && asks[1].context.includes(first.reply))
  assert(!asks[1].context.includes(second.text))
  await settled()
  await refresh()
  const loaded=loads
  assert(loaded>0)
  await refresh()
  assert.equal(loads,loaded,'An unchanged revision does not reload linked messages')
  await chats.refresh()
  assert.deepEqual(chats.messages(first.chatId).map(m=>m.text),['Add one question','Portal answer 2'])
  assert.deepEqual(chats.messages(second.chatId).map(m=>m.text),['Make it a day trip','Portal answer 1'])
  await page.reload()
  await settled()
  await open(first.chatId)
  await transcript.getByText(first.reply).waitFor()
  assert.deepEqual(await transcript.locator('.body').allTextContents(),[first.text,first.reply,'Add one question','Portal answer 2'])
  await open(second.chatId)
  await page.keyboard.press('Control+,')
  let confirmation
  page.once('dialog',dialog=>{confirmation=dialog.message();void dialog.accept()})
  await page.click('#workspace-chat-profile')
  await page.click('#clear-chat')
  await page.locator('#workspace-preferences').waitFor({state:'hidden'})
  await settled()
  assert.match(confirmation,/portal messages/)
  await refresh()
  await open(second.chatId)
  assert.deepEqual(await transcript.locator('.body').allTextContents(),[second.text,second.reply])
  assert(await page.isDisabled('#clear-chat'))
  await chats.refresh()
  assert.deepEqual(chats.messages(second.chatId),[])
  assert.equal(operations.filter(op=>op.op==='forget' && op.chatId===second.chatId).length,1)
  await open(active.chatId)
  await page.fill('#text','Preserved as the computer finishes')
  active.state='complete'
  active.reply='The desk is ready.'
  await refresh()
  await transcript.getByText(active.reply).waitFor()
  assert.equal(await page.inputValue('#text'),'Preserved as the computer finishes')
  assert(await page.isEnabled('#send'))
  hub.sessions.clearHistory('mac')
  await refresh()
  await transcript.getByText(active.text).waitFor({state:'detached'})
  await open(first.chatId)
  assert.deepEqual(await transcript.locator('.body').allTextContents(),['Add one question','Portal answer 2'])
  assert(!operations.some(action=>[first,second,active].some(row=>row.turnId===action.turnId)))
  assert.equal(asks.length,2)

  // A live worker with the same owner permits exact controls and follow-ups.
  // Keep the coordinator and encrypted transport real. Only the model is synthetic.
  const running=text=>{
    const row=desktop(text,'')
    hub.sessions.rows.unshift(row)
    hub.sessions.active.set(row,new AbortController())
    return row
  }
  const live=running('Plan a walk'),floating=running('Prepare a checklist')
  const browser=running('Review the garden'),dismiss=running('Review my calendar')
  const stale=running('Sort the receipts'),queued=running('Plan a picnic')
  queued.agent={provider:'Codex agent',steps:[{tool:'files.read',state:'running',target:'mac',
    title:'Private step title',detail:'Private file contents'}],files:[]}
  browser.browserStart=true
  hub.ai.agentModel=()=>({name:'Codex agent',provider:'ollama',local:true,enabled:true})
  hub.agent.run=async(self,{text})=>({action:'chat',reply:'Revised plan for '+text})
  const checkSteer=(row,text)=>{
    const request=asks.at(-1)
    assert.deepEqual([request.chatId,request.previousTurnId,request.target,request.text],
      [row.chatId,row.turnId,'mac',text])
    assert(request.linked && request.background && request.steer && request.luma && request.agent)
    assert(request.turnId && request.turnId!==row.turnId)
    assert(!request.previousHandoffId && !request.resumeTurnId && !request.context)
    assert(hub.sessions.active.get(row).signal.aborted)
    assert.equal(hub.sessions.rows.find(r=>r.turnId===request.turnId).self,web.id)
  }
  const checkStop=row=>{
    assert.deepEqual(operations.at(-1),{op:'stop',chatId:row.chatId,turnId:row.turnId,linked:true})
    assert(hub.sessions.active.get(row).signal.aborted)
  }
  await refresh()
  await open(stale.chatId)
  await page.click('#ask .la-more')
  await page.click('#session-steer')
  await page.fill('#text','Retain my draft')
  // Complete on desktop while the new instructions are in transit.
  beforeLinked=()=>{
    hub.sessions.active.delete(stale)
    stale.state='complete'
    stale.reply='Sorted on desktop'
  }
  await page.click('#session-queue')
  await transcript.getByText('Sorted on desktop').waitFor()
  assert.equal(await page.inputValue('#text'),'Retain my draft')
  assert.equal(asks.at(-1).previousTurnId,stale.turnId)
  await chats.refresh()
  assert.deepEqual(chats.messages(stale.chatId),[])
  await open(live.chatId)
  await page.locator('#session-stop').waitFor()
  await page.fill('#text','Include the coast')
  assert(await page.isVisible('#session-queue') && await page.isEnabled('#session-queue'))
  assert.equal(await page.textContent('#session-queue'),'Queue')
  await page.click('#ask .la-more')
  await page.click('#session-steer')
  await page.click('#session-queue')
  await transcript.getByText('Revised plan for Include the coast').waitFor()
  checkSteer(live,'Include the coast')
  await settled()
  await open(browser.chatId)
  await page.locator('#session-stop').waitFor()
  assert(await page.locator('#session-steer').evaluate(el=>el.hidden))
  await page.click('#session-stop')
  await transcript.getByText('Stopped.',{exact:true}).waitFor()
  checkStop(browser)
  await page.click('.la-launch')
  await choose(floating.text)
  assert(await panel.locator('.la-tools .la-stop').isVisible())
  assert(await panel.locator('.la-steer').isHidden())
  await panel.locator('.la-compose textarea').fill('Check the list again')
  await panel.getByRole('button',{name:'Queue follow-up'}).click()
  await panel.locator('.la-queued').getByText(/Check the list again/).waitFor()
  assert(!asks.some(request=>request.chatId===floating.chatId))
  await panel.locator('.la-cancel-queue').click()
  await panel.locator('.la-more').click()
  await panel.locator('.la-steer').click()
  await panel.locator('textarea').fill('Only three items')
  await panel.getByRole('button',{name:'Steer this chat'}).click()
  await panel.getByText('Revised plan for Only three items').first().waitFor()
  checkSteer(floating,'Only three items')
  await settled()
  await choose(dismiss.text)
  await panel.locator('.la-stop').click()
  await panel.locator('.la-preview').getByText('Stopped.',{exact:true}).waitFor()
  checkStop(dismiss)
  await settled()
  await chats.refresh()
  assert.deepEqual(chats.messages(browser.chatId),[])
  assert.deepEqual(chats.messages(dismiss.chatId),[])
  assert.deepEqual(chats.messages(live.chatId).map(m=>m.text),['Include the coast','Revised plan for Include the coast'])

  // Progress can change without a transcript revision. The disclosure and
  // queued request must stay bound to the desktop turn while it runs.
  await panel.locator('.la-collapse').click()
  await open(queued.chatId)
  const activity=page.locator('#agent-log details')
  await page.locator('#chat-live .progress-strip summary').filter({hasText:'Reading a file'}).click()
  await activity.locator('summary').filter({hasText:'1 step'}).click()
  await activity.locator('[data-state=running]').filter({hasText:'Read text'}).waitFor()
  assert.doesNotMatch(await activity.innerText(),/Private/)
  assert.doesNotMatch(await transcript.innerText(),/Running on the other device|Running on the linked computer/i)
  const prior=asks.length
  await page.fill('#text','List the picnic food')
  await page.click('#session-queue')
  await page.locator('#queued-follow-up').filter({hasText:'List the picnic food'}).waitFor()
  const revision=hub.state(web.id).linkedChatRevision
  queued.agent.steps[0].state='done'
  queued.agent.steps.push({tool:'math.calculate',state:'running'})
  await refresh()
  assert.equal(hub.state(web.id).linkedChatRevision,revision)
  await activity.locator('[data-state=done]').filter({hasText:'Read text'}).waitFor()
  await activity.locator('[data-state=running]').filter({hasText:'Calculation'}).waitFor()
  assert.equal(asks.length,prior)
  await page.click('.la-launch')
  await panel.locator('#agent-log summary').filter({hasText:'2 steps'}).waitFor()
  await panel.locator('.la-queued').getByText(/List the picnic food/).waitFor()
  await panel.locator('.la-collapse').click()
  hub.sessions.active.delete(queued)
  queued.agent.steps[1].state='done'
  queued.state='complete'
  queued.reply='The picnic has six guests.'
  queued.updatedAt=new Date().toISOString()
  await refresh()
  await transcript.getByText('Portal answer '+(prior+1)).waitFor()
  await refresh()
  assert.equal(asks.length,prior+1)
  const follow=asks.at(-1)
  assert.deepEqual([follow.chatId,follow.target,follow.text],[queued.chatId,'mac','List the picnic food'])
  assert(!follow.steer && !follow.linked && !follow.previousTurnId)
  assert(follow.context.includes(queued.reply))
  assert(await page.isHidden('#queued-follow-up'))

  // Only the owner who retrieves this exact prompt can answer it. Use the
  // coordinator's real handoff and replacement paths on a desktop turn.
  const responses=[]
  hub.sessions.grace=1
  const delegatedParent='Delegate a colour check',delegatedPrompt='Choose a delegated colour'
  hub.agent.run=async(self,{text},row)=>{
    if(self===web.id) return {reply:'Updated instructions received.'}
    if(text===delegatedParent){
      row.agent={provider:'Codex agent',files:[],steps:[]}
      await hub.sessions.delegate(row,[{machine:'mac',prompt:delegatedPrompt}])
      return {reply:'The delegated colour check finished.'}
    }
    const question=['Choose a colour',delegatedPrompt].includes(text)
    const prompt=question?{kind:'question',message:'Which colour should I use?'}:
      text==='Read the public page'?{kind:'approval',message:'Open this public page in Luma Browser?',
        origin:'https://lnkd.in',action:'Open https://lnkd.in/p/gFgf4YjD',browserMode:'background',
        machine:hub.devices(self).find(device=>device.id==='mac').name}:
      {kind:'manual',nativeStep:true,message:'Check the open window on the computer.'}
    row.agent={provider:'Codex agent',files:[],steps:[{tool:question?'askUser':'native.run',state:'running'}]}
    responses.push(await hub.sessions.handoffs.request(row,prompt))
    return {reply:'Colour selected.'}
  }
  const startOnDesktop=async text=>{
    const {session}=await hub.sessions.ask('mac',{chatId:randomUUID(),turnId:randomUUID(),target:'mac',
      text,agent:true,luma:true,background:true,modelFirst:true})
    await refresh()
    return {chatId:session.chatId,turnId:session.turnId,linked:true,handoffId:session.agent.handoff?.id}
  }
  const question=await startOnDesktop('Choose a colour')
  await open(question.chatId)
  await page.locator('#handoff-message').getByText('Which colour should I use?').waitFor()
  await page.fill('#handoff-answer','Blue')
  await page.click('#handoff-confirm')
  await transcript.getByText('Colour selected.').waitFor()
  assert.deepEqual(operations.filter(op=>op.op==='respond'),[{...question,op:'respond',decision:'answer',answer:'Blue'}])
  assert.deepEqual(responses,[{decision:'answer',answer:'Blue'}])
  await settled()
  const manual=await startOnDesktop('Check my window')
  await page.click('.la-launch')
  await choose('Check my window')
  await panel.locator('#handoff-message').getByText('Check the open window on the computer.').waitFor()
  await panel.locator('.la-compose textarea').fill('Switch to the checklist')
  await panel.getByRole('button',{name:'Send follow-up'}).click()
  await panel.getByText('Updated instructions received.').first().waitFor()
  const replacement=asks.at(-1)
  assert.deepEqual([replacement.chatId,replacement.previousTurnId,replacement.previousHandoffId],
    [manual.chatId,manual.turnId,manual.handoffId])
  assert(replacement.linked && replacement.steer)
  assert.equal(operations.filter(op=>op.op==='respond').length,1,'A new instruction never confirms the manual step')
  assert.deepEqual(responses,[{decision:'answer',answer:'Blue'}])
  await panel.locator('.la-collapse').click()
  await settled()
  await page.setViewportSize({width:390,height:844})
  const browserReview=await startOnDesktop('Read the public page')
  await open(browserReview.chatId)
  await page.locator('#handoff-message').getByText('Open this public page in Luma Browser?').waitFor()
  await page.getByRole('button',{name:'Open in Luma',exact:true}).click()
  await transcript.getByText('Colour selected.').waitFor()
  assert.deepEqual(operations.filter(op=>op.op==='respond').at(-1),{...browserReview,op:'respond',decision:'approve'})
  assert.deepEqual(responses.at(-1),{decision:'approve'})
  const parent=await startOnDesktop(delegatedParent)
  await open(parent.chatId)
  await page.locator('.la-results .la-task').getByText('Needs you').click()
  await transcript.getByText('Delegated task',{exact:true}).waitFor()
  await page.locator('#handoff-message').getByText('Which colour should I use?').waitFor()
  await page.fill('#handoff-answer','Green')
  await page.click('#handoff-confirm')
  await transcript.getByText('Delegated task finished.',{exact:true}).waitFor()
  const child=hub.sessions.rows.find(r=>r.parentTurnId===parent.turnId)
  assert(operations.some(r=>r.op==='respond' && r.turnId===child.turnId && r.linked && r.answer==='Green'))
  await chats.refresh()
  assert.deepEqual(chats.messages(child.chatId),[])
})
console.log('PASS linked desktop chats, live activity, queue delivery, owner handoffs, portal + popup controls, stale drafts and encrypted reload.')

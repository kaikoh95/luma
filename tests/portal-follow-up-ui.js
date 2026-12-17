// A queued prompt belongs only to its confirmed chat and settings in this tab.
// All requests use the intercepted owner transport and synthetic replies.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {Problem} from '../hub/core.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,chatId,turnId,other,open,settled,refresh,chats,history})=>{
  const turn={chatId,turnId,target:'mac',state:'running',browserStart:true,detail:'Planning step 1',updatedAt:new Date().toISOString(),
    agent:{provider:'Local',steps:[],serial:1}}
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),asks=[],stops=[]
  let revision='first',receipt
  hub.state=id=>{
    const snapshot=state(id)
    snapshot.chatSessions=[structuredClone(turn)]
    snapshot.agent={...snapshot.agent,revision}
    return snapshot
  }
  cloud.handle=async(id,request,signal)=>{
    const {op,data}=request
    if(op==='sessions' && data.op==='status'){
      if(receipt) await receipt.promise
      return {session:turn,result:{reply:'First reply'}}
    }
    if(op==='sessions' && data.op==='stop'){
      stops.push(data)
      Object.assign(turn,{state:'stopped',detail:'Stopped.'})
      return {session:turn,result:{reply:'Stopped.'}}
    }
    if(op==='ask'){
      asks.push(data)
      Object.assign(turn,{state:'running',turnId:data.turnId,browserStart:false})
      return {background:true,session:turn}
    }
    return handle(id,request,signal)
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const text=page.locator('#text'),stop=page.locator('#ask #session-stop:enabled')
  const queue=page.locator('#session-queue'),bar=page.locator('#queued-follow-up')
  await stop.waitFor()
  assert(await page.locator('#send').isHidden() && await page.locator('#chat-session').isHidden())
  const before=history().revision
  await text.fill('Summarize the reply')
  await text.press('Shift+Enter')
  assert((await text.inputValue()).includes('\n'))
  await text.press('Enter')
  await bar.filter({hasText:'Queued · Summarize the reply'}).waitFor()
  assert.equal(await text.inputValue(),'')
  await text.fill('Keep this draft')
  await text.press('Enter')
  assert.equal(await text.inputValue(),'Keep this draft')
  assert.equal(history().revision,before)
  assert.deepEqual([asks,stops],[[],[]])
  await open(other)
  assert(await bar.isHidden())
  await open(chatId)
  await bar.waitFor()
  assert.equal(await text.inputValue(),'Keep this draft')
  receipt=Promise.withResolvers()
  turn.state='complete'
  try{
    await refresh()
    await page.locator('#send').waitFor()
    assert.deepEqual(asks,[],'A summary alone must not release a queued prompt')
    await open(other)
    await text.fill('An unrelated draft')
  }finally{receipt.resolve()}
  for(let i=0;i<200 && !asks.length;i++) await delay(25)
  assert.equal(asks.length,1)
  await settled()
  assert.equal(await text.inputValue(),'An unrelated draft')
  await open(chatId)
  await stop.waitFor()
  await refresh()
  assert.equal(asks.length,1)
  assert.equal(asks[0].chatId,chatId)
  assert.equal(asks[0].text,'Summarize the reply')
  assert.match(asks[0].context,/First reply/)
  assert(!asks[0].steer && !asks[0].previousTurnId)
  assert.notEqual(asks[0].turnId,turnId)
  assert.equal(await text.inputValue(),'Keep this draft')
  await page.setViewportSize({width:320,height:700})
  assert(await page.locator('#ask').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.click('#ask .la-more')
  assert.deepEqual(await page.locator('#chat-file-menu').evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
  await page.keyboard.press('Escape')
  await page.locator('#chat-file-menu').waitFor({state:'hidden'})
  await page.click('#sidebar-toggle')
  await page.locator('#sidebar-close').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#sidebar-toggle[aria-expanded=false]').waitFor()
  await settled()
  assert.deepEqual(stops,[],'Escape dismisses the menu or drawer without stopping the task')
  assert.equal(await text.inputValue(),'Keep this draft')
  await queue.click()
  await bar.waitFor()
  revision='second'
  await refresh()
  await bar.filter({hasText:'Needs review'}).waitFor()
  await page.click('#edit-follow-up')
  await queue.click()
  await stop.evaluate(button=>window.oldStop=button.onclick)
  turn.turnId=randomUUID()
  await refresh()
  await bar.filter({hasText:'Needs review'}).waitFor()
  await page.evaluate(()=>window.oldStop({detail:1}))
  assert.deepEqual(stops,[])
  await page.click('#edit-follow-up')
  assert.equal(await text.inputValue(),'Keep this draft')
  await queue.click()
  await page.click('#cancel-follow-up')
  assert(await bar.isHidden())
  await text.fill('Next month')
  await text.press('Enter')
  await bar.waitFor()
  await text.fill('Another draft')
  await stop.click()
  await settled()
  assert.equal(await text.inputValue(),'Another draft')
  assert.deepEqual(stops,[{op:'stop',chatId,turnId:turn.turnId}])
  await bar.filter({hasText:'Needs review · Next month'}).waitFor()
  await page.click('#cancel-follow-up')
  await chats.refresh()
  assert(!chats.messages(chatId).some(m=>['Keep this draft','Next month','Another draft'].includes(m.text)))
  assert.equal(asks.length,1)
  turn.state='running'
  turn.turnId=randomUUID()
  await refresh()
  await text.fill('Retain on stop')
  await queue.click()
  await stop.click()
  await settled()
  assert.equal(await text.inputValue(),'Retain on stop')
  assert(await bar.isHidden())
  assert.equal(asks.length,1)

  // Escape follows the visible Stop action. It must disarm the pending
  // follow-up without overwriting a newer unsent draft.
  turn.state='running'
  turn.turnId=randomUUID()
  await refresh()
  await stop.waitFor()
  const prior=stops.slice()
  await text.fill('Queued before Escape')
  await queue.click()
  await bar.waitFor()
  await text.fill('Keep this separate draft')
  for(const modifier of ['Shift','Alt','Meta','Control']) await text.press(modifier+'+Escape')
  await settled()
  assert.deepEqual(stops,prior)
  assert(await stop.isVisible())
  await text.press('Escape')
  await page.locator('#send').waitFor()
  await settled()
  assert.deepEqual(stops,[...prior,{op:'stop',chatId,turnId:turn.turnId}])
  assert.equal(await text.inputValue(),'Keep this separate draft')
  await bar.filter({hasText:'Needs review · Queued before Escape'}).waitFor()
  assert.equal(asks.length,1)
  await chats.refresh()
  assert(!chats.messages(chatId).some(m=>['Queued before Escape','Keep this separate draft'].includes(m.text)))
})
// Stop can race the last successful step. The popup must disarm the
// matching queued prompt before the coordinator reports that completion.
await portalFixture(async({page,hub,chatId,turnId,open,settled,refresh})=>{
  const state=hub.state.bind(hub),asks=[],stops=[]
  const turn={chatId,turnId,target:'mac',luma:true,state:'running',updatedAt:new Date().toISOString()}
  hub.state=id=>{
    const snapshot=state(id)
    snapshot.agent={...snapshot.agent,enabled:true,lumaAgent:true,chatProviders:true}
    snapshot.chatSessions=[structuredClone(turn)]
    return snapshot
  }
  hub.sessions.ask=(_,request)=>asks.push(request)
  hub.sessions.handle=(_,data)=>{
    if(data.op==='stop'){
      stops.push(data)
      turn.state='complete'
    }
    return {session:turn,result:{reply:'Finished before Stop.'}}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await page.fill('#text','Keep this follow-up')
  await page.press('#text','Enter')
  await page.locator('#queued-follow-up').waitFor()
  await page.click('.la-launch')
  await page.locator('#la-panel textarea').press('Escape')
  await page.locator('#la-panel').waitFor({state:'hidden'})
  await settled()
  assert(await page.locator('.la-launch:focus').isVisible())
  assert(await page.locator('#ask #session-stop:enabled').isVisible())
  assert(await page.locator('#queued-follow-up').filter({hasText:'Queued · Keep this follow-up'}).isVisible())
  assert.deepEqual(stops,[],'Escape in the popup cannot stop the chat underneath it')
  await page.click('.la-launch')
  await page.click('#la-panel .la-chats')
  await page.locator('#la-list').getByRole('button',{name:/Organize a note/}).click()
  await page.click('#la-panel .la-stop')
  await page.locator('#transcript').getByText('Finished before Stop.').waitFor()
  await refresh()
  assert.deepEqual(stops,[{op:'stop',chatId,turnId}])
  assert.equal(await page.inputValue('#text'),'Keep this follow-up')
  assert.deepEqual(asks,[])
})
// A manual native step keeps the task running while it waits. Follow-ups
// replace that exact wait, never answer it or authorize a different step.
await portalFixture(async({page,hub,web,cloud,chatId,turnId,other,open,settled,refresh,chats})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),asks=[],decisions=[]
  const turn={chatId,turnId,target:'mac',state:'running',luma:true,updatedAt:new Date().toISOString(),
    agent:{provider:'Local',steps:[],serial:1}}
  const wait=(kind='manual')=>{
    turn.agent.serial++
    turn.agent.handoff={kind,id:randomUUID()}
    return turn.agent.handoff.id
  }
  let reject=false
  hub.state=id=>{
    const snapshot=state(id)
    snapshot.agent={...snapshot.agent,enabled:true,canConfigure:true,lumaAgent:true,chatProviders:true,revision:'one'}
    snapshot.chatSessions=[structuredClone(turn)]
    return snapshot
  }
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    if(op==='sessions' && data.op==='status'){
      const session=structuredClone(turn),h=session.agent.handoff
      if(!h) return {session,result:{reply:'Finished normally.'}}
      Object.assign(h,{nativeStep:true,machineId:'mac',machine:hub.device('mac',web.id).name,
        message:'Check the connected device.',...(h.kind==='approval'?{action:'Install the selected build.'}:{})})
      return {session}
    }
    if(op==='sessions' && data.op==='respond'){decisions.push(data);return {ok:true}}
    if(op==='ask'){
      asks.push(data)
      if(reject){
        wait('approval')
        throw new Problem(409,'The step changed.')
      }
      turn.turnId=data.turnId
      turn.state='running'
      delete turn.agent.handoff
      return {background:true,session:turn}
    }
    return handle(self,request,signal)
  }
  const first=wait()
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const text=page.locator('#text'),queue=page.locator('#session-queue'),bar=page.locator('#queued-follow-up')
  const manual=page.locator('#agent-handoff[data-handoff-kind="manual"] #handoff-confirm:enabled')
  const assertSent=async(index,message,prior,handoff)=>{
    for(let i=0;i<200 && asks.length<=index;i++) await delay(25)
    await settled()
    assert.equal(asks.length,index+1)
    const sent=asks[index]
    assert.deepEqual([sent.chatId,sent.text,sent.target,sent.steer,sent.previousTurnId,sent.previousHandoffId],
      [chatId,message,'mac',true,prior,handoff])
    assert.notEqual(sent.turnId,prior)
    assert.deepEqual(decisions,[])
  }
  await manual.waitFor()
  const viewport=page.viewportSize()
  await page.setViewportSize({width:320,height:700})
  const direct='Can you check Finder for me?'
  await text.fill(direct)
  assert.equal(await text.getAttribute('placeholder'),'Send a follow-up…')
  assert.equal(await queue.innerText(),'Send')
  assert(await page.locator('#ask').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.getByRole('button',{name:'Send follow-up'}).click()
  await assertSent(0,direct,turnId,first)
  await page.setViewportSize(viewport)
  await page.locator('#transcript').getByText(direct,{exact:true}).waitFor()
  await refresh()
  assert(await bar.isHidden())
  await chats.refresh()
  assert.deepEqual(chats.messages(chatId).map(m=>m.text),['Organize a note','Stopped to follow your updated instructions.',direct])

  const early='Please check the cable too.'
  await text.fill(early)
  await text.press('Enter')
  await bar.waitFor()
  await open(other)
  await text.fill('Keep this draft separate.')
  const second=wait()
  await refresh()
  await assertSent(1,early,asks[0].turnId,second)
  assert.equal(await text.inputValue(),'Keep this draft separate.')
  await open(chatId)
  await refresh()
  assert(await bar.isHidden())

  const previous=turn.turnId,third=wait()
  reject=true
  await refresh()
  await manual.waitFor()
  const follow='Ask before changing anything.'
  await text.fill(follow)
  await text.press('Enter')
  await assertSent(2,follow,previous,third)
  await page.locator('#agent-handoff[data-handoff-kind="approval"] #handoff-confirm:enabled').waitFor()
  assert.equal(await text.inputValue(),follow)
  assert.equal(await queue.innerText(),'Queue')
  await chats.refresh()
  assert.equal(chats.messages(chatId).at(-1).text,early)
  assert(!chats.messages(chatId).some(m=>m.text===follow))
  reject=false
  await text.press('Enter')
  await bar.waitFor()
  await refresh()
  assert.equal(asks.length,3)
  assert.deepEqual(decisions,[])
  delete turn.agent.handoff
  turn.state='complete'
  await refresh()
  await bar.waitFor({state:'hidden'})
  await settled()
  assert.equal(asks.length,4)
  assert.equal(asks[3].text,follow)
  assert.match(asks[3].context,/Finished normally/)
  assert(!asks[3].steer && !asks[3].previousTurnId && !asks[3].previousHandoffId)
  assert.deepEqual(decisions,[])
})
console.log('Portal follow-ups passed queue, manual waits, approval isolation, synced receipt, isolated drafts, mobile controls, stale turns, Stop and Escape.')

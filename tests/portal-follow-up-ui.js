// A queued prompt belongs only to its confirmed chat and settings in this tab.
// All requests use the intercepted owner transport and synthetic replies.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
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
  await page.click('#la-panel .la-chats')
  await page.locator('#la-list').getByRole('button',{name:/Organize a note/}).click()
  await page.click('#la-panel .la-stop')
  await page.locator('#transcript').getByText('Finished before Stop.').waitFor()
  await refresh()
  assert.deepEqual(stops,[{op:'stop',chatId,turnId}])
  assert.equal(await page.inputValue('#text'),'Keep this follow-up')
  assert.deepEqual(asks,[])
})
console.log('Portal follow-ups passed queue, synced receipt, isolated drafts, mobile controls, stale turns and Stop.')

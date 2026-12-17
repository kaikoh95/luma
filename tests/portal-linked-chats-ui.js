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
  let loads=0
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
  await page.click('#clear-chat')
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
})
console.log('PASS linked desktop chats, portal + floating follow-ups, draft isolation and encrypted reload.')

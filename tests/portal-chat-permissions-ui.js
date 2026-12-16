// Synthetic provider on a disposable owner workspace. Keep the actual relay,
// chat history, request validation and session code in the loop.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,web,desk,chatId,other,open,refresh,settled})=>{
  const provider={enabled:true,canConfigure:true,provider:'fixture',name:'Private model',
    revision:randomUUID(),chatPermission:'review',startInAgent:false,
    permissionModes:[{id:'review',label:'Ask first'},{id:'read',label:'Read only'}]}
  const asks=[],turns=[]
  const handle=cloud.handle.bind(cloud),state=hub.state.bind(hub)
  let tracked
  hub.state=id=>{
    const snapshot=state(id)
    if(tracked) for(const t of snapshot.chatSessions) if(t.chatId===chatId) t[tracked]=randomUUID()
    return snapshot
  }
  hub.agent.state=()=>({...provider})
  hub.agent.authorize=()=>provider
  hub.agent.run=async(self,query,row)=>{
    assert.equal(self,web.id)
    row.agent={provider:provider.name,steps:[],files:[]}
    turns.push({text:query.text,permission:row.agentPermission})
    return {reply:'Received '+turns.length,job:null,engine:{type:'model',name:provider.name}}
  }
  cloud.handle=(self,request,signal)=>{
    if(request.op==='ask') asks.push(request.data)
    return handle(self,request,signal)
  }
  const select=page.getByRole('combobox',{name:'Chat permissions'})
  const send=async text=>{
    const next=asks.length+1
    await page.fill('#text',text)
    await page.click('#send')
    await page.locator('#transcript').getByText('Received '+next,{exact:true}).last().waitFor()
    await settled()
    assert.equal(asks.at(-1).text,text)
    assert.equal(asks.at(-1).modelFirst,true)
    assert.equal(asks.at(-1).agent,true)
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await select.waitFor()
  assert.equal(await select.inputValue(),'')
  assert.equal(await select.locator('option:checked').textContent(),'Use saved permissions')
  assert.equal(await select.locator('option:checked').getAttribute('title'),'Saved for chat · Ask first')
  assert.deepEqual(await select.locator('option').allTextContents(),['Use saved permissions','Ask first','Read only'])
  await select.selectOption('read')
  await open(other)
  assert.equal(await select.inputValue(),'')
  await send('Summarize my options')
  assert(!Object.hasOwn(asks[0],'agentPermission'))
  assert(!Object.hasOwn(asks[0],'agentRevision'))
  await open(chatId)
  assert.equal(await select.inputValue(),'read')
  await page.setViewportSize({width:320,height:700})
  assert(await page.locator('#ask').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await send('Review the brief')
  assert.equal(asks[1].agentPermission,'read')
  assert.equal(asks[1].agentRevision,provider.revision)
  assert.deepEqual(turns,[{text:'Summarize my options',permission:undefined},{text:'Review the brief',permission:'read'}])
  await refresh()
  assert.equal(await select.inputValue(),'read')
  await page.selectOption('#target',desk.id)
  assert.equal(await select.inputValue(),'')
  await page.selectOption('#target','mac')
  assert.equal(await select.inputValue(),'')
  await select.selectOption('read')
  provider.revision=randomUUID()
  await refresh()
  assert.equal(await select.inputValue(),'')
  for(tracked of ['scheduleId','agentGoalId','goalId']){
    await refresh()
    assert(await select.isHidden())
  }
  tracked=undefined
  provider.canConfigure=false
  await refresh()
  assert(await select.isHidden())
  provider.canConfigure=true
  await refresh()
  await select.selectOption('read')
  await page.reload()
  await settled()
  assert.equal(await select.inputValue(),'')
  assert.equal(asks.length,2)
  console.log('Portal agent permissions passed scoped selection, inheritance, machine and revision changes, schedule and goal exclusions, and reload.')
})

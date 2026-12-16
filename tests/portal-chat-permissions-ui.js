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
  const settings=page.locator('#ask .la-options')
  const checkPermission=async(value,choose)=>{
    await page.click('#ask .la-more')
    await settings.click()
    const dialog=page.getByRole('dialog',{name:'Chat settings'})
    const select=dialog.getByRole('combobox',{name:'Permissions'})
    assert.equal(await select.inputValue(),value)
    assert.deepEqual(await select.locator('option').allTextContents(),['Use saved permissions','Ask first','Read only'])
    if(choose) await select.selectOption(choose)
    await dialog.getByRole('button',{name:'Apply',exact:true}).click()
    await dialog.waitFor({state:'hidden'})
    if(choose||value) assert.match(await settings.getAttribute('aria-label'),/Private model · Read only/)
    else assert.equal(await settings.getAttribute('aria-label'),'Chat settings · Private model')
  }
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
  await checkPermission('','read')
  await open(other)
  await checkPermission('')
  await send('Summarize my options')
  assert(!Object.hasOwn(asks[0],'agentPermission'))
  assert(!Object.hasOwn(asks[0],'agentRevision'))
  await open(chatId)
  await checkPermission('read')
  await page.setViewportSize({width:320,height:700})
  assert(await page.locator('#ask').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await send('Review the brief')
  assert.equal(asks[1].agentPermission,'read')
  assert.equal(asks[1].agentRevision,provider.revision)
  assert.deepEqual(turns,[{text:'Summarize my options',permission:undefined},{text:'Review the brief',permission:'read'}])
  await refresh()
  await checkPermission('read')
  await page.selectOption('#target',desk.id)
  await checkPermission('')
  await page.selectOption('#target','mac')
  await checkPermission('','read')
  provider.revision=randomUUID()
  await refresh()
  await checkPermission('')
  for(tracked of ['scheduleId','agentGoalId','goalId']){
    await refresh()
    assert(await settings.evaluate(el=>el.hidden))
  }
  tracked=undefined
  provider.canConfigure=false
  await refresh()
  assert(await settings.evaluate(el=>el.hidden))
  provider.canConfigure=true
  await refresh()
  await checkPermission('','read')
  await page.reload()
  await settled()
  await checkPermission('')
  assert.equal(asks.length,2)
  console.log('Portal agent permissions passed scoped selection, inheritance, machine and revision changes, schedule and goal exclusions, and reload.')
})

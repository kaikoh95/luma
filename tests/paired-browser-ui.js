import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {pairedBrowser} from './paired-browser-fixture.js'

// All tabs are fresh, offline and routed to an in-memory page. Exercise
// real DOM control matching and both authenticated legs of machinePoll.
const url='https://example.com/garden'
const body='<h1>The garden</h1><label>Flower <input id="flower" value="Hidden field value"></label>'+
  '<select aria-label="Colour"><option>Blue</option><option>Yellow</option></select>'+
  '<button type="button" onclick="document.querySelector(\'h1\').textContent=\'First option\'">Show list</button>'+
  '<button type="button" onclick="document.querySelector(\'h1\').textContent=\'Second option\'">Gallery</button>'
const last=p=>JSON.parse(JSON.parse(p.observations.split('\n').at(-1)).result)
async function setup(t,pause){
  const pages=[]
  let instance
  const browser={info:()=>({preferred:'Safari',selected:'Google Chrome',available:['Google Chrome']}),detect:()=>'/fixture',canOpenWindow:()=>false,live:async(_path,signal,mode)=>{
    assert.equal(mode,'background')
    instance=await chromium.launch({headless:true})
    const context=await instance.newContext({offline:true,serviceWorkers:'block',acceptDownloads:false})
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',body}))
    return {async create(address){
      assert.equal(address.href,url)
      const page=await context.newPage()
      await page.goto(url)
      pages.push(page)
      return {page,signal,serial:1,readable:true,check:()=>signal.throwIfAborted(),close:()=>page.close()}
    },close:()=>instance.close()}
  }}
  t.after(async()=>instance?.close())
  const plan=(p,n)=>{
    if(n===1) return {tool:'liveBrowser',input:{op:'open',url}}
    if(n===2 && pause) return pause.promise
    if(n===2) return {tool:'liveBrowser',input:{op:'click',ref:last(p).controls.find(c=>c.label==='Show list').ref,
      impact:'Changes the displayed layout',alternative:'Leave the current layout'}}
    return {tool:'finish',input:{},answer:'Study checked the garden'}
  }
  const f=await pairedBrowser(t,{browser,plan})
  await f.run()
  const open=await f.wait('approval')
  assert.equal(open.canOpenWindow,false)
  assert.equal(pages.length,0)
  await f.respond(open,'approve')
  const step=pause?await f.advance(()=>f.source.hub.sessions.handle(f.actor.id,{...f.ids,op:'status'}).session.agent.browserControl):
    await f.wait('approval')
  assert.equal(step.canControl,true)
  if(pause){
    assert.equal(step.canPreview,true)
    assert.equal(step.tab,'b1')
    assert.equal(step.machineId,f.machine.id)
    await pages[0].addStyleTag({content:'body{background:repeating-linear-gradient(150deg,#ddffc0,#8dcabb 40px,#ddffc0 80px)}'})
    let done=false
    const pending=f.read('browserPreview',{handoffId:step.id}).finally(()=>{done=true})
    pending.catch(()=>{})
    await f.advance(()=>done)
    const response=await pending
    assert.deepEqual(response,{handoffId:step.id,liveTab:step.tab,preview:{frame:response.preview.frame}})
    assert.ok(response.preview.frame?.startsWith('/9j/'))
    assert.ok(f.packets.some(p=>p.data.surface?.fragment))
    assert.doesNotMatch(JSON.stringify(f.packets.map(p=>p.data.surface)),/The garden|Hidden field value|Show list|viewId/)
    assert.ok(!JSON.stringify([f.calls,f.source.hub.data,f.destination.hub.data]).includes(response.preview.frame))
    await assert.rejects(f.surface(step,{op:'inspect'}),{status:409})
  }else{
    assert.equal(step.liveTab,'b1')
    assert.equal(step.machine,'Study')
    assert.equal(step.canPreview,true)
    let done=false
    const pending=f.read('browserPreview',{handoffId:step.id}).finally(()=>{done=true})
    pending.catch(()=>{})
    await f.advance(()=>done)
    const {preview}=await pending
    assert.ok(preview.frame?.startsWith('/9j/'))
    assert.deepEqual(preview.controls.map(c=>[c.label,c.target]),[['Show list',true]])
    assert.doesNotMatch(JSON.stringify(preview),/Hidden field value|manualRef|controlId/)
    assert.equal(JSON.stringify(f.source.hub.data).includes(preview.frame),false)
    assert.equal(step.impact,'Changes the displayed layout')
    assert.equal(step.alternative,'Leave the current layout')
  }
  assert.equal(pages.length,1)
  const [page]=pages
  assert.equal(await page.locator('h1').innerText(),'The garden')
  await f.respond(step,'takeover')
  const handoff=await f.wait('browser')
  assert.equal(handoff.liveTab,step.liveTab||step.tab)
  assert.equal(handoff.canControl,true)
  assert.equal(handoff.machineId,f.machine.id)
  assert.equal(handoff.website,undefined)
  assert.equal(handoff.canRequestScreen,undefined)
  return {...f,step,handoff,page,pages}
}

test('a portal owner takes over a paired public tab, uses current controls and returns it to its agent',async t=>{
  const f=await setup(t)
  const {page,handoff}=f
  const act=input=>f.surface(handoff,input)
  await page.addStyleTag({content:'body{background:linear-gradient(150deg,#ddffc0,#8dcabb)}'})
  let state=await act({op:'inspect'})
  assert.equal(state.handoffId,handoff.id)
  assert.equal(state.liveTab,'b1')
  assert.match(state.view.text,/The garden/)
  const image=state.view.frame
  assert.ok(image?.startsWith('/9j/'))
  assert.ok(f.packets.some(p=>p.data.surface?.fragment))
  assert.doesNotMatch(JSON.stringify(state),/Hidden field value/)
  const command=(label,value)=>{
    const {op,ref}=state.view.controls.find(c=>c.label===label)
    return {viewId:state.viewId,op,ref,...(value?{value}:{})}
  }
  const fill=command('Flower','Tulip')
  await assert.rejects(act({...fill,value:'password'}),{status:400})
  state=await act(fill)
  assert.equal(await page.locator('#flower').inputValue(),'Tulip')
  await assert.rejects(act(fill),{status:409})
  state=await act(command('Colour','Yellow'))
  assert.equal(await page.locator('select').inputValue(),'Yellow')
  state=await act({op:'scroll',viewId:state.viewId,direction:'down'})
  state=await act(command('Gallery'))
  assert.match(state.view.text,/Second option/)
  assert.equal(f.calls.length,2)
  await f.respond(handoff,'continue')
  await assert.rejects(act({op:'inspect'}),{status:409})
  assert.equal((await f.finish()).reply,'Study checked the garden')
  const receipt=(await f.read('status')).session.agent.steps.at(-1)
  assert.equal(receipt.kind,'browser')
  assert.equal(receipt.target,f.machine.id)
  assert.doesNotMatch(JSON.stringify(receipt),/example\.com|Tulip|Second option/)
  assert.equal(f.calls.length,3)
  assert.match(last(f.calls.at(-1)).text,/Second option/)
  assert.equal(f.pages.length,1)
  assert.doesNotMatch(JSON.stringify(f.packets),/Hidden field value/)
  assert.doesNotMatch(JSON.stringify(f.source.hub.data)+JSON.stringify(f.source.wire),/Second option|Tulip|Hidden field value/)
  assert.ok(!JSON.stringify([f.calls,f.source.hub.data,f.destination.hub.data]).includes(image))
})

test('a paired transition to a private screen clears the public surface and exposes only the separate landing page',async t=>{
  const f=await setup(t)
  await f.page.setContent('<h1>Private screen</h1><input type=password value="Private field">')
  const result=await f.surface(f.handoff,{op:'inspect'})
  assert.deepEqual(result.view,{private:true,text:'',controls:[]})
  await f.respond(f.handoff,'continue')
  const privateStep=await f.wait('browser')
  assert.equal(privateStep.website,url)
  assert.equal(privateStep.canControl,undefined)
  await f.respond(privateStep,'continue')
  await f.finish()
  assert.doesNotMatch(JSON.stringify(f.packets)+JSON.stringify(f.calls),/Private screen|Private field/)
})

test('a proactive paired takeover discards the pending plan and inspect alone never resumes it',async t=>{
  const gate=Promise.withResolvers()
  const oldPlan={tool:'liveBrowser',input:{op:'close',tab:'b1'}}
  t.after(()=>gate.resolve(oldPlan))
  const f=await setup(t,gate)
  await assert.rejects(f.read('browserPreview',{handoffId:f.step.id}),{status:409})
  await assert.rejects(f.respond(f.step,'takeover'),{status:409})
  gate.resolve(oldPlan)
  const read=await f.surface(f.handoff,{op:'inspect'})
  assert.equal(read.liveTab,'b1')
  assert.equal(f.calls.length,2)
  assert.equal((await f.read('status')).session.agent.handoff.id,f.handoff.id)
  await f.respond(f.handoff,'continue')
  assert.equal((await f.finish()).reply,'Study checked the garden')
  assert.match(last(f.calls.at(-1)).text,/The garden/)
})

test('stopping the owner chat during a takeover closes the hosted tab and never repeats the proposed action',async t=>{
  const f=await setup(t)
  const {viewId,view}=await f.surface(f.handoff,{op:'inspect'})
  await f.read('stop')
  await f.advance(()=>f.host.tasks.size===0 && f.page.isClosed() && !f.destination.hub.sessions.active.size)
  await assert.rejects(f.respond(f.handoff,'continue'),{status:409})
  await assert.rejects(f.surface(f.handoff,{op:'click',viewId,ref:view.controls[0].ref}),{status:409})
  assert.equal(f.calls.length,2)
  assert.equal(f.destination.hub.sessions.active.size,0)
})

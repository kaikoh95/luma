// Only synthetic session metadata over the intercepted owner transport.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,desk,settled,refresh,history})=>{
  const revision=history().revision
  const calls=[],other=[]
  let hold,shared=false,allowed=false,owner=true
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  hub.state=id=>{
    const s=state(id)
    if(!owner) s.account={...s.account,role:'member'}
    Object.assign(s.devices.find(d=>d.id===desk.id),{shared,online:true})
    return s
  }
  cloud.services.assistance.status=()=>({available:true,canRequest:allowed})
  cloud.handle=async(self,req,signal)=>{
    if(req.op==='inventory') assert.equal(req.data.target,'mac')
    if(['assist','resolve','approve'].includes(req.op)){other.push(req.op);throw Error('Unexpected device request')}
    return handle(self,req,signal)
  }
  hub.readTmux=async({countOnly,allowNames=true})=>{
    countOnly ||= !allowNames
    calls.push(countOnly)
    if(hold && !countOnly){hold.started.resolve();await hold.done.promise}
    return {inventory:{checkedAt:new Date().toISOString(),total:1,attached:1,
      ...(!countOnly?{sessions:[{name:'private-label',attached:true,windows:2}]}:{})}}
  }
  await page.goto(site+'/workspace#machines')
  await settled()
  assert.equal(await page.locator('#machines [data-inventory]').count(),0)
  assert.match(await page.locator('.pool-access').textContent(),/Add account.*local member/)
  await page.locator('#rail [data-nav=advanced]').press('Enter')
  const open=page.getByRole('button',{name:'Check sessions',exact:true})
  const picker=page.locator('#advanced-machine')
  await open.waitFor()
  assert.equal(new URL(page.url()).hash,'#advanced')
  assert.equal(await picker.inputValue(),'mac')
  await picker.selectOption(desk.id)
  assert(await open.isDisabled())
  assert.match(await page.innerText('#advanced-status'),/Windows.*Online/)
  assert.equal(await page.inputValue('#target'),'mac')
  await refresh()
  assert.equal(await picker.inputValue(),desk.id)
  shared=true
  await refresh()
  assert.equal(await picker.locator('option').count(),2)
  assert.equal(await picker.inputValue(),'')
  assert(await open.isDisabled())
  await picker.selectOption('mac')
  owner=false
  await refresh()
  assert(await open.isDisabled())
  owner=true
  await refresh()
  assert(await open.isEnabled())
  assert.deepEqual(calls,[])
  await open.press('Enter')
  const dialog=page.getByRole('dialog',{name:'tmux sessions'})
  const button=name=>dialog.getByRole('button',{name,exact:true})
  const label=dialog.getByText('private-label')
  await button('Show names').waitFor()
  assert.deepEqual(calls,[true])
  assert.deepEqual(await dialog.locator('dd').allTextContents(),['1','1','0'])
  assert.equal(await label.count(),0)
  await button('Show names').click()
  await label.waitFor()
  assert.deepEqual(calls,[true,false])
  await button('Hide names').click()
  await label.waitFor({state:'detached'})
  await button('Refresh').click()
  await dialog.getByText('View up to 48 names here, outside chat.').waitFor()
  assert.deepEqual(calls,[true,false,true])
  await button('Close').click()
  assert(await open.evaluate(el=>el===document.activeElement))
  await refresh()
  assert.equal(await page.locator('dialog.session-view').count(),0)
  await open.click()
  hold={started:Promise.withResolvers(),done:Promise.withResolvers()}
  await button('Show names').click()
  await hold.started.promise
  await page.evaluate(()=>location.hash='usage')
  await dialog.waitFor({state:'detached'})
  hold.done.resolve()
  await refresh()
  assert(!(await page.locator('body').textContent()).includes('private-label'))
  assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('private-label')))
  assert.equal(history().revision,revision)
  hold=null
  const before=calls.length
  await page.evaluate(()=>location.hash='chat')
  await page.fill('#text','Check tmux sessions')
  await page.click('#send')
  const card=page.getByRole('region',{name:'tmux session summary'})
  await card.waitFor()
  assert.deepEqual(calls.slice(before),[true])
  assert.deepEqual(await card.locator('dd').allTextContents(),['1','1','0'])
  assert.doesNotMatch(JSON.stringify(hub.data.chatRuns),/private-label|"inventory"|"tmux":/)
  const inspect=card.getByRole('button',{name:'Open sessions'})
  await inspect.press('Enter')
  await button('Show names').waitFor()
  assert.deepEqual(calls.slice(before),[true,true])
  await button('Show names').click()
  await label.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  assert(await inspect.evaluate(node=>document.activeElement===node))
  await page.setViewportSize({width:320,height:720})
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert(!await page.evaluate(()=>document.body.textContent.includes('private-label')))
  const violations=await page.evaluate(async()=>(await axe.run('.tmux-card',
    {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(item=>item.id))
  assert.deepEqual(violations,[])
  const after=calls.length
  await refresh()
  assert.equal(calls.length,after)
  await page.fill('#text','Leave this draft alone')
  await page.evaluate(()=>location.hash='advanced')
  await open.waitFor()
  assert(await page.locator('#advanced-screen').isHidden())
  allowed=true
  await refresh()
  const guide=page.getByRole('button',{name:'Show screen controls'})
  await guide.waitFor()
  assert(await page.locator('#advanced').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(await page.evaluate(async()=>(await axe.run('#advanced',
    {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(v=>v.id)),[])
  await guide.press('Enter')
  await page.waitForSelector('#request-screen:focus')
  assert.equal(await page.inputValue('#text'),'Leave this draft alone')
  assert.deepEqual(other,[])
  assert.equal(calls.length,after)
})
// A second browser or a replacement screen cannot inherit an attended check.
// Requests and frames here are intercepted fixtures, never OS operations.
await portalFixture(async({page,hub,cloud,desk,web,settled,refresh})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  const calls=[],actions=[],target=desk.id
  const image=await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg'))
  let session,held
  hub.state=id=>{
    const snapshot=state(id)
    Object.assign(snapshot.devices.find(d=>d.id===target),{online:true,platform:'linux'})
    return snapshot
  }
  const approval={id:'fixture-screen',target,sender:web.id,hosting:false,active:true,inventoryV1:true,until:Date.now()+90000}
  session={...approval,id:'other-browser'}
  const status=()=>({available:true,targets:[{id:target,platform:'linux',canRequest:true,inventoryV1:true}],session})
  cloud.services.assistance.status=status
  cloud.handle=async(self,req,signal)=>{
    if(req.op==='assist'){
      const {op}=req.data
      if(op==='frame') return {image}
      actions.push(op)
      if(op==='request') session={...approval,active:false}
      if(op==='stop') session=undefined
      return status()
    }
    if(req.op==='inventory'){
      calls.push(req.data)
      if(held){held.started.resolve();await held.release.promise}
      return {checkedAt:new Date().toISOString(),total:1,attached:0,
        ...(!req.data.countOnly?{sessions:[{name:'attended-row',windows:1,attached:false}]}:{})}
    }
    return handle(self,req,signal)
  }
  await page.goto(site+'/workspace#advanced')
  await settled()
  const check=page.locator('#advanced-check'),dialog=page.locator('.session-view')
  await page.selectOption('#advanced-machine',target)
  assert(await check.isDisabled())
  assert.deepEqual(actions,[])
  session=undefined
  await refresh()
  await page.click('#advanced-screen')
  await page.selectOption('#target',target)
  await page.click('#request-screen')
  await page.waitForSelector('#live-time')
  await page.click('#rail [data-nav=advanced]')
  assert(await check.isDisabled())
  for(const restriction of [{inventoryV1:false},{manual:true},{sender:'different-member'}]){
    session={...approval,...restriction}
    await refresh()
    assert(await check.isDisabled())
  }
  session={...approval}
  await refresh()
  assert.deepEqual(actions,['request'])
  assert.deepEqual(calls,[])
  await check.press('Enter')
  const reveal=dialog.getByRole('button',{name:'Show names'})
  await reveal.click()
  await dialog.getByText('attended-row').waitFor()
  assert.deepEqual(calls,[true,false].map(countOnly=>({target,countOnly,sessionId:approval.id})))
  await dialog.getByRole('button',{name:'Hide names'}).click()
  held={started:Promise.withResolvers(),release:Promise.withResolvers()}
  await reveal.click()
  await held.started.promise
  session={...approval,id:'replacement'}
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await dialog.waitFor({state:'detached'})
  held.release.resolve()
  await settled()
  assert(await check.isDisabled())
  assert.deepEqual(actions,['request'])
  assert(!await page.evaluate(()=>document.body.textContent.includes('attended-row')))
})
// An owner link can browse the coordinator before it has any screen rights.
// Only a separately approved, tab-bound screen can receive a terminal action.
for(const coordinator of [true,false]) await portalFixture(async({page,hub,cloud,desk,web,settled,refresh,history})=>{
  const target=coordinator?'mac':desk.id,ref='a'.repeat(32),id='fixture-screen',requests=[],reads=[]
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),revision=history().revision
  const image=await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg'))
  let session,owner=true,held,stale=false
  const grant={id,target,sender:web.id,hosting:false,active:true,inventoryV1:true,terminalV1:true,until:Date.now()+90000}
  hub.state=self=>{
    const snapshot=state(self)
    if(!owner) snapshot.account={...snapshot.account,role:'member'}
    if(!coordinator) Object.assign(snapshot.devices.find(d=>d.id===target),{platform:'linux',online:true})
    return snapshot
  }
  const status=()=>({available:true,targets:[{id:target,canRequest:true,...(!coordinator?{inventoryV1:true}:{})}],session})
  cloud.services.assistance.status=status
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    if(op==='inventory'){
      reads.push(data)
      if(session?.terminalRef) return {checkedAt:new Date().toISOString(),total:0,attached:0}
      return {checkedAt:new Date().toISOString(),total:1,attached:0,
        ...(!data.countOnly?{sessions:[{name:'private-only',windows:1,attached:false,ref}]}:{})}
    }
    if(op!=='assist') return handle(self,request,signal)
    if(data.op==='frame') return {image}
    if(data.op==='request'){
      assert.equal(data.target,target)
      session={...grant,terminalV1:false}
      return status()
    }
    requests.push(data)
    if(stale) return {ok:false}
    if(held){held.started.resolve();await held.release.promise}
    session={...grant,...(data.op==='terminalAttach'?{terminalRef:ref}:{})}
    return {ok:true}
  }
  await page.goto(site+'/workspace')
  await settled()
  await page.selectOption('#target',target)
  await page.fill('#text','Keep this draft')
  const advanced=page.locator('#rail [data-nav=advanced]'),check=page.locator('#advanced-check')
  const modal=page.locator('.session-view'),button=name=>modal.getByRole('button',{name,exact:true})
  const reveal=async()=>{
    await button('Show names').click()
    await modal.getByText('private-only').waitFor()
  }
  const sessions=page.locator('#live-assist [data-do=assist-terminal]'),detach=page.locator('#live-assist [data-do=assist-detach]')
  await page.click('#request-screen')
  await page.waitForSelector('#live-time')
  await settled()
  await advanced.click()
  await page.selectOption('#advanced-machine',target)
  await check.click()
  await reveal()
  assert.equal(await button('Attach').count(),0)
  await button('Close').click()
  assert.match(await page.innerText('#advanced-guide'),/next screen request/)
  for(const work of [{stage:'running'},{stage:'waiting'}]){
    session={...grant,work}
    await refresh()
    await check.click()
    await reveal()
    assert.equal(await button('Attach').count(),0)
    await button('Close').click()
  }
  session={...grant}
  await refresh()
  await check.press('Enter')
  await reveal()
  await button('Attach').press('Enter')
  assert(await button('Cancel').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Escape')
  assert(await button('Attach').evaluate(el=>el===document.activeElement))
  await button('Attach').click()
  assert.deepEqual(requests,[])
  owner=false
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await modal.waitFor({state:'detached'})
  assert(await check.isDisabled())
  assert(!await page.evaluate(()=>document.body.textContent.includes('private-only')))
  owner=true
  await refresh()
  if(!coordinator) await page.setViewportSize({width:320,height:740})
  await check.click()
  await reveal()
  const checkLayout=async()=>{
    assert(await modal.evaluate(el=>[el,...el.querySelectorAll('*')].every(node=>node.scrollWidth<=node.clientWidth+1)))
    assert.deepEqual(await modal.evaluate(async el=>(await axe.run(el,
      {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(v=>v.id)),[])
  }
  await checkLayout()
  if(coordinator){
    stale=true
    await button('Attach').click()
    await button('Confirm attach').click()
    await modal.getByText(/list may have expired/).waitFor()
    assert.equal(await button('Attach').count(),0)
    assert.deepEqual(requests.splice(0),[{op:'terminalAttach',target,id,ref}])
    stale=false
    await button('Refresh').click()
    await reveal()
  }
  await button('Attach').press('Enter')
  await checkLayout()
  held={started:Promise.withResolvers(),release:Promise.withResolvers()}
  await button('Confirm attach').press('Enter')
  await held.started.promise
  await page.keyboard.press('Enter')
  held.release.resolve()
  await modal.waitFor({state:'detached'})
  await detach.waitFor()
  assert.deepEqual(requests,[{op:'terminalAttach',id,target,ref}])
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  assert.equal(history().revision,revision)
  assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('private-only')))
  assert(await page.locator('#live-terminal').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await sessions.press('Enter')
  await button('Detach').waitFor()
  await modal.getByText('No sessions on this server.').waitFor()
  await checkLayout()
  await page.keyboard.press('Escape')
  await modal.waitFor({state:'detached'})
  assert(await sessions.evaluate(el=>el===document.activeElement))
  if(coordinator) await detach.press('Enter')
  else{
    await sessions.click()
    await button('Detach').press('Enter')
    await modal.waitFor({state:'detached'})
  }
  await detach.waitFor({state:'hidden'})
  assert.deepEqual(requests,[{op:'terminalAttach',id,target,ref},{op:'terminalDetach',id,target,ref}])
  assert(await page.locator('#live-time').isVisible())
  assert(reads.every(request=>request.target===target && request.sessionId===(coordinator?undefined:id)))
})
console.log('Passed Advanced selection, owner inventory, scoped terminal actions and stale-session rejection.')

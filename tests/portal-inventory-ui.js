// Synthetic session metadata, visual frames and input over the intercepted owner transport.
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
  assert.deepEqual(await page.locator('#rail nav [data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),
    ['chats','organizer','goals','schedules','workflows','clips','machines','advanced','activity'])
  assert.match(await page.locator('#rail [data-nav=activity]').getAttribute('aria-keyshortcuts'),/Control\+9/)
  await page.keyboard.press('Control+9')
  await page.locator('[data-page=activity] h1').waitFor()
  assert.equal(await page.innerText('[data-page=activity] h1'),'History')
  assert.equal(new URL(page.url()).hash,'#activity')
  assert.deepEqual(await page.locator('.rail-bottom [data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),['usage','settings'])
  assert.deepEqual(calls,[])
  await page.locator('#rail [data-nav=advanced]').press('Enter')
  const list=page.locator('#advanced section.session-view'),picker=page.locator('#advanced-machine')
  const label=list.getByText('private-label')
  const reload=list.getByRole('button',{name:'Refresh',exact:true})
  await label.waitFor()
  assert.equal(new URL(page.url()).hash,'#advanced')
  assert.equal(await picker.inputValue(),'mac')
  assert.equal(await page.locator('dialog[open]').count(),0)
  assert.deepEqual(calls,[false])
  assert.equal(await list.locator('li .sv-attached').count(),1)
  await refresh()
  assert.deepEqual(calls,[false])
  await picker.selectOption(desk.id)
  assert.equal(await list.count(),0)
  assert.match(await page.innerText('#advanced-status'),/Windows.*Online/)
  assert.equal(await page.inputValue('#target'),'mac')
  await refresh()
  assert.equal(await picker.inputValue(),desk.id)
  shared=true
  await refresh()
  assert.equal(await picker.inputValue(),'')
  assert.equal(await list.count(),0)
  await picker.selectOption('mac')
  await label.waitFor()
  owner=false
  await refresh()
  assert.equal(await list.count(),0)
  assert.match(await page.innerText('#advanced-inventory'),/pool owner/)
  owner=true
  await refresh()
  await label.waitFor()
  assert.deepEqual(calls,[false,false,false])
  hold={started:Promise.withResolvers(),done:Promise.withResolvers()}
  await reload.press('Enter')
  await hold.started.promise
  await page.evaluate(()=>location.hash='usage')
  await list.waitFor({state:'detached'})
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
  await page.fill('#text','Leave this draft alone')
  await page.setViewportSize({width:320,height:720})
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert(!await page.evaluate(()=>document.body.textContent.includes('private-label')))
  const violations=await page.evaluate(async()=>(await axe.run('.tmux-card',
    {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(item=>item.id))
  assert.deepEqual(violations,[])
  await card.getByRole('button',{name:'Open sessions'}).press('Enter')
  await label.waitFor()
  assert.equal(new URL(page.url()).hash,'#advanced')
  assert.equal(await page.locator('#advanced-title:focus').count(),1)
  assert.deepEqual(calls.slice(before),[true,false])
  assert(await page.locator('#advanced-screen').isHidden())
  allowed=true
  await refresh()
  await page.getByRole('button',{name:'Request access',exact:true}).waitFor()
  assert(await page.locator('#advanced').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(await page.evaluate(async()=>(await axe.run('#advanced',
    {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(v=>v.id)),[])
  assert.equal(await page.inputValue('#text'),'Leave this draft alone')
  assert.deepEqual(other,[])
  assert.deepEqual(calls.slice(before),[true,false])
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
  const list=page.locator('#advanced section.session-view')
  await list.getByText('attended-row').waitFor()
  assert.deepEqual(calls.splice(0),[{target:'mac',countOnly:false}])
  await page.selectOption('#advanced-machine',target)
  assert.equal(await list.count(),0)
  assert.deepEqual(actions,[])
  session=undefined
  await refresh()
  await page.getByRole('button',{name:'Choose in chat'}).click()
  await page.selectOption('#target',target)
  await page.click('#request-screen')
  await page.waitForSelector('#live-time')
  await page.click('#rail [data-nav=advanced]')
  assert.equal(await list.count(),0)
  for(const restriction of [{inventoryV1:false},{manual:true},{sender:'different-member'}]){
    session={...approval,...restriction}
    await refresh()
    assert.equal(await list.count(),0)
  }
  session={...approval}
  await refresh()
  await list.getByText('attended-row').waitFor()
  await refresh()
  assert.deepEqual(actions,['request'])
  assert.deepEqual(calls,[{target,countOnly:false,sessionId:approval.id}])
  held={started:Promise.withResolvers(),release:Promise.withResolvers()}
  await list.getByRole('button',{name:'Refresh'}).click()
  await held.started.promise
  session={...approval,id:'replacement'}
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await list.waitFor({state:'detached'})
  held.release.resolve()
  await settled()
  assert.deepEqual(actions,['request'])
  assert(!await page.evaluate(()=>document.body.textContent.includes('attended-row')))
})
// An owner link can browse the coordinator before it has any screen rights.
// Only this tab's approved, human-operated screen can display a live pane.
for(const coordinator of [true,false]) await portalFixture(async({page,hub,cloud,desk,web,settled,refresh,history})=>{
  const target=coordinator?'mac':desk.id,ref='a'.repeat(32),id='fixture-screen',requests=[],reads=[]
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),revision=history().revision
  const image=await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg'))
  const frame={pane:'%12',cols:80,rows:20,x:1,y:0,clipped:false,lines:['<b>private-frame</b>']}
  const grant={id,target,sender:web.id,hosting:false,active:true,inventoryV1:true,terminalV1:true,terminalInline:true,until:Date.now()+120000}
  let session,owner=true,held,stale=false,frames=0,canRequest=true
  const sent=Promise.withResolvers()
  hub.state=self=>{
    const snapshot=state(self)
    if(!owner) snapshot.account={...snapshot.account,role:'member'}
    if(!coordinator) Object.assign(snapshot.devices.find(d=>d.id===target),{platform:'linux',online:true})
    return snapshot
  }
  const status=()=>({available:true,targets:[{id:target,canRequest,...(!coordinator?{inventoryV1:true}:{})}],session})
  cloud.services.assistance.status=status
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    if(op==='inventory'){
      reads.push(data)
      return {checkedAt:new Date().toISOString(),total:1,attached:session?.terminalRef?1:0,
        sessions:[{name:'private-only',windows:1,attached:!!session?.terminalRef,ref}]}
    }
    if(op!=='assist') return handle(self,request,signal)
    if(data.op==='frame') return {image}
    if(data.op==='request'){
      assert.deepEqual(data,{op:'request',target})
      session={...grant,terminalV1:false}
      return status()
    }
    if(data.op==='stop'){
      assert.deepEqual(data,{op:'stop',target,id})
      session=undefined
      return {ok:true}
    }
    if(data.op==='terminalFrame'){
      assert.deepEqual(data,{op:'terminalFrame',target,id,ref})
      frames++
      return {ok:true,frame}
    }
    requests.push(data)
    if(data.op==='terminalInput' && data.input.key==='Left') sent.resolve()
    if(stale) return {ok:false}
    if(held){held.started.resolve();await held.release.promise}
    if(data.op==='terminalAttach') session={...grant,terminalRef:ref}
    if(data.op==='terminalDetach') session={...grant}
    return {ok:true}
  }
  await page.goto(site+'/workspace')
  await settled()
  await page.selectOption('#target',target)
  await page.fill('#text','Keep this draft')
  const advanced=page.locator('#rail [data-nav=advanced]'),picker=page.locator('#advanced-machine')
  const list=page.locator('#advanced section.session-view'),button=name=>list.getByRole('button',{name,exact:true})
  const label=list.getByText('private-only'),output=list.locator('.sv-terminal pre')
  const toggle=list.locator('.sv-keyboard-toggle'),keyA=list.locator('.sv-keyboard [data-char="a"]')
  const sessions=page.locator('#live-assist [data-do=assist-terminal]'),detach=page.locator('#live-assist [data-do=assist-detach]')
  await advanced.click()
  if(!coordinator) await picker.selectOption(target)
  if(coordinator) await label.waitFor()
  assert.equal(await button('Attach').count(),0)
  assert.equal(session,undefined)
  await page.getByRole('button',{name:'Request access',exact:true}).press('Enter')
  await page.waitForSelector('#advanced-stop')
  await settled()
  await label.waitFor()
  assert.equal(new URL(page.url()).hash,'#advanced')
  assert.equal(await button('Attach').count(),0)
  assert.match(await page.innerText('#advanced-guide'),/next screen request/)
  for(const restriction of [{terminalInline:false},{work:{stage:'running'}},{work:{stage:'waiting'}}]){
    session={...grant,...restriction}
    await refresh()
    await label.waitFor()
    assert.equal(await button('Attach').count(),0)
  }
  session={...grant}
  await refresh()
  await button('Attach').waitFor()
  assert.deepEqual(requests,[])
  owner=false
  await refresh()
  assert.equal(await list.count(),0)
  assert(!await page.evaluate(()=>document.body.textContent.includes('private-only')))
  owner=true
  await refresh()
  if(!coordinator) await page.setViewportSize({width:320,height:740})
  await button('Attach').waitFor()
  const checkLayout=async()=>{
    assert(await page.locator('#advanced').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.deepEqual(await list.evaluate(async el=>(await axe.run(el,
      {runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']})).violations.map(v=>[v.id,v.nodes.map(n=>n.html)])),[])
  }
  await checkLayout()
  if(coordinator){
    stale=true
    await button('Attach').click()
    await list.getByText(/list may have expired/).waitFor()
    assert.deepEqual(requests.splice(0),[{op:'terminalAttach',target,id,ref}])
    stale=false
    await button('Refresh').click()
    await list.locator('.sv-attach[aria-disabled=false]').waitFor()
  }
  const count=reads.length
  held={started:Promise.withResolvers(),release:Promise.withResolvers()}
  await button('Attach').press('Enter')
  await held.started.promise
  await page.keyboard.press('Enter')
  held.release.resolve()
  held=null
  await list.locator('.sv-terminal pre').filter({hasText:'private-frame'}).waitFor()
  assert.equal(await output.locator('b').count(),0)
  assert.equal(await output.textContent(),frame.lines[0])
  assert.deepEqual(requests,[{op:'terminalAttach',id,target,ref}])
  await checkLayout()
  await refresh()
  assert.equal(reads.length,count+1) // A single list update after attach, none on a normal state refresh.
  assert(frames>=1)
  await output.pressSequentially('sample-input')
  assert.equal(await toggle.getAttribute('aria-expanded'),'false')
  assert(await keyA.isHidden())
  const press=button=>coordinator?button.click():button.tap()
  await press(button('Show keyboard'))
  assert.equal(await toggle.getAttribute('aria-expanded'),'true')
  const shift=list.locator('[data-mod=Shift]')
  await press(shift)
  assert.equal(await shift.getAttribute('aria-pressed'),'true')
  await press(keyA)
  assert.equal(await shift.getAttribute('aria-pressed'),'false')
  await press(keyA)
  await checkLayout()
  await output.press('ArrowLeft')
  await Promise.race([sent.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('Input was not delivered')),3000).unref())])
  const chunks=requests.slice(1,-1).map(r=>r.input.text)
  assert.equal(chunks.join(''),'sample-inputAa')
  assert.deepEqual(requests,[{op:'terminalAttach',id,target,ref},
    ...chunks.map(text=>({op:'terminalInput',id,target,ref,input:{pane:frame.pane,text}})),
    {op:'terminalInput',id,target,ref,input:{pane:frame.pane,key:'Left'}}])
  const sentCount=requests.length,oldKey=await keyA.elementHandle()
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  assert.equal(history().revision,revision)
  assert(!await page.evaluate(()=>/private-only|private-frame|sample-input/.test(JSON.stringify([localStorage,sessionStorage]))))
  if(coordinator){
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true})
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await list.waitFor({state:'detached'})
    assert(!await page.evaluate(()=>document.body.textContent.includes('private-frame')))
    await page.evaluate(()=>{
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }else{
    await page.click('#sidebar-toggle')
    await list.waitFor({state:'detached'})
    await page.click('#sidebar-close')
  }
  await output.filter({hasText:'private-frame'}).waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'),'false')
  assert(await keyA.isHidden())
  await oldKey.evaluate(key=>key.click())
  assert.equal(requests.length,sentCount)
  await page.evaluate(()=>location.hash='chat')
  await list.waitFor({state:'detached'})
  assert(!await page.evaluate(()=>/private-frame|private-only/.test(document.body.textContent)))
  await sessions.press('Enter')
  // The initial panel is visible before the fresh listing unlocks Detach.
  await output.filter({hasText:'private-frame'}).waitFor()
  assert.equal(new URL(page.url()).hash,'#advanced')
  assert.equal(await picker.inputValue(),target)
  assert.equal(await page.locator('dialog[open]').count(),0)
  if(coordinator){
    await page.evaluate(()=>location.hash='chat')
    await detach.press('Enter')
  }else{
    await button('Detach').press('Enter')
    await output.waitFor({state:'hidden'})
  }
  await detach.waitFor({state:'detached'})
  assert.deepEqual(requests.at(-1),{op:'terminalDetach',id,target,ref})
  assert.equal(requests.length,sentCount+1)
  assert(reads.filter(r=>r.target===target).every(r=>r.countOnly===false && r.sessionId===(coordinator?undefined:id)))
  if(coordinator){
    await sessions.click()
    await button('Attach').waitFor()
    await page.click('#advanced-stop')
    await page.waitForSelector('#advanced-stop',{state:'hidden'})
    await label.waitFor()
    assert.equal(await button('Attach').count(),0)
    assert.equal(session,undefined)
  }else{
    canRequest=false
    await refresh()
    assert.equal(await list.count(),0)
  }
},{hasTouch:!coordinator})
console.log('Passed inline portal sessions, exact screen access, scoped terminal input and stale-session rejection.')

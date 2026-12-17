// Synthetic session metadata, visual frames and input over the intercepted owner transport.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {Assistance} from '../hub/assist.js'
import {TerminalSessions} from '../hub/terminal.js'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,desk,settled,refresh,history})=>{
  const revision=history().revision
  const calls=[],other=[]
  let hold,shared=false,allowed=false,owner=true
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  hub.state=id=>{
    const s=state(id)
    s.devices.find(d=>d.id==='mac').platform='macos'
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
  await page.getByRole('heading',{name:'People',exact:true}).waitFor()
  assert.ok(await page.locator('#accounts-pair').isHidden())
  assert.deepEqual(await page.locator('#rail nav [data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),
    ['chats','browsers','organizer','goals','schedules','workflows','clips'])
  assert.match(await page.locator('#rail [data-nav=advanced]').getAttribute('aria-keyshortcuts'),/Control\+8/)
  await page.keyboard.press('Control+Comma')
  await page.locator('#settings-links [data-nav=activity]').click()
  await page.locator('[data-page=activity] h1').waitFor()
  assert.equal(await page.innerText('[data-page=activity] h1'),'History')
  assert.equal(new URL(page.url()).pathname,'/workspace/history')
  assert.deepEqual(await page.locator('.rail-bottom #account-panel > button[data-nav]').evaluateAll(nodes=>nodes.map(n=>n.dataset.nav)),
    ['account','usage','settings','advanced'])
  assert(await page.locator('.rail-bottom #account-button').isVisible())
  assert.deepEqual(calls,[])
  const moduleGate=Promise.withResolvers()
  await page.route('**/session-view.js',async route=>{await moduleGate.promise;await route.fallback()},{times:1})
  await page.keyboard.press('Control+8')
  const panel=page.locator('#advanced-tmux'),sessions=panel.locator('summary')
  const skeleton=page.locator('#advanced-sessions .sv-loading')
  await sessions.waitFor()
  await refresh()
  assert.equal(await panel.evaluate(el=>el.open),false)
  assert.equal(await skeleton.count(),0)
  assert.deepEqual(calls,[])
  await sessions.press('Enter')
  await skeleton.waitFor()
  assert.equal(await skeleton.getAttribute('aria-label'),'Loading tmux sessions')
  assert.deepEqual(calls,[])
  moduleGate.resolve()
  const list=page.locator('#advanced section.session-view'),picker=page.locator('#advanced-machine')
  const label=list.getByText('private-label')
  const reload=list.getByRole('button',{name:'Refresh',exact:true})
  await label.waitFor()
  assert.equal(new URL(page.url()).pathname,'/workspace/advanced')
  assert.equal(await picker.inputValue(),'mac')
  const guide=page.locator('#advanced-help .desktop-guide')
  await guide.locator('summary').click()
  assert.match(await guide.innerText(),/Virtual display/)
  assert.equal(await page.locator('dialog[open]').count(),0)
  assert.deepEqual(calls,[false])
  assert.equal(await list.locator('li .sv-attached').count(),1)
  await refresh()
  assert.deepEqual(calls,[false])
  await picker.selectOption(desk.id)
  assert.equal(await list.count(),0)
  assert.match(await page.innerText('#advanced-status'),/Windows.*Online/)
  assert(!await guide.evaluate(el=>el.open))
  assert.match(await guide.textContent(),/Keep this PC/)
  assert.doesNotMatch(await guide.textContent(),/Virtual display/)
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
  assert.match(await page.innerText('#advanced-inventory'),/Constellation owner/)
  owner=true
  await refresh()
  await label.waitFor()
  assert.deepEqual(calls,[false,false,false])
  hold={started:Promise.withResolvers(),done:Promise.withResolvers()}
  await reload.press('Enter')
  await hold.started.promise
  await skeleton.waitFor()
  assert.equal(await list.locator('.sv-results').getAttribute('aria-busy'),'true')
  assert(await list.locator('ul').evaluate(el=>el.inert))
  assert.match(await list.locator('.sv-bottom [role=status]').textContent(),/Checking sessions/)
  await sessions.press('Space')
  await list.waitFor({state:'detached'})
  hold.done.resolve()
  await refresh()
  assert.equal(await skeleton.count(),0)
  assert(!(await page.locator('body').textContent()).includes('private-label'))
  assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('private-label')))
  assert.equal(history().revision,revision)
  assert.deepEqual(calls,[false,false,false,false])
  hold={started:Promise.withResolvers(),done:Promise.withResolvers()}
  await sessions.click()
  await hold.started.promise
  await skeleton.waitFor()
  await page.evaluate(()=>location.hash='usage')
  await list.waitFor({state:'detached'})
  hold.done.resolve()
  await refresh()
  hold=null
  assert.equal(await panel.evaluate(el=>el.open),false)
  assert(!(await page.locator('body').textContent()).includes('private-label'))
  const before=calls.length
  hub.ai.enabled=()=>true
  hub.think=async query=>{
    assert.equal(query.text,'list my tmux')
    assert.equal(query.modelFirst,true)
    return {action:'tmux',value:'all',reply:''}
  }
  await page.evaluate(()=>location.hash='chat')
  await page.fill('#text','list my tmux')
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
  assert.equal(new URL(page.url()).pathname,'/workspace/advanced')
  assert.equal(await page.locator('#advanced-title:focus').count(),1)
  assert.deepEqual(calls.slice(before),[true,false])
  assert(await page.locator('#advanced-screen').isHidden())
  allowed=true
  await refresh()
  await page.getByRole('button',{name:'Request control',exact:true}).waitFor()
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
  let trusted=false
  const status=()=>({available:true,targets:[{id:target,platform:'linux',canRequest:true,inventoryV1:true,trusted}],session})
  cloud.services.assistance.status=status
  cloud.handle=async(self,req,signal)=>{
    if(req.op==='assist'){
      const {op}=req.data
      if(op==='frame') return {image}
      if(op==='heartbeat'){
        assert.deepEqual(req.data,{op,target,id:approval.id})
        return {ok:true}
      }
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
  assert.deepEqual(calls,[])
  await page.click('#advanced-tmux>summary')
  await list.getByText('attended-row').waitFor()
  assert.deepEqual(calls.splice(0),[{target:'mac',countOnly:false}])
  await page.selectOption('#advanced-machine',target)
  assert.equal(await list.count(),0)
  assert.deepEqual(actions,[])
  session=undefined
  trusted=true
  await refresh()
  await page.locator('#advanced').getByRole('button',{name:'Connect',exact:true}).waitFor()
  assert.match(await page.innerText('#advanced-guide'),/without another approval/)
  assert.deepEqual(actions,[])
  trusted=false
  await refresh()
  await page.getByRole('button',{name:'Request control',exact:true}).click()
  await page.waitForSelector('#advanced-stop')
  assert.match(await page.innerText('#advanced-guide'),/Waiting for screen approval/)
  session.connecting=true
  await refresh()
  assert.match(await page.innerText('#advanced-guide'),/Connecting to the desktop/)
  assert.equal(await page.inputValue('#target'),target)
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
// Remotes opens the approved desktop here. Only an explicit opt-in writes
// a task and its single, updated progress line to the encrypted chat.
await portalFixture(async({page,hub,cloud,desk,web,settled,refresh,history,chats})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),target=desk.id
  const image=await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg'))
  const thread=crypto.randomUUID(),title='Plan <sample> & '+'A'.repeat(46)
  await chats.append(thread,{role:'user',text:title})
  const commands=[],queueCommands=[],prompt='Show the month',revision=history().revision
  const activeTurn={state:'running',chatId:thread,turnId:crypto.randomUUID(),target,self:web.id,accountId:'owner'}
  let session,busy=false
  hub.state=id=>{
    const snapshot=state(id)
    Object.assign(snapshot.devices.find(d=>d.id===target),{online:true,platform:'macos'})
    if(busy) snapshot.chatSessions=[activeTurn]
    return snapshot
  }
  let trusted=false
  const status=()=>({available:true,targets:[{id:target,platform:'macos',canRequest:true,automation:true,trusted}],session})
  cloud.services.assistance.status=status
  cloud.handle=async(self,req,signal)=>{
    if(req.op!=='assist') return handle(self,req,signal)
    const {op,chatId}=req.data
    if(op==='frame') return {image,work:session?.work}
    if(op==='heartbeat') return {ok:true}
    if(['moveGoal','stopGoal'].includes(op) && session?.queue?.some(task=>task.chatId===chatId)){
      queueCommands.push(req.data)
      const index=session.queue.findIndex(task=>task.chatId===chatId)
      const [task]=session.queue.splice(index,1)
      if(op==='moveGoal') session.queue.splice(index-1,0,task)
      return {ok:true,queue:session.queue}
    }
    commands.push(req.data)
    if(op==='request'){
      session={id:'fixture-screen',target,sender:web.id,hosting:false,active:false,agent:true,automation:true,until:Date.now()+90000}
      return status()
    }
    if(op==='stop'){session=undefined;return {ok:true}}
    session.work={chatId,stage:op==='takeover'?'waiting':'running',steps:1,application:'Calendar',detail:'Private control label'}
    return {ok:true,work:session.work}
  }
  await page.goto(site+'/workspace/remotes/desktops')
  await settled()
  const live=page.locator('#live-assist'),action=op=>live.locator('[data-do="assist-'+op+'"]')
  const card=page.locator('#desktops li').filter({has:page.locator('[data-action=request]')})
  await card.getByRole('button',{name:'Request control',exact:true}).waitFor()
  assert.match(await card.innerText(),/Ask each time/)
  trusted=true
  await refresh()
  assert.deepEqual(commands,[],'An existing native grant never starts a session by itself')
  await card.getByRole('button',{name:'Connect',exact:true}).click()
  await action('stop').waitFor()
  assert(await action('task').isHidden())
  session.active=true
  await refresh()
  await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth)
  await page.setViewportSize({width:340,height:740})
  busy=true
  await refresh()
  await action('task').click()
  assert(await page.isEnabled('#live-save-chat'))
  assert.doesNotMatch(await page.innerText('dialog[open]'),/Plan <sample>/)
  assert.equal(history().revision,revision)
  const checkbox=page.getByRole('checkbox',{name:'Save task, app name and progress in a new chat'})
  await checkbox.waitFor()
  assert(await checkbox.evaluate(el=>el.parentElement.scrollWidth<=el.parentElement.clientWidth+1))
  assert(!await page.isChecked('#live-save-chat'))
  await page.fill('#live-goal',prompt)
  await page.check('#live-save-chat')
  await page.click('dialog[open] [data-do=assist-goal]')
  await action('open-chat').waitFor()
  const {chatId}=session.work
  assert(chatId && chatId!==thread)
  const rows=id=>chats.messages(id).map(m=>[m.role,m.text])
  const original=rows(thread)
  const saved=()=>page.waitForResponse(r=>r.url()===site+'/api/tasks' && r.request().postDataJSON().op==='saveTranscript')
  await action('open-chat').click()
  const transcript=page.locator('#transcript'),reply='Calendar · Complete · 2 steps'
  await transcript.getByText(prompt,{exact:true}).waitFor()
  assert.doesNotMatch(await transcript.innerText(),/Plan <sample>/)
  assert(await live.isHidden())
  await page.locator('[data-chat-remote=desktops]').click()
  await page.waitForFunction(()=>document.querySelector('#live-frame[src]')?.naturalWidth)
  for(const op of ['takeover','resumeGoal']) await Promise.all([saved(),action(op).click()])
  const completed=saved()
  session.work={...session.work,stage:'complete',steps:2}
  await completed
  await transcript.getByText(reply,{exact:true}).waitFor()
  assert.doesNotMatch(await transcript.innerText(),/Private control label/)
  assert.equal(await page.inputValue('#target'),target)

  const older=crypto.randomUUID(),newer=crypto.randomUUID()
  session.queue=[older,newer].map((chatId,index)=>({chatId,stage:'queued',detail:index?'Second sample':'First sample'}))
  await refresh()
  const queue=page.locator('#chat-remote-dialog .desktop-queue')
  await queue.getByRole('heading',{name:'Desktop queue'}).waitFor()
  assert.equal(await queue.locator('li').count(),2)
  await queue.getByRole('button',{name:'Move up'}).click()
  await queue.locator('li').first().getByText(/Second sample/).waitFor()
  await queue.getByRole('button',{name:'Cancel'}).first().click()
  await queue.getByText(/Second sample/).waitFor({state:'hidden'})
  assert.deepEqual(queueCommands.map(({op,chatId,before})=>[op,chatId,before]),[
    ['moveGoal',newer,older],['stopGoal',newer,undefined]
  ])
  session.queue=[]
  await refresh()
  await queue.waitFor({state:'hidden'})

  // A new task from inside this conversation should reuse both the live
  // desktop and this chat. The execution can still have its own task ID.
  const follow='Switch to week view',followReply='Calendar · Complete · 3 steps'
  await action('task').click()
  const same=page.getByRole('checkbox',{name:'Save task, app name and progress in this chat'})
  assert(await same.isEnabled() && await same.isChecked())
  await page.fill('#live-goal',follow)
  await Promise.all([saved(),page.click('#screen-dialog [data-do=assist-goal]')])
  await action('takeover').waitFor()
  const finished=saved()
  session.work={...session.work,stage:'complete',steps:3}
  await finished
  await action('open-chat').click()
  await transcript.getByText(followReply,{exact:true}).waitFor()
  assert(await transcript.getByText(prompt,{exact:true}).isVisible())
  assert(await transcript.getByText(follow,{exact:true}).isVisible())
  await page.locator('[data-chat-remote=desktops]').click()
  await action('stop').click()
  await page.locator('#chat-remote-dialog .cr-back').click()
  await live.waitFor({state:'hidden'})
  assert.deepEqual(commands.map(c=>c.op),['request','goal','takeover','resumeGoal','goal','stop'])
  assert(commands.every(c=>c.target===target))
  assert(commands.slice(1,4).every(c=>c.chatId===chatId))
  await chats.refresh()
  assert.deepEqual(rows(thread),original)
  assert.deepEqual(rows(chatId),[['user',prompt],['assistant',reply],['user',follow],['assistant',followReply]])
  busy=false
  await page.reload()
  await settled()
  await transcript.getByText(reply,{exact:true}).waitFor()
})
// An owner link can browse the coordinator before it has any screen rights.
// Only this tab's approved, human-operated screen can display a live pane.
for(const coordinator of [true,false]) await portalFixture(async({page,hub,cloud,desk,web,settled,refresh,history,chatId,open})=>{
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
    if(data.op==='heartbeat'){
      assert.deepEqual(data,{op:'heartbeat',target,id})
      return {ok:true}
    }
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
  await page.goto(site+'/workspace#chat')
  await settled()
  await open(chatId)
  await page.selectOption('#target',target)
  await page.fill('#text','Keep this draft')
  const advanced=page.locator('#rail [data-nav=advanced]'),picker=page.locator('#advanced-machine')
  const list=page.locator('#advanced section.session-view'),button=name=>list.getByRole('button',{name,exact:true})
  const label=list.getByText('private-only'),output=list.locator('.sv-terminal pre')
  const toggle=list.locator('.sv-keyboard-toggle'),keyA=list.locator('.sv-keyboard [data-char="a"]')
  const sessions=page.locator('#live-assist [data-do=assist-terminal]'),detach=page.locator('#live-assist [data-do=assist-detach]')
  await page.locator('#account-button').click()
  await advanced.click()
  if(!coordinator) await picker.selectOption(target)
  assert.deepEqual(reads,[])
  await page.click('#advanced-tmux>summary')
  if(coordinator) await label.waitFor()
  assert.equal(await button('Attach').count(),0)
  assert.equal(session,undefined)
  await page.getByRole('button',{name:'Request control',exact:true}).press('Enter')
  await page.waitForSelector('#advanced-stop')
  await settled()
  await label.waitFor()
  assert.equal(new URL(page.url()).pathname,'/workspace/advanced')
  assert.equal(await button('Attach').count(),0)
  assert.match(await page.innerText('#advanced-attach'),/next screen request/)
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
  assert.equal(await page.inputValue('#text'),'')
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
  const desktops=page.locator('[data-chat-remote=desktops]')
  await desktops.click()
  await sessions.press('Enter')
  // The initial panel is visible before the fresh listing unlocks Detach.
  await output.filter({hasText:'private-frame'}).waitFor()
  assert.equal(new URL(page.url()).pathname,'/workspace/advanced')
  assert.equal(await picker.inputValue(),target)
  assert.equal(await page.locator('dialog[open]').count(),0)
  if(coordinator){
    await page.evaluate(()=>location.hash='chat')
    await desktops.click()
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
  await open(chatId)
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  assert.equal(await page.inputValue('#target'),target)
},{hasTouch:!coordinator})
// A signed-in owner uses a separate, scoped terminal on each machine. Both
// terminal clients, all inventories and the create/end operations are fakes.
await portalFixture(async({page,hub,web,cloud,desk,settled,history})=>{
  const revision=history().revision
  assert.equal(cloud.workspace.restore(hub.clipOwner(web.id),{
    pool:randomBytes(16).toString('hex'),access:randomBytes(42).toString('base64url'),revision:0,box:null}),true)
  const requests=[],screens=[],clients=new Map(),sessions=new Map(),inputs=[],multiple=new Set(),releases=[]
  function fakeTerminal(host,target){
    host.terminal=new TerminalSessions('linux',async({id,signal})=>{
      assert.ok(id==='$1' || id==='$2' && multiple.has(target))
      const closed=Promise.withResolvers()
      if(multiple.has(target)) releases.push(closed.promise)
      signal.addEventListener('abort',closed.resolve,{once:true})
      return {closed:closed.promise,detach:async()=>closed.resolve(),
        input:async input=>{inputs.push({target,input})},
        frame:async()=>({pane:id==='$1'?'%7':'%8',cols:80,rows:1,lines:['fixture-pane-'+target+'-'+id+
          (inputs.at(-1)?.target===target?' input received '+inputs.at(-1).input.key:'')],x:0,y:0,clipped:false})}
    })
    host.readTmux=async({issue})=>{
      const names=multiple.has(target)?['First','Second']:[sessions.get(target)].filter(Boolean)
      const rows=names.map((name,i)=>{
        const id='$'+(i+1)
        return {name,windows:1,attached:[...host.terminal.clients.values()].some(c=>c.id===id),ref:issue(id,String(1001+i))}
      })
      return {inventory:{total:rows.length,attached:rows.filter(r=>r.attached).length,sessions:rows,checkedAt:new Date().toISOString()}}
    }
  }
  fakeTerminal(hub,'mac')
  hub.clipOwner(desk.id).platform='linux'
  hub.seen.set(desk.id,Date.now())
  const remote={hostPlatform:'linux',device:()=>hub.device('mac'),data:{terminalLink:desk.id}}
  fakeTerminal(remote,desk.id)
  const receiver=new Assistance(remote,null),handle=cloud.handle.bind(cloud)
  receiver.attach({info:{id:desk.id},call:(path,data)=>handle(desk.id,{op:path,data})})
  cloud.handle=async(self,message,signal)=>{
    const {op,data}=message
    if(op==='assist' || op==='inventory'){
      screens.push(op)
      throw Error('Direct sessions must not request a screen or use the legacy inventory.')
    }
    if(op==='workspaceTerminal'){
      const {client,target}=data
      assert.equal(self,web.id)
      assert.equal(cloud.pairingOwner(self),true)
      assert.match(client,/^[a-f0-9-]{36}$/)
      assert.equal(Object.hasOwn(data,'sessionId'),false)
      if(!clients.has(target)) clients.set(target,client)
      assert.equal(client,clients.get(target))
      requests.push(data)
      // Never let session-management messages reach a system process.
      if(data.op==='sessionManage'){
        if(data.action==='create'){
          assert.equal(sessions.has(target),false)
          sessions.set(target,data.name)
          return {ok:true,name:data.name}
        }
        assert.equal(data.action,'kill')
        assert.match(data.ref,/^[a-f0-9]{32}$/)
        assert.equal(sessions.delete(target),true)
        return {ok:true}
      }
    }
    return handle(self,message,signal)
  }
  try{
    await page.goto(site+'/workspace#advanced')
    await settled()
    assert.deepEqual(requests,[])
    await page.click('#advanced-tmux>summary')
    const panel=page.locator('#advanced-sessions'),output=panel.locator('.sv-terminal pre')
    const button=name=>panel.getByRole('button',{name,exact:true})
    for(const target of ['mac',desk.id]){
      const name=target==='mac'?'LocalReview':'LinkedReview'
      if(target===desk.id) await page.setViewportSize({width:320,height:740})
      await button('New session').click()
      await panel.locator('.sv-edit input').fill(name)
      await button('Create').click()
      await panel.getByText(name,{exact:true}).waitFor()
      await button('Attach').click()
      await output.filter({hasText:'fixture-pane-'+target}).waitFor()
      assert(await button('New session').isHidden())
      assert.equal(await page.locator('#live-frame').count(),0)
      assert.equal(hub.assistance.session,null)
      assert.equal(receiver.session,null)
      assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await output.press('ArrowLeft')
      await output.filter({hasText:'input received'}).waitFor()
      await button('Detach').click()
      await output.waitFor({state:'hidden'})
      await button('End session '+name).click()
      await button('Cancel').click()
      assert.equal(sessions.get(target),name)
      await button('End session '+name).click()
      await button('End session').click()
      await panel.getByText(/Session ended\. No sessions/).waitFor()
      assert.equal(await panel.getByText(name,{exact:true}).count(),0)
      const changes=requests.filter(d=>d.target===target && !['inventory','terminalFrame'].includes(d.op))
      assert.deepEqual(changes.map(d=>d.action||d.op),['create','terminalAttach','terminalInput','terminalDetach','kill'])
      assert.equal(changes[0].name,name)
      assert.equal(changes[1].ref,changes[3].ref)
      assert.notEqual(changes[4].ref,changes[1].ref)
      assert.deepEqual(inputs.at(-1),{target,input:{pane:'%7',key:'Left'}})

      // Expand a non-preferred attachment and type there. Leaving the view
      // must detach both clients, even when the machine is a paired peer.
      multiple.add(target)
      const start=requests.length
      await button('Refresh').click()
      await panel.locator('li').filter({hasText:'First'}).locator('.sv-attach').click()
      await output.filter({hasText:target+'-$1'}).waitFor()
      await panel.locator('li').filter({hasText:'Second'}).locator('.sv-attach').click()
      await output.filter({hasText:target+'-$2'}).waitFor()
      await button('Show terminal First').click()
      await output.filter({hasText:target+'-$1'}).waitFor()
      await output.press('ArrowUp')
      await output.filter({hasText:'input received Up'}).waitFor()
      assert.equal(releases.length,2)
      await button('Show terminal Second').waitFor()
      assert.deepEqual(inputs.at(-1),{target,input:{pane:'%7',key:'Up'}})
      if(target==='mac') await page.selectOption('#advanced-machine',desk.id)
      else await page.evaluate(()=>location.hash='chat')
      await Promise.race([Promise.all(releases.splice(0)),
        new Promise((_,reject)=>setTimeout(()=>reject(Error('Expected both clients to detach')),6000).unref())])
      const operations=requests.slice(start).filter(d=>d.target===target && !['inventory','terminalFrame'].includes(d.op))
      assert.deepEqual(operations.map(d=>d.op),['terminalAttach','terminalAttach','terminalInput','terminalDetach','terminalDetach'],target)
      assert.equal(operations[2].ref,operations[0].ref)
      assert.deepEqual(operations.slice(3).map(d=>d.ref),operations.slice(0,2).map(d=>d.ref))
    }
    assert.equal(new Set(clients.values()).size,2)
    assert.deepEqual(screens,[])
    assert.equal(history().revision,revision)
    assert(!await page.evaluate(()=>/fixture-pane-|LocalReview|LinkedReview/.test(JSON.stringify([localStorage,sessionStorage]))))
  }finally{receiver.close()}
},{hasTouch:true})
console.log('Passed direct owner and approved portal sessions, session management, scoped terminal input and stale-session rejection.')

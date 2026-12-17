// An intercepted browser and throwaway encrypted pool exercise the portal
// adapter independent of the widget. No provider or microphone is involved.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {reading} from './cloud-fixture.js'
import {site} from '../hub/cloud.js'
import {handleOrganizer} from '../hub/organizer.js'
import {portalFixture} from './portal-outbound-ui.js'

const report=`| Machine | Day | Requests | Input | Output | State |
| --- | --- | ---: | ---: | ---: | --- |
| Studio | Tue | 3 | 42 | 17 | **Done** |`
async function checkReport(container){
  const wrapper=container.locator('.chat-rich .chat-table')
  await wrapper.waitFor()
  assert.deepEqual(await wrapper.locator('th[scope=col]').allTextContents(),['Machine','Day','Requests','Input','Output','State'])
  assert(await wrapper.locator('th').evaluateAll(headers=>headers.every(header=>{
    const range=document.createRange()
    range.selectNodeContents(header)
    return range.getClientRects().length===1
  })),'Short column names stay on one line even in the narrowest floating panel')
  assert.equal(await wrapper.locator('td strong').textContent(),'Done')
  assert(await wrapper.evaluate(el=>{
    const panel=el.closest('#la-panel'),frame=panel.getBoundingClientRect(),box=el.getBoundingClientRect()
    const body=el.closest('.la-body')
    return box.left>=frame.left && box.right<=frame.right && frame.right<=innerWidth &&
      panel.scrollWidth<=panel.clientWidth+1 && body.scrollWidth<=body.clientWidth+1 &&
      el.scrollWidth>el.clientWidth && getComputedStyle(el).overflowX==='auto'
  }),'A wide table scrolls inside the reply without widening the 320px panel')
}

const auditPanel=async(page,include=['#la-panel'])=>assert.deepEqual(await page.evaluate(async include=>{
  const result=await window.axe.run({include},{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})
  return result.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])
},include),[])

await portalFixture(async({page,hub,web,desk,open,chatId,turnId,refresh,settled,chats})=>{
  await page.route(site+'/conductor.js',route=>route.fulfill({contentType:'text/javascript',body:`
    export {wakeLuma} from '/conductor.js?original'
    export function mountConductor(adapter){
      window.bridge=adapter
      window.replies=[]
      window.sendLuma=async(text,id,turnId)=>window.ref=await adapter.submit(text,id,turnId)
      return {
        sync(state){
          if(state.scope!==window.snapshot?.scope) window.ref=null
          window.snapshot=state
        },
        chatMood(){},trackCall(){},rejectCall(){},
        tracking:()=>window.ref,
        receive:receipt=>window.replies.push(receipt)
      }
    }`}))
  await page.route(site+'/conductor.css',route=>route.fulfill({contentType:'text/css',body:''}))
  const previous=hub.state.bind(hub),asks=[],sessions=new Map(),results=new Map(),stops=[]
  let enabled=false,wrongTurn=false,wrongParent=false
  const note=handleOrganizer(hub,web.id,{kind:'notes',op:'create',text:'Verify this exact note',checkpoint:true,draftId:randomUUID()}).saved
  hub.state=id=>{
    hub.pool.record(desk.id,{...reading,autoRun:true})
    const data=previous(id)
    return id!==web.id?data:{...data,agent:{...data.agent,enabled:true,lumaAgent:enabled},chatSessions:[...sessions.values()]}
  }
  hub.sessions.ask=(self,request)=>{
    assert.equal(self,web.id)
    asks.push(request)
    const {chatId,turnId,target}=request
    const session={chatId,turnId,target,luma:true,state:'running',updatedAt:new Date().toISOString(),detail:'Thinking'}
    sessions.set(chatId,session)
    return {session,background:true}
  }
  hub.sessions.handle=(self,{op,chatId,turnId})=>{
    assert.equal(self,web.id)
    const session=sessions.get(chatId)
    assert.equal(session.turnId,turnId)
    if(op==='stop'){
      stops.push(turnId)
      session.state='stopped'
      results.set(turnId,{reply:'Stopped.'})
    }else assert.equal(op,'status')
    return {session:{...session,...(wrongTurn?{turnId:randomUUID()}:{}),
      ...(session.parentTurnId && wrongParent?{parentTurnId:randomUUID()}:{})},
      result:results.get(turnId),...(session.parentTurnId?{delegatedPrompt:'Review the report'}:{})}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await page.selectOption('#target',desk.id)
  await page.fill('#text','Keep this draft private')
  const draft=async()=>{
    assert.equal(await page.inputValue('#text'),'Keep this draft private')
    assert.equal(await page.inputValue('#target'),desk.id)
  }
  assert(await page.evaluate(()=>!!snapshot.scope && !snapshot.available))
  await assert.rejects(page.evaluate(()=>sendLuma('Check status')),/Update Luma/)
  assert.equal(asks.length,0)
  enabled=true
  await refresh()
  await page.waitForFunction(()=>snapshot.available)
  await assert.rejects(page.evaluate(({chatId,turnId})=>sendLuma('Wrong chat',chatId,turnId),{chatId,turnId}),/run changed/)
  const ref=await page.evaluate(()=>sendLuma('Coordinate a review'))
  assert.equal(asks.length,1)
  assert.notEqual(ref.chatId,chatId)
  assert.deepEqual(asks[0],{...ref,text:'Coordinate a review',target:'mac',agent:true,modelFirst:true,luma:true,background:true,context:''})
  const parent=sessions.get(ref.chatId)
  const child={chatId:randomUUID(),turnId:randomUUID(),target:desk.id,parentChatId:ref.chatId,parentTurnId:ref.turnId,
    state:'running',detail:'Review required',updatedAt:new Date().toISOString()}
  sessions.set(child.chatId,child)
  parent.delegates=[{chatId:child.chatId,turnId:child.turnId,target:child.target,state:child.state,detail:child.detail,needsInput:true}]
  await refresh()
  assert(await page.evaluate(()=>snapshot.sessions.some(s=>s.luma && s.delegates[0].needsInput)))
  await assert.rejects(page.evaluate(({chatId,turnId})=>bridge.open(chatId,turnId),{chatId,turnId}),/run changed/)
  const openChild=()=>page.evaluate(({chatId,turnId})=>bridge.open(chatId,turnId),child)
  wrongParent=true
  await assert.rejects(openChild(),/run changed/)
  wrongParent=false
  await draft()
  await chats.refresh()
  assert.equal(chats.messages(child.chatId).length,0)
  child.state='complete'
  parent.delegates[0].state='complete'
  delete parent.delegates[0].needsInput
  results.set(child.turnId,{reply:'Report reviewed.'})
  await openChild()
  assert.equal(await page.inputValue('#target'),desk.id)
  assert.match(await page.innerText('#transcript'),/Review the report[\s\S]+Report reviewed/)
  await open(chatId)
  await draft()
  wrongTurn=true
  parent.state='complete'
  const lumaAction={page:'organizer',noteId:note.id}
  results.set(ref.turnId,{reply:'Review completed.',lumaAction})
  await refresh()
  await settled()
  assert.equal(await page.evaluate(()=>replies.length),0)
  wrongTurn=false
  await refresh()
  await page.waitForFunction(()=>replies.length)
  assert.deepEqual(await page.evaluate(()=>replies),[{...ref,reply:'Review completed.',lumaAction}])
  await draft()
  assert.equal(page.url(),site+'/workspace/chat')
  await settled()
  await assert.rejects(page.evaluate(()=>bridge.navigate({page:'https://example.test'})),/current workspace/)
  await page.evaluate(()=>bridge.navigate(replies[0].lumaAction))
  await page.waitForSelector('#organizer .ne-rich')
  assert.equal(page.url(),site+'/workspace/notes/'+note.id)
  assert.match(await page.innerText('#organizer'),/Verify this exact note/)
  await settled()
  await page.evaluate(()=>bridge.open(ref.chatId,ref.turnId))
  assert.match(await page.innerText('#transcript'),/Coordinate a review[\s\S]+Review completed/)
  await assert.rejects(page.evaluate(old=>bridge.submit('Stale',ref.chatId,old),turnId),/run changed/)
  await assert.rejects(page.evaluate(()=>sendLuma('Missing turn',ref.chatId)),/run changed/)
  const next=await page.evaluate(()=>sendLuma('Follow up',ref.chatId,ref.turnId))
  assert.equal(next.chatId,ref.chatId)
  assert.match(asks.at(-1).context,/Coordinate a review[\s\S]+Review completed/)
  await settled()
  await assert.rejects(page.evaluate(old=>bridge.stop(old.chatId,old.turnId),ref),/run changed/)
  assert.equal(stops.length,0)
  await page.evaluate(()=>bridge.stop(ref.chatId,ref.turnId))
  assert.deepEqual(stops,[next.turnId])
  await settled()
  await refresh()
  assert.equal(await page.evaluate(()=>replies.length),2)
  await page.fill('#text','Continue with Luma')
  await page.click('#send')
  await settled()
  await page.waitForFunction(()=>snapshot.sessions.some(t=>t.luma && t.state==='running'))
  assert.equal(asks.at(-1).luma,true)
  assert.equal(asks.at(-1).chatId,next.chatId)
  assert.equal(asks.at(-1).target,'mac')
  await open(chatId)
  await draft()
  await chats.refresh()
  assert(!JSON.stringify(chats.messages(chatId)).includes('Keep this draft private'))
  assert.equal(asks.length,3)
})
console.log('Portal Luma scope, drafts, exact receipts, delegated chats, navigation, follow-up and Stop passed.')

// The real panel must follow both immediate and background responses on a
// phone, without interrupting another page or leaking replies on sign-out.
await portalFixture(async({page,hub,web,settled,refresh})=>{
  await page.addInitScript(()=>{
    window.SpeechRecognition=class {
      start(){window.listening=this;this.onstart()}
      abort(){window.listening=null}
    }
  })
  const initial=hub.state.bind(hub)
  let current,reply,blocked=false,asks=0
  hub.state=id=>{
    const state=initial(id)
    const agent={...state.agent,enabled:true,lumaAgent:true,canConfigure:true,provider:'fixture',revision:'first',
      name:'Private model',chatPermission:'review',permissionModes:[{id:'review',label:'Ask first'},{id:'read',label:'Read only'}]}
    return id!==web.id?state:{...state,agent,chatSessions:current?[current]:[]}
  }
  hub.sessions.ask=(id,{chatId,turnId,luma,target})=>{
    assert.equal(id,web.id)
    assert.equal(luma,true)
    assert.equal(target,'mac')
    ++asks
    current={chatId,turnId,luma,target,state:'running',detail:'Working',updatedAt:new Date().toISOString()}
    if(asks===1){
      current.state='complete'
      return {session:current,reply:'Usage is here.\n\n'+report,lumaAction:{page:'usage'}}
    }
    return {session:current,background:true}
  }
  hub.sessions.handle=(id,{op,chatId,turnId})=>{
    assert.deepEqual([op,chatId,turnId],['status',current.chatId,current.turnId])
    if(asks===3) blocked=true
    return {session:current,result:reply}
  }
  await page.route(site+'/api/session',route=>blocked?route.fulfill({status:401}):route.fallback())
  await page.setViewportSize({width:390,height:844})
  await page.goto(site+'/workspace#chat')
  await settled()
  const panel=page.getByRole('dialog',{name:'Luma'})
  const launcher=page.getByRole('button',{name:'Luma',exact:true})
  const audit=include=>auditPanel(page,include)
  // A portal resize belongs only to this page load. Check both dimensions
  // on a tall desktop so a fixed maximum height cannot pass this check.
  await page.setViewportSize({width:1280,height:1000})
  assert.equal(await launcher.getAttribute('aria-keyshortcuts'),'Alt+Shift+L')
  assert.match(await launcher.getAttribute('title'),/⌥⇧L$|Alt\+Shift\+L$/)
  assert(await page.evaluate(()=>[{metaKey:true},{ctrlKey:true}].every(modifiers=>
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'l',code:'KeyL',cancelable:true,...modifiers})))),
    'Browser address bar shortcuts remain available')
  assert(await panel.isHidden())
  await page.keyboard.down('Alt')
  assert(await launcher.evaluate(el=>getComputedStyle(el,'::after').content.includes(el.dataset.hotkey)))
  await page.keyboard.press('Shift+L')
  await page.keyboard.up('Alt')
  await panel.getByRole('textbox').waitFor()
  assert(await panel.locator('textarea:focus').isVisible())
  await page.locator('#text').click({position:{x:12,y:9}})
  assert(await panel.isVisible(),'Using the workspace leaves Luma open on the same page')
  const defaultFrame=await panel.boundingBox()
  assert(defaultFrame.height>=950 && defaultFrame.y>=0 && defaultFrame.y+defaultFrame.height<=1000,
    'The default Luma panel fills a tall portal window')
  const grip=panel.getByRole('button',{name:'Resize Luma'})
  await grip.press('ArrowLeft')
  await grip.press('ArrowDown')
  const custom=await panel.boundingBox()
  assert(custom.width>defaultFrame.width && custom.height<defaultFrame.height,'Arrow keys adjust both dimensions')
  await grip.press('Enter')
  assert.deepEqual(await panel.boundingBox(),defaultFrame,'Enter restores the default size')
  await grip.press('ArrowLeft')
  await grip.press('ArrowDown')
  await page.setViewportSize({width:320,height:680})
  assert(await panel.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.x>=0 && r.y>=0 && r.right<=innerWidth && r.bottom<=innerHeight
  }),'The user’s chosen size still fits a smaller viewport')
  await page.setViewportSize({width:1280,height:1000})
  assert.deepEqual(await panel.boundingBox(),custom,'A smaller viewport only temporarily constrains the chosen size')
  await panel.locator('.la-collapse').click()
  await launcher.click()
  assert.deepEqual(await panel.boundingBox(),custom,'Minimizing keeps the chosen dimensions')
  await page.reload()
  await settled()
  await launcher.click()
  await panel.getByRole('textbox').waitFor()
  assert.deepEqual(await panel.boundingBox(),defaultFrame,'Refreshing restores the default width and height')
  await panel.locator('.la-collapse').click()
  await page.locator('#ask.la-composer .la-more').waitFor()
  await page.evaluate(()=>document.fonts.ready)
  for(const [width,height] of [[1024,768],[320,700],[390,844]]){
    await page.setViewportSize({width,height})
    for(const colorScheme of ['light','dark']){
      await page.emulateMedia({colorScheme})
      await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,colorScheme)
      assert(await launcher.evaluate(button=>{
        const rect=id=>document.getElementById(id).getBoundingClientRect()
        const icon=button.querySelector('.run-luma').getBoundingClientRect(),bounds=button.getBoundingClientRect()
        const bar=button.closest('.topbar').getBoundingClientRect()
        return Math.abs(bounds.left+bounds.right-bar.left-bar.right)<=1 &&
          icon.width>=(innerWidth>800?64:56) && bounds.top>=bar.top && bounds.bottom<=bar.bottom &&
          ['refresh','sync-health','status'].every(id=>!rect(id).width || rect(id).top>=bounds.bottom)
      }),'Luma is centred above any connection notices at '+width+'px')
      assert(await page.locator('#ask').evaluate(form=>{
        const send=form.querySelector('#send').getBoundingClientRect()
        const call=form.querySelector('[data-luma-call]').getBoundingClientRect()
        return form.scrollWidth<=form.clientWidth+1 && call.height && call.right<=send.left &&
          Math.abs((call.top+call.height/2)-(send.top+send.height/2))<=1
      }),'Keep Call and Send on the same row at '+width+'px')
      assert(await page.locator('#ask #target').evaluate(select=>{
        const style=getComputedStyle(select)
        const textWidth=select.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)
        return select.clientWidth>=select.parentElement.clientWidth-1 && textWidth>=40
      }),'The machine name has room to render inside the picker at '+width+'px')
      await audit(['.topbar','#ask'])
      await launcher.press('Enter')
      await panel.getByRole('textbox').waitFor()
      assert(await panel.evaluate(el=>{
        const frame=el.getBoundingClientRect()
        return frame.left>=0 && frame.top>=0 && frame.right<=innerWidth && frame.bottom<=innerHeight &&
          frame.height>=innerHeight-50 && el.scrollWidth<=el.clientWidth+1 && el.contains(document.activeElement)
      }))
      await audit(['#la-panel'])
      await page.keyboard.press('Escape')
      assert(await launcher.evaluate(el=>el===document.activeElement))
      const call=page.getByRole('button',{name:'Call Luma',exact:true})
      await call.press('Enter')
      await page.waitForSelector('.la-chat-call[data-phase=listening]')
      assert(await panel.isHidden())
      await audit(['.la-chat-call','#ask'])
      await page.locator('.la-chat-call [data-end]').click()
      assert(await call.evaluate(el=>el===document.activeElement))
    }
  }
  await page.setViewportSize({width:320,height:700})
  await launcher.click()
  await panel.locator('.la-start').click()
  await page.waitForSelector('#la-panel[data-phase=listening]')
  await panel.locator('.la-collapse').click()
  const hangup=page.locator('.la-hangup')
  await hangup.waitFor()
  for(const width of [320,390,440,1024]){
    await page.setViewportSize({width,height:700})
    assert(await hangup.evaluate(button=>{
      const box=q=>document.querySelector(q).getBoundingClientRect()
      const end=button.getBoundingClientRect(),luma=box('.la-launch'),bar=box('.topbar')
      return Math.abs(luma.left+luma.right-bar.left-bar.right)<=1 &&
        box('#sidebar-toggle').right<=luma.left && luma.right<=end.left && end.right<=bar.right &&
        button.contains(document.elementFromPoint(end.x+10,end.y+10))
    }),'The hang-up button has room without shifting Luma at '+width+'px')
  }
  await hangup.click()
  await page.setViewportSize({width:390,height:844})
  const ask=async text=>{
    await panel.getByRole('textbox').fill(text)
    await panel.getByRole('button',{name:'Send to Luma'}).click()
  }
  await page.getByRole('button',{name:'Luma',exact:true}).click()
  await ask('Show usage')
  await page.waitForURL(site+'/workspace/usage')
  await panel.getByText('Usage is here.').waitFor()
  assert(await panel.evaluate(e=>e.getBoundingClientRect().width<=innerWidth && e.scrollWidth<=e.clientWidth))
  await settled()
  await page.setViewportSize({width:320,height:700})
  await checkReport(panel.locator('.la-log'))
  const before=await launcher.boundingBox()
  await ask('Find workflows')
  await panel.getByRole('button',{name:'Stop task',exact:true}).waitFor()
  const ringAnimation=()=>panel.locator('.la-orb[data-mood=working]').evaluate(el=>getComputedStyle(el,'::before').animationName)
  assert.equal(await ringAnimation(),'none')
  await page.emulateMedia({reducedMotion:'no-preference'})
  assert.equal(await ringAnimation(),'la-orbit')
  await page.emulateMedia({reducedMotion:'reduce'})
  await panel.getByRole('button',{name:'Minimize Luma'}).click()
  const working=page.getByRole('button',{name:'Luma · Working',exact:true})
  await working.locator('.la-laptop').waitFor()
  assert.deepEqual(await working.boundingBox(),before)
  const animations=()=>working.evaluate(el=>el.getAnimations({subtree:true}).map(a=>a.animationName))
  assert.deepEqual(await animations(),[],'A static working indicator remains with reduced motion')
  await page.emulateMedia({reducedMotion:'no-preference'})
  const moving=await animations()
  assert(moving.includes('la-orbit') && moving.filter(name=>name==='la-type').length===2)
  assert.deepEqual(await working.boundingBox(),before)
  await page.emulateMedia({reducedMotion:'reduce'})
  await audit(['.topbar'])
  current.state='complete'
  reply={reply:'Workflows ready.',lumaAction:{page:'workflows'}}
  await refresh()
  await launcher.waitFor()
  assert(await launcher.locator('.la-laptop').isHidden())
  await page.getByRole('button',{name:'Luma',exact:true}).click()
  assert.equal(page.url(),site+'/workspace/usage')
  await panel.getByRole('button',{name:'Open Workflows'}).click()
  await page.waitForURL(site+'/workspace/workflows')
  await settled()
  await page.getByRole('button',{name:'Luma',exact:true}).click()
  await ask('One more question')
  await panel.getByRole('button',{name:'Stop task',exact:true}).waitFor()
  current.state='complete'
  reply={reply:'Must not be displayed.',lumaAction:{page:'settings'}}
  // Revocation can remove the workspace before the refresh finishes.
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await page.waitForFunction(()=>document.querySelector('#luma-agent').hidden)
  assert.equal(await page.locator('#la-panel .la-log').textContent(),'')
  assert(!(await page.locator('body').textContent()).includes('Must not be displayed.'))
  assert.equal(asks,3)
},{hasTouch:true})
console.log('Portal Luma layout, contrast, keyboard, phone, immediate navigation, minimized result and revoked-session checks passed.')

// A delegated task shows where it runs and which machine supplies its AI.
// Older coordinators can omit both progress and provider information.
await portalFixture(async({page,hub,web,desk,chatId,turnId,open,settled,refresh})=>{
  const state=hub.state.bind(hub),updatedAt=new Date().toISOString()
  const task={chatId:randomUUID(),turnId:randomUUID(),target:desk.id,host:'mac',provider:'Codex agent',
    state:'running',activity:'Reviewing files',detail:'Working'}
  const review={chatId:randomUUID(),turnId:randomUUID(),target:'mac',host:'mac',provider:'Claude Code',
    state:'waiting',needsInput:true,detail:'Waiting'}
  const legacy={chatId:randomUUID(),turnId:randomUUID(),target:'mac',state:'complete',detail:'Finished'}
  const parent={chatId,turnId,target:'mac',luma:true,state:'running',updatedAt,detail:'Coordinating tasks',
    delegates:[task,review,legacy]}
  const child={chatId:task.chatId,turnId:task.turnId,target:desk.id,parentChatId:chatId,parentTurnId:turnId,
    state:'running',updatedAt}
  hub.state=id=>{
    const base=state(id)
    return id!==web.id?base:{...base,agent:{...base.agent,enabled:true,lumaAgent:true,name:'Codex agent'},
      devices:base.devices.map(d=>d.id==='mac'?{...d,name:'Mac Studio'}:d.id===desk.id?{...d,name:'Windows PC'}:d),
      chatSessions:[parent,child]}
  }
  hub.sessions.handle=(self,request)=>{
    assert.equal(self,web.id)
    assert.equal(request.op,'status')
    const session=request.chatId===chatId?parent:child
    assert.equal(request.chatId,session.chatId)
    assert.equal(request.turnId,session.turnId)
    return session===parent?{session}:{session,delegatedPrompt:'Review the report',result:{reply:'Report reviewed.'}}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const main=page.locator('#controls .la-children'),popup=page.locator('#la-panel .la-children')
  const check=async group=>{
    await group.getByText('Luma is coordinating 3 tasks').waitFor()
    assert.equal(await group.locator('.la-task-review').textContent(),'1 needs you')
    assert.deepEqual(await group.locator('bdi').allTextContents(),['Windows PC','Mac Studio','Mac Studio'])
    assert.deepEqual(await group.locator('small').allTextContents(),['Codex agent via Mac Studio','Claude Code',''])
    assert.deepEqual(await group.locator('.la-task-status').allTextContents(),['Reviewing files','Needs you','Finished'])
    assert.equal(await group.locator('[data-state=review]').count(),1)
    assert(await group.evaluate(el=>[el,...el.querySelectorAll('button')].every(node=>
      node.scrollWidth<=node.clientWidth+1 && node.getBoundingClientRect().right<=innerWidth)))
  }
  await check(main)
  await auditPanel(page,['#controls .la-children'])
  await page.setViewportSize({width:320,height:680})
  await check(main)
  await page.locator('.la-launch').click()
  await check(popup)
  await auditPanel(page,['#la-panel .la-children'])
  const heading=popup.locator('summary'),first=popup.locator('.la-task').first()
  const original=await first.elementHandle()
  await heading.press('Enter')
  assert(await first.isHidden())
  task.state=child.state='complete'
  task.activity='Report ready'
  review.needsInput=false
  review.state='complete'
  review.detail='Finished'
  parent.state='complete'
  await refresh()
  await popup.getByText('3 delegated tasks').waitFor()
  assert(await first.isHidden(),'Refresh keeps the list collapsed')
  assert(await original.evaluate(button=>button.isConnected),'Progress updates preserve the existing button')
  assert(await popup.locator('.la-task-review').isHidden())
  await heading.press('Space')
  await popup.getByText('Report ready').waitFor()
  parent.delegates=[task]
  await refresh()
  await popup.getByText('1 delegated task').waitFor()
  assert(await original.evaluate(button=>{
    button.click()
    return !button.isConnected && !button.disabled
  }),'Clicks from the previous task list cannot start a navigation')
  await popup.getByRole('button',{name:/Windows PC/}).press('Enter')
  await page.locator('#transcript').getByText('Report reviewed.').waitFor()
  assert.match(await page.innerText('#transcript'),/Review the report/)
  assert(await main.isHidden())
},{hasTouch:true})
console.log('Portal delegated tasks show the destination, provider, progress and attention in both chat views.')

// The popup reads only the current account's locally verified messages.
// Browsing chats must never submit a turn or discard either draft.
await portalFixture(async({page,hub,web,chatId,turnId,chats,open,settled})=>{
  const state=hub.state.bind(hub),activeId=randomUUID(),activeTurn=randomUUID()
  const current={chatId,turnId,luma:true,target:'mac',updatedAt:new Date().toISOString(),state:'complete'}
  const running={...current,chatId:activeId,turnId:activeTurn,state:'running',detail:'Reading calendar'}
  const other={...current,self:'another-owner',chatId:randomUUID(),turnId:randomUUID(),detail:'Other account'}
  await chats.append(chatId,{role:'assistant',text:'A private note from this workspace\n\n'+report,turnId})
  await chats.append(activeId,{role:'user',text:'Plan my next meeting',turnId:activeTurn})
  await chats.append(other.chatId,{role:'user',text:'Other account',turnId:other.turnId})
  hub.state=id=>{
    const base=state(id)
    return id===web.id?{...base,agent:{...base.agent,enabled:true,lumaAgent:true},chatSessions:[running,current,other]}:base
  }
  let asks=0,blocked=false
  hub.sessions.ask=()=>{asks++;throw Error('No submission expected')}
  await page.route(site+'/api/session',route=>blocked?route.fulfill({status:401}):route.fallback())
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await page.setViewportSize({width:320,height:680})
  await page.fill('#text','Unsent full chat draft')
  await page.locator('.la-launch').click()
  const panel=page.locator('#la-panel'),list=panel.locator('#la-list'),preview=panel.locator('.la-preview')
  await preview.getByText('A private note from this workspace').waitFor()
  await checkReport(preview)
  await panel.locator('.la-orb[data-mood=working] .la-laptop').waitFor()
  const phoneFrame=await panel.boundingBox()
  assert(phoneFrame.height>=page.viewportSize().height-50)
  assert.equal(await panel.locator('.la-bar .la-new').count(),0)
  await panel.locator('.la-chats').tap()
  await list.getByText('Current chat').waitFor()
  assert.deepEqual(await panel.boundingBox(),phoneFrame,'All chats keeps the mobile frame')
  await list.getByText('In progress').waitFor()
  const fresh=list.getByRole('button',{name:'New chat',exact:true})
  assert.equal(await list.getByRole('button').count(),3)
  assert(await fresh.evaluate(el=>el.matches('.la-new') && el===el.parentElement.firstElementChild))
  assert(!await list.getByText('Other account').count())
  assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await auditPanel(page)
  await list.getByRole('button',{name:/Plan my next meeting/}).tap()
  await preview.getByText('Plan my next meeting').waitFor()
  assert.deepEqual(await panel.boundingBox(),phoneFrame,'Selecting a chat keeps the mobile frame')
  assert.equal(await panel.locator('.la-progress').textContent(),'Working · Reading calendar')
  assert(await panel.locator('.la-compose').isVisible())
  assert(await panel.locator('.la-bar .la-view').isVisible())
  assert.equal(await panel.locator('.la-actions :is(.la-view,.la-stop,.la-steer)').count(),0)
  assert(await panel.locator('.la-tools .la-stop svg rect').isVisible())
  assert(await panel.locator('.la-compose button[type=submit]').isHidden())
  assert(await panel.locator('.la-steer').isHidden())
  await panel.locator('.la-more').tap()
  assert(await panel.locator('.la-extras .la-steer').isVisible())
  await page.keyboard.press('Escape')
  assert(await panel.locator('.la-more:focus').isVisible())
  assert.equal(await page.inputValue('#text'),'Unsent full chat draft')
  await auditPanel(page)
  await panel.locator('.la-chats').tap()
  await fresh.tap()
  assert(await list.isHidden() && await preview.isHidden())
  assert.equal(await panel.getByRole('textbox').inputValue(),'')
  await panel.locator('.la-chats').tap()
  assert(await list.isVisible() && await fresh.isHidden(),'A blank chat is already new')
  await panel.locator('.la-chats').tap()
  await panel.getByRole('textbox').fill('Unsent popup draft')
  await panel.locator('.la-chats').tap()
  assert(await fresh.isHidden())
  await list.getByRole('button',{name:/Plan my next meeting/}).tap()
  running.state='review'
  await settled()
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await page.locator('#la-panel[data-phase=review] .la-orb[data-mood=waiting]').waitFor()
  await panel.getByRole('button',{name:'Expand chat'}).tap()
  await page.locator('#transcript').getByText('Plan my next meeting').waitFor()
  assert.equal(asks,0)
  await page.setViewportSize({width:1080,height:780})
  await open(chatId)
  assert.equal(await page.inputValue('#text'),'Unsent full chat draft')
  await page.locator('.la-launch').tap()
  await panel.getByRole('button',{name:'Back to draft'}).tap()
  assert.equal(await panel.getByRole('textbox').inputValue(),'Unsent popup draft')
  const desktopFrame=await panel.boundingBox()
  assert(desktopFrame.height>=page.viewportSize().height-50)
  await panel.locator('.la-chats').tap()
  await list.waitFor()
  assert.deepEqual(await panel.boundingBox(),desktopFrame,'All chats keeps the desktop frame')
  blocked=true
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await page.waitForFunction(()=>document.querySelector('#luma-agent').hidden)
  assert.equal(await list.locator('.la-threads').textContent(),'')
  assert(await list.isHidden())
  assert.equal(await preview.textContent(),'')
  assert.equal(await panel.locator('textarea').inputValue(),'')
  assert(!/Plan my next meeting|Organize a note|private note/.test(await panel.textContent()))
},{hasTouch:true})
console.log('Portal Luma chat picker, progress, previews, account isolation, draft preservation and touch accessibility passed.')

// Continue two existing conversations while a third chat stays open underneath.
await portalFixture(async({page,hub,web,desk,chatId,turnId,other,chats,open,settled})=>{
  const state=hub.state.bind(hub),asks=[],stops=[]
  const completed={chatId,turnId,target:'mac',luma:true,state:'complete',updatedAt:new Date().toISOString()}
  const active={...completed,chatId:randomUUID(),turnId:randomUUID(),target:desk.id,state:'running',detail:'Planning'}
  const sessions=new Map([[chatId,completed],[active.chatId,active]])
  await chats.append(chatId,{role:'assistant',turnId,text:'The note is ready.'})
  await chats.append(active.chatId,{role:'user',turnId:active.turnId,text:'Plan a trip'})
  hub.state=id=>{
    hub.pool.record(desk.id,{...reading,autoRun:true})
    const base=state(id)
    return id===web.id?{...base,agent:{...base.agent,enabled:true,lumaAgent:true,chatProviders:true},
      chatSessions:[...sessions.values()]}:base
  }
  hub.sessions.ask=(id,request)=>{
    assert.equal(id,web.id)
    asks.push(request)
    const {chatId,turnId,target,steer,luma}=request
    const session={chatId,turnId,target,luma,state:steer?'running':'complete',updatedAt:new Date().toISOString()}
    sessions.set(chatId,session)
    return steer?{session,background:true}:{session,reply:'Comparison complete.'}
  }
  hub.sessions.handle=(id,{op,chatId,turnId})=>{
    const session=sessions.get(chatId)
    assert.equal(id,web.id)
    assert.equal(turnId,session.turnId)
    if(op==='stop'){
      stops.push({chatId,turnId})
      session.state='stopped'
      return {session,result:{reply:'Stopped.'}}
    }
    assert.equal(op,'status')
    return {session}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(other)
  await page.fill('#text','Unsent full chat draft')
  await page.locator('.la-launch').click()
  const panel=page.locator('#la-panel'),field=panel.locator('textarea'),send=panel.getByRole('button',{name:'Send to Luma'})
  const choose=async name=>{
    await panel.locator('.la-chats').click()
    await panel.locator('#la-list').getByRole('button',{name}).click()
  }
  await field.fill('Unsent new chat draft')
  await choose(/Organize a note/)
  await panel.getByText('The note is ready.').waitFor()
  assert.equal(await field.inputValue(),'')
  await field.fill('Compare these notes')
  await panel.locator('.la-more').click()
  const chooser=page.waitForEvent('filechooser')
  await panel.getByRole('button',{name:'Attach files'}).click()
  const name='notes.md',text='Synthetic attachment'
  await (await chooser).setFiles({name,mimeType:'text/markdown',buffer:Buffer.from(text)})
  const chip=panel.getByRole('button',{name:'Remove notes.md'})
  await chip.waitFor()
  await panel.locator('.la-chats').click()
  const list=panel.locator('#la-list')
  assert(await list.isVisible() && await list.locator('.la-new').isHidden(),'Keep unsent text and files on this conversation')
  await list.getByRole('button',{name:/Plan a trip/}).click()
  assert.equal(await field.inputValue(),'')
  assert(await chip.isHidden())
  await choose(/Organize a note/)
  assert.equal(await field.inputValue(),'Compare these notes')
  assert(await chip.isVisible())
  assert.equal(asks.length,0)
  await send.click()
  await panel.getByText('Comparison complete.').waitFor()
  await settled()
  assert.equal(asks.length,1)
  const [follow]=asks
  assert.deepEqual([follow.chatId,follow.target,follow.text,follow.luma],[chatId,'mac','Compare these notes',true])
  assert.notEqual(follow.turnId,turnId)
  assert.match(follow.context,/Organize a note[\s\S]*The note is ready/)
  assert.deepEqual(follow.attachments,[{name,text,sha256:createHash('sha256').update(text).digest('hex')}])
  assert(await chip.isHidden())
  await panel.locator('.la-chats').press('ArrowDown')
  assert(await list.locator('.la-new:focus').isVisible())
  await page.keyboard.press('Enter')
  assert.equal(await field.inputValue(),'Unsent new chat draft')
  await choose(/Plan a trip/)
  const more=panel.getByRole('button',{name:'More actions'})
  const steer=panel.locator('.la-extras .la-steer'),stop=panel.locator('.la-tools .la-stop')
  const previousStop=await stop.elementHandle()
  const queue=panel.getByRole('button',{name:'Queue follow-up'})
  await field.fill('Keep this in the queue')
  assert(await stop.isVisible() && await queue.isVisible())
  await queue.click()
  await panel.locator('.la-queued').getByText(/Keep this in the queue/).waitFor()
  assert.equal(asks.length,1,'No new request while the current task is running')
  await panel.locator('.la-cancel-queue').click()
  await field.fill('Include the coast')
  assert(await queue.isEnabled())
  await more.click()
  await steer.click()
  assert(await panel.locator('textarea:focus').isVisible())
  await more.click()
  await panel.getByRole('button',{name:'Cancel steering'}).click()
  assert(await queue.isEnabled())
  assert.equal(await field.inputValue(),'Include the coast')
  await more.click()
  await steer.click()
  await panel.getByRole('button',{name:'Steer this chat'}).click()
  await panel.getByText('Include the coast',{exact:true}).waitFor()
  await settled()
  assert.equal(asks.length,2)
  const update=asks[1]
  assert.deepEqual([update.chatId,update.previousTurnId,update.target,update.steer,update.text],
    [active.chatId,active.turnId,desk.id,true,'Include the coast'])
  assert.notEqual(update.turnId,active.turnId)
  assert.equal(update.attachments,undefined)
  assert.match(update.context,/Plan a trip/)
  assert.doesNotMatch(update.context,/notes|draft/i)
  assert.equal(await previousStop.evaluate(button=>button.isConnected),false)
  await previousStop.evaluate(button=>button.click())
  assert.deepEqual(stops,[],'An outdated Stop cannot interrupt the replacement task')
  // Stop the selected task after leaving the turn that originally submitted it.
  await choose('New chat')
  await choose(/Plan a trip/)
  await stop.click()
  await panel.getByText('Stopped.',{exact:true}).waitFor()
  await settled()
  assert.deepEqual(stops,[{chatId:active.chatId,turnId:update.turnId}])
  assert(await panel.isVisible())
  await choose('New chat')
  assert.equal(await field.inputValue(),'Unsent new chat draft')
  await field.fill('Start an independent conversation')
  await send.click()
  await panel.locator('.la-log').getByText('Comparison complete.').waitFor()
  await settled()
  assert.equal(asks.length,3)
  const fresh=asks[2]
  assert(![chatId,active.chatId,other].includes(fresh.chatId))
  assert.equal(fresh.context,'')
  assert(!fresh.previousTurnId && !fresh.steer && !fresh.attachments)
  assert.equal(await page.inputValue('#text'),'Unsent full chat draft')
  await chats.refresh()
  assert.deepEqual(chats.messages(fresh.chatId).map(row=>row.text),['Start an independent conversation','Comparison complete.'])
  assert(chats.atTurn(chatId,follow.turnId,true))
  assert(chats.hasReceipt(active.chatId,active.turnId),'The interrupted turn should keep its own receipt')
  assert(chats.atTurn(active.chatId,update.turnId,true))
  assert.deepEqual(chats.messages(other).map(row=>row.text),['Different conversation'])
  assert(!JSON.stringify(chats.messages(chatId)).includes(text))
})
console.log('Portal Luma continued an existing chat with a file, steered and stopped the selected task, and kept drafts separate.')

// Starting a call from the composer never detours through the popup. Keep
// speaking on the original machine and thread while visiting another page.
await portalFixture(async({page,hub,web,settled,chats})=>{
  await page.addInitScript(()=>{
    window.SpeechRecognition=class {
      start(){window.listening=this;this.onstart()}
      abort(){window.listening=null}
    }
    window.say=text=>{
      const item=[{transcript:text}]
      item.isFinal=true
      window.listening.onresult({results:[item]})
    }
    Object.defineProperty(window,'speechSynthesis',{value:{
      speak(item){window.utterance=item},
      cancel(){window.utterance=null}
    }})
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text}}
  })
  const initial=hub.state.bind(hub),asks=[],answers=[]
  let current,handoff
  hub.state=id=>{
    const state=initial(id)
    return id===web.id?{...state,agent:{...state.agent,enabled:true,lumaAgent:true},chatSessions:current?[current]:[]}:state
  }
  hub.sessions.ask=(id,request)=>{
    const {chatId,turnId,target,luma}=request
    assert.deepEqual([id,target,luma],[web.id,'mac',true])
    asks.push(request)
    current={chatId,turnId,target,luma,state:'complete',detail:'Finished',updatedAt:new Date().toISOString()}
    if(handoff){
      const {id,kind}=handoff
      Object.assign(current,{state:'running',agent:{handoff:{id,kind},serial:1,steps:[],files:[],live:true,provider:'Test'}})
      return {session:current,background:true}
    }
    return {session:current,reply:'Voice answer '+asks.length}
  }
  hub.sessions.handle=(id,data)=>{
    if(data.op==='respond'){
      answers.push(data)
      current={...current,state:'complete',agent:undefined}
      return {ok:true}
    }
    if(current?.agent){
      if(data.op==='watch') return {session:current,events:[],cursor:1,ended:false}
      return {session:{...current,agent:{...current.agent,handoff}}}
    }
    return {session:current,result:{reply:'Voice answer '+asks.length}}
  }
  await page.goto(site+'/workspace/chat')
  await settled()
  await page.click('#new-chat')
  const bar=page.locator('.la-chat-call'),call=page.locator('[data-luma-call]')
  const say=async text=>{
    await page.waitForSelector('.la-chat-call[data-phase=listening]')
    await page.evaluate(t=>window.say(t),text)
  }
  await page.fill('#text','My draft')
  await call.click()
  await say('More details')
  assert.equal(await page.inputValue('#text'),'My draft More details')
  assert.equal(asks.length,0)
  await page.fill('#text','')
  await call.click()
  assert(await page.isHidden('#la-panel'))
  await say('First message')
  await page.waitForSelector('.la-chat-call[data-phase=speaking]')
  await bar.locator('[data-skip]').click()
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  await settled()
  await page.click('#rail [data-nav=usage]')
  await page.waitForSelector('.la-chat-call.la-docked')
  await say('Follow that up')
  await page.waitForSelector('.la-chat-call[data-phase=speaking]')
  assert.equal(asks[1].chatId,asks[0].chatId)
  assert.match(asks[1].context,/Voice answer 1/)
  await settled()
  await bar.locator('[data-open]').click()
  await page.waitForSelector('.la-chat-call:not(.la-docked)')
  await bar.locator('[data-end]').click()
  assert(await bar.isHidden())
  await call.click()
  await say('From existing chat')
  await page.waitForSelector('.la-chat-call[data-phase=speaking]')
  await call.click()
  assert(await bar.isHidden())
  assert(await page.isHidden('#la-panel'))
  assert.equal(asks[2].chatId,asks[0].chatId)
  await chats.refresh()
  assert.deepEqual(chats.messages(asks[0].chatId).map(m=>m.text),[
    'First message','Voice answer 1','Follow that up','Voice answer 2','From existing chat','Voice answer 3'])
  await settled()
  await call.click()
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  const visibility=hidden=>page.evaluate(value=>{
    Object.defineProperty(document,'hidden',{configurable:true,value})
    document.dispatchEvent(new Event('visibilitychange'))
  },hidden)
  await visibility(true)
  await page.waitForSelector('.la-chat-call[data-phase=held]')
  assert.equal(await page.locator('.la-launch').getAttribute('data-call'),'held')
  assert(await page.evaluate(()=>!window.listening))
  await visibility(false)
  await settled()
  handoff={kind:'question',id:randomUUID(),message:'Which day works?'}
  await say('Pick a day')
  await page.waitForFunction(()=>window.utterance?.text==='Which day works?')
  assert.equal(await page.locator('.la-launch').getAttribute('data-call'),'speaking')
  await page.evaluate(()=>window.utterance.onend())
  await say('Wednesday')
  await page.waitForFunction(()=>window.utterance?.text==='Voice answer 4')
  assert.deepEqual(answers,[{op:'respond',chatId:current.chatId,turnId:current.turnId,
    handoffId:handoff.id,decision:'answer',answer:'Wednesday'}])
  await settled()
  await page.evaluate(()=>window.utterance.onend())
  handoff={kind:'approval',id:randomUUID(),message:'Private review details'}
  await say('Propose an action')
  await page.waitForFunction(()=>window.utterance?.text?.includes('review the next step'))
  await page.evaluate(()=>window.utterance.onend())
  await page.waitForSelector('.la-chat-call[data-phase=waiting]')
  assert.equal(await page.locator('.la-launch').getAttribute('data-call'),'waiting')
  assert(await page.evaluate(()=>!window.listening))
  assert.equal(answers.length,1)
  current={...current,state:'complete',agent:undefined}
  await page.waitForFunction(()=>window.utterance?.text==='Voice answer 5')
  await page.evaluate(()=>window.utterance.onend())
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  handoff=undefined
  await page.fill('#text','A typed follow-up')
  await page.press('#text','Enter')
  await page.waitForFunction(()=>window.utterance?.text==='Voice answer 6')
  assert.equal(asks[5].chatId,asks[0].chatId)
  assert.equal(asks[5].text,'A typed follow-up')
  await bar.locator('[data-end]').click()
  await settled()
  await page.fill('#text','A text-only follow-up')
  await page.press('#text','Enter')
  await page.waitForFunction(()=>document.body.innerText.includes('Voice answer 7'))
  assert.equal(asks[6].chatId,asks[0].chatId)
  assert(await page.evaluate(()=>!window.utterance))
  await settled()
  await page.click('.la-launch')
  await page.click('.la-start')
  await page.waitForSelector('#la-panel[data-phase=listening]')
  await page.click('.la-collapse')
  await page.fill('#text','Typed during the popup call')
  await page.press('#text','Enter')
  await page.waitForFunction(()=>window.utterance?.text==='Voice answer 8')
  assert.equal(asks[7].chatId,asks[0].chatId)
  await page.evaluate(()=>window.utterance.onend())
  await say('Spoken with the popup minimized')
  await page.waitForFunction(()=>window.utterance?.text==='Voice answer 9')
  assert.equal(asks[8].chatId,asks[0].chatId)
  await page.click('.la-hangup')
})
console.log('Portal direct voice calls kept drafts, selected thread and navigation intact.')

// The popup follows the selected thread, leaving the page draft and live
// question intact. Remote dialogs also work without navigating to Chat.
await portalFixture(async({page,hub,web,chatId,turnId,chats,open,settled})=>{
  const state=hub.state.bind(hub),answers=[]
  function question(id,turn,message){
    return {chatId:id,turnId:turn,luma:true,target:'mac',state:'running',updatedAt:new Date().toISOString(),
      agent:{provider:'Fixture',serial:1,steps:[],handoff:{id:randomUUID(),kind:'question',message}}}
  }
  const a=question(chatId,turnId,'First question'),b=question(randomUUID(),randomUUID(),'Second question')
  for(let i=1;i<=4;i++){
    const id=randomUUID()
    await chats.append(b.chatId,{role:'user',text:'Budget review '+i,turnId:id})
    await chats.append(b.chatId,{role:'assistant',text:'Completed **item '+i+'**',turnId:id})
  }
  await chats.append(b.chatId,{role:'user',text:'Review the total',turnId:b.turnId})
  hub.state=id=>{
    const base=state(id)
    return id===web.id?{...base,agent:{...base.agent,enabled:true,canConfigure:true,lumaAgent:true},
      chatSessions:[a,b].map(t=>{
        const copy=structuredClone(t)
        delete copy.agent.handoff.message
        return copy
      })}:base
  }
  let stale=false
  hub.sessions.handle=(id,data)=>{
    assert.equal(id,web.id)
    const turn=[a,b].find(t=>t.chatId===data.chatId && t.turnId===data.turnId)
    assert(turn)
    if(data.op==='status') return {session:stale?{...turn,turnId:randomUUID()}:turn}
    assert.equal(data.op,'respond')
    answers.push(data)
    return {ok:true}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const panel=page.locator('#la-panel'),launch=page.locator('.la-launch')
  const reply=page.locator('#handoff-answer'),card=panel.locator('#agent-handoff')
  await page.fill('#text','Main draft')
  await reply.fill('Main answer')
  await launch.click()
  await card.getByText('First question').waitFor()
  const select=async name=>{
    await panel.locator('.la-chats').click()
    await panel.locator('#la-list').getByRole('button',{name}).click()
  }
  await select(/Budget review/)
  await card.getByText('Second question').waitFor()
  assert.equal(await reply.inputValue(),'')
  await reply.fill('Floating answer')
  assert.equal(await panel.locator('.la-preview .message').count(),9)
  assert.equal(await panel.locator('.la-preview .assistant strong').first().textContent(),'item 1')
  await page.keyboard.press('Escape')
  await page.locator('#chat-feed #handoff-message').getByText('First question').waitFor()
  assert.equal(await reply.inputValue(),'Main answer')
  assert.equal(await page.inputValue('#text'),'Main draft')
  await page.click('#rail [data-nav=usage]')
  await launch.click()
  await card.getByText('Second question').waitFor()
  assert.equal(await reply.inputValue(),'Floating answer')
  for(const kind of ['browsers','desktops']){
    await panel.locator('[data-chat-remote='+kind+']').click()
    await page.locator('#chat-remote-dialog .cr-back').click()
    assert(await panel.isVisible() && await page.isHidden('#chat'))
  }
  stale=true
  await card.getByRole('button',{name:'Send answer'}).click()
  await card.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
  assert.deepEqual(answers,[])
  stale=false
  await card.getByRole('button',{name:'Check again'}).click()
  await reply.fill('Floating answer')
  await card.getByRole('button',{name:'Send answer'}).click()
  await card.getByText(/Response sent/).waitFor()
  assert.deepEqual(answers,[{op:'respond',chatId:b.chatId,turnId:b.turnId,handoffId:b.agent.handoff.id,
    decision:'answer',answer:'Floating answer'}])
})
console.log('Portal popup retained the full history, machine dialogs and separate answers while rejecting a stale handoff.')

await portalFixture(async({page,hub,cloud,web,desk,chatId,turnId,open,settled,other})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),decisions=[]
  const {job}=hub.enqueue(web.id,hub.device(desk.id,web.id),'Fixture',{action:'note',summary:'Save a note',value:'Review me'})
  const turn={chatId,turnId,luma:true,state:'running',target:desk.id,updatedAt:new Date().toISOString(),
    agent:{provider:'Fixture model',pending:job.id,steps:[{title:'Save a note',state:'running',jobId:job.id,target:desk.id}]}}
  let revision='first'
  hub.state=id=>{
    const base=state(id)
    return id===web.id?{...base,agent:{...base.agent,enabled:true,lumaAgent:true,canConfigure:true,revision},
      chatSessions:[structuredClone(turn)]}:base
  }
  cloud.handle=async(self,request,signal)=>{
    if(request.op==='approve') decisions.push(request.id)
    return handle(self,request,signal)
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(other)
  await page.fill('#text','Keep this draft')
  await page.locator('.la-launch').click()
  const panel=page.locator('#la-panel')
  await panel.locator('.la-chats').click()
  await panel.locator('#la-list').getByRole('button',{name:/Organize a note/}).click()
  const card=panel.getByRole('group',{name:'Proposed Agent action'})
  const approve=card.getByRole('button',{name:'Approve once'})
  await approve.waitFor()
  await card.getByRole('button',{name:'Steer'}).click()
  assert.equal(await panel.locator('.la-steer').getAttribute('aria-pressed'),'true')
  assert.equal(await page.locator('#session-steer').getAttribute('aria-checked'),'false')
  await panel.locator('.la-more').click()
  await panel.locator('.la-steer').click()
  revision='second'
  await approve.click()
  await settled()
  assert.deepEqual(decisions,[])
  await approve.press('Enter')
  await card.getByText('Waiting for the machine’s receipt').waitFor()
  assert.deepEqual(decisions,[job.id])
  await page.keyboard.press('Escape')
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  assert.equal(await page.locator('#chat-feed #agent-log .agent-request').count(),0)
})
console.log('Portal popup bound Steer and device reviews to the selected chat and required a fresh proposal.')

// The phone connection notice can offer a desktop even when another
// machine owns the draft on the page. All screen frames are test canvases.
await portalFixture(async({page,hub,cloud,web,desk,chatId,turnId,open,settled,other,refresh})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),requests=[],assist=cloud.services.assistance
  const step={id:randomUUID(),kind:'manual'}
  const turn={chatId,turnId,luma:true,state:'running',target:'mac',updatedAt:new Date().toISOString(),
    agent:{provider:'Fixture model',handoff:step,steps:[],serial:1}}
  const image=await page.evaluate(()=>document.createElement('canvas').toDataURL('image/jpeg'))
  assist.adapter=async command=>command.op==='frame'?{ok:true,image}:{ok:false}
  hub.state=id=>{
    const base=state(id)
    Object.assign(base.devices.find(d=>d.id==='mac'),{name:'Studio Mac',platform:'macos',online:true,shared:false})
    base.devices.find(d=>d.id===desk.id).online=true
    return id===web.id?{...base,agent:{...base.agent,enabled:true,lumaAgent:true,canConfigure:true,revision:'one'},
      chatSessions:[structuredClone(turn)]}:base
  }
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    if(op==='assist' && data.op==='request') requests.push(data)
    if(op==='sessions' && data.op==='status'){
      const session=structuredClone(turn)
      Object.assign(session.agent.handoff,{message:'If your iPhone asks whether to trust this computer, review the request there.',nativeStep:true,machine:'Studio Mac',machineId:'mac'})
      return {session}
    }
    return handle(self,request,signal)
  }
  hub.sessions.handoffs.screenMode=(self,target)=>self===web.id && target==='mac'?'manual':undefined
  hub.sessions.handoffs.manualScreen=(self,target,id)=>self===web.id && target==='mac' && id===step.id
  await assist.handle('mac',{op:'access',accountId:'owner',allow:true})
  await page.goto(site+'/workspace')
  await settled()
  await open(other)
  await page.selectOption('#target',desk.id)
  await page.fill('#text','Keep this draft')
  await page.setViewportSize({width:320,height:680})
  await page.locator('.la-launch').click()
  const panel=page.locator('#la-panel')
  await panel.locator('.la-chats').click()
  await panel.locator('#la-list').getByRole('button',{name:/Organize a note/}).click()
  await panel.getByRole('button',{name:'Continue setup'}).waitFor()
  const draft=panel.locator('.la-compose textarea')
  await draft.fill('Please check the Mac for me')
  const reply=panel.getByRole('button',{name:'Send follow-up'})
  await reply.waitFor()
  assert.equal(await reply.textContent(),'Send')
  assert(await panel.locator('.la-tools .la-stop').isVisible())
  await panel.locator('.la-target').selectOption(desk.id)
  assert(await panel.getByRole('button',{name:'Queue follow-up'}).isVisible())
  await panel.locator('.la-target').selectOption('mac')
  assert(await reply.isVisible())
  await draft.fill('')
  assert(await panel.evaluate(el=>{
    const card=el.querySelector('#agent-handoff')
    const body=el.querySelector('.la-body')
    return card.getBoundingClientRect().top>=el.querySelector('.la-hero').getBoundingClientRect().bottom &&
      card.getBoundingClientRect().top<body.getBoundingClientRect().bottom &&
      [el,body,card,...el.querySelectorAll('.la-live,.la-foot,.la-remotes,#chat-remote-tools')].every(node=>node.scrollWidth<=node.clientWidth+1)
  }))
  await auditPanel(page)
  assert.deepEqual(requests,[])
  await panel.getByRole('button',{name:'Request desktop access'}).click()
  await panel.getByRole('button',{name:'Cancel request'}).waitFor()
  assert.deepEqual(requests,[{op:'request',target:'mac',handoffId:step.id}])
  const session=assist.status('mac').session
  assert(session.manual)
  await assist.handle('mac',{op:'approve',id:session.id,agent:true})
  await refresh()
  await panel.getByRole('button',{name:'View screen'}).click()
  await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===300)
  await page.locator('#chat-remote-dialog .cr-back').click()
  await page.keyboard.press('Escape')
  assert.equal(await page.inputValue('#target'),desk.id)
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  await page.locator('.la-launch').click()
  await panel.getByRole('button',{name:'Stop sharing'}).click()
  await panel.getByRole('button',{name:'Request desktop access'}).waitFor()
})
console.log('Portal popup requested only the matching manual desktop and preserved the page destination and draft.')

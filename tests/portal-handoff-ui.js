// Intercepted browser and encrypted test pool. The only Agent, website and
// handoff decisions are fixtures. No real browser or device operation runs.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {Problem} from '../hub/core.js'
import {portalFixture} from './portal-outbound-ui.js'
import {reading} from './cloud-fixture.js'
import {checkBannerStack,checkCompactWarning} from './banner-layout.js'

await portalFixture(async({page,hub,web,desk,pair,cloud,open,refresh,settled,history,chatId,turnId,other,fixture})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  const turn={chatId,turnId,state:'running',target:'mac',detail:'Waiting for review',updatedAt:new Date().toISOString(),
    agent:{steps:[],provider:'Fixture model',serial:0}}
  const question='Which <private> option?'
  const rawAnswer='Use the afternoon slot'
  const calls=[],reads=[],answers=[],surfaceRequests=[],previews=[]
  let owner=true,details,wrong,held,stream,deny,drop=false,frame
  function request(kind,message,extra={}){
    const marker={kind,id:randomUUID()}
    details={...marker,message,...extra}
    turn.agent.handoff=marker
    turn.agent.serial++
    return marker.id
  }
  hub.state=id=>{
    const snapshot=state(id)
    if(!owner) snapshot.account={...snapshot.account,role:'member'}
    snapshot.agent={...snapshot.agent,enabled:true,name:'Fixture model',external:true,revision:'one',canConfigure:true}
    snapshot.chatSessions=[structuredClone(turn)]
    return snapshot
  }
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    calls.push(op)
    if(op!=='sessions') return handle(self,request,signal)
    assert.equal(self,web.id)
    const session=structuredClone(stream||turn)
    if(data.op==='watch') return {session,events:[],cursor:session.agent.serial,ended:false}
    if(data.op==='status'){
      reads.push(data)
      session.agent.handoff=details
      if(wrong) Object.assign(session,wrong)
      if(held){held.entered.resolve();await held.wait.promise}
      if(deny==='status') throw new Problem(403,'Synthetic private error')
      return {session}
    }
    if(data.op==='browserSurface'){
      surfaceRequests.push(data)
      return {handoffId:details.id,liveTab:details.liveTab,viewId:'f30ad7a5-72f9-42e5-9a3b-b3c1f878e159',
        view:{text:data.input.op==='scroll'?'Second public section':'First public section',controls:[]}}
    }
    if(data.op==='browserPreview'){
      previews.push(data)
      if(deny==='preview') throw new Problem(409,'Synthetic private error')
      return {handoffId:details.id,liveTab:details.liveTab,previewId:'3001bf1b-8edd-46d9-a86c-abe74b7c77a1',
        preview:{frame,text:'Text <img src=x> is inert.',controls:[
          {role:'button',label:'Proposed step',x:.2,y:.1,width:.1,height:.1,target:true},
          {role:'button',label:'Another view',x:.7,y:.4,width:.15,height:.1,controlId:'d52bbb9a-3b7a-4e36-acaf-06e026581999'}]}}
    }
    if(data.op==='respond'){
      if(deny==='sharing') throw new Problem(409,'Screen request still active')
      answers.push(data)
      if(deny==='respond') throw new Problem(403,'Synthetic private error')
      return {ok:true}
    }
    throw Error('Unexpected operation')
  }
  fixture.drop=()=>{if(drop && answers.at(-1)?.handoffId===details?.id){drop=false;return true}}
  const panel=page.locator('#agent-handoff'),reply=panel.getByRole('textbox',{name:'Your answer'})
  const info=panel.locator('#handoff-status'),editor=page.locator('#text')
  const button=name=>panel.getByRole('button',{name,exact:true})
  const submit=button('Send answer'),approve=button('Approve once'),decline=button('Decline'),resume=button('Continue')
  const takeover=button('Take over tab'),handback=button('Hand back to agent')
  const ready=async b=>{await b.waitFor();await settled()}
  const canControl=async()=>{
    await page.click('#ask .la-more')
    for(const id of ['session-steer','session-stop']){
      const b=page.locator('#'+id)
      assert(await b.isVisible() && await b.isEnabled())
    }
    await page.keyboard.press('Escape')
  }
  const checkLayout=async()=>{
    assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
    assert.deepEqual(await panel.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>v.id)),[])
  }
  const confirm=(id,decision,answer)=>assert.deepEqual(answers.at(-1),{op:'respond',chatId,turnId,handoffId:id,decision,...(answer?{answer}:{})})
  const once=async b=>{
    await b.evaluate(el=>{el.click();el.click()})
    await info.filter({hasText:/sent|declined/i}).waitFor()
    await settled()
  }
  const saved=history().revision
  const first=request('question',question)
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await ready(submit)
  await page.reload()
  await ready(submit)
  assert.equal(await reply.inputValue(),'')
  assert.equal(await reply.getAttribute('maxlength'),'1000')
  assert.match(await panel.innerText(),/Fixture model.*secrets/s)
  assert.equal((await panel.textContent('')).includes(question),true)
  assert.deepEqual(reads.at(-1),{op:'status',chatId,turnId})
  await page.setViewportSize({width:320,height:640})
  await canControl()
  await editor.fill('Keep my chat draft')
  await reply.fill('  ')
  assert(await submit.isDisabled())
  await reply.fill(rawAnswer)
  await reply.evaluate(el=>el.setSelectionRange(1,6,'backward'))
  const prior=reads.length
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await settled()
  assert.equal(reads.length,prior)
  assert.deepEqual(await reply.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    [true,rawAnswer,1,6,'backward'])
  await checkLayout()
  await page.keyboard.press('Tab')
  assert(await submit.evaluate(el=>document.activeElement===el))
  await page.keyboard.press('Enter')
  await info.filter({hasText:'Response sent'}).waitFor()
  await settled()
  confirm(first,'answer',rawAnswer)
  await refresh()
  assert(await submit.isHidden())
  assert.equal(answers.length,1)
  assert.equal(await editor.inputValue(),'Keep my chat draft')

  const second=request('approval','Please confirm <img src=x>',{action:'Review '+ 'x'.repeat(370),machine:'Studio Mac'})
  await refresh()
  await ready(approve)
  assert(await takeover.isHidden())
  assert.equal(await panel.locator('img,a').count(),0)
  assert.match(await panel.innerText(),/Studio Mac/)
  await checkLayout()
  await once(approve)
  confirm(second,'approve')
  assert.equal(answers.length,2)

  const third=request('browser','Finish this step on your device.',{origin:'https://fixture.invalid',machine:'Travel Mac'})
  await refresh()
  await ready(resume)
  assert.equal(await panel.locator('a').count(),0)
  assert.match(await panel.innerText(),/Travel Mac.*https:\/\/fixture\.invalid.*visible browser/s)
  await checkLayout()
  await once(resume)
  confirm(third,'continue')
  const fourth=request('question',question)
  await refresh()
  await ready(submit)
  await reply.fill('Discard this answer')
  await once(decline)
  confirm(fourth,'decline')
  assert.equal(answers.length,4)

  // Exact status must still match the marker on submission. A changed
  // request, another sender or an out-of-order old status cannot approve.
  request('approval','Confirm this action only')
  await refresh()
  await ready(approve)
  details={...details,action:'Replaced while typing'}
  await approve.click()
  await info.filter({hasText:'changed'}).waitFor()
  assert(await approve.isHidden())
  for(const bad of [{turnId:randomUUID()},{chatId:other},{self:'other-sender'},{accountId:'other'}]){
    wrong=bad
    request('question','Do not show this')
    await refresh()
    await info.filter({hasText:'changed'}).waitFor()
    assert(!(await panel.textContent()).includes('Do not show'))
    assert(await submit.isHidden())
  }
  wrong=null
  deny='status'
  request('question','Never disclosed')
  await refresh()
  await info.filter({hasText:'no longer available'}).waitFor()
  assert.doesNotMatch(await panel.textContent(),/Never disclosed|Synthetic private error/)
  deny='respond'
  request('approval','Declined by server')
  await refresh()
  await ready(approve)
  await approve.click()
  await info.filter({hasText:'no longer available'}).waitFor()
  assert.equal(answers.length,5)
  assert(await approve.isHidden())
  deny=null
  request('question','Unconfirmed delivery')
  await refresh()
  await ready(submit)
  await reply.fill('Only once')
  drop=true
  await submit.click()
  await info.filter({hasText:'unconfirmed'}).waitFor()
  await refresh()
  assert.equal(answers.length,6)
  assert(await submit.isHidden())

  await page.setViewportSize({width:1160,height:820})
  held={entered:Promise.withResolvers(),wait:Promise.withResolvers()}
  request('question','Late private question')
  await refresh()
  await held.entered.promise
  await open(other)
  held.wait.resolve()
  held=null
  assert(await panel.isHidden())
  assert.doesNotMatch(await panel.textContent(),/Late private/)
  hub.pool.record('mac',{...reading,cpuPercent:31,diskAvailableBytes:8*2**30})
  request('question','Reconnect safely')
  await refresh()
  const next=page.locator('#waiting-input')
  await page.keyboard.press('Control+1')
  const attention=page.locator('#chat-library .cl-list button[data-state=attention]')
  assert.equal(await attention.count(),1)
  assert.equal(await attention.getAttribute('data-chat'),chatId)
  assert.equal(await attention.locator('.cl-state').textContent(),'Question')
  assert.doesNotMatch(await attention.innerText(),/Reconnect safely/)
  await open(other)
  assert(await next.isHidden())
  await checkBannerStack(page)
  // The queue and health alerts stay outside the scrolling page. A new
  // permission warning precedes storage and leaves both actions available.
  await page.keyboard.press('Control+1')
  const alerts=page.locator('#alerts')
  const permission=alerts.locator('#mac-warning')
  const expandWarnings=async()=>{
    const more=page.locator('[data-notification-control] .banner-toggle[aria-expanded=false]')
    if(await more.isVisible()) await more.click()
  }
  await expandWarnings()
  assert(await page.locator('#machine-warning').isVisible())
  assert(await next.isVisible())
  const study=await pair('owner','macos','Study Mac')
  hub.pool.record(study.id,{...reading,macPermissionReview:'both'})
  await refresh()
  await expandWarnings()
  await permission.waitFor()
  assert.deepEqual(await alerts.locator('.alert:visible').evaluateAll(rows=>rows.map(row=>row.id)),
    ['waiting-input','mac-warning','machine-warning'])
  await page.keyboard.press('Control+3')
  await page.locator('[data-page=organizer]:visible').waitFor()
  assert(await permission.isVisible())
  assert(await next.isVisible())
  await page.setViewportSize({width:320,height:640})
  await checkCompactWarning(permission,'Review permissions')
  await permission.getByRole('button',{name:'Review permissions'}).press('Enter')
  const guide=page.locator('#mac-guide')
  assert.match(await guide.innerText(),/Study Mac/)
  assert.match(await guide.innerText(),/Accessibility and Screen Recording/)
  assert(await guide.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth))
  await page.keyboard.press('Escape')
  assert(await permission.locator('button:focus').count())
  await page.setViewportSize({width:1160,height:820})
  hub.pool.record(study.id,reading)
  await refresh()
  await expandWarnings()
  await page.locator('#machine-warning').waitFor()
  assert(await permission.isHidden())
  await open(other)
  await page.locator('#target').selectOption(desk.id)
  assert(await page.locator('#machine-warning').isHidden())
  await expandWarnings()
  assert(await next.isVisible())
  await page.locator('#target').selectOption('mac')
  await expandWarnings()
  assert(await page.locator('#machine-warning').isVisible())
  await editor.fill('Other unsent draft')
  await editor.evaluate(el=>el.setSelectionRange(2,7,'backward'))
  await page.setViewportSize({width:320,height:640})
  assert(await next.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  assert.deepEqual(await next.evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  await next.press('Enter')
  await ready(submit)
  assert(await page.locator('#handoff-title:focus').count())
  assert(await next.isHidden(),'The matching chat already shows the pending request')
  assert.equal(await editor.inputValue(),'Keep my chat draft')
  await page.setViewportSize({width:1160,height:820})
  await open(other)
  assert.deepEqual(await editor.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['Other unsent draft',2,7,'backward'])
  await next.evaluate(el=>window.obsoleteRequest=el.onclick)
  owner=false
  await refresh()
  assert(await next.isHidden())
  await page.keyboard.press('Control+1')
  await page.locator('#chat-library .cl-list button').first().waitFor()
  assert.equal(await attention.count(),0)
  await open(other)
  owner=true
  request('approval','Replacement request')
  await refresh()
  await page.evaluate(()=>window.obsoleteRequest())
  assert(await panel.isHidden())
  assert.equal(await editor.inputValue(),'Other unsent draft')
  await page.keyboard.press('Control+1')
  assert.equal(await attention.getAttribute('data-chat'),chatId)
  assert.equal(await attention.locator('.cl-state').textContent(),'Approval')
  await attention.press('Space')
  await ready(approve)
  assert(await page.locator('#handoff-title:focus').count())
  request('question','Reconnect safely')
  await refresh()
  await ready(submit)
  await reply.fill('Check after reconnect')
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')))
  assert(await submit.isHidden())
  await page.evaluate(()=>window.dispatchEvent(new Event('online')))
  await ready(submit)
  assert.equal(await reply.inputValue(),'Check after reconnect')
  owner=false
  await refresh()
  assert(await panel.isHidden())
  assert.equal(await page.inputValue('#handoff-answer'),'')
  assert.doesNotMatch(await panel.textContent(),/Reconnect safely/)

  owner=true
  const origin='https://docs.example.com',website=origin+'/handbook'
  const giveBack=button('Hand back to Agent'),link=panel.getByRole('link',{name:'Open site',exact:true})
  // Malformed or changed instructions cannot expose an active link or
  // silently turn into another kind of confirmation.
  for(const extra of [
    {website},{origin,website:'https://other.example.com/'},
    ...['http://docs.example.com/','https://127.0.0.1/','https://[::1]/','https://team.local/',
      'https://printer/','https://local.ts.net/','https://@docs.example.com/',
      'https://user@docs.example.com/',origin+':443/',origin+':8000/',website+'?',website+'#',
      website+'?x=1',website+'#section',website+'/%2e%2e/',website+'/%3f',website+'x'.repeat(495)]
      .map(website=>({website,origin:new URL(website).origin}))
  ]){
    request('browser','Invalid website',extra)
    await refresh()
    await info.filter({hasText:'changed'}).waitFor()
    assert.equal(await panel.locator('a').count(),0)
    assert(await giveBack.isHidden() && await resume.isHidden())
  }
  request('approval','Only a browser request may link to a site.',{origin,website})
  await refresh()
  await info.filter({hasText:'changed'}).waitFor()
  assert.equal(await panel.locator('a').count(),0)
  request('browser','Complete the next step.',{origin,website})
  await refresh()
  await ready(giveBack)
  assert.equal(await link.getAttribute('href'),website)
  assert.equal(await link.getAttribute('target'),'_blank')
  assert.equal(await link.getAttribute('rel'),'noopener noreferrer')
  assert.match(await panel.innerText(),/new tab.*can’t see or control.*only your decision/s)
  assert.equal(await panel.getByRole('textbox').count(),0)
  await page.setViewportSize({width:320,height:640})
  await checkLayout()
  // Catch every activation inside the fixture. Even a trusted keyboard
  // gesture stops here, before a tab can open or any request can leave.
  await link.evaluate(el=>{
    window.activations=[]
    window.firstLink=el
    el.addEventListener('click',event=>{
      window.activations.push([event.isTrusted,event.defaultPrevented])
      event.preventDefault()
    })
    el.click()
  })
  await link.press('Enter')
  assert.deepEqual(await page.evaluate(()=>window.activations),[[false,true],[true,false]])
  assert.equal(answers.length,6)
  details.website=origin+'/changed'
  await giveBack.press('Enter')
  await info.filter({hasText:'changed'}).waitFor()
  assert.equal(await panel.locator('a').count(),0)
  assert.equal(answers.length,6)
  const step=request('browser','Complete the private step.',{origin,website})
  await refresh()
  await ready(giveBack)
  await page.evaluate(()=>window.firstLink.click())
  assert.deepEqual(await page.evaluate(()=>window.activations.at(-1)),[false,true])
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')))
  assert.equal(await panel.locator('a').count(),0)
  await page.evaluate(()=>window.dispatchEvent(new Event('online')))
  await ready(giveBack)
  assert.equal(await link.getAttribute('href'),website)
  await once(giveBack)
  confirm(step,'continue')
  assert.equal(await panel.locator('a').count(),0)
  assert(!await page.evaluate(url=>[localStorage,sessionStorage,history.state].some(s=>JSON.stringify(s)?.includes(url)),website))
  assert.doesNotMatch(await page.locator('#transcript').innerText(),/example\.com/)
  const tab={liveTab:'b95841276',machine:'Travel Mac',origin,action:'Show the next page'}
  for(const extra of [{liveTab:'b0'},{liveTab:'b123456789'},{liveTab:[]},{website},{machine:''}]){
    request('browser','Invalid live tab',{...tab,...extra})
    await refresh()
    await info.filter({hasText:'changed'}).waitFor()
    assert(await takeover.isHidden() && await handback.isHidden())
    assert.equal(await panel.locator('a').count(),0)
  }
  request('approval','Review only this tab',tab)
  await refresh()
  await ready(takeover)
  assert(await approve.isEnabled())
  await checkLayout()
  details.liveTab='b2'
  await takeover.press('Enter')
  await info.filter({hasText:'changed'}).waitFor()
  assert.equal(answers.length,7)
  const take=request('approval','Confirm or take over',tab)
  await refresh()
  await ready(takeover)
  assert.equal(await panel.locator('a').count(),0)
  await approve.focus()
  await page.keyboard.press('Tab')
  assert(await takeover.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  await info.filter({hasText:'Response sent'}).waitFor()
  await settled()
  confirm(take,'takeover')
  const back=request('browser','Complete this step in Luma Browser',tab)
  await refresh()
  await ready(handback)
  assert(await takeover.isHidden())
  assert.match(await panel.innerText(),/Your turn in Luma Browser.*Travel Mac.*same tab.*signed-in details.*AI provider.*[Dd]ecline/s)
  assert.equal(await panel.locator('a,textarea:visible').count(),0)
  await canControl()
  await checkLayout()
  await once(handback)
  confirm(back,'continue')
  assert(!await page.evaluate(tab=>[localStorage,sessionStorage,history.state].some(s=>JSON.stringify(s)?.includes(tab)),tab.liveTab))
  assert.doesNotMatch(await page.locator('#transcript').innerText(),/Travel Mac|95841276/)
  const planning=page.locator('#session-takeover'),controls=page.locator('#chat-session')
  delete turn.agent.handoff
  turn.agent.canPause=true
  turn.agent.browserControl={id:randomUUID(),tab:'b1'}
  await refresh()
  await ready(planning)
  await planning.evaluate(el=>window.oldTab=el.onclick)
  await planning.hover()
  await page.mouse.down()
  const replacement=randomUUID()
  turn.agent.browserControl={id:replacement,tab:'b24'}
  await page.locator('#refresh').evaluate(el=>el.click())
  await settled()
  await page.mouse.up()
  await page.evaluate(()=>window.oldTab())
  assert.equal(answers.length,9)
  assert(await controls.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  assert.deepEqual(await controls.evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
  await canControl()
  await planning.press('Enter')
  await planning.waitFor({state:'hidden'})
  await settled()
  confirm(replacement,'takeover')
  await refresh()
  assert(await planning.isHidden())
  assert(!await page.evaluate(id=>[localStorage,sessionStorage].some(s=>JSON.stringify(s).includes(id)),replacement))
  for(const bad of [{id:'wrong',tab:'b2'},{id:randomUUID(),tab:'bad'}]){
    turn.agent.browserControl=bad
    await refresh()
    assert(await planning.isHidden())
  }
  turn.agent.browserControl={id:randomUUID(),tab:'b2'}
  request('browser','Take over',tab)
  await refresh()
  await ready(handback)
  assert(await planning.isHidden())
  delete turn.agent.browserControl
  const address='https://example.com/guide'
  const openTab=request('approval','Start a new tab',{browserMode:'background',canOpenWindow:true,
    origin:'https://example.com',action:'Read '+address})
  await refresh()
  await ready(button('Open in Luma'))
  assert.equal(await panel.locator('.br-actions button').count(),0)
  await button('Open in Desktops').click()
  const chooser=page.getByRole('dialog',{name:'Desktops'})
  await chooser.waitFor()
  assert.equal(await chooser.getByRole('textbox',{name:'Page to open on this desktop'}).inputValue(),address)
  await chooser.getByRole('button',{name:'Back to chat'}).click()
  await button('Open in Luma').click()
  await info.filter({hasText:/sent/i}).waitFor()
  await settled()
  confirm(openTab,'approve')
  assert.deepEqual(previews,[])
  frame=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=960
    canvas.height=540
    canvas.getContext('2d').fillText('Synthetic public page',20,30)
    return canvas.toDataURL('image/jpeg').split(',')[1]
  })
  const preview=request('approval','Review browser step',{...tab,browserMode:'background',canPreview:true})
  await refresh()
  const dock=page.locator('#chat-browser-review'),photo=dock.locator('.br-frame img')
  const browsers=page.locator('[data-chat-remote=browsers]')
  await dock.locator('.br-panel').waitFor({state:'attached'})
  assert.deepEqual(previews,[])
  await browsers.click()
  await photo.waitFor()
  const capture={op:'browserPreview',chatId,turnId,handoffId:preview}
  assert.deepEqual(previews,[capture])
  assert(await photo.evaluate(img=>img.naturalWidth===960 && img.clientWidth<=img.closest('.br-panel').clientWidth))
  assert.equal(await dock.locator('.br-mark.br-target').count(),1)
  assert.equal(await dock.locator('.br-copy img').count(),0)
  await checkLayout()
  assert(await photo.evaluate(img=>!!img.closest('#chat-remote-dialog[open]')))
  await page.keyboard.press('Escape')
  await photo.waitFor({state:'detached'})
  assert.deepEqual(previews,[capture])
  await browsers.click()
  await photo.waitFor()
  assert.deepEqual(previews,[capture,capture])
  deny='preview'
  await dock.getByRole('button',{name:'Refresh preview',exact:true}).click()
  await dock.getByText(/page may have changed/).waitFor()
  assert.equal(await photo.count(),0)
  assert.doesNotMatch(await dock.innerText(),/Synthetic private error/)
  deny=undefined
  await dock.getByRole('button',{name:'Refresh preview',exact:true}).click()
  await photo.waitFor()
  assert.deepEqual(previews,[capture,capture,capture,capture])
  await dock.locator('button.br-mark').click()
  confirm(openTab,'approve')
  await page.click('.br-commit')
  await info.filter({hasText:/sent/i}).waitFor()
  await settled()
  assert.deepEqual(answers.at(-1),{op:'respond',chatId,turnId,handoffId:preview,decision:'click',
    previewId:'3001bf1b-8edd-46d9-a86c-abe74b7c77a1',controlId:'d52bbb9a-3b7a-4e36-acaf-06e026581999'})
  assert.equal(await dock.locator('.br-copy').count(),0)
  assert.equal(await photo.count(),0)
  assert(!await page.evaluate(value=>JSON.stringify([localStorage,sessionStorage]).includes(value),frame))
  const background={...tab,browserMode:'background',canControl:true}
  const chooseTab=request('approval','Check this page',{...background,impact:'Changes viewed results.',alternative:'Read the page first.'})
  await refresh()
  await ready(takeover)
  assert.deepEqual(await panel.locator('.br-advice p').allTextContents(),['Changes viewed results.','Read the page first.'])
  await checkLayout()
  await once(takeover)
  confirm(chooseTab,'takeover')
  assert.deepEqual(surfaceRequests,[])
  const manual=request('browser','Use this public page',background)
  await refresh()
  const surface=dock.locator('.br-surface')
  assert.deepEqual(surfaceRequests,[])
  await browsers.click()
  await surface.locator('.bs-transcript summary').click()
  await surface.getByText('First public section',{exact:true}).waitFor()
  const ref={op:'browserSurface',chatId,turnId,handoffId:manual}
  const inspect={...ref,input:{op:'inspect'}}
  assert.deepEqual(surfaceRequests,[inspect])
  await checkLayout()
  await dock.getByRole('button',{name:'Scroll down',exact:true}).press('Enter')
  await surface.locator('.bs-transcript summary').click()
  await surface.getByText('Second public section',{exact:true}).waitFor()
  assert.deepEqual(surfaceRequests,[inspect,{...ref,input:{op:'scroll',direction:'down',viewId:'f30ad7a5-72f9-42e5-9a3b-b3c1f878e159'}}])
  confirm(chooseTab,'takeover')
  await page.keyboard.press('Escape')
  await once(handback)
  confirm(manual,'continue')
  assert.equal(await surface.count(),0)
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/public section|f30ad7a5/)

  // Returning to the chat reveals the exact on-device step. Only the
  // marker travels to the queue, even when the next request is an approval.
  const host={nativeStep:true,machineId:'mac',machine:hub.device('mac',web.id).name}
  const done=button('I’ve done this · Continue')
  const deviceStep=request('manual','Check the iPhone.\nFinish the step on your Mac.',host)
  await refresh()
  await ready(done)
  await page.keyboard.press('Control+1')
  await attention.waitFor()
  assert.doesNotMatch(await attention.innerText(),/iPhone/)
  await attention.click()
  await ready(done)
  assert.match(await panel.innerText(),/iPhone.*check again.*no new access/s)
  assert.equal(await panel.locator('header svg:visible').count(),1)
  assert(await panel.locator('#handoff-screen').isHidden() && await approve.isHidden())
  await checkLayout()
  deny='sharing'
  await done.click()
  await info.filter({hasText:'couldn’t continue'}).waitFor()
  assert(await done.isHidden())
  deny=undefined
  await button('Check again').click()
  await ready(done)
  await once(done)
  confirm(deviceStep,'continue')
  const action='Install <app> on '+ 'x'.repeat(460)
  const installation=request('approval','Review the installation.',{...host,action})
  await refresh()
  await ready(approve)
  assert.equal(await panel.locator('dd').last().textContent(),action)
  assert.equal(await panel.locator('header svg:visible').count(),1)
  assert.equal(await panel.locator('app').count(),0)
  await checkLayout()
  await once(approve)
  confirm(installation,'approve')
  const choice=request('question','Which phone?',host)
  await refresh()
  await ready(submit)
  await reply.fill('The second one')
  await once(submit)
  confirm(choice,'answer','The second one')
  for(const invalid of [{machine:'Other computer'},{canRequestScreen:true},{nativeStep:undefined}]){
    request('manual','Do not display this step.',{...host,...invalid})
    await refresh()
    await info.filter({hasText:'changed'}).waitFor()
    assert(await done.isHidden() && await panel.locator('#handoff-screen').isHidden())
  }
  assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('Check the iPhone.')))
  await page.setViewportSize({width:1160,height:820})

  // A newer stream packet can advertise a request before the next snapshot.
  request('approval','Review from live progress')
  turn.agent.live=true
  stream=structuredClone(turn)
  stream.agent.serial++
  delete turn.agent.handoff
  await refresh()
  await ready(approve)
  assert.match(await panel.innerText(),/Review from live progress/)
  await canControl()
  assert.equal(await editor.inputValue(),'Keep my chat draft')
  assert.equal(answers.length,17)
  assert.equal(history().revision,saved)
  assert(!calls.includes('ask'))
  assert(!await page.evaluate(text=>[localStorage,sessionStorage].some(s=>JSON.stringify(s).includes(text)),rawAnswer))
  console.log('Portal Agent handoffs passed exact status, live tab takeover and handback, private tabs, URL validation, stream, reload, keyboard, 320px, denial, isolation and one-shot responses.')
})

// Exercise the real encrypted request and Mac approval path against a
// disposable coordinator. The only available screen is a blank canvas.
await portalFixture(async({page,hub,web,desk,cloud,refresh,settled,open,history,chatId,turnId,other})=>{
  const phone={id:randomUUID(),name:'My phone',accountId:'owner',platform:'windows',online:true,shared:false,capabilities:['note']}
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),assist=cloud.services.assistance
  const controls=[],decisions=[],ops=[],requests=[],asks=[]
  const image=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=320
    canvas.height=180
    return canvas.toDataURL('image/jpeg')
  })
  assist.adapter=async command=>{
    if(command.op==='frame') return {ok:true,image}
    controls.push(command)
    return {ok:false}
  }
  const access=allow=>assist.handle('mac',{op:'access',accountId:'owner',allow})
  const turn={chatId,turnId,state:'running',target:'mac',detail:'Waiting for your input',
    updatedAt:new Date().toISOString(),agent:{steps:[],provider:'Fixture model',serial:0}}
  const message='Check the layout in <Draft> and make the final adjustment.'
  let details,held,owner=true,shared=false,offline=false,otherSharing=false
  const step=(target='mac',options={})=>{
    turn.target=target
    turn.agent.handoff={kind:'computer',id:randomUUID()}
    turn.agent.serial++
    details={...turn.agent.handoff,message,machineId:target,machine:target==='mac'?'Studio Mac':'Desk PC',
      action:'Do this yourself. Keep private information off screen and end screen sharing before continuing.',canRequestScreen:target==='mac',...options}
    return details.id
  }
  hub.state=id=>{
    const snapshot=state(id)
    const machine=snapshot.devices.find(d=>d.id==='mac')
    Object.assign(machine,{name:'Studio Mac',platform:'macos',online:!offline,shared})
    snapshot.devices.find(d=>d.id===desk.id).online=true
    snapshot.devices.push(phone)
    if(!owner) snapshot.account={...snapshot.account,role:'member'}
    snapshot.agent={...snapshot.agent,enabled:true,canConfigure:true,revision:'fixture'}
    snapshot.chatSessions=[structuredClone(turn)]
    return snapshot
  }
  cloud.handle=async(self,request,signal)=>{
    assert.equal(self,web.id)
    const {op,data}=request
    if(op==='assist') ops.push(data.op)
    if(op==='assist' && data.op==='request') requests.push(data)
    if(op==='ask'){
      asks.push(data)
      turn.turnId=data.turnId
      turn.agent.serial++
      delete turn.agent.handoff
      details=undefined
      return {background:true,session:turn}
    }
    if(op!=='sessions') return handle(self,request,signal)
    if(data.op==='status'){
      const session=structuredClone(turn)
      session.agent.handoff=structuredClone(details)
      if(held){
        const gate=held
        gate.enter.resolve()
        await gate.release.promise
      }
      return {session}
    }
    assert.equal(data.op,'respond')
    if(otherSharing) throw new Problem(409,'End the screen request or sharing session before continuing.')
    decisions.push(data)
    return {ok:true}
  }
  const saved=history().revision,card=page.locator('#agent-handoff')
  const button=name=>card.getByRole('button',{name,exact:true})
  const request=button('Request screen'),stop=button('Stop sharing'),resume=button('Hand back to Agent')
  const entry=page.locator('#text'),frame=page.locator('#live-frame')
  const ready=async b=>{await b.waitFor();await settled()}
  const desktops=page.locator('[data-chat-remote=desktops]'),back=page.locator('#chat-remote-dialog .cr-back')
  const viewDesktop=async()=>{
    assert(await frame.isHidden())
    await button('View screen').press('Enter')
    await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
    assert(await back.evaluate(el=>el===document.activeElement))
    assert(await frame.evaluate(el=>el.getBoundingClientRect().top>=0 && el.getBoundingClientRect().bottom<innerHeight))
    assert.match(await page.locator('#live-feedback').innerText(),/Agent steps are off/)
    await page.locator('#live-key').click()
    assert.deepEqual(await page.locator('#live-assist').evaluate(async el=>(await axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>v.id)),[])
    await page.locator('#live-key').click()
    await back.click()
    await page.locator('#live-frame[src]').waitFor({state:'detached'})
    assert(await desktops.isVisible() && await stop.isEnabled())
  }
  const assertPhone=async()=>{
    assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
    assert.deepEqual(await card.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>v.id)),[])
  }
  step()
  await page.goto(site+'/workspace')
  await settled()
  await open(other)
  const collapsed=page.locator('[data-notification-control] .banner-toggle[aria-expanded=false]')
  if(await collapsed.isVisible()) await collapsed.click()
  await page.locator('#waiting-input').click()
  await ready(resume)
  assert.match(await card.innerText(),/Your turn on Studio Mac.*Check the layout.*Do this yourself.*sharing off/s)
  assert.equal(await card.getByRole('textbox').count(),0)
  assert(await request.isHidden())
  assert(await page.locator('#request-screen').isHidden())
  await entry.fill('Keep this unrelated draft')
  await access(true)
  await refresh()
  await ready(request)
  await page.selectOption('#target',desk.id)
  assert(await request.isHidden())
  assert(await resume.isDisabled())
  await page.selectOption('#target','mac')
  await ready(request)
  for(const key of ['offline','shared','member']){
    offline=key==='offline'
    shared=key==='shared'
    owner=key!=='member'
    await refresh()
    assert(await card.isHidden())
    assert.doesNotMatch(await card.textContent(),/Check the layout|Studio Mac/)
  }
  owner=true
  step('mac',{canRequestScreen:false})
  await refresh()
  await ready(resume)
  assert(await request.isHidden())
  step('mac',{machineId:desk.id})
  await refresh()
  await card.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
  assert(await request.isHidden() && await resume.isHidden())
  // A validated step must still refer to the same handoff when the user
  // presses Request screen. No late click may authorize the next task.
  step()
  await refresh()
  await ready(request)
  held={enter:Promise.withResolvers(),release:Promise.withResolvers()}
  await request.click()
  await held.enter.promise
  await page.selectOption('#target',desk.id)
  held.release.resolve()
  held=null
  await card.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
  await page.selectOption('#target','mac')
  step()
  await refresh()
  await ready(request)
  await page.setViewportSize({width:320,height:670})
  await assertPhone()
  await request.evaluate(el=>el.click())
  assert.deepEqual(ops,[])
  await request.press('Enter')
  await ready(button('Cancel request'))
  assert.deepEqual(ops,['request'])
  assert(await resume.isDisabled())
  assert.equal(await frame.count(),0)
  await button('Cancel request').click()
  await ready(request)
  assert.equal(assist.status('mac').session,null)
  assert(await resume.isEnabled())
  const handoffId=details.id
  await request.click()
  await ready(button('Cancel request'))
  const live=assist.status('mac').session
  assert(live && !live.active)
  await assist.handle('mac',{op:'approve',id:live.id,agent:true})
  await refresh()
  await ready(stop)
  assert(await resume.isDisabled())
  await assertPhone()
  await viewDesktop()
  await resume.evaluate(el=>el.click())
  assert.deepEqual(decisions,[])
  await stop.press('Enter')
  await ready(request)
  assert.equal(assist.status('mac').session,null)
  assert.equal(await frame.count(),0)
  assert(await resume.isEnabled())
  assert.equal(await entry.inputValue(),'Keep this unrelated draft')
  otherSharing=true
  await resume.press('Enter')
  await card.locator('#handoff-status').filter({hasText:'Agent couldn’t continue'}).waitFor()
  assert.deepEqual(decisions,[])
  otherSharing=false
  await button('Check again').click()
  await ready(resume)
  await resume.press('Enter')
  await card.locator('#handoff-status').filter({hasText:'Response sent'}).waitFor()
  assert.deepEqual(decisions,[{op:'respond',chatId,turnId,handoffId,decision:'continue'}])
  step(desk.id)
  await page.selectOption('#target',desk.id)
  await refresh()
  await ready(resume)
  assert.match(await card.innerText(),/Your turn on Desk PC/)
  assert(await request.isHidden())
  assert(await resume.isEnabled())
  const mobileStep=step(phone.id,{machine:'My phone'})
  await page.selectOption('#target',phone.id)
  await refresh()
  await ready(resume)
  assert.match(await card.innerText(),/Your turn on My phone/)
  assert(await request.isHidden() && await resume.isEnabled())
  await button('Decline').click()
  await card.locator('#handoff-status').filter({hasText:'declined'}).waitFor()
  assert.deepEqual(decisions.at(-1),{op:'respond',chatId,turnId,handoffId:mobileStep,decision:'decline'})
  // Only a live, currently approved public tab may offer manual control.
  // The marker on a stream and a private website link cannot grant it.
  const browserStep=(extra={})=>{
    turn.target='mac'
    turn.agent.handoff={kind:'browser',id:randomUUID()}
    turn.agent.serial++
    details={...turn.agent.handoff,machine:'Studio Mac',origin:'https://example.com',
      message:'Finish arranging the page in this tab.',action:'Use tab b9 on the coordinator',
      liveTab:'b9',canRequestScreen:true,...extra}
    return details.id
  }
  await page.selectOption('#target','mac')
  const control=button('Request control'),handback=button('Hand back to agent')
  const previous=ops.length,responded=decisions.length
  for(const extra of [{canRequestScreen:undefined},{canRequestScreen:false},{machine:'Another Mac'},
                      {message:'Complete verification'},{message:'Sign in on the device'},{action:'Security check'}]){
    browserStep(extra)
    await refresh()
    await ready(handback)
    assert(await control.isHidden() && await page.locator('#request-screen').isHidden())
  }
  browserStep({website:'https://example.com/guide',liveTab:undefined})
  await refresh()
  await ready(button('Hand back to Agent'))
  assert(await control.isHidden() && await page.locator('#request-screen').isHidden())
  browserStep()
  await refresh()
  await ready(control)
  await assertPhone()
  await page.selectOption('#target',desk.id)
  assert(await control.isHidden() && await handback.isDisabled())
  await page.selectOption('#target','mac')
  await ready(control)
  await control.evaluate(el=>el.click())
  assert.equal(ops.length,previous)
  delete details.canRequestScreen
  await control.press('Enter')
  await card.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
  assert.equal(ops.length,previous)
  assert.equal(decisions.length,responded)
  const browserId=browserStep()
  await refresh()
  await ready(control)
  await control.press('Enter')
  await ready(button('Cancel request'))
  assert(await handback.isDisabled() && await control.isHidden())
  const sharedTab=assist.status('mac').session
  assert(sharedTab && !sharedTab.active)
  await assist.handle('mac',{op:'approve',id:sharedTab.id,agent:true,automation:true})
  await refresh()
  await ready(stop)
  assert.match(await card.innerText(),/Stop sharing before handing back/)
  await viewDesktop()
  await handback.evaluate(el=>el.click())
  assert.equal(decisions.length,responded)
  await stop.press('Enter')
  await ready(control)
  assert.equal(assist.status('mac').session,null)
  assert.equal(await frame.count(),0)
  assert(await handback.isEnabled())
  await handback.press('Enter')
  await card.locator('#handoff-status').filter({hasText:'Response sent'}).waitFor()
  assert.deepEqual(decisions.slice(responded),[{op:'respond',chatId,turnId,handoffId:browserId,decision:'continue'}])
  assert.deepEqual(controls,[])
  assert.deepEqual(ops.filter(op=>op!=='frame' && op!=='heartbeat'),['request','stop','request','stop','request','stop'])
  assert(requests.every(data=>!Object.hasOwn(data,'handoffId')))
  // A native manual step may offer the same embedded desktop. Simulate
  // the pending agent request, leaving screen grants and the relay intact.
  const nativeStep=(message='Check the device list in Finder on the Mac.')=>{
    turn.agent.handoff={kind:'manual',id:randomUUID()}
    turn.agent.serial++
    details={...turn.agent.handoff,message,nativeStep:true,machine:'Studio Mac',machineId:'mac'}
    return details.id
  }
  const done=button('I’ve done this · Continue')
  const before=requests.length,answered=decisions.length
  let current=true
  hub.sessions.handoffs.screenMode=(self,target)=>self===web.id && target==='mac'?'manual':undefined
  hub.sessions.handoffs.manualScreen=(self,target,id)=>current && self===web.id && target==='mac' && id===details.id
  await access(false)
  nativeStep()
  await refresh()
  await ready(done)
  assert(await request.isHidden() && await done.isEnabled())
  await access(true)
  for(const message of ['Tap Trust This Computer on your iPhone.','Enter the password on the Mac.']){
    nativeStep(message)
    await refresh()
    await ready(done)
    assert(await card.locator('#handoff-screen').isHidden() && await done.isEnabled())
  }
  // A Mac host reporting only the possible phone prompt can also have
  // a USB prompt. Offer the desktop, without opening or answering it.
  const phoneStep='If your iPhone asks whether to trust this computer, review the request there.'
  const recheck=button('Continue setup'),desktopAccess=button('Request desktop access')
  nativeStep(phoneStep)
  await refresh()
  await ready(recheck)
  assert.match(await card.innerText(),/Mac.*accessory.*iPhone.*trust/is)
  assert(await desktopAccess.isVisible() && await recheck.isEnabled())
  assert.match(await card.innerText(),/Use Remotes → Desktops/)
  assert.equal(requests.length,before)
  assert.equal(decisions.length,answered)
  await assertPhone()
  nativeStep()
  await refresh()
  await ready(request)
  await page.selectOption('#target',desk.id)
  assert(await request.isHidden())
  await page.selectOption('#target','mac')
  await ready(request)
  await request.evaluate(el=>el.click())
  assert.equal(requests.length,before)
  details.message='Check your phone.'
  await request.press('Enter')
  await card.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
  assert.equal(requests.length,before)
  // A replacement after the verified status read is still rejected by
  // the coordinator. No old click is replayed against the next handoff.
  const stale=nativeStep()
  await refresh()
  await ready(request)
  current=false
  await request.click()
  await card.locator('#handoff-status').filter({hasText:'Screen access could not be confirmed'}).waitFor()
  assert.deepEqual(requests.slice(before),[{op:'request',target:'mac',handoffId:stale}])
  assert.equal(assist.status('mac').session,null)
  const exact=nativeStep('If your Mac asks to connect a USB accessory, review the request on your Mac. '+phoneStep)
  current=true
  await refresh()
  await ready(desktopAccess)
  assert.equal((await card.innerText()).match(/USB accessory/gi)?.length,1)
  assert(await recheck.isEnabled())
  await assertPhone()
  assert.equal(requests.length,before+1)
  await desktopAccess.press('Enter')
  await ready(button('Cancel request'))
  assert.deepEqual(requests.at(-1),{op:'request',target:'mac',handoffId:exact})
  const manual=assist.status('mac').session
  assert(manual.manual && !manual.active && await recheck.isDisabled())
  await assist.handle('mac',{op:'approve',id:manual.id,agent:true})
  await refresh()
  await ready(stop)
  assert(await recheck.isEnabled())
  await viewDesktop()
  assert.equal(decisions.length,answered)
  assert.equal(await entry.inputValue(),'Keep this unrelated draft')
  // A literal screen command stays local even though the chat's manual
  // wait is also ready to receive a follow-up.
  const click='Click “Next”'
  await entry.fill(click)
  await page.click('#send')
  await page.locator('#screen-notice').filter({hasText:'Use the shared desktop'}).waitFor()
  assert(await back.isHidden())
  await settled()
  assert.equal(await entry.inputValue(),click)
  assert.deepEqual(asks,[])
  assert(!ops.includes('plan'))
  await stop.press('Enter')
  await ready(desktopAccess)
  assert.equal(assist.status('mac').session,null)
  assert.equal(await frame.count(),0)
  assert.deepEqual(controls,[])
  assert.equal(decisions.length,answered)
  // Saving the draft across chats must not bind it to a different share
  // on the same machine, even for the same pending manual step.
  await open(other)
  await open(chatId)
  await ready(desktopAccess)
  assert.equal(await entry.inputValue(),click)
  await desktopAccess.press('Enter')
  await ready(button('Cancel request'))
  const replacement=assist.status('mac').session
  assert.notEqual(replacement.id,manual.id)
  await assist.handle('mac',{op:'approve',id:replacement.id})
  await refresh()
  await ready(stop)
  await page.click('#send')
  await page.locator('#status').filter({hasText:'The shared desktop changed'}).waitFor({state:'attached'})
  assert.equal(await entry.inputValue(),click)
  assert.deepEqual(asks,[])
  assert(!ops.includes('plan'))
  assert.equal(history().revision,saved)
  assert(!await page.evaluate(msg=>[localStorage,sessionStorage].some(s=>JSON.stringify(s).includes(msg)),message))
  const follow='You should click for me right?'
  await entry.fill(follow)
  await page.getByRole('button',{name:'Send follow-up'}).click()
  await page.locator('#transcript').getByText(follow,{exact:true}).waitFor()
  assert.equal(asks.length,1)
  assert.deepEqual([asks[0].text,asks[0].previousTurnId,asks[0].previousHandoffId],[follow,turnId,exact])
  assert.equal(decisions.length,answered)
  assert.equal(assist.status('mac').session.id,replacement.id)
  assert(!await page.locator('#transcript').getByText(click,{exact:true}).count())
  await desktops.click()
  await page.locator('.live-bar [data-do=assist-stop]').click()
  await page.locator('#live-frame').waitFor({state:'detached'})
  console.log('Portal computer handoffs passed local approval, manual controls, revocation, selection, stale requests, draft and privacy checks.')
})

await portalFixture(async({page,hub,web,chats,chatId,turnId,settled,refresh})=>{
  const initial=hub.state.bind(hub),reads=[]
  const first={chatId,turnId,target:'mac',state:'running',updatedAt:new Date().toISOString(),
    agent:{provider:'Model',steps:[],serial:1,handoff:{kind:'question',id:randomUUID()}}}
  const second={...first,chatId:randomUUID(),turnId:randomUUID(),
    agent:{...first.agent,handoff:{kind:'approval',id:randomUUID()}}}
  await chats.append(second.chatId,{role:'user',turnId:second.turnId,text:'Another conversation'})
  let multiple=true
  hub.state=id=>{
    const base=initial(id)
    return id===web.id?{...base,agent:{...base.agent,enabled:true,name:'Model',canConfigure:true},
      chatSessions:multiple?[first,second]:[first]}:base
  }
  hub.sessions.handle=(id,data)=>{
    reads.push(data)
    return {session:{...first,agent:{...first.agent,handoff:{...first.agent.handoff,message:'Private question'}}}}
  }
  await page.goto(site+'/workspace/usage')
  await settled()
  await page.setViewportSize({width:320,height:640})
  const banner=page.locator('#waiting-input'),queue=page.locator('dialog.input-queue')
  const more=page.locator('[data-notification-control] .banner-toggle[aria-expanded=false]')
  if(await more.isVisible()) await more.click()
  assert.match(await banner.innerText(),/2 requests need your input/)
  await banner.click()
  await queue.waitFor()
  assert.equal(await queue.locator('section button').count(),2)
  assert.doesNotMatch(await queue.innerText(),/Private question/)
  assert(await queue.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  assert.deepEqual(await queue.evaluate(async el=>(await window.axe.run(el)).violations.map(v=>v.id)),[])
  assert.equal(reads.length,0)
  await queue.getByRole('button',{name:/Organize a note/}).press('Enter')
  await page.getByText('Private question',{exact:true}).waitFor()
  assert(await queue.isHidden())
  assert.deepEqual(reads.map(({op,chatId,turnId})=>({op,chatId,turnId})),[{op:'status',chatId,turnId}])
  if(await more.isVisible()) await more.click()
  await banner.waitFor()
  assert.match(await banner.innerText(),/Agent needs approval/)
  multiple=false
  await refresh()
  assert(await banner.isHidden())
  assert(await queue.isHidden())
})
console.log('Portal pending requests followed the selected turn, across pages and updates.')

import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'

const dir=mkdtempSync(join(tmpdir(),'luma-conductor-'))
const app=await start({dir,port:0,lanPort:0,hosts:()=>[],providerKey:null,execute:null,
  think:async()=>({available:false}),catalog:{apps:[],browsers:[]}})
const {hub}=app
const scripts=[],requests=[]
const decide=(tool,input={},answer='')=>({text:JSON.stringify({tool,input:JSON.stringify(input),answer}),usage:{input:12,output:7}})
hub.ai.agentModel=()=>({name:'Test assistant',provider:'ollama',enabled:true,local:true})
hub.agent.browser.detect=()=>false
hub.ai.agentCompletion=async(id,prompt)=>{
  requests.push(JSON.parse(prompt.user))
  const answer=scripts.shift()
  assert(answer,'Unexpected request')
  return answer
}
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'reduce'})
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(7000)
try{
  // Use deterministic speech events. No real speech service, microphone or task.
  await page.addInitScript(()=>{
    window.calls=0
    window.events=[]
    window.permissionRequests=[]
    window.webkit={messageHandlers:{
      lumaAppTask:{postMessage:request=>window.events.push(request)},
      lumaPermissions:{postMessage:action=>window.permissionRequests.push(action)},
      lumaFloat:{postMessage:op=>window.dispatchEvent(new CustomEvent('lumaFloat',{detail:{pinned:op==='pin'}}))}
    }}
    window.SpeechRecognition=class {
      start(){window.listening=this;window.calls++;this.onstart()}
      abort(){window.listening=null}
    }
    window.say=(text,isFinal=true)=>{
      const item=[{transcript:text}]
      item.isFinal=isFinal
      window.listening.onresult({results:[item]})
    }
    Object.defineProperty(window,'speechSynthesis',{value:{
      speak(item){window.spoken=item.text;window.utterance=item},
      cancel(){window.utterance=null}
    }})
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text}}
  })
  const url='http://127.0.0.1:'+app.port
  await page.goto(url+'/#token='+app.token)
  await page.fill('#input','Click “Next”')
  await page.click('#send')
  await page.locator('#la-goal:visible').waitFor()
  assert.equal(await page.inputValue('#la-goal'),'Click “Next”')
  assert.equal(await page.evaluate(()=>window.events.length),0)
  assert.equal(requests.length,0)
  await page.fill('#la-goal','')
  await page.click('.la-context')
  await page.press('#la-panel textarea','Escape')
  await page.fill('#input','Preserve my draft')
  const launch=page.locator('.la-launch')
  const headerFits=async()=>{
    assert(await launch.evaluate(button=>{
      const rect=el=>el.getBoundingClientRect()
      const bounds=rect(button),icon=rect(button.querySelector('.run-luma'))
      const header=rect(button.closest('header'))
      const hangup=rect(document.querySelector('.la-hangup'))
      const local=rect(document.getElementById('local-badge'))
      return Math.abs(bounds.left+bounds.right-header.left-header.right)<=1 &&
        icon.width>=(innerWidth>800?64:56) && bounds.top>=header.top && bounds.bottom<=header.bottom &&
        header.right<=innerWidth && bounds.left>=rect(document.getElementById('page')).right &&
        local.width>0 && local.right<=header.right &&
        (hangup.width?bounds.right<=hangup.left && hangup.right<local.left:bounds.right<local.left)
    }),'Luma stays centred in the available header, clear of the title and call controls')
  }
  await launch.waitFor()
  assert.equal(await launch.getAttribute('aria-keyshortcuts'),'Meta+L')
  assert.match(await launch.getAttribute('title'),/⌘L$/)
  await page.keyboard.press('Alt+Shift+L')
  assert(await page.isHidden('#la-panel'),'The Mac app reserves the panel shortcut for the native menu')
  await headerFits()
  assert(await launch.locator('.la-laptop').isHidden())
  await page.click('.la-voice')
  assert.equal(await page.evaluate(()=>window.calls),1)
  assert(await page.isHidden('#la-panel'))
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  assert.equal(await launch.locator('.la-receiver').evaluate(el=>getComputedStyle(el).opacity),'1')
  await page.evaluate(()=>window.say('With details'))
  assert.equal(await page.inputValue('#input'),'Preserve my draft With details')
  assert.equal(requests.length,0)
  await page.fill('#input','Preserve my draft')
  await launch.click()
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.click('.la-start')
  await page.waitForSelector('#la-panel[data-phase=listening]')
  const faces=page.locator('.la-launch,.la-orb')
  const checkCall=async(phase,part,animation)=>{
    assert.deepEqual(await faces.evaluateAll((elements,part)=>elements.map(el=>[
      el.dataset.call,getComputedStyle(el.querySelector(part)).animationName]),part),
      [[phase,animation],[phase,animation]])
  }
  await checkCall('listening','.run-luma','la-listen')
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.la-launch .la-receiver')).opacity==='1')
  const popup=page.locator('#la-panel'),recent=popup.locator('#la-list')
  const fullHeight=async()=>assert(await popup.evaluate(panel=>{
    const frame=panel.getBoundingClientRect()
    return frame.y>=0 && frame.bottom<=innerHeight && frame.height>=innerHeight-50
  }),'Luma fills the available height with only a narrow margin')
  const workingRing=async()=>assert(await popup.evaluate(panel=>{
    const orb=panel.querySelector('.la-orb[data-mood=working]')
    const launcher=document.querySelector('.la-launch[data-mood=working]')
    if(!panel.classList.contains('la-used') || !orb || !launcher) return false
    const frame=orb.getBoundingClientRect()
    const ring=getComputedStyle(orb,'::before'),header=getComputedStyle(launcher,'::before')
    return frame.width>=56 && frame.height>=56 && ring.content!=='none' &&
      parseFloat(ring.width)>=frame.width-6 && parseFloat(ring.height)>=frame.height-6 &&
      parseFloat(ring.borderTopWidth)>0 && ring.borderRadius===header.borderRadius &&
      ring.borderTopColor===header.borderTopColor && ring.borderTopWidth===header.borderTopWidth
  }),'A used Luma panel has a large working orb and a full-size ring matching the launcher')
  await fullHeight()
  await page.locator('#input').click({position:{x:12,y:9}})
  assert(await popup.isVisible(),'Interacting with the current page leaves Luma open')
  await page.evaluate(()=>window.say('Create a note',false))
  assert.equal(requests.length,0)
  scripts.push(decide('notes.create',{text:'Meeting on Tuesday'}))
  await page.evaluate(()=>window.say('Create a note about the Tuesday meeting'))
  await page.waitForSelector('#la-panel[data-phase=speaking]')
  await checkCall('speaking','.run-luma b','la-speak')
  assert.equal(hub.data.notes.length,1)
  await page.waitForFunction(id=>location.pathname==='/notes/'+id && !location.hash,hub.data.notes[0].id)
  assert.equal(hub.data.notes[0].text,'Meeting on Tuesday')
  assert.match(await page.evaluate(()=>window.spoken),/note/i)
  assert.equal(await page.evaluate(()=>window.listening),null)
  await page.click('.la-skip')
  await page.waitForSelector('#la-panel[data-phase=listening]')
  scripts.push(decide('workflows.create',{name:'Prepare',prompt:'Review meeting agenda'}))
  await page.evaluate(()=>window.say('Save a workflow for it'))
  await page.waitForSelector('#la-panel[data-phase=speaking]')
  await page.waitForSelector('.wf-list details[open]')
  assert.equal(hub.data.workflows.length,1)
  assert.match(requests[1].previousMessages,/Tuesday/)
  await page.evaluate(()=>window.utterance.onend())
  await page.waitForSelector('#la-panel[data-phase=listening]')
  await page.click('.la-mic')
  await page.waitForSelector('#la-panel[data-phase=paused]')
  await checkCall('paused','.run-luma','none')
  assert.equal(await page.evaluate(()=>window.listening),null)
  await page.click('.la-collapse')
  await page.setViewportSize({width:320,height:670})
  await page.waitForSelector('.la-hangup')
  await headerFits()
  await page.click('.la-hangup')
  assert.equal(await page.locator('[data-call]').count(),0)
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.la-launch .la-receiver')).opacity==='0')
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.click('.la-launch')
  await page.waitForSelector('.la-start')
  const before=await launch.boundingBox(),held=Promise.withResolvers()
  scripts.push(held.promise)
  try{
    await page.fill('#la-panel textarea','Show my usage')
    await page.press('#la-panel textarea','Enter')
    await page.getByRole('button',{name:'Luma · Working'}).waitFor()
    await launch.locator('.la-laptop').waitFor()
    await page.locator('#la-panel .la-laptop').waitFor()
    await workingRing()
    assert.deepEqual(await launch.boundingBox(),before)
    assert.equal(await launch.evaluate(button=>button.getAnimations({subtree:true}).length),0,'Reduced motion leaves a static working pose')
  }finally{
    held.resolve(decide('luma.navigate',{page:'usage'}))
  }
  await page.waitForFunction(()=>location.pathname==='/usage')
  await launch.locator('.la-laptop').waitFor({state:'hidden'})
  assert.equal(requests.length,3)
  for(const width of [320,390,900,1240]){
    await page.setViewportSize({width,height:700})
    await headerFits()
    await fullHeight()
    assert(await page.evaluate(()=>['#la-panel','.la-launch','header [data-do=sidebar]','.la-view'].every(s=>{
      const r=document.querySelector(s).getBoundingClientRect()
      return r.width && r.right<=innerWidth+1 && r.x>=-1 && r.bottom<=innerHeight+1
    })), 'Controls fit width '+width)
  }
  await page.click('.la-view')
  await page.waitForSelector('main[data-page=chat]')
  assert.equal(await page.locator('#la-panel').isVisible(),false)
  await page.evaluate(()=>window.lumaNavigate('home'))
  await page.waitForFunction(()=>document.getElementById('input').value==='Preserve my draft')
  await page.click('.la-launch')
  await page.click('.la-new')
  // Opening an older thread leaves the floating draft untouched. A task
  // started from the full composer can be followed without sending a turn.
  await popup.locator('textarea').fill('Hold this floating draft')
  await fullHeight()
  const original=await popup.boundingBox()
  await popup.locator('.la-chats').press('ArrowDown')
  await recent.waitFor()
  assert.deepEqual(await popup.boundingBox(),original,'Opening All chats preserves default size')
  await recent.getByRole('button',{name:/Tuesday meeting/}).press('Enter')
  await popup.locator('.la-preview').getByText(/Show my usage/).waitFor()
  assert(await popup.locator('.la-compose').isVisible())
  assert.equal(await popup.locator('textarea').inputValue(),'')
  assert.deepEqual(await popup.boundingBox(),original,'A short preview keeps the same frame')
  await popup.getByRole('button',{name:'Back to draft'}).click()
  assert.equal(await popup.locator('textarea').inputValue(),'Hold this floating draft')
  // Drag the top-left corner while the opposite corner stays anchored.
  const grip=popup.locator('.la-resize'),handle=await grip.boundingBox()
  assert(handle?.width && handle.height,'The desktop panel has a usable resize handle')
  const x=handle.x+handle.width/2,y=handle.y+handle.height/2
  await page.mouse.move(x,y)
  await page.mouse.down()
  await page.mouse.move(x-88,y+96,{steps:5})
  await page.mouse.move(x,y)
  assert.deepEqual(await popup.boundingBox(),original,'Dragging back to the start restores the default layout')
  await page.mouse.move(x-88,y+96)
  await page.mouse.up()
  const resized=await popup.boundingBox()
  assert(resized.width>original.width+60 && resized.height<original.height-60,'Both dimensions can be adjusted')
  assert(Math.abs(resized.x+resized.width-original.x-original.width)<=1)
  assert(Math.abs(resized.y+resized.height-original.y-original.height)<=1)
  await popup.locator('.la-chats').click()
  await recent.waitFor()
  assert.deepEqual(await popup.boundingBox(),resized,'All chats preserves custom dimensions')
  await page.keyboard.press('Escape')
  await popup.locator('.la-collapse').click()
  await launch.click()
  assert.deepEqual(await popup.boundingBox(),resized,'Reopening Luma keeps this session’s size')
  await grip.dblclick()
  assert.deepEqual(await popup.boundingBox(),original,'Double-click restores both default dimensions')
  assert.equal(await popup.locator('textarea').inputValue(),'Hold this floating draft')
  await popup.locator('textarea').fill('')
  await popup.locator('.la-collapse').click()
  assert.equal(requests.length,3)
  const working=Promise.withResolvers()
  scripts.push(working.promise)
  try{
    await page.fill('#input','Plan my afternoon')
    await page.click('#send')
    await page.waitForSelector('main[data-page=chat] #luma-agent[data-phase=working]')
    await launch.click()
    await popup.locator('.la-preview').getByText('Plan my afternoon').waitFor()
    assert(await popup.locator('.la-stop').isVisible())
    await popup.locator('.la-steer').click()
    assert.equal(await popup.locator('.la-steer').getAttribute('aria-pressed'),'true')
    await popup.locator('.la-steer').click()
    await workingRing()
    await popup.locator('.la-orb[data-mood=working] .la-laptop').waitFor()
    assert.equal(await popup.locator('.la-orb').evaluate(el=>el.getAnimations({subtree:true}).length),0)
    await popup.locator('.la-chats').press('Enter')
    await recent.getByText('Current chat').waitFor()
    await recent.getByText('Recent').waitFor()
    await page.keyboard.press('End')
    assert(await recent.locator('button').last().evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Escape')
    assert(await popup.locator('.la-chats').evaluate(el=>el===document.activeElement))
    await popup.locator('.la-new').click()
    assert(await popup.locator('textarea').isVisible())
    await popup.locator('.la-orb[data-mood=working] .la-laptop').waitFor()
    assert.equal(requests.length,4)
  }finally{working.resolve(decide('finish',{},'Afternoon planned.'))}
  await page.waitForSelector('#luma-agent[data-phase=idle]')
  await popup.locator('.la-chats').click()
  await recent.getByRole('button',{name:/Plan my afternoon/}).click()
  await popup.locator('.la-preview').getByText('Afternoon planned.').waitFor()
  assert(await popup.locator('.la-stop').isHidden())
  const thread=hub.state('mac').chatSessions.find(r=>r.luma && r.state==='complete' && !r.parentChatId)
  scripts.push(decide('finish',{},'The afternoon starts at two.'))
  await popup.locator('textarea').fill('What time does it start?')
  await popup.locator('textarea').press('Enter')
  await popup.locator('.la-log').getByText('The afternoon starts at two.').waitFor()
  assert(await popup.locator('.la-log').getByText('Afternoon planned.').isVisible())
  assert.match(JSON.stringify(requests.at(-1)),/Afternoon planned/)
  assert.notEqual(hub.state('mac').chatSessions.find(r=>r.chatId===thread.chatId)?.turnId,thread.turnId)
  await popup.locator('.la-new').click()
  scripts.push(decide('agents.delegate',{tasks:[{machine:'mac',prompt:'Summarize 42'}]}),decide('finish',{},'42 is the answer.'))
  await page.fill('#la-panel textarea','Give my computer a task')
  await page.press('#la-panel textarea','Enter')
  const delegated=popup.locator('.la-children')
  await delegated.getByText('1 delegated task').waitFor()
  assert.equal(await delegated.locator('bdi').textContent(),hub.state('mac').devices.find(d=>d.id==='mac').name)
  assert.equal(await delegated.locator('small').textContent(),'Test assistant')
  await popup.locator('.la-reply').waitFor()
  await delegated.getByRole('button').click()
  await page.waitForFunction(()=>document.querySelector('main[data-page=chat] #content')?.innerText.includes('42 is the answer.'))
  await page.evaluate(()=>window.dispatchEvent(new Event('lumaConductor')))
  await page.click('.la-pin')
  await page.waitForSelector('#la-panel.la-floating')
  await popup.locator('.la-pin').focus()
  await page.evaluate(()=>window.dispatchEvent(new Event('lumaConductor')))
  assert(await popup.locator('textarea:focus').isVisible(),'The menu refocuses an existing floating panel')
  assert(await page.isVisible('#la-panel.la-floating'))
  await fullHeight()
  await page.click('.la-context')
  const instruction=popup.locator('#la-goal'),macPermissions=popup.locator('.la-permissions')
  await instruction.fill('   ')
  await instruction.press('Enter')
  await instruction.fill(' Navigate to chats ')
  await instruction.press('Shift+Enter')
  for(const guard of [{isComposing:true},{keyCode:229},{repeat:true}]){
    assert(await instruction.evaluate((el,guard)=>!el.dispatchEvent(new KeyboardEvent('keydown',
      {key:'Enter',bubbles:true,cancelable:true,...guard})),guard))
  }
  assert.equal(await page.evaluate(()=>window.events.length),0)
  await page.evaluate(()=>document.querySelector('[data-luma-app-task]').addEventListener('click',event=>{
    window.trustedReview=event.isTrusted
  },{once:true}))
  await instruction.press('Enter')
  assert(await page.evaluate(()=>window.trustedReview),'The Mac requires a trusted Review task click')
  assert(await instruction.isDisabled() && await macPermissions.isHidden())
  await instruction.evaluate(el=>el.form.requestSubmit(el.form.querySelector('[data-luma-app-task]')))
  const reviews=await page.evaluate(()=>window.events.splice(0))
  assert.equal(reviews.length,1)
  assert.equal(reviews[0].op,'goal')
  assert.equal(reviews[0].text,'Navigate to chats')
  assert.equal(reviews[0].providerRevision,hub.agent.state('mac').runRevision)
  await page.evaluate(chatId=>window.dispatchEvent(new CustomEvent('lumaAppTask',{detail:{
    chatId,stage:'failed',detail:'Open Mac permissions to check Accessibility and Screen Recording.'
  }})),reviews[0].chatId)
  assert.match(await popup.locator('.la-desktop p').textContent(),/Accessibility/)
  await macPermissions.click()
  assert.deepEqual(await page.evaluate(()=>window.permissionRequests),['open'])
  assert.equal(await instruction.inputValue(),' Navigate to chats ')
  await instruction.fill('')
  await page.click('.la-start')
  await page.waitForSelector('#la-panel[data-phase=listening]')
  await page.evaluate(()=>window.say('Switch to week view'))
  assert.equal(await page.inputValue('#la-goal'),'Switch to week view')
  assert.equal(await page.evaluate(()=>window.events.length),0)
  await page.click('[data-luma-app-task]')
  const [goal]=await page.evaluate(()=>window.events)
  assert.equal(goal.op,'goal')
  assert.equal(goal.text,'Switch to week view')
  assert.equal(goal.providerRevision,hub.agent.state('mac').runRevision)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('lumaAppTask',{detail:{chatId:'stale',stage:'complete'}})))
  await page.click('.la-cancel')
  assert.deepEqual(await page.evaluate(()=>window.events[1]),{op:'stopGoal',chatId:goal.chatId})
  await page.evaluate(chatId=>window.dispatchEvent(new CustomEvent('lumaAppTask',{detail:{chatId,stage:'stopped'}})),goal.chatId)
  await page.waitForSelector('[data-luma-app-task]')
  await page.click('.la-context')
  await page.press('#la-panel textarea','Escape')
  assert.equal(await page.locator('#la-panel').isVisible(),false)
  assert.equal(await page.locator('#la-panel.la-floating').count(),0)
  await page.keyboard.press('Control+k')
  const bar=page.locator('.la-chat-call')
  await page.click('[data-luma-call]')
  assert(await popup.isHidden())
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  scripts.push(decide('finish',{},'Here is the first answer.'))
  await page.evaluate(()=>window.say('Voice in main chat'))
  await page.waitForSelector('.la-chat-call[data-phase=speaking]')
  await page.waitForSelector('main[data-page=chat]')
  const first=hub.data.chatRuns[0]
  assert.equal(first.text,'Voice in main chat')
  await page.click('.la-chat-call [data-skip]')
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  await page.evaluate(()=>window.lumaNavigate('usage'))
  await page.waitForSelector('.la-chat-call.la-docked')
  scripts.push(decide('finish',{},'Here is the second answer.'))
  await page.evaluate(()=>window.say('Follow that up'))
  await page.waitForSelector('.la-chat-call[data-phase=speaking]')
  assert.equal(hub.data.chatRuns[0].chatId,first.chatId)
  assert.equal(hub.data.chatRuns[0].text,'Follow that up')
  assert.match(requests.at(-1).previousMessages,/first answer/)
  await bar.locator('[data-open]').click()
  await page.waitForSelector('main[data-page=chat]')
  await bar.locator('[data-skip]').click()
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  scripts.push(decide('askUser',{question:'Which weekday?'}),decide('finish',{},'Tuesday works.'))
  await page.evaluate(()=>window.say('Find a day'))
  await page.waitForFunction(()=>window.utterance?.text==='Which weekday?')
  await bar.locator('[data-end]').click()
  const beforeRejoin=await page.evaluate(()=>window.calls)
  await page.click('[data-luma-call]')
  await page.waitForFunction(()=>window.utterance?.text==='Which weekday?')
  assert.equal(await page.evaluate(()=>window.calls),beforeRejoin,'Joining a question reads it before listening')
  await page.evaluate(()=>window.utterance.onend())
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  await page.evaluate(()=>window.say('Tuesday'))
  await page.waitForFunction(()=>window.utterance?.text==='Tuesday works.')
  assert.equal(hub.data.chatRuns[0].text,'Find a day','An answer does not create another turn')
  await bar.locator('[data-end]').click()
  assert(await bar.isHidden())
  assert(await popup.isHidden())
  await launch.click()
  await popup.locator('.la-start').click()
  await page.waitForSelector('#la-panel[data-phase=listening]')
  scripts.push(decide('askUser',{question:'What should the note say?'}),decide('notes.create',{text:'Bring tea'}))
  await page.evaluate(()=>window.say('Create a new note'))
  await page.waitForFunction(()=>window.utterance?.text==='What should the note say?')
  await popup.locator('.la-end').click()
  await popup.locator('.la-start').click()
  await page.waitForFunction(()=>window.utterance?.text==='What should the note say?')
  await page.setViewportSize({width:380,height:420})
  assert(await popup.locator('.la-orb[data-call=speaking]').isVisible())
  await popup.locator('.la-collapse').click()
  await page.evaluate(()=>window.utterance.onend())
  await page.waitForSelector('.la-chat-call[data-phase=listening]')
  await page.evaluate(()=>window.say('Bring tea'))
  await page.waitForFunction(()=>window.utterance?.text?.includes('note') && !window.utterance.text.includes('?'))
  assert(hub.data.notes.some(note=>note.text==='Bring tea'))
  await page.click('.la-hangup')
  assert.deepEqual(errors,[])
  console.log('PASS Luma · actual coordinator, continuous synthetic voice, interruption, typed follow-up, notes, workflows, machine chat, preserved draft and 320px layout')
}catch(e){
  console.error('Fixture only',await page.evaluate(()=>[location.pathname,document.querySelector('#la-panel')?.innerText,document.querySelector('.la-chat-call')?.outerHTML]),errors)
  throw e
}finally{
  await browser.close()
  await app.close()
  rmSync(dir,{recursive:true,force:true})
}

// A local coordinator with a disposable enrolled owner and an offline model.
// Neither the relay, user browser profiles nor installed AI tools are used.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'
import {withKey} from './dashboard-key.js'

const dir=mkdtempSync(join(tmpdir(),'luma-desktop-linked-'))
const hex=()=>randomBytes(16).toString('hex'),none=async()=>[]
const answer='Desktop follow-up completed.',question='Include the opening remarks'
let app,browser
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,providerKey:null,
    catalog:{apps:[],browsers:[]},sample:()=>({cores:4}),think:async()=>({available:false}),
    providerFetch:async()=>Response.json({models:[]}),cloudSend:async()=>{throw Error('Offline fixture')},
    agentOptions:{scanApps:none,scanCLI:none,scanWorkers:none,scanInstalled:none}})
  const {hub,cloud}=app
  hub.data.cloud={machineId:hex(),key:randomBytes(32).toString('base64url'),
    expires:Date.UTC(9999,11,31),email:'fixture@example.test'}
  const invitation=hub.createInvite('owner')
  invitation.browser=true
  invitation.cloudPin=hex()+hex()
  const {deviceId}=hub.pair({platform:'web',name:'Portal',capabilities:[],code:invitation.code},true)
  assert.equal(cloud.workspace.run(hub.clipOwner(deviceId),{op:'bind',pool:hex(),
    access:randomBytes(64).toString('base64url')}).status,200)
  const turn=(text,reply)=>({chatId:randomUUID(),turnId:randomUUID(),self:deviceId,account:'owner',target:'mac',
    text,reply,state:reply?'complete':'running',updatedAt:new Date().toISOString(),luma:true})
  const active=turn('Prepare a reading list'),ready=turn('Write a workshop outline','Portal agenda ready.')
  hub.sessions.rows.push(active,ready)
  // The orphaned active row above has no worker. Only a live head should
  // advertise a control in the main composer or in the popup.
  const runs=[],completions=[],requests=[],errors=[]
  hub.ai.agentModel=()=>({provider:'ollama',name:'Fixture assistant',enabled:true,local:true})
  hub.data.agentSettings={...hub.agent.settings(),enabled:true}
  hub.agent.browser.detect=()=>false
  hub.agent.chatProviders=async()=>({host:'mac',revision:'fixture',providers:[{id:'model',name:'Fixture assistant'}]})
  hub.ai.agentCompletion=async(id,prompt,signal,self)=>{
    // Keep every portal request in the model until the desktop interrupts it.
    if(self===deviceId) await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    else completions.push(JSON.parse(prompt.user))
    return {text:JSON.stringify({tool:'finish',input:'{}',answer}),usage:{input:10,output:6}}
  }
  const origin='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(7500)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.origin!==origin) return route.abort()
    if(request.method()==='POST' && ['/v1/ask','/v1/sessions'].includes(url.pathname))
      requests.push({path:url.pathname,...request.postDataJSON()})
    return route.continue()
  })
  const open=async text=>{
    await page.click('aside [data-do=chats]')
    await page.locator('.cl-list').getByRole('button').filter({hasText:text}).click()
  }
  const transcript=page.locator('#content'),input=page.locator('#input')
  const localChats=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('chats')||'[]'))
  const assertPrivate=async()=>{
    const local=await localChats()
    const raw=JSON.stringify(local)
    for(const value of [active.text,ready.text,ready.reply,active.turnId,ready.turnId]) assert(!raw.includes(value))
    for(const row of runs) assert(!raw.includes(row.turnId) && !raw.includes(row.text))
    return local
  }
  await withKey(page,app.token)
  await page.goto(origin+'/')
  await page.locator('.workspace-home').getByText(ready.text).waitFor()
  assert.equal((await assertPrivate()).length,0)
  await page.locator('aside [data-do=chats]').click()
  const library=page.locator('#chat-library')
  const tab=name=>library.getByRole('button',{name,exact:true})
  await tab('Running').press('Enter')
  await tab('Archive chat · '+active.text).press('Enter')
  await library.locator('.cl-empty').waitFor()
  assert.deepEqual(hub.state(deviceId).archivedChatIds,[active.chatId])
  assert.equal(active.state,'running')
  await tab('All').click()
  assert(!await library.getByText(active.text).isVisible())
  await page.reload()
  await tab('Archived').click()
  await library.getByText(active.text).waitFor()
  assert(!await library.getByText(ready.text).isVisible())
  await tab('Restore chat · '+active.text).press('Enter')
  await library.getByText('No archived chats yet.').waitFor()
  await tab('Running').click()
  assert.deepEqual(hub.state(deviceId).archivedChatIds,[])
  await page.locator('#chat-library').getByText(active.text).click()
  await page.locator('#alerts').getByText(/started in the portal/).waitFor({state:'attached'})
  assert(await page.isHidden('#session-bar [data-do=stop-turn]'))
  await page.click('.la-launch')
  const popup=page.locator('#la-panel')
  await popup.locator('.la-preview').getByText(active.text).waitFor()
  assert(await popup.locator('.la-stop').isHidden() && await popup.locator('.la-steer').isHidden())
  await popup.locator('.la-collapse').click()
  await input.fill('Retain this unsent draft')
  assert(await page.isDisabled('#send'))
  await input.press('Enter')
  await open(ready.text)
  await transcript.getByText(ready.reply,{exact:true}).waitFor()
  assert(!requests.some(r=>r.path==='/v1/ask' || r.turnId===active.turnId))
  await input.fill(question)
  await input.press('Enter')
  await transcript.getByText(answer,{exact:true}).waitFor()
  const submitted=requests.filter(r=>r.path==='/v1/ask')
  assert.equal(submitted.length,1)
  assert.equal(submitted[0].chatId,ready.chatId)
  assert.notEqual(submitted[0].turnId,ready.turnId)
  assert.equal(submitted[0].luma,true)
  assert.equal(completions.length,1)
  assert(completions[0].previousMessages.includes(ready.text))
  assert(completions[0].previousMessages.includes(ready.reply))
  const saved=await assertPrivate()
  assert.deepEqual(saved.map(c=>c.id),[ready.chatId])
  assert.deepEqual(saved[0].items.map(item=>item.text),[question])
  await open(active.text)
  assert.equal(await input.inputValue(),'Retain this unsent draft')
  await page.reload()
  await open(ready.text)
  await transcript.getByText(answer,{exact:true}).waitFor()
  const combined=await transcript.innerText()
  assert(combined.indexOf(ready.reply)>=0 && combined.indexOf(ready.reply)<combined.indexOf(question))
  assert.equal(combined.split(ready.text).length,2)
  for(const surface of ['main','popup']) for(const action of ['stop','steer']){
    const chatId=randomUUID(),turnId=randomUUID(),text='Review the '+surface+' '+action+' plan'
    const started=await hub.sessions.ask(deviceId,{chatId,turnId,text,target:'mac',
      luma:true,agent:true,modelFirst:true,background:true})
    assert.equal(started.background,true)
    const row=hub.sessions.rows.find(r=>r.turnId===turnId),controller=hub.sessions.active.get(row)
    runs.push(row)
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    const inPopup=surface==='popup'
    await open(row.text)
    await transcript.getByText(row.text,{exact:true}).waitFor()
    if(inPopup){
      await page.click('.la-launch')
      await popup.locator('.la-preview').getByText(row.text,{exact:true}).waitFor()
      if(action==='stop'){
        const activity=popup.locator('.la-preview .agent-trace')
        row.agent.steps.push({tool:'files.read',state:'done'})
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await popup.locator('.la-preview .run-progress > summary').click()
        await activity.locator('summary').first().click()
        await activity.getByText('Read text',{exact:true}).waitFor()
        row.agent.steps.push({tool:'math.calculate',state:'running'})
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
        await activity.getByText('Calculation',{exact:true}).waitFor()
        assert.doesNotMatch(await popup.innerText(),/Running on the other device/i)
      }
    }
    const seen=requests.length
    if(action==='stop'){
      const response=page.waitForResponse(res=>res.url()===origin+'/v1/sessions' && res.request().postDataJSON().op==='stop')
      await (inPopup?popup.locator('.la-stop'):page.locator('#session-stop')).click()
      assert.deepEqual(await (await response).json(),{ok:true})
      assert.deepEqual(requests.slice(seen).filter(r=>r.op==='stop'),[
        {path:'/v1/sessions',op:'stop',chatId:row.chatId,turnId:row.turnId,linked:true}])
      await (inPopup?popup.locator('.la-stop'):page.locator('#session-stop')).waitFor({state:'hidden'})
      assert(!requests.slice(seen).some(r=>r.path==='/v1/ask'))
    }else{
      const message='Revise the '+surface+' plan',box=inPopup?popup.locator('textarea'):input
      await (inPopup?popup.locator('.la-more'):page.locator('#composer .la-more')).click()
      await (inPopup?popup.locator('.la-steer'):page.locator('#session-steer')).click()
      await box.fill(message)
      assert(!controller.signal.aborted)
      await box.press('Enter')
      await (inPopup?popup:transcript).getByText(answer,{exact:true}).waitFor()
      const asks=requests.slice(seen).filter(r=>r.path==='/v1/ask')
      assert.equal(asks.length,1)
      const [ask]=asks
      assert.deepEqual([ask.linked,ask.steer,ask.background,ask.previousTurnId,ask.chatId,ask.text],
        [true,true,true,row.turnId,row.chatId,message])
      assert.notEqual(ask.turnId,row.turnId)
      assert(!requests.slice(seen).some(r=>r.op==='stop'))
      assert(completions.at(-1).previousMessages.includes(row.text))
      const saved=(await assertPrivate()).find(chat=>chat.id===row.chatId)
      assert.deepEqual(saved.items.map(item=>item.text),[message])
    }
    assert(controller.signal.aborted)
    assert.equal(row.state,'stopped')
    if(inPopup) await popup.locator('.la-collapse').click()
  }
  assert.equal(completions.length,3)
  // Use the real coordinator and live review promises, including their exact
  // owner checks. Only the model's tool choices and answers are synthetic.
  const run=hub.agent.run.bind(hub.agent),responses=[]
  const prompt={question:'Which weekday works?',manual:'Check the open window on your Mac.',
    approval:'Open this public page in Luma Browser?'}
  const delegatedParent='Delegate the timetable check',delegatedPrompt='Confirm the delegated date'
  hub.agent.run=async(self,task,row,...rest)=>{
    if(self!==deviceId) return run(self,task,row,...rest)
    if(task.text===delegatedParent){
      row.agent={provider:'Fixture assistant',files:[],steps:[]}
      await hub.sessions.delegate(row,[{machine:'mac',prompt:delegatedPrompt}])
      return {reply:'The delegated timetable check finished.'}
    }
    const kind=['Choose a workshop day',delegatedPrompt].includes(task.text)?'question':
      task.text==='Review a page from the portal'?'approval':'manual'
    const review={tool:'askUser',title:'Private review detail',state:'running'}
    row.agent={provider:'Fixture assistant',modelLed:true,startedAt:new Date().toISOString(),rounds:2,
      steps:[{tool:'files.read',title:'Private file name',state:'done'},review],files:[],usage:{calls:2,input:12}}
    hub.save()
    const value=await hub.sessions.handoffs.request(row,{kind,message:prompt[kind],
      ...(kind==='manual'?{nativeStep:true}:kind==='approval'?{
        origin:'https://lnkd.in',action:'Open https://lnkd.in/p/gFgf4YjD',browserMode:'background',
        machine:hub.devices(self).find(d=>d.id==='mac').name}: {})},hub.sessions.signal())
    responses.push(value)
    review.state='done'
    return {reply:'Workshop date confirmed.'}
  }
  for(const kind of ['question','manual']){
    const text=kind==='question'?'Choose a workshop day':'Inspect the workshop window'
    const follow=kind==='question'?'Write the agenda for that date':'Skip that step and summarize'
    const chatId=randomUUID(),turnId=randomUUID(),seen=requests.length
    const {session}=await hub.sessions.ask(deviceId,{chatId,turnId,text,target:'mac',
      luma:true,agent:true,modelFirst:true,background:true})
    const {id:handoffId}=session.agent.handoff
    runs.push(hub.sessions.rows.find(r=>r.turnId===turnId))
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await open(text)
    await page.locator('#handoff-message').filter({hasText:prompt[kind]}).waitFor()
    assert(requests.slice(seen).some(r=>r.op==='status' && r.linked && r.chatId===chatId &&
      r.turnId===turnId && r.handoffId===handoffId))
    const progress=transcript.locator('.run-progress')
    await progress.locator('.progress-stage').filter({hasText:'Waiting for your input'}).waitFor()
    await progress.locator('summary').click()
    await progress.getByText('Read text',{exact:true}).waitFor()
    assert.doesNotMatch(await transcript.innerText(),/Private file name|Private review detail/)
    await input.fill(follow)
    await input.press('Enter')
    if(kind==='question'){
      await page.locator('#queued-follow-up').filter({hasText:follow}).waitFor()
      assert(!requests.slice(seen).some(r=>r.op==='respond' || r.path==='/v1/ask'))
      await page.fill('#handoff-answer','Tuesday')
      await page.click('#handoff-confirm')
      await transcript.getByText('Workshop date confirmed.',{exact:true}).waitFor()
    }
    await transcript.getByText(answer,{exact:true}).waitFor()
    assert(await page.isHidden('#queued-follow-up'))
    const sent=requests.slice(seen),asks=sent.filter(r=>r.path==='/v1/ask')
    assert.equal(asks.length,1)
    const [ask]=asks
    assert.equal(ask.chatId,chatId)
    assert.equal(ask.text,follow)
    assert.notEqual(ask.turnId,turnId)
    assert(!sent.some(r=>r.op==='watch' && r.turnId===turnId))
    if(kind==='question'){
      assert(!ask.steer && !ask.linked)
      assert.match(completions.at(-1).previousMessages,/Workshop date confirmed/)
      assert.deepEqual(sent.filter(r=>r.op==='respond'),[
        {path:'/v1/sessions',op:'respond',chatId,turnId,handoffId,linked:true,decision:'answer',answer:'Tuesday'}])
      const activity=transcript.locator('.agent-trace[data-key="activity-'+turnId+'"]')
      await activity.locator('summary').first().click()
      await activity.getByText('Read text',{exact:true}).waitFor()
      assert.doesNotMatch(await activity.innerText(),/Private file name|Private review detail/)
    }else{
      assert(ask.steer && ask.linked && ask.previousTurnId===turnId && ask.previousHandoffId===handoffId)
      assert(!sent.some(r=>r.op==='respond' || r.op==='stop'))
    }
    assert.deepEqual(responses,[{decision:'answer',answer:'Tuesday'}])
    const updated=(await assertPrivate()).find(chat=>chat.id===chatId)
    assert.deepEqual(updated.items.map(item=>item.text),[follow])
  }
  const browserText='Review a page from the portal',browserChat=randomUUID(),browserTurn=randomUUID()
  const {session:browserSession}=await hub.sessions.ask(deviceId,{chatId:browserChat,turnId:browserTurn,
    text:browserText,target:'mac',luma:true,agent:true,modelFirst:true,background:true})
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await open(browserText)
  await page.locator('#handoff-message').filter({hasText:prompt.approval}).waitFor()
  await page.getByRole('button',{name:'Open in Luma',exact:true}).click()
  await transcript.getByText('Workshop date confirmed.',{exact:true}).waitFor()
  assert(requests.some(r=>r.op==='respond' && r.chatId===browserChat && r.turnId===browserTurn &&
    r.handoffId===browserSession.agent.handoff.id && r.linked && r.decision==='approve'))
  assert.deepEqual(responses.at(-1),{decision:'approve'})
  const parent={chatId:randomUUID(),turnId:randomUUID(),text:delegatedParent,target:'mac',luma:true,
    agent:true,modelFirst:true,background:true}
  await hub.sessions.ask(deviceId,parent)
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await open(delegatedParent)
  await page.click('.la-launch')
  await popup.locator('.la-task').getByText('Needs you').click()
  await transcript.getByText('Delegated task',{exact:true}).waitFor()
  await page.locator('#handoff-message').getByText(prompt.question).waitFor()
  await page.fill('#handoff-answer','Friday')
  await page.click('#handoff-confirm')
  await transcript.getByText('Delegated task finished.',{exact:true}).waitFor()
  const child=hub.sessions.rows.find(r=>r.parentTurnId===parent.turnId)
  assert(requests.some(r=>r.op==='respond' && r.turnId===child.turnId && r.linked && r.answer==='Friday'))
  assert(!(await page.evaluate(()=>localStorage.getItem('chats')||'')).includes(delegatedPrompt))
  await open(ready.text)
  await transcript.getByText(ready.reply,{exact:true}).waitFor()
  hub.unpair(deviceId)
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await transcript.getByText(ready.reply,{exact:true}).waitFor({state:'detached'})
  assert(await transcript.getByText(answer,{exact:true}).isVisible())
  await page.click('aside [data-do=chats]')
  assert(!await page.locator('.cl-list').getByText(active.text).count())
  assert.equal((await assertPrivate()).find(chat=>chat.id===ready.chatId).items[0].text,question)
  assert.equal(completions.length,5)
  assert.deepEqual(errors,[])
  console.log('PASS Desktop linked chat activity, reviews, queued follow-ups, Stop and Steer in chat and popup, draft preservation and revocation.')
}finally{
  await browser?.close()
  await app?.close()
  rmSync(dir,{recursive:true,force:true})
}

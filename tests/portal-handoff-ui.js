// Intercepted browser and encrypted test pool. The only Agent, website and
// handoff decisions are fixtures. No real browser or device operation runs.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {Problem} from '../hub/core.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,web,cloud,open,refresh,settled,history,chatId,turnId,other,fixture})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  const turn={chatId,turnId,state:'running',target:'mac',detail:'Waiting for review',updatedAt:new Date().toISOString(),
    agent:{steps:[],provider:'Fixture model',serial:0}}
  const question='Which <private> option?'
  const rawAnswer='Use the afternoon slot'
  const calls=[],reads=[],answers=[]
  let owner=true,details,wrong,held,stream,deny,drop=false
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
    if(data.op==='respond'){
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
  const submit=button('Send answer'),approve=button('Approve'),decline=button('Decline'),resume=button('Continue')
  const ready=async b=>{await b.waitFor();await settled()}
  const canControl=async()=>{
    for(const id of ['session-steer','session-stop']){
      const b=page.locator('#'+id)
      assert(await b.isVisible() && await b.isEnabled())
    }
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
  request('question','Reconnect safely')
  await refresh()
  const next=page.locator('#waiting-input')
  const top=page.locator('#recent-chats button').first()
  assert.equal(await top.getAttribute('data-chat'),chatId)
  assert.match(await top.getAttribute('aria-label'),/Question · Needs your input/)
  assert.doesNotMatch(await top.innerText(),/Reconnect safely/)
  assert(await next.isVisible())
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
  assert(await next.isHidden())
  assert.equal(await editor.inputValue(),'Keep my chat draft')
  await page.setViewportSize({width:1160,height:820})
  await open(other)
  assert.deepEqual(await editor.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['Other unsent draft',2,7,'backward'])
  await next.evaluate(el=>window.obsoleteRequest=el.onclick)
  owner=false
  await refresh()
  assert(await next.isHidden())
  assert.equal(await page.locator('#recent-chats [data-input]').count(),0)
  owner=true
  request('approval','Replacement request')
  await refresh()
  await page.evaluate(()=>window.obsoleteRequest())
  assert(await panel.isHidden())
  assert.equal(await editor.inputValue(),'Other unsent draft')
  assert.match(await top.getAttribute('aria-label'),/Approval · Needs your input/)
  await top.press('Space')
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
  assert.equal(answers.length,7)
  assert.equal(history().revision,saved)
  assert(!calls.includes('ask'))
  assert(!await page.evaluate(text=>[localStorage,sessionStorage].some(s=>JSON.stringify(s).includes(text)),rawAnswer))
  console.log('Portal Agent handoffs passed exact status, private tabs, URL validation, stream, reload, keyboard, 320px, denial, isolation and one-shot responses.')
})

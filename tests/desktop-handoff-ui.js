// Only local fixture assets, a synthetic owner and simulated session responses.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {checkBannerStack} from './banner-layout.js'
import {withKey} from './dashboard-key.js'

const origin='http://127.0.0.1:19392'
const errors=[]
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const ids={chatId:'conversation',turnId:'one'}
async function open(kind,options={}){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    viewport:{width:options.width||1000,height:740}})
  page.setDefaultTimeout(4000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname==='/'?'index.html':url.pathname.slice(1)
    if(url.origin===origin && /^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name))
      return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
    errors.push('Unexpected request')
    return route.abort()
  })
  await page.clock.install({time:new Date('2026-05-04T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-05-04T10:00:01Z'))
  await page.addInitScript(({ids,kind,options})=>{
    const marker={id:'ephemeral-id',kind}
    const handoff={...marker,message:'Private handoff <b>details</b> & next steps',...(kind==='question'?{}:{
      origin:'https://fixture.invalid',action:'Review <img src=x> '+ 'a'.repeat(62),machine:'Studio & Office'})}
    if(options.website!==undefined) Object.assign(handoff,{website:options.website,origin:options.origin||'https://example.com'})
    if(options.openAddress) Object.assign(handoff,{origin:new URL(options.openAddress).origin,action:'Read '+options.openAddress})
    if(options.liveTab!==undefined) handoff.liveTab=options.liveTab
    if(options.background) Object.assign(handoff,{browserMode:'background',...(options.liveTab?{canPreview:true}:{canOpenWindow:true})})
    if(options.interactive) Object.assign(handoff,{canControl:true,impact:'Updates the public view.',alternative:'Review the results first.'})
    const row={...ids,state:'running',target:'mac',self:'mac',accountId:'owner',detail:'Waiting for you',
      agent:{provider:'Fixture',steps:[],files:[],serial:1,live:!!options.watch,...(!options.watch?{handoff:marker}:{})}}
    const data={self:'mac',account:{id:'owner',role:'owner'},agent:{enabled:true,canConfigure:true,name:'Fixture',tools:[]},
      profile:{},accounts:[],jobs:[],timers:[],goals:[],schedules:[],notes:[],managedDevices:[],shares:[],addresses:[],
      clips:[],chatSessions:[row],pool:{machines:[],offers:[],reserve:{}},
      devices:[{id:'mac',platform:'macos',name:'Studio',accountId:'owner',online:true,capabilities:['note']}]}
    if(options.member) data.account={id:'guest',role:'member'}
    if(options.nativeStep){
      delete handoff.origin
      delete handoff.action
      Object.assign(handoff,{nativeStep:true,machineId:row.target,machine:'Studio',
        message:options.message||'Check the iPhone on your Mac.\nFinish the step on the device.'})
    }
    if(kind==='computer'){
      if(options.mobile){
        row.requestedTarget='mac'
        row.target='mobile'
        data.devices.push({id:'mobile',platform:'windows',name:'Pocket & Office',accountId:'owner',online:true,capabilities:['note']})
      }
      delete handoff.origin
      Object.assign(handoff,{machineId:row.target,machine:data.devices.at(-1).name,canRequestScreen:false,
        action:'Agent receives only your choice.'})
    }
    if(!localStorage.chats) localStorage.chats=JSON.stringify([
      {id:ids.chatId,title:'Fixture',target:'mac',agentMode:true,items:[{text:'Work on a sample',turnId:ids.turnId,phase:'running',target:'mac'}]},
      {id:'other',title:'Another chat',items:[{text:'Hello',reply:'Welcome',received:true}]}])
    if(options.popup){
      data.agent.lumaAgent=true
      row.luma=true
      const chats=JSON.parse(localStorage.chats),thread=chats[0]
      thread.luma=true
      thread.items.unshift(...Array.from({length:8},(_,index)=>({
        turnId:'prior-'+index,target:'mac',phase:'complete',received:true,
        text:'Earlier request '+index,reply:'Earlier answer '+index
      })))
      localStorage.chats=JSON.stringify(chats)
    }
    if(options.multiple){
      const next={...row,chatId:'second',turnId:'two',agent:{...row.agent,handoff:{id:'approval-id',kind:'approval'}}}
      data.chatSessions.push(next)
      const chats=JSON.parse(localStorage.chats)
      chats.push({id:next.chatId,title:'Second conversation',target:'mac',agentMode:true,
        items:[{text:'Check this',turnId:next.turnId,phase:'running',target:'mac'}]})
      localStorage.chats=JSON.stringify(chats)
    }
    history.replaceState(options.start==='home'?{}:{chat:options.start||ids.chatId},'',location.pathname)
    const f=window.fixture={...options,data,row,handoff,requests:[],watch:[],unexpected:[]}
    if(options.followUps) f.asks=[]
    if(options.localButton){
      f.posted=[]
      marker.id=handoff.id='4cc12d95-7d01-4823-a3d4-a1622a4f41d6'
      data.agent.runRevision='02a7bb98-3bd6-442d-84c8-d3957d675d93'
      Object.assign(handoff,{action:'Click “Next” in Calendar',message:'Show the next month.',
        localButton:{application:'Calendar',label:'Next'}},options.localButton)
      if(!options.noBridge) window.webkit={messageHandlers:{lumaAppTask:{postMessage:data=>f.posted.push(data)}}}
      document.addEventListener('click',event=>{
        if(event.isTrusted && event.target.id==='handoff-confirm') f.duringGesture=f.posted.length
      })
      f.emit=(stage,chatId=marker.id)=>window.dispatchEvent(new CustomEvent('lumaAppTask',{detail:{chatId,stage}}))
    }
    // Inspect what the card allowed, then cancel every navigation in this fixture.
    f.activations=[]
    document.addEventListener('click',e=>{
      if(!e.target.closest?.('#handoff-open-site')) return
      f.activations.push([e.isTrusted,e.defaultPrevented])
      e.preventDefault()
    })
    f.push=(serial,marker,browserControl)=>{
      const session={...row,agent:{...row.agent,serial,handoff:marker,browserControl}}
      f.watch.shift()(Response.json({session,events:[],cursor:serial,ended:false}))
    }
    window.fetch=async(path,init)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'offline'})
      if(path==='/v1/state' && init.method==='GET'){
        if(f.offline) throw Error('Offline fixture')
        f.onRead?.()
        return Response.json(data)
      }
      const body=JSON.parse(init.body||'{}')
      if(path==='/v1/ask' && f.asks){
        f.asks.push(body)
        if(f.conflict) return Response.json({error:'Review changed'},{status:409})
        Object.assign(row,{turnId:body.turnId,state:'complete',detail:'Finished'})
        delete row.agent.handoff
        return Response.json({session:row,reply:'Follow-up received.'})
      }
      if(path!=='/v1/sessions' || init.method!=='POST'){
        f.unexpected.push(path)
        throw Error('Unexpected operation')
      }
      f.requests.push(body)
      if(body.op==='browserSurface'){
        const changed=body.input.op==='click'
        return Response.json({handoffId:handoff.id,liveTab:handoff.liveTab,
          viewId:changed?'a68b4fc7-a867-451c-b428-89087cfc75ca':'b642c5ee-1b29-47db-be48-bb7434538fd8',
          view:{text:changed?'Updated public view':'Choose a view',controls:changed?[]:[
            {op:'click',role:'button',label:'View results',ref:'bfc7b1ed-8834-4757-947d-a07462056a76',x:.2,y:.1,width:.1,height:.1}
          ]}})
      }
      if(body.op==='browserPreview') return Response.json({liveTab:handoff.liveTab,handoffId:handoff.id,
        previewId:'3001bf1b-8edd-46d9-a86c-abe74b7c77a1',preview:{frame:f.frame,text:'Text <img src=x> is inert.',controls:[
         {role:'button',label:'Proposed step',x:.2,y:.1,width:.1,height:.1,target:true},
         {role:'button',label:'Another view',x:.7,y:.4,width:.15,height:.1,controlId:'d52bbb9a-3b7a-4e36-acaf-06e026581999'}]}})
      if(body.op==='watch') return new Promise(reply=>f.watch.push(reply))
      if(body.op==='status'){
        if(f.asks && body.turnId===ids.turnId && row.turnId!==ids.turnId)
          return Response.json({session:{...row,...ids,state:'stopped'},result:{reply:'Stopped for updated instructions.'}})
        if(f.asks && row.state==='complete') return Response.json({session:row,result:{reply:'Original answer.'}})
        const session={...row,...f.mismatch,agent:{...row.agent,handoff:f.missing?undefined:handoff}}
        const reply=Response.json({session})
        if(f.hold) return new Promise(resolve=>{f.release=()=>resolve(reply)})
        return reply
      }
      if(body.op==='respond'){
        if(f.fail) throw Error('Delivery uncertain')
        if(f.conflict) return Response.json({error:'out of date'},{status:409})
        return new Promise(resolve=>{f.finish=()=>resolve(Response.json({ok:true}))})
      }
      if(body.op==='stop'){
        row.state='stopped'
        delete row.agent.handoff
        return Response.json({session:row,result:{reply:'Stopped'}})
      }
      f.unexpected.push(body.op)
      throw Error('Unexpected session operation')
    }
  },{ids,kind,options})
  await withKey(page,'offline')
  await page.goto(origin)
  await page.locator(options.start?'#handoff-next':'#session-bar').waitFor({state:options.start?'attached':'visible'})
  // Live turns load the progress module on demand before scheduling the first watch.
  if(options.watch) await page.locator('.run-progress').waitFor()
  await page.clock.runFor(60)
  return page
}
const poll=async(page,change)=>{
  if(change) await page.evaluate(change)
  await page.clock.runFor(2080)
}
const responses=page=>page.evaluate(()=>fixture.requests.filter(r=>r.op==='respond'))
async function check(page){
  const snapshot=await page.evaluate(()=>({
    fit:[document.documentElement,document.querySelector('#content'),document.querySelector('#agent-handoff')]
      .filter(Boolean).every(el=>el.scrollWidth<=el.clientWidth+1),
    storage:JSON.stringify({...localStorage,...sessionStorage}),unexpected:fixture.unexpected
  }))
  assert.ok(snapshot.fit)
  assert.deepEqual(snapshot.unexpected,[])
  assert.doesNotMatch(snapshot.storage,/Private handoff|private answer|ephemeral-id|fixture\.invalid|example\.com|Agent receives only|canRequestScreen/)
}
async function priority(start){
  const page=await open('question',{width:320,start})
  const input=page.locator('#input'),jump=page.locator('#handoff-next')
  await input.fill('Keep my draft')
  await input.evaluate(el=>el.setSelectionRange(1,6,'backward'))
  await poll(page,()=>fixture.data.pool.machines.push({
    id:'mac',status:'ready',pressure:['disk'],usage:{cpu:31,memory:67,disk:92}
  }))
  await checkBannerStack(page)
  assert.equal(await page.evaluate(()=>fixture.requests.length),0)
  assert.match(await page.innerText('.handoff-jump'),/Agent has a question/)
  assert.equal(await page.textContent('#count'),'1')
  assert.equal(await page.locator('aside .recents').count(),0)
  assert.ok(await page.evaluate(()=>document.querySelector('#alerts').scrollWidth<=document.querySelector('#alerts').clientWidth))
  await jump.focus()
  await page.keyboard.press('Enter')
  await page.locator('#handoff-answer').waitFor()
  assert.equal(await input.inputValue(),'')
  assert.equal(await page.evaluate(()=>document.activeElement.id),'agent-handoff')
  assert(await jump.isHidden(),'The exact chat already shows the request')
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[{op:'status',...ids}])
  await page.goBack()
  const notifications=page.locator('[data-notification-control] .banner-toggle[aria-expanded=false]')
  if(await notifications.isVisible()) await notifications.click()
  await jump.waitFor()
  assert.deepEqual(await input.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),['Keep my draft',1,6,'backward'])
  await poll(page,()=>{fixture.offline=true})
  assert.equal(await jump.count(),0)
  assert.equal(await page.textContent('#count'),'')
  await poll(page,()=>{fixture.offline=false})
  if(await notifications.isVisible()) await notifications.click()
  await jump.waitFor()
  await page.evaluate(()=>window.lumaNavigate('settings'))
  await page.locator('#settings-links [data-do=activity]').click()
  const review=page.locator('#work-panel [data-handoff]')
  await review.waitFor()
  assert.doesNotMatch(await review.innerText(),/Private handoff|fixture\.invalid/)
  await check(page)
  await review.focus()
  await page.keyboard.press('Enter')
  await page.locator('#handoff-answer').waitFor()
  assert.deepEqual(await responses(page),[])
  await check(page)
  await page.close()
}
async function dismissNotifications(){
  const page=await open('question',{width:320,start:'other'})
  await poll(page,()=>{
    fixture.data.pool.machines.push({id:'mac',status:'ready',pressure:['disk'],usage:{cpu:31,memory:67,disk:92}})
    fixture.data.timers.push({id:'timer-1',endsAt:Date.now()+20000})
  })
  const alerts=page.locator('#alerts'),toggle=page.locator('[data-notification-control] .banner-toggle')
  const waiting=alerts.locator('#handoff-next'),warning=alerts.locator('.pool-warning')
  assert.equal(await toggle.getAttribute('aria-label'),'Show all 3 notifications')
  assert(await waiting.isHidden() && await warning.isHidden())
  await toggle.press('Enter')
  await warning.waitFor()
  const pool=warning.getByRole('button',{name:'Constellation'})
  await pool.focus()
  await poll(page,()=>{fixture.data.pool.machines[0].usage.cpu=39})
  assert(await pool.evaluate(el=>document.activeElement===el))
  assert.match(await warning.textContent(),/39%/)
  await alerts.locator('.pool-warning + .banner-dismiss').press('Enter')
  await poll(page,()=>{fixture.data.pool.machines[0].usage.disk=93})
  assert(await warning.isHidden(),'Updating a reading must not restore a dismissed warning')
  assert(await waiting.isVisible() && await alerts.locator('time').isVisible())
  for(let n=await alerts.locator('.banner-dismiss').count();n;n--) await alerts.locator('.banner-dismiss').first().press('Enter')
  await poll(page)
  assert.equal(await alerts.getAttribute('data-banner-stack'),'empty')
  assert.equal(await page.textContent('#count'),'1')
  assert.deepEqual(await page.evaluate(()=>[fixture.requests,fixture.unexpected,fixture.data.timers.length]),[[],[],1])
  // A fresh request in the same chat and a recurring warning are independent.
  await poll(page,()=>{
    fixture.row.agent.handoff.id=fixture.handoff.id='fresh-request'
    fixture.data.pool.machines[0].pressure=[]
  })
  assert.equal(await toggle.getAttribute('aria-label'),'Show 1 notification')
  assert(await waiting.isHidden() && await alerts.locator('time').isHidden())
  await poll(page,()=>{fixture.data.pool.machines[0].pressure=['disk']})
  assert.equal(await toggle.getAttribute('aria-label'),'Show all 2 notifications')
  await toggle.click()
  assert(await warning.isVisible())
  for(let n=await alerts.locator('.banner-dismiss').count();n;n--) await alerts.locator('.banner-dismiss').first().press('Enter')
  await poll(page,()=>{fixture.data.pool.id='second'})
  assert.equal(await toggle.getAttribute('aria-label'),'Show all 3 notifications')
  await toggle.press('Enter')
  for(let n=await alerts.locator('.banner-dismiss').count();n;n--) await alerts.locator('.banner-dismiss').first().press('Enter')
  await page.clock.runFor(22000)
  await toggle.press('Enter')
  assert(await alerts.getByText('Time’s up',{exact:true}).isVisible())
  assert(await alerts.getByRole('button',{name:'Remove timer'}).isVisible())
  assert(await waiting.isHidden() && await warning.isHidden())
  await check(page)
  await page.close()
}
async function requests(){
  const page=await open('question',{width:320,start:'home',multiple:true})
  await page.evaluate(()=>window.lumaNavigate('settings'))
  await page.locator('#settings-links').waitFor()
  const banner=page.locator('#handoff-next'),queue=page.locator('dialog.input-queue')
  const notifications=page.locator('[data-notification-control] .banner-toggle')
  assert.match(await banner.textContent(),/2 requests need your input/)
  await notifications.focus()
  await poll(page,()=>{
    fixture.data.linkedMac={id:'peer',online:true,pending:2,accountName:'Linked'}
    fixture.data.pool.machines.push({id:'mac',status:'ready',pressure:['disk']})
  })
  assert(await notifications.evaluate(el=>el===document.activeElement))
  assert.match(await banner.textContent(),/4 requests need your input/)
  assert.equal(await page.locator('#alerts>.alert').count(),2)
  assert.equal(await notifications.getAttribute('aria-expanded'),'false')
  await notifications.press('Enter')
  await banner.press('Enter')
  await queue.getByText('2 requests on linked coordinator').waitFor()
  await poll(page,()=>{delete fixture.data.linkedMac})
  assert.equal(await queue.locator('section button').count(),2)
  await page.keyboard.press('Escape')
  await banner.press('Enter')
  await queue.waitFor()
  assert.equal(await queue.locator('section button').count(),2)
  assert.doesNotMatch(await queue.innerText(),/Private handoff|ephemeral-id/)
  assert(await queue.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[])
  await queue.getByRole('button',{name:/Fixture/}).press('Enter')
  await page.locator('#handoff-answer').waitFor()
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[{op:'status',...ids}])
  assert(await queue.isHidden())
  assert.match(await banner.innerText(),/Agent needs approval/)
  await poll(page,()=>fixture.data.chatSessions.pop())
  assert(await banner.isHidden())
  await poll(page,()=>{fixture.offline=true})
  assert(await queue.isHidden())
  assert(await banner.isHidden())
  await page.close()
}
async function question(){
  const page=await open('question',{width:320})
  const card=page.getByRole('region',{name:'Agent has a question'})
  const field=card.getByRole('textbox',{name:'Your answer'})
  const send=card.getByRole('button',{name:'Send answer'})
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[{op:'status',...ids}])
  assert.equal(await card.locator('#handoff-message').innerText(),'Private handoff <b>details</b> & next steps')
  assert.equal(await card.locator('b,img,a').count(),0)
  assert.match(await card.innerText(),/Agent provider.*passwords.*keys.*codes.*secrets/)
  assert.ok(await page.isEnabled('[data-do=stop-turn]'))
  assert(await page.isHidden('#send'))
  assert(await page.isVisible('#session-stop'))
  assert.ok(await send.isDisabled())
  await page.fill('#input','Keep this draft')
  await field.fill('  ')
  assert.ok(await send.isDisabled())
  await field.fill('A'.repeat(1001))
  assert.equal((await field.inputValue()).length,1000)
  await field.evaluate(el=>{el.value+='A';el.dispatchEvent(new Event('input'))})
  assert.ok(await send.isDisabled())
  await field.fill('private answer')
  await field.press('End')
  await field.press('Enter')
  await field.press('a')
  await field.evaluate(e=>e.setSelectionRange(3,7))
  await poll(page,()=>{fixture.row.agent.serial++;fixture.row.detail='New progress'})
  await poll(page,()=>window.dispatchEvent(new Event('lumaFocus')))
  assert.deepEqual(await field.evaluate(e=>[document.activeElement===e,e.selectionStart,e.selectionEnd]),[true,3,7])
  assert.equal(await page.inputValue('#input'),'Keep this draft')
  assert.equal(await page.evaluate(()=>fixture.requests.length),1)
  assert.equal(await field.inputValue(),'private answer\na')
  await check(page)
  await poll(page,()=>{fixture.offline=true})
  assert.ok(await send.isDisabled())
  assert.ok(await card.getByRole('button',{name:'Decline'}).isDisabled())
  assert.match(await card.innerText(),/Disconnected/)
  await poll(page,()=>{fixture.offline=false})
  assert.equal(await field.inputValue(),'private answer\na')
  assert.deepEqual(await responses(page),[])
  await field.focus()
  await page.keyboard.press('Tab')
  assert.ok(await send.evaluate(e=>document.activeElement===e && getComputedStyle(e).outlineStyle!=='none'))
  await page.keyboard.press('Enter')
  assert.ok(await send.isDisabled())
  await send.evaluate(el=>el.click())
  await poll(page)
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'answer',answer:'private answer\na'}])
  await page.evaluate(()=>fixture.finish())
  await page.clock.runFor(100)
  assert.ok(await send.isHidden())
  await check(page)
  await poll(page,()=>{delete fixture.row.agent.handoff})
  assert.equal(await card.count(),0)
  await page.close()
}
async function review(kind,decline=false){
  const page=await open(kind,{width:320})
  const card=page.locator('#agent-handoff')
  if(kind==='browser'){
    await page.reload()
    await card.waitFor()
    assert.match(await card.innerText(),/visible browser/)
  }
  if(kind!=='question'){
    assert.match(await card.innerText(),/Studio & Office/)
    assert.match(await card.innerText(),/fixture\.invalid/)
    assert.match(await card.innerText(),/Review <img src=x>/)
    assert.equal(await card.locator('img,a').count(),0)
    assert.ok(await page.isHidden('#handoff-answer'))
  }
  assert.deepEqual(await responses(page),[])
  assert.ok(await card.locator('#handoff-takeover').isHidden())
  await check(page)
  const decision=decline?'decline':kind==='approval'?'approve':'continue'
  await card.getByRole('button',{name:decline?'Decline':kind==='approval'?'Approve once':'Continue'}).click()
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision}])
  await page.evaluate(()=>fixture.finish())
  await page.close()
}
async function popupQuestion(){
  const page=await open('question',{width:390,start:'other',popup:true})
  const draft=page.locator('#input'),panel=page.locator('#la-panel')
  await draft.fill('Keep this other chat draft')
  await draft.evaluate(el=>el.setSelectionRange(2,6,'backward'))
  await page.click('.la-launch')
  await panel.locator('.la-chats').click()
  await panel.locator('#la-list').getByRole('button',{name:/Fixture/}).click()
  const transcript=panel.locator('.la-preview')
  await transcript.getByText('Earlier request 0',{exact:true}).waitFor()
  for(let i=0;i<8;i++){
    assert(await transcript.getByText('Earlier request '+i,{exact:true}).isVisible())
    assert(await transcript.getByText('Earlier answer '+i,{exact:true}).isVisible())
  }
  assert(await transcript.getByText('Work on a sample',{exact:true}).isVisible())
  assert.equal(await transcript.getByText('Welcome',{exact:true}).count(),0)
  assert.equal(await transcript.getByRole('button',{name:'Copy answer',exact:true}).count(),8)
  assert(await panel.locator('.la-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  const card=panel.locator('#agent-handoff'),field=card.getByRole('textbox',{name:'Your answer'})
  await field.waitFor()
  assert(await card.evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('#la-panel .la-hero').getBoundingClientRect().bottom-1))
  assert.equal(await page.locator('#agent-handoff').count(),1)
  assert.equal(await card.locator('#handoff-message').innerText(),'Private handoff <b>details</b> & next steps')
  await field.fill('private answer')
  await field.evaluate(el=>el.setSelectionRange(0,7))
  await poll(page,()=>{fixture.row.agent.serial++;fixture.row.detail='New progress'})
  assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd]),
    [true,'private answer',0,7])
  assert.deepEqual(await responses(page),[])
  await check(page)
  await card.getByRole('button',{name:'Send answer'}).press('Enter')
  await page.waitForFunction(()=>!!fixture.finish)
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'answer',answer:'private answer'}])
  await page.evaluate(()=>{delete fixture.row.agent.handoff;fixture.finish()})
  await poll(page)
  assert(await card.isHidden())
  await panel.locator('.la-collapse').click()
  assert(await page.locator('#content').getByText('Welcome',{exact:true}).isVisible())
  assert.deepEqual(await draft.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['Keep this other chat draft',2,6,'backward'])
  await check(page)
  await page.close()
}
async function localConnection(){
  // The running machine is this Mac. A phone-only report can still mean
  // an accessory prompt on the host, but mirroring the same screen cannot help.
  const message='If your iPhone asks whether to trust this computer, review the request there.'
  const page=await open('manual',{width:320,nativeStep:true,message})
  const card=page.locator('#agent-handoff'),retry=card.getByRole('button',{name:'Continue setup'})
  await retry.waitFor()
  assert.match(await card.innerText(),/Mac.*accessory.*iPhone.*trust/is)
  assert(await card.locator('#handoff-screen').isHidden())
  assert.deepEqual(await responses(page),[])
  await check(page)
  await retry.press('Enter')
  await page.waitForFunction(()=>!!fixture.finish)
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'continue'}])
  await page.evaluate(()=>fixture.finish())
  await page.close()
}
async function nativeSteps(){
  const page=await open('manual',{width:320,nativeStep:true})
  const card=page.locator('#agent-handoff'),confirm=card.getByRole('button',{name:'I’ve done this · Continue'})
  await confirm.waitFor()
  await page.keyboard.press('Control+1')
  const attention=page.locator('#chat-library .cl-list [data-state=attention]')
  assert.equal(await attention.getAttribute('data-chat'),ids.chatId)
  assert.doesNotMatch(await attention.textContent(),/iPhone/)
  await attention.click()
  await confirm.waitFor()
  await page.reload()
  await confirm.waitFor()
  assert.match(await card.innerText(),/iPhone.*Studio.*check again.*no new access/s)
  assert(await card.locator('#handoff-screen').isHidden())
  assert(await card.locator('#handoff-answer').isHidden())
  await check(page)
  await confirm.press('Enter')
  await page.waitForFunction(()=>!!fixture.finish)
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'continue'}])
  await poll(page,()=>{
    fixture.finish()
    const marker={kind:'approval',id:'native-approval'}
    fixture.row.agent.handoff=marker
    Object.assign(fixture.handoff,marker,{message:'Review the installation.',action:'Install <app> on '+ 'a'.repeat(450)})
  })
  const approve=card.getByRole('button',{name:'Approve once'})
  await approve.waitFor()
  assert.equal(await card.locator('dd').last().textContent(),'Install <app> on '+ 'a'.repeat(450))
  assert.equal(await card.locator('app').count(),0)
  await check(page)
  await page.evaluate(()=>{fixture.handoff.action='Changed'})
  await approve.click()
  await card.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
  assert.equal((await responses(page)).length,1)
  await page.close()
}
async function localButtonReviews(){
  const review=(options={})=>open('approval',{nativeStep:true,width:320,localButton:{},...options})
  const confirm=page=>page.locator('#handoff-confirm')
  const posted=page=>page.evaluate(()=>fixture.posted)
  const handoffId='4cc12d95-7d01-4823-a3d4-a1622a4f41d6'
  const action='Click “Next” in Calendar'
  const page=await review()
  const button=page.getByRole('button',{name:'Review on Mac'})
  await button.waitFor()
  assert(await button.evaluate(el=>el.hasAttribute('data-luma-app-task')))
  assert.match(await page.innerText('#handoff-facts'),/Click “Next” in Calendar/)
  await button.evaluate(el=>el.click())
  assert.deepEqual(await posted(page),[])
  await button.press('Enter')
  assert.equal(await page.evaluate(()=>fixture.duringGesture),1)
  assert.deepEqual(await posted(page),[{op:'goal',chatId:handoffId,handoffId,text:action,
    providerRevision:'02a7bb98-3bd6-442d-84c8-d3957d675d93'}])
  await page.evaluate(()=>fixture.emit('failed','another request'))
  await poll(page)
  assert(await confirm(page).isDisabled())
  assert(await page.isEnabled('#handoff-decline'))
  await page.evaluate(()=>fixture.emit('complete'))
  await poll(page,()=>{delete fixture.row.agent.handoff})
  await page.locator('#agent-handoff').waitFor({state:'hidden'})
  await page.evaluate(()=>fixture.emit('failed'))
  assert.equal((await posted(page)).length,1)
  assert.deepEqual(await responses(page),[])
  await check(page)
  await page.close()

  const changed=await review()
  await changed.getByRole('button',{name:'Review on Mac'}).waitFor()
  await poll(changed,()=>{fixture.row.agent.handoff.id=crypto.randomUUID()})
  await changed.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
  assert(await confirm(changed).isHidden())
  assert.deepEqual(await posted(changed),[])
  assert.deepEqual(await responses(changed),[])
  await changed.close()

  for(const stage of ['failed','stopped','unavailable']){
    const fallback=await review({noBridge:stage==='unavailable'})
    if(stage!=='unavailable'){
      await fallback.getByRole('button',{name:'Review on Mac'}).click()
      await fallback.evaluate(stage=>fixture.emit(stage),stage)
    }
    const done=fallback.getByRole('button',{name:'I’ve done this · Continue'})
    await done.waitFor()
    assert(!(await done.evaluate(el=>el.hasAttribute('data-luma-app-task'))))
    assert.deepEqual(await responses(fallback),[])
    await check(fallback)
    if(stage==='stopped') await fallback.evaluate(()=>{fixture.handoff.action='Changed'})
    await done.click()
    if(stage==='stopped'){
      await fallback.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
      assert.deepEqual(await responses(fallback),[])
    }else{
      await fallback.waitForFunction(()=>!!fixture.finish)
      assert.deepEqual(await responses(fallback),[{op:'respond',...ids,handoffId,decision:'continue'}])
      await fallback.evaluate(()=>fixture.finish())
    }
    assert.equal((await posted(fallback)).length,stage==='unavailable'?0:1)
    await fallback.close()
  }
  for(const localButton of [{machineId:'other'},{action:'Different button'},{extra:true},
    {localButton:{application:'Calendar',label:'Next',extra:true}},{localButton:{application:[],label:'Next'}}]){
    const invalid=await review({localButton})
    await invalid.locator('#handoff-status').filter({hasText:'changed'}).waitFor()
    assert(await confirm(invalid).isHidden())
    assert.deepEqual(await posted(invalid),[])
    assert.deepEqual(await responses(invalid),[])
    await invalid.close()
  }
}
async function manualFollowUps(){
  const openManual=()=>open('manual',{width:320,nativeStep:true,followUps:true})
  const message='Can you check what is connected?'
  const delivered=async(page,manual=true)=>{
    await page.waitForFunction(()=>fixture.asks.length)
    await poll(page)
    await poll(page)
    const asks=await page.evaluate(()=>fixture.asks)
    assert.equal(asks.length,1)
    const [request]=asks
    assert.equal(request.chatId,ids.chatId)
    assert.notEqual(request.turnId,ids.turnId)
    assert.equal(request.target,'mac')
    assert.equal(request.text,message)
    assert.equal(request.steer,manual)
    assert.equal(request.previousTurnId,manual?ids.turnId:undefined)
    assert.equal(request.previousHandoffId,manual?'ephemeral-id':undefined)
    assert.match(request.context,/Work on a sample/)
    if(!manual) assert.match(request.context,/Original answer/)
    assert.deepEqual(await responses(page),[])
    assert.deepEqual(await page.evaluate(()=>fixture.requests.filter(r=>r.op==='stop')),[])
    assert(await page.isHidden('#queued-follow-up'))
    await check(page)
  }
  const now=await openManual()
  await now.fill('#input',message)
  await now.getByRole('button',{name:'Send follow-up'}).click()
  await delivered(now)
  await now.getByText('Follow-up received.',{exact:true}).waitFor()
  await now.close()

  // A message queued during execution can meet a manual pause later.
  const later=await openManual()
  await poll(later,()=>{delete fixture.row.agent.handoff})
  await later.fill('#input',message)
  await later.press('#input','Enter')
  await later.locator('#queued-follow-up').filter({hasText:message}).waitFor()
  await later.keyboard.press('Control+1')
  await later.locator('#chat-library').waitFor()
  await poll(later,()=>{fixture.row.agent.handoff={id:fixture.handoff.id,kind:'manual'}})
  await delivered(later)
  await later.close()

  // An approval still needs an explicit decision. Wait for the real receipt.
  const review=await open('approval',{followUps:true})
  await review.fill('#input',message)
  await review.press('#input','Enter')
  await poll(review)
  assert.deepEqual(await responses(review),[])
  assert.deepEqual(await review.evaluate(()=>fixture.asks),[])
  await poll(review,()=>{
    delete fixture.row.agent.handoff
    fixture.row.state='complete'
  })
  await poll(review) // Let the exact receipt and its deferred history write arrive.
  await delivered(review,false)
  await review.close()

  for(const conflict of [false,true]){
    const stale=await openManual()
    await stale.locator('#handoff-confirm').waitFor()
    await stale.evaluate(conflict=>{
      fixture.conflict=conflict
      if(!conflict) fixture.onRead=()=>{
        fixture.row.agent.handoff.id='new-request'
        fixture.handoff.id='new-request'
      }
    },conflict)
    await stale.fill('#input',message)
    await stale.press('#input','Enter')
    await poll(stale)
    await poll(stale)
    await stale.waitForFunction(text=>document.querySelector('#input').value===text,message)
    assert.equal(await stale.inputValue('#input'),message)
    assert(await stale.isVisible('#handoff-confirm'))
    assert.doesNotMatch(await stale.innerText('#content'),/Sending…/)
    assert.equal(await stale.evaluate(()=>fixture.asks.length),conflict?1:0)
    assert.deepEqual(await responses(stale),[])
    await check(stale)
    await stale.close()
  }
  const live=await open('manual',{watch:true,nativeStep:true,followUps:true})
  await live.fill('#input',message)
  await live.evaluate(()=>fixture.push(2,{id:fixture.handoff.id,kind:'manual'}))
  await live.getByRole('button',{name:'Send follow-up'}).waitFor()
  await poll(live)
  await live.evaluate(()=>fixture.push(3))
  await live.getByRole('button',{name:'Queue follow-up'}).waitFor()
  assert.deepEqual(await live.evaluate(()=>fixture.asks),[])
  await check(live)
  await live.close()
}
async function planningTab(){
  const page=await open('approval',{width:320,watch:true})
  const take=page.locator('#session-takeover'),bar=page.locator('#session-bar')
  const id='7a20bdcf-6f6f-4ffe-befe-7a5ea6827cd9'
  assert.ok(await take.isHidden())
  await page.evaluate(id=>fixture.push(2,undefined,{id,tab:'b158'}),id)
  await take.waitFor()
  await poll(page)
  await take.evaluate(el=>window.staleTab=el.onclick)
  await take.hover()
  await page.mouse.down()
  await page.evaluate(()=>fixture.push(3,undefined,{id:'13a09dbd-fe7d-4902-a5d5-17d8a19f5fe5',tab:'b587'}))
  await page.waitForFunction(()=>document.querySelector('#session-takeover').onclick!==window.staleTab)
  await page.mouse.up()
  assert.deepEqual(await responses(page),[])
  await page.clock.runFor(750)
  await page.evaluate(()=>fixture.push(4))
  await take.waitFor({state:'hidden'})
  await poll(page,()=>{
    fixture.row.agent.serial=5
    fixture.row.agent.browserControl={id:'11a09dbd-fe7d-4902-a5d5-17d8a19f5fe5',tab:'b1997'}
    fixture.row.agent.canPause=true
  })
  await take.waitFor()
  await page.evaluate(()=>window.staleTab())
  assert.deepEqual(await responses(page),[])
  await page.click('#composer .la-more')
  assert.ok(await page.locator('#session-pause').isVisible())
  await page.keyboard.press('Escape')
  assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  await page.fill('#input','Preserved')
  await take.press('Enter')
  assert.deepEqual(await responses(page),[{op:'respond',...ids,decision:'takeover',handoffId:'11a09dbd-fe7d-4902-a5d5-17d8a19f5fe5'}])
  await poll(page,()=>fixture.finish())
  assert.ok(await take.isHidden())
  await poll(page,()=>{
    fixture.row.agent.browserControl={id:'22a09dbd-fe7d-4902-a5d5-17d8a19f5fe5',tab:'b2000'}
    fixture.row.agent.handoff={id:'back',kind:'browser'}
    Object.assign(fixture.handoff,fixture.row.agent.handoff,{liveTab:'b2000'})
  })
  await page.getByRole('button',{name:'Hand back to agent',exact:true}).waitFor()
  assert.ok(await take.isHidden())
  assert.equal(await page.inputValue('#input'),'Preserved')
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/browserControl|b1997|7a20bdcf|11a09dbd|22a09dbd/)
  await check(page)
  await page.close()
}
async function backgroundBrowser(){
  const address='https://example.com/guide'
  const first=await open('approval',{background:true,openAddress:address})
  await first.getByRole('button',{name:'Open in Desktops'}).click()
  const chooser=first.getByRole('dialog',{name:'Desktops'})
  assert.equal(await chooser.getByRole('textbox',{name:'Page to open on this desktop'}).inputValue(),address)
  assert.deepEqual(await responses(first),[])
  await chooser.getByRole('button',{name:'Back to chat'}).click()
  await first.getByRole('button',{name:'Open in Luma'}).click()
  await first.waitForFunction(()=>!!fixture.finish)
  assert.deepEqual(await responses(first),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'approve'}])
  await first.close()
  const page=await open('approval',{background:true,liveTab:'b3',width:320})
  const browse=page.locator('[data-chat-remote=browsers]')
  assert.equal(await page.evaluate(()=>fixture.requests.filter(r=>r.op==='browserPreview').length),0)
  await browse.click()
  await page.click('.br-transcript summary')
  await page.waitForSelector('.br-list button')
  assert.equal(await page.locator('.br-frame').count(),0)
  assert.equal(await page.evaluate(()=>fixture.requests.filter(r=>r.op==='browserPreview').length),1)
  assert.equal(await page.locator('.br-copy img').count(),0)
  assert.equal(await page.locator('.br-list button').count(),1)
  await check(page)
  await page.click('.br-list button')
  assert.equal((await responses(page)).length,0)
  await page.clock.fastForward(31000)
  await page.getByText('Preview expired.',{exact:false}).waitFor()
  assert.equal(await page.locator('.br-commit').count(),0)
  await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    fixture.frame=canvas.toDataURL('image/jpeg').split(',')[1]
  })
  await page.click('.br-preview')
  await page.waitForSelector('.br-frame img')
  await page.waitForSelector('.br-mark.br-target')
  await page.clock.fastForward(31000)
  await page.getByText('Preview expired.',{exact:false}).waitFor()
  assert(await page.locator('.br-frame img').isVisible())
  assert.equal(await page.locator('.br-mark,.br-list button').count(),0)
  await page.click('.br-preview')
  await page.waitForSelector('.br-mark.br-target')
  await page.click('.br-transcript summary')
  await page.click('.br-list button')
  await page.click('.br-commit')
  await page.waitForFunction(()=>!!fixture.finish)
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'click',
    previewId:'3001bf1b-8edd-46d9-a86c-abe74b7c77a1',controlId:'d52bbb9a-3b7a-4e36-acaf-06e026581999'}])
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/3001bf1b|d52bbb9a|Another view/)
  await page.close()
}
async function interactiveBackground(){
  const page=await open('approval',{background:true,interactive:true,liveTab:'b4',width:320})
  const card=page.locator('#agent-handoff'),surface=page.locator('#chat-browser-review .br-surface')
  const operations=()=>page.evaluate(()=>fixture.requests.filter(r=>r.op==='browserSurface'))
  await card.getByRole('button',{name:'Take over tab'}).click()
  await page.waitForFunction(()=>!!fixture.finish)
  const take={op:'respond',...ids,handoffId:'ephemeral-id',decision:'takeover'}
  assert.deepEqual(await responses(page),[take])
  assert.deepEqual(await operations(),[])
  await poll(page,()=>{
    fixture.finish()
    const marker={kind:'browser',id:'public-tab'}
    fixture.row.agent.handoff=marker
    Object.assign(fixture.handoff,marker)
    delete fixture.handoff.canPreview
  })
  const view={op:'browserSurface',...ids,handoffId:'public-tab'}
  const inspect={...view,input:{op:'inspect'}}
  assert.deepEqual(await operations(),[],'The tab waits for the user to open the viewer')
  await page.locator('[data-chat-remote=browsers]').click()
  await surface.locator('.bs-controls summary').click()
  await surface.getByRole('button',{name:/View results/}).click()
  await surface.getByRole('button',{name:'Click once',exact:true}).waitFor()
  assert.deepEqual(await operations(),[inspect])
  await check(page)
  await surface.getByRole('button',{name:'Click once',exact:true}).press('Enter')
  await surface.locator('.bs-transcript summary').click()
  await surface.getByText('Updated public view',{exact:true}).waitFor()
  assert.deepEqual(await operations(),[inspect,{...view,input:{op:'click',
    viewId:'b642c5ee-1b29-47db-be48-bb7434538fd8',ref:'bfc7b1ed-8834-4757-947d-a07462056a76'}}])
  assert.deepEqual(await responses(page),[take])
  await page.locator('#chat-browser-review').getByRole('button',{name:'Hand back to agent',exact:true}).click()
  await page.locator('#chat-remote-dialog').waitFor({state:'hidden'})
  await card.locator('#handoff-status').filter({hasText:'Sending your response'}).waitFor()
  assert.deepEqual(await responses(page),[take,{...take,handoffId:'public-tab',decision:'continue'}])
  assert.equal(await surface.locator('.bs-text').count(),0)
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/Updated public view|bfc7b1ed|b642c5ee/)
  await page.close()
}
async function liveBrowser(){
  const page=await open('approval',{liveTab:'b95308176',width:320})
  const card=page.locator('#agent-handoff'),take=card.getByRole('button',{name:'Take over tab'})
  const approve=card.getByRole('button',{name:'Approve once'})
  await take.waitFor()
  assert.ok(await approve.isEnabled())
  assert.match(await card.innerText(),/Luma Browser.*Studio & Office.*take over the same tab/s)
  assert.equal(await card.locator('a').count(),0)
  await check(page)
  await page.fill('#input','Keep this draft')
  await approve.focus()
  await page.keyboard.press('Tab')
  assert.ok(await take.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Enter')
  await take.evaluate(el=>el.click())
  await card.locator('#handoff-status').filter({hasText:'Sending your response'}).waitFor()
  const expected={op:'respond',...ids,handoffId:'ephemeral-id',decision:'takeover'}
  assert.deepEqual(await responses(page),[expected])
  await poll(page,()=>{
    fixture.finish()
    const next={kind:'browser',id:'handback'}
    fixture.row.agent.handoff=next
    Object.assign(fixture.handoff,next)
  })
  const back=card.getByRole('button',{name:'Hand back to agent',exact:true})
  await back.waitFor()
  assert.ok(await take.isHidden())
  assert.match(await card.innerText(),/Your turn in Luma Browser.*same tab.*signed-in details.*AI provider.*[Dd]ecline/s)
  assert.equal(await card.locator('a,textarea:visible').count(),0)
  await check(page)
  await back.press('Enter')
  await card.locator('#handoff-status').filter({hasText:'Sending your response'}).waitFor()
  assert.deepEqual(await responses(page),[expected,{...expected,handoffId:'handback',decision:'continue'}])
  assert.equal(await page.inputValue('#input'),'Keep this draft')
  assert.ok(!await page.evaluate(()=>JSON.stringify(localStorage).includes('b95308176')))
  await page.close()

  const changed=await open('approval',{liveTab:'b1'})
  await changed.evaluate(()=>{fixture.handoff.liveTab='b2'})
  await changed.click('#handoff-takeover')
  await changed.locator('#handoff-retry').waitFor()
  assert.deepEqual(await responses(changed),[])
  await changed.click('#handoff-retry')
  await changed.click('#handoff-confirm')
  await changed.locator('#handoff-status').filter({hasText:'Sending your response'}).waitFor()
  assert.deepEqual(await responses(changed),[{...expected,decision:'approve'}])
  await changed.close()
  for(const [kind,options] of [['browser',{liveTab:'b01'}],['question',{liveTab:'b1'}],
      ['browser',{liveTab:'b1',website:'https://example.com/'}]]){
    const invalid=await open(kind,options)
    assert.ok(await invalid.isHidden('#handoff-confirm'))
    assert.ok(await invalid.isHidden('#handoff-takeover'))
    assert.equal(await invalid.locator('#agent-handoff a').count(),0)
    assert.deepEqual(await responses(invalid),[])
    await invalid.close()
  }
}
async function privateStep(){
  const website='https://example.com/trail/caf%C3%A9'
  const page=await open('browser',{website,width:320})
  const link=page.getByRole('link',{name:'Open site',exact:true})
  const done=page.getByRole('button',{name:'Hand back to Agent'})
  await link.waitFor()
  assert.deepEqual(await link.evaluate(el=>[el.href,el.target,el.rel]),[website,'_blank','noopener noreferrer'])
  assert.match(await page.innerText('#handoff-hint'),/your own browser.*cannot see.*passwords or codes.*only when ready/)
  assert.ok((await page.innerText('#agent-handoff')).includes(website))
  await check(page)
  assert.deepEqual(await page.evaluate(()=>fixture.activations),[])
  await link.evaluate(el=>el.click())
  await link.focus()
  await page.keyboard.press('Enter')
  await link.click()
  assert.deepEqual(await page.evaluate(()=>fixture.activations),[[false,true],[true,false],[true,true]])
  assert.deepEqual(await responses(page),[])
  assert.equal(page.context().pages().length,1)
  await poll(page,()=>{fixture.offline=true})
  assert.equal(await link.count(),0)
  assert.ok(await done.isDisabled())
  await poll(page,()=>{fixture.offline=false})
  await link.waitFor()
  await done.click()
  assert.equal(await link.count(),0)
  await done.evaluate(el=>el.click())
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'continue'}])
  await page.evaluate(()=>fixture.finish())
  await page.clock.runFor(100)
  await check(page)
  await page.close()

  const changed=await open('browser',{website})
  await changed.locator('#handoff-open-site').waitFor()
  await poll(changed,()=>{fixture.offline=true})
  await poll(changed,()=>{fixture.handoff.website='https://example.com/other';fixture.offline=false})
  await changed.locator('#handoff-status').filter({hasText:/changed/}).waitFor()
  assert.match(await changed.innerText('#handoff-status'),/changed/)
  assert.equal(await changed.locator('#handoff-open-site').count(),0)
  assert.ok(await changed.isHidden('#handoff-confirm'))
  assert.deepEqual(await responses(changed),[])
  await check(changed)
  await changed.close()

  const site=await open('browser',{website})
  await site.clock.resume()
  for(const colorScheme of ['light','dark']){
    await site.emulateMedia({colorScheme})
    assert.deepEqual(await site.evaluate(async()=>(await axe.run('#agent-handoff')).violations.map(v=>v.id)),[])
  }
  await site.close()
}
async function computer(){
  const page=await open('computer',{width:320,start:'home',mobile:true})
  assert.equal(await page.innerText('.handoff-jump [role=status]'),'Your turn on a device')
  await page.evaluate(()=>window.lumaNavigate('settings'))
  await page.locator('#settings-links [data-do=activity]').click()
  const queued=page.locator('#work-panel [data-handoff][data-kind=computer]')
  await queued.waitFor()
  assert.match(await queued.innerText(),/Pocket & Office/)
  assert.doesNotMatch(await queued.innerText(),/Private handoff|Agent receives only/)
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[])
  await queued.focus()
  await page.keyboard.press('Enter')
  const card=page.getByRole('region',{name:'Your turn on Pocket & Office'})
  await card.waitFor()
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[{op:'status',...ids}])
  assert.equal(await page.evaluate(()=>document.activeElement.id),'agent-handoff')
  assert.match(await card.innerText(),/Private handoff <b>details<\/b>/)
  assert.match(await card.innerText(),/Agent receives only your choice/)
  assert.match(await card.innerText(),/does not share your screen.*Sign in only on the device.*passwords and codes/)
  assert.equal(await card.locator('b,img,a').count(),0)
  assert.equal(await card.getByRole('textbox').count(),0)
  assert.equal(await card.getByRole('button').count(),2)
  assert.equal(await page.context().pages().length,1)
  await check(page)
  const draft=page.locator('#input'),resume=card.getByRole('button',{name:'Hand back to Agent'})
  await draft.fill('Keep this draft')
  await resume.focus()
  await poll(page,()=>{fixture.row.agent.serial++})
  assert.ok(await resume.evaluate(el=>document.activeElement===el))
  await poll(page,()=>{fixture.offline=true})
  assert.ok(await resume.isDisabled())
  assert.ok(await card.getByRole('button',{name:'Decline'}).isDisabled())
  await poll(page,()=>{fixture.offline=false})
  assert.deepEqual(await responses(page),[])
  await resume.focus()
  await page.keyboard.press('Enter')
  assert.ok(await resume.isDisabled())
  await resume.evaluate(el=>el.click())
  assert.deepEqual(await responses(page),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'continue'}])
  await page.evaluate(()=>fixture.finish())
  await page.getByText('Response received. Waiting for Agent…').waitFor()
  assert.equal(await draft.inputValue(),'Keep this draft')
  assert.ok(await page.locator('#handoff-confirm').isHidden())
  await check(page)
  await page.close()

  const declined=await open('computer')
  const review=declined.getByRole('region',{name:'Your turn on Studio'})
  await review.waitFor()
  await declined.clock.resume()
  assert.deepEqual(await declined.evaluate(async()=>(await axe.run('#agent-handoff')).violations.map(v=>v.id)),[])
  await review.getByRole('button',{name:'Decline'}).click()
  assert.deepEqual(await responses(declined),[{op:'respond',...ids,handoffId:'ephemeral-id',decision:'decline'}])
  await declined.evaluate(()=>fixture.finish())
  await check(declined)
  await declined.close()
}
async function staleComputer(){
  const page=await open('computer')
  await page.locator('#handoff-confirm').waitFor()
  await poll(page,()=>{fixture.offline=true})
  await poll(page,()=>{fixture.original={...fixture.handoff};fixture.handoff.machineId='mobile';fixture.offline=false})
  const retry=page.locator('#handoff-retry')
  for(const patch of [{canRequestScreen:true},{machine:''},{action:''},{origin:'https://example.com'},
    {website:'https://example.com/'},{mismatch:{target:'other'}},{mismatch:{requestedTarget:'other'}}]){
    await retry.waitFor()
    assert.ok(await page.isHidden('#handoff-confirm'))
    await page.evaluate(({mismatch,...change})=>{
      fixture.mismatch=mismatch
      Object.assign(fixture.handoff,{origin:undefined,website:undefined},fixture.original,change)
    },patch)
    await retry.click()
  }
  await retry.waitFor()
  assert.ok(await page.isHidden('#handoff-confirm'))
  assert.deepEqual(await responses(page),[])
  await check(page)
  await page.close()

  const stale=await open('computer',{hold:true})
  await poll(stale,()=>{fixture.data.agent.canConfigure=false})
  await stale.evaluate(()=>{fixture.release();fixture.hold=false})
  await stale.clock.runFor(50)
  assert.equal(await stale.locator('#agent-handoff').count(),0)
  await poll(stale,()=>{fixture.data.agent.canConfigure=true})
  await stale.locator('#handoff-confirm').waitFor()
  await poll(stale,()=>{fixture.data.devices[0].shared=true})
  assert.equal(await stale.locator('#agent-handoff').count(),0)
  assert.deepEqual(await responses(stale),[])
  await check(stale)
  await stale.close()
}
async function invalidSites(){
  const page=await open('browser',{website:'https://different.example.com/'})
  for(const website of [
    'http://example.com/','https://example.com:443/','https://example.com:9443/','https://user@example.com/',
    'https://example.com/?','https://example.com/#','https://example.com/foo?abc=1','https://example.com/foo#bar',
    'https://127.0.0.1/','https://app.local/','https://local/','https://agent.ts.net/','https://localhost/',
    'https://example.com/foo%2Fbar','https://example.com/../','https://example.com/%00','https://example.com/login',
    'https://example.com/'+'a-'.repeat(250)
  ]){
    await page.locator('#handoff-retry').waitFor()
    assert.equal(await page.locator('#agent-handoff a').count(),0)
    await page.evaluate(website=>Object.assign(fixture.handoff,{website,origin:new URL(website).origin}),website)
    await page.click('#handoff-retry')
  }
  await page.locator('#handoff-retry').waitFor()
  assert.equal(await page.locator('#agent-handoff a').count(),0)
  assert.ok(await page.isHidden('#handoff-confirm'))
  assert.deepEqual(await responses(page),[])
  await check(page)
  await page.close()
  for(const options of [{kind:'approval'},{mismatch:{turnId:'other'}},{member:true}]){
    const denied=await open(options.kind||'browser',{website:'https://example.com/',...options})
    assert.ok(await denied.isHidden('#handoff-confirm'))
    assert.equal(await denied.locator('#handoff-open-site').count(),0)
    await denied.close()
  }
}
async function stale(){
  for(const options of [{mismatch:{turnId:'other'}},{mismatch:{chatId:'other'}},{mismatch:{self:'other'}},{missing:true},{member:true}]){
    const page=await open('approval',options)
    assert.ok(await page.isHidden('#handoff-confirm'))
    assert.doesNotMatch(await page.innerText('#content'),/Private handoff/)
    if(options.member) assert.equal(await page.evaluate(()=>fixture.requests.length),0)
    assert.deepEqual(await responses(page),[])
    await page.close()
  }
  const page=await open('question',{hold:true})
  await poll(page,()=>{fixture.row.agent.handoff={id:'different',kind:'approval'};fixture.hold=false})
  await page.evaluate(()=>fixture.release())
  await page.clock.runFor(60)
  assert.doesNotMatch(await page.innerText('#content'),/Private handoff/)
  assert.deepEqual(await responses(page),[])
  await page.close()
  const late=await open('question',{hold:true})
  await late.click('aside [data-do=chats]')
  await late.click('.cl-list [data-chat=other]')
  await late.evaluate(()=>fixture.release())
  await late.clock.runFor(50)
  assert.ok(await late.isHidden('#agent-handoff'))
  assert.doesNotMatch(await late.innerText('#content'),/Private handoff/)
  await check(late)
  await late.close()
  const revoked=await open('question')
  await revoked.fill('#handoff-answer','private answer')
  await poll(revoked,()=>{fixture.data.account={id:'another',role:'member'}})
  assert.equal(await revoked.locator('#agent-handoff').count(),0)
  assert.deepEqual(await responses(revoked),[])
  await check(revoked)
  await revoked.close()
}
async function watch(){
  const page=await open('approval',{watch:true})
  assert.equal(await page.locator('#agent-handoff').count(),0)
  await page.evaluate(()=>fixture.push(2,{id:'ephemeral-id',kind:'approval'}))
  await page.locator('#handoff-confirm').waitFor()
  await poll(page) // The state read is older than the watch.
  assert.equal(await page.locator('#agent-handoff').count(),1)
  await page.evaluate(()=>fixture.push(3))
  await page.clock.runFor(50)
  assert.equal(await page.locator('#agent-handoff').count(),0)
  await check(page)
  await page.close()
}
async function failure(){
  const page=await open('question',{fail:true})
  await page.fill('#handoff-answer','private answer')
  await page.click('#handoff-confirm')
  await poll(page)
  assert.match(await page.innerText('#handoff-status'),/uncertain/)
  assert.ok(await page.isDisabled('#handoff-confirm'))
  assert.equal((await responses(page)).length,1)
  await page.click('#handoff-retry')
  assert.equal(await page.inputValue('#handoff-answer'),'private answer')
  assert.equal((await responses(page)).length,1)
  await page.evaluate(()=>{fixture.fail=false;fixture.conflict=true})
  await page.click('#handoff-confirm')
  await poll(page)
  assert.ok(await page.isHidden('#handoff-confirm'))
  assert.equal((await responses(page)).length,2)
  await poll(page,()=>{fixture.data.account={id:'another',role:'member'}})
  assert.equal(await page.locator('#agent-handoff').count(),0)
  await check(page)
  await page.close()
}
try{
  await popupQuestion()
  await localConnection()
  await nativeSteps()
  await localButtonReviews()
  await manualFollowUps()
  await priority('other')
  await priority('home')
  await dismissNotifications()
  await requests()
  await question()
  await review('approval')
  await review('browser')
  await planningTab()
  await backgroundBrowser()
  await interactiveBackground()
  await liveBrowser()
  await privateStep()
  await computer()
  await staleComputer()
  await invalidSites()
  for(const kind of ['approval','question','browser']) await review(kind,true)
  await stale()
  await watch()
  await failure()
  const page=await open('question')
  await page.clock.resume()
  assert.deepEqual(await page.evaluate(async()=>(await axe.run('#agent-handoff')).violations.map(v=>v.id)),[])
  await page.click('[data-do=stop-turn]')
  await page.locator('#agent-handoff').waitFor({state:'detached'})
  assert.deepEqual(await responses(page),[])
  assert.deepEqual(errors,[])
  console.log('PASS Desktop Agent handoff cards · popup history, draft isolation, owner scope, watch, questions, approvals, browser, live tab takeover and handback, manual device steps, decline, stop, stale and offline, keyboard and 320 px')
}finally{await browser.close()}

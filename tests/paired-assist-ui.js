// Intercepted desktops and encrypted fixture only. No native helper, real
// display, model, OS permissions, or actual keyboard input to a computer.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {portalFixture} from './portal-outbound-ui.js'
import {site} from '../hub/cloud.js'
import {withKey} from './dashboard-key.js'

const origin='http://127.0.0.1:19392'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
const width=320
const action=(page,name)=>page.locator('[data-do="assist-'+name+'"]')
async function desktop(platform,manual=false,peerPlatform='windows'){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width,height:770}})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname==='/'?'index.html':url.pathname.slice(1)
    if(url.origin===origin && /^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name))
      return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
    errors.push('Unexpected request')
    return route.abort()
  })
  await page.addInitScript(({platform,manual,peerPlatform})=>{
    const here={id:'mac',name:'Home',platform,accountId:'owner',online:true,capabilities:['note']}
    const remote={...here,id:'desk',name:'Desk & Studio',platform:peerPlatform}
    const target={...remote,canRequest:true,namedButtons:true,automation:true}
    const a={available:true,hostAvailable:true,hostPlatform:platform,automation:true,upstream:{enabled:false},targets:[target],accounts:[]}
    const state={self:'mac',account:{id:'owner',name:'Alex',role:'owner'},profile:{},assistance:a,
      linkedMac:{accountName:'My studio',online:true},jobs:[],timers:[],goals:[],schedules:[],notes:[],clips:[],
      accounts:[{name:'Alex',id:'owner'}],managedDevices:[],shares:[],addresses:[],chatSessions:[],
      agent:{enabled:true,canConfigure:true,name:'Fixture',tools:[]},devices:[here,remote],pool:{machines:[{id:'desk',status:'ready'}],offers:[],reserve:{}}}
    const f=window.fixture={a,state,calls:[],unexpected:[],indicator:[]}
    if(platform==='macos'){
      f.permissionRequests=[]
      window.webkit={messageHandlers:{
        lumaAssist:{postMessage:note=>f.indicator.push(note.active)},
        lumaPermissions:{postMessage:action=>f.permissionRequests.push(action)}
      }}
    }
    if(manual){
      state.chatSessions.push({state:'running',chatId:'thread',turnId:'one',target:'desk',accountId:'owner',self:'mac',
        agent:{provider:'Fixture',steps:[],files:[],serial:1,handoff:{id:'ephemeral',kind:typeof manual==='string'?'manual':'computer'}}})
      localStorage.chats=JSON.stringify([{id:'thread',title:'Fixture',target:'desk',agentMode:true,
        items:[{text:'Organize a note',turnId:'one',phase:'running',target:'desk'}]}])
      history.replaceState({chat:'thread'},'',location.pathname)
    }
    const canvas=document.createElement('canvas')
    canvas.width=320
    canvas.height=180
    const image=canvas.toDataURL('image/jpeg')
    f.incoming=()=>a.session={id:'offer',hosting:true,target:'mac',sender:'peer',name:'Viewer',account:'Alex',active:false,until:Date.now()+60000}
    f.approve=()=>Object.assign(a.session,{active:true,agent:true,automation:true})
    window.fetch=async(path,init)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'fixture'})
      if(path==='/v1/state') return Response.json(state)
      const body=JSON.parse(init.body||'{}')
      if(path==='/v1/sessions' && body.op==='respond' && manual){
        f.decision=body.decision
        f.response=body
        const agent=state.chatSessions[0].agent
        delete agent.handoff
        agent.serial++
        return Response.json({ok:true})
      }
      if(path==='/v1/sessions' && body.op==='status' && manual){
        const session=structuredClone(state.chatSessions[0])
        if(session.agent.handoff) Object.assign(session.agent.handoff,{machineId:'desk',machine:remote.name},
          typeof manual==='string'?{nativeStep:true,message:manual}:
            {message:'Review the layout',action:'Keep personal information off screen.',canRequestScreen:true})
        return Response.json({session})
      }
      if(path!=='/v1/assist'){
        f.unexpected.push(path)
        throw Error('Unexpected operation')
      }
      f.calls.push(body)
      switch(body.op){
        case 'upstream':a.upstream.enabled=body.allow;break
        case 'terminalAccess':a.upstream.terminalDirect=body.allow;break
        case 'approve':Object.assign(a.session,{active:true,agent:body.agent,automation:body.automation});break
        case 'heartbeat':return Response.json({ok:true})
        case 'request':a.session={id:'view',target:body.target,hosting:false,sender:'mac',until:Date.now()+60000,active:false};break
        case 'frame':return Response.json({image,work:a.session.work})
        case 'plan':return Response.json({plan:'plan',steps:['Scroll down']})
        case 'discard':return Response.json({ok:true})
        case 'goal':case 'takeover':case 'resumeGoal':case 'stopGoal':
          a.session.work={stage:body.op==='takeover'?'waiting':body.op==='stopGoal'?'stopped':'running',
            chatId:body.chatId,application:'Calendar',steps:1,detail:'Check <sample>',...(body.vision?{vision:true}:{})}
          return Response.json({ok:true,work:a.session.work})
        case 'stop':a.session=null;break
        default:f.unexpected.push(body.op)
      }
      return Response.json(a)
    }
  },{platform,manual,peerPlatform})
  await withKey(page,'fixture')
  await page.goto(origin)
  await page.locator('#target:not(:empty)').waitFor()
  return page
}
const refresh=page=>page.evaluate(()=>window.dispatchEvent(new Event('focus')))
async function fit(page){
  const bad=await page.evaluate(()=>['html','#live-assist','#live-work','#session-bar','#composer','#chat-session','#agent-handoff']
    .map(s=>document.querySelector(s)).filter(el=>el?.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.tagName))
  assert.deepEqual(bad,[])
}
async function done(page){
  await fit(page)
  const [stored,unexpected]=await page.evaluate(()=>[JSON.stringify({...localStorage,...sessionStorage}),fixture.unexpected])
  assert.doesNotMatch(stored,/week view|Check <sample>|Review the layout/)
  assert.deepEqual(unexpected,[])
  await page.close()
}
async function mascot(page,bar,mood){
  if(bar!=='#live-work'){
    assert.equal(await page.locator(bar+' .run-luma').count(),0)
    bar='.la-launch'
  }
  const face=page.locator(bar+'[data-mood='+mood+'] .run-luma[aria-hidden=true]')
  await face.waitFor()
  assert.equal(await face.evaluate(el=>el.getAnimations({subtree:true}).length),0)
  await page.emulateMedia({reducedMotion:'no-preference'})
  assert(await face.evaluate(el=>el.getAnimations({subtree:true}).length>0))
  await page.emulateMedia({reducedMotion:'reduce'})
}
const viewer=page=>page.locator('#chat-remote-dialog[open]')
async function openDesktop(page){
  if(!await viewer(page).isVisible()) await page.locator('[data-chat-remote=desktops]').click()
  await viewer(page).waitFor()
  await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
}
async function back(page){
  if(await viewer(page).isVisible()) await viewer(page).locator('.cr-back').click()
  await viewer(page).waitFor({state:'detached'})
}
async function task(page){
  await openDesktop(page)
  const btn=name=>action(page,name)
  await btn('task').press('Enter')
  const goal=page.locator('#live-goal')
  await goal.waitFor()
  assert.match(await page.locator('dialog[open]:has(#live-goal)').innerText(),/AI provider.*visible control labels.*text fields/s)
  if(await page.isChecked('#live-save-chat')) await page.uncheck('#live-save-chat')
  await goal.fill('Switch to week view')
  await btn('goal').press('Enter')
  await btn('takeover').waitFor()
  await mascot(page,'#live-work','working')
  assert(await btn('type').isDisabled())
  assert(await page.isDisabled('#live-key'))
  assert.match(await page.innerText('#live-work'),/Check <sample>/)
  assert.equal(await page.locator('#live-work sample').count(),0)
  await fit(page)
  await btn('takeover').press('Enter')
  await btn('resumeGoal').waitFor()
  assert(await btn('type').isEnabled())
  await btn('resumeGoal').press('Enter')
  await btn('takeover').waitFor()
  await btn('stopGoal').press('Enter')
  await btn('task').waitFor()
  await page.locator('#live-work').filter({hasText:'Stopped'}).waitFor()
  await fit(page)
}
// Exercise the save callback separately from the desktop and encrypted
// transcript adapters, including a delayed first write and a rejected update.
async function sharedTask(){
  const page=await browser.newPage({offline:true,serviceWorkers:'block'})
  page.setDefaultTimeout(4500)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===origin+'/') return route.fulfill({contentType:'text/html',body:'<main><header></header></main><dialog></dialog>'})
    if(url===origin+'/assist.js') return route.fulfill({path:'web/assist.js'})
    return route.abort()
  })
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {assistancePanel}=await import('/assist.js')
    const session={id:'demo',sender:'owner',active:true,agent:true,automation:true,until:Date.now()+60000}
    const image=document.createElement('canvas').toDataURL('image/jpeg')
    const f=window.fixture={writes:[],operations:[],opened:[]}
    const dialog=document.querySelector('dialog')
    const panel=assistancePanel({
      state:()=>({self:'owner',assistance:{session,canRequest:true,available:true}}),
      $:s=>document.querySelector(s),chatId:()=>'approved',icon:()=>'',esc:String,
      button:(op,name,_,id)=>'<button data-do="'+op+'" data-id="'+id+'">'+name+'</button>',
      modal:(_,html)=>{dialog.innerHTML=html;dialog.showModal()},close:()=>dialog.close(),
      toast:message=>{f.message=message},refresh:()=>{},
      api:async(_,request)=>{
        if(request.op==='frame') return {image,work:session.work}
        f.operations.push(request.op)
        session.work={chatId:request.chatId,stage:request.op==='takeover'?'waiting':request.op==='stopGoal'?'stopped':'running',
          steps:1,application:'Calendar',detail:'Checked',controls:['Private label'],image}
        return {ok:true,work:session.work}
      },
      canSaveScreenChat:()=>!f.busy,
      screenChat:async value=>{
        f.writes.push(value)
        if(f.writes.length===1) await new Promise(resolve=>{f.release=resolve})
        if(f.writes.length===2) throw Error()
      },
      openScreenChat:id=>{f.opened.push(id)}
    })
    document.addEventListener('click',({target})=>panel.command(target.dataset.do,target.dataset.id))
    panel.status()
  })
  await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth)
  await action(page,'task').click()
  assert(!await page.isChecked('#live-save-chat'))
  await page.check('#live-save-chat')
  await page.fill('#live-goal','Show the month')
  // History becomes unavailable while the dialog is open. Do not start
  // the task without the requested save.
  await page.evaluate(()=>{fixture.busy=true})
  await action(page,'goal').click()
  await page.locator('#live-save-hint').waitFor()
  assert(await page.isDisabled('#live-save-chat'))
  assert.equal(await page.inputValue('#live-goal'),'Show the month')
  assert.deepEqual(await page.evaluate(()=>fixture.operations),[])
  await page.evaluate(()=>{fixture.busy=false;document.querySelector('dialog').close()})
  await action(page,'task').click()
  await page.fill('#live-goal','Show the month')
  await page.check('#live-save-chat')
  await action(page,'goal').click()
  await action(page,'takeover').click()
  await action(page,'resumeGoal').waitFor()
  assert.equal(await page.evaluate(()=>fixture.writes.length),1)
  await page.evaluate(()=>fixture.release())
  await action(page,'save-chat').click()
  await action(page,'open-chat').click()
  await action(page,'resumeGoal').click()
  await action(page,'stopGoal').click()
  await page.waitForFunction(()=>fixture.writes.at(-1)?.stage==='stopped')
  const {operations,writes,opened}=await page.evaluate(()=>fixture)
  assert.deepEqual(operations,['goal','takeover','resumeGoal','stopGoal'])
  assert.notEqual(writes[0].chatId,'approved')
  assert.deepEqual(opened,[writes[0].chatId])
  assert.deepEqual(writes.map(w=>w.stage),['running','waiting','waiting','running','stopped'])
  assert.equal(new Set(writes.map(w=>w.taskId)).size,1)
  assert(writes.every(w=>w.taskId && w.chatId===opened[0] && w.text==='Show the month' && w.target==='mac' &&
    !Object.hasOwn(w,'controls') && !Object.hasOwn(w,'detail') && !Object.hasOwn(w,'image')))
  await page.close()
}
try{
  await sharedTask()
  {
    const page=await desktop('macos')
    const dialog=page.locator('#dialog[open]')
    const remember=dialog.locator('[data-do=mac-full-control]')
    await page.evaluate(()=>fixture.incoming())
    await refresh(page)
    await action(page,'review').click()
    assert.equal(await action(page,'approve').innerText(),'Share screen')
    assert.equal(await remember.count(),0)
    await page.keyboard.press('Escape')
    await page.evaluate(()=>Object.assign(fixture.incoming(),{id:'owner-offer',canRemember:true}))
    await refresh(page)
    await page.locator('[data-do=assist-review][data-id=owner-offer]').click()
    assert.equal(await action(page,'approve').innerText(),'Share once')
    assert.equal(await remember.innerText(),'Connect and remember…')
    await remember.click()
    await dialog.waitFor({state:'hidden'})
    assert.deepEqual(await page.evaluate(()=>fixture.permissionRequests),['fullControl'])
    assert.deepEqual(await page.evaluate(()=>fixture.calls),[],'Opening native permissions must not approve a session')
    await done(page)
  }
  {
    const page=await desktop('linux')
    await page.setViewportSize({width:1110,height:740})
    await page.evaluate(()=>{fixture.a.upstream.terminalAvailable=true})
    await refresh(page)
    await page.keyboard.press('Control+,')
    await page.locator('#settings-links [data-do=pool]').click()
    await action(page,'terminal-access').filter({hasText:'Off'}).click()
    assert.match(await page.innerText('#dialog'),/Commands run as your desktop user/)
    await action(page,'terminal-on').click()
    await action(page,'terminal-access').filter({hasText:'Allowed'}).waitFor()
    await page.evaluate(()=>{fixture.state.linkedMac.online=false})
    await refresh(page)
    await action(page,'terminal-access').click()
    await action(page,'terminal-off').click()
    await action(page,'terminal-access').filter({hasText:'Off'}).waitFor()
    assert.deepEqual(await page.evaluate(()=>fixture.calls),[
      {op:'terminalAccess',allow:true},{op:'terminalAccess',allow:false}
    ])
    assert.equal(await page.evaluate(()=>fixture.a.upstream.enabled),false)
    await page.close()
  }
  for(const platform of ['windows','linux']){
    const page=await desktop(platform)
    await page.setViewportSize({width:1110,height:740})
    await page.keyboard.press('Control+,')
    await page.locator('#settings-links [data-do=pool]').click()
    await action(page,'upstream').click()
    await action(page,'connect').click()
    await action(page,'upstream').filter({hasText:'Ask each time'}).waitFor()
    await page.evaluate(()=>{fixture.state.linkedMac.online=false;fixture.incoming()})
    await refresh(page)
    await action(page,'review').click()
    assert(await action(page,'upstream').isEnabled()) // Always permit local revocation, even offline.
    assert.match(await page.innerText('#dialog'),/system picker/)
    assert(!await page.isChecked('#allow-agent') && !await page.isChecked('#allow-automation'))
    if(platform==='windows') await page.check('#allow-automation')
    await action(page,'approve').click()
    await page.waitForFunction(()=>fixture.calls.some(d=>d.op==='heartbeat'))
    assert.deepEqual(await page.evaluate(()=>fixture.calls.filter(d=>d.op!=='heartbeat')),[
      {op:'upstream',allow:true},{op:'approve',id:'offer',agent:platform==='windows',automation:platform==='windows'}])
    await action(page,'stop').filter({hasText:'Stop'}).click()
    await action(page,'upstream').click()
    await action(page,'disconnect').click()
    await page.waitForFunction(()=>fixture.calls.some(d=>d.op==='upstream' && d.allow===false))
    await action(page,'upstream').locator('b').filter({hasText:'Off'}).waitFor()
    assert(await action(page,'upstream').isDisabled())
    await done(page)
  }
  // Start from the composer. A closed viewer stays connected and receipts
  // can continue arriving without sending display pixels to chat history.
  const picker=await desktop('macos')
  await picker.evaluate(()=>window.lumaNavigate('new'))
  const launcher=picker.locator('[data-chat-remote=desktops]')
  await launcher.click()
  const desk=viewer(picker).locator('li').filter({hasText:'Desk & Studio'})
  await desk.getByRole('button',{name:'Request control'}).click()
  await desk.getByRole('button',{name:'Cancel request'}).waitFor()
  await picker.evaluate(()=>Object.assign(fixture.approve(),{vision:true,visionName:'Selected provider'}))
  await refresh(picker)
  await openDesktop(picker)
  await fit(picker)
  await action(picker,'task').click()
  assert(await picker.isChecked('#live-save-chat'))
  assert(!await picker.isChecked('#live-vision'))
  await picker.fill('#live-goal','Click “Next”')
  assert(await picker.isDisabled('#live-vision'))
  await picker.fill('#live-goal','Show the next tab')
  await picker.getByRole('checkbox',{name:/Share desktop screenshots with Selected provider/}).check()
  await action(picker,'goal').click()
  await action(picker,'open-chat').waitFor()
  await picker.keyboard.press('Escape')
  await viewer(picker).waitFor({state:'detached'})
  await launcher.filter({hasText:'Screenshots on'}).waitFor()
  assert.equal(await picker.locator('#live-frame[src]').count(),0)
  await picker.evaluate(()=>Object.assign(fixture.a.session.work,{stage:'complete',vision:undefined,result:'Tab selected'}))
  await refresh(picker)
  await picker.locator('#content').getByText('Calendar · Complete · 1 step · Tab selected',{exact:true}).waitFor()
  await launcher.filter({hasText:'Use desktops'}).waitFor()
  await openDesktop(picker)
  await action(picker,'task').click()
  assert(await picker.isChecked('#live-save-chat'))
  assert(!await picker.isChecked('#live-vision'))
  await picker.fill('#live-goal','Show today')
  await action(picker,'goal').click()
  await action(picker,'open-chat').waitFor()
  await action(picker,'stopGoal').click()
  await back(picker)
  const retained=await picker.evaluate(()=>JSON.parse(localStorage.chats))
  assert.equal(retained.length,1)
  assert.deepEqual(retained[0].items.map(i=>i.text),['Show the next tab','Show today'])
  assert.doesNotMatch(JSON.stringify(retained),/base64|Check <sample>/)
  const gestures=await picker.evaluate(()=>fixture.calls.filter(d=>!['heartbeat','frame'].includes(d.op)))
  assert.deepEqual(gestures.map(d=>d.op),['request','goal','goal','stopGoal'])
  assert.equal(gestures[1].vision,true)
  assert.equal(gestures[2].vision,undefined)
  await done(picker)

  const trusted=await desktop('macos')
  await trusted.evaluate(()=>{
    Object.assign(fixture.a.targets[0],{trusted:true,blocked:'locked'})
    window.lumaNavigate('new')
  })
  await refresh(trusted)
  await trusted.locator('#target').click()
  await trusted.locator('#target-menu button').filter({hasText:'Desk & Studio'}).click()
  assert.deepEqual(await trusted.evaluate(()=>fixture.calls),[])
  await trusted.locator('[data-chat-remote=desktops]').click()
  const trustedDesk=viewer(trusted).locator('li').filter({hasText:'Desk & Studio'})
  await trustedDesk.getByText(/locked desktop.*Unlock/i).waitFor()
  assert.equal(await trustedDesk.getByRole('button',{name:'Connect',exact:true}).count(),0)
  assert.deepEqual(await trusted.evaluate(()=>fixture.calls),[])
  await back(trusted)
  await trusted.evaluate(()=>delete fixture.a.targets[0].blocked)
  await refresh(trusted)
  await trusted.locator('[data-chat-remote=desktops]').click()
  await trusted.waitForFunction(()=>fixture.calls.some(call=>call.op==='request'))
  assert.deepEqual(await trusted.evaluate(()=>fixture.calls[0]),{op:'request',target:'desk',trustedOnly:true})
  await done(trusted)

  const p=await desktop('macos')
  assert(await p.isHidden('#request-peer-screen'))
  const originalMachine=await p.innerText('#target')
  await p.fill('#input','Keep this draft')
  await fit(p)
  await p.evaluate(()=>window.lumaNavigate('pool'))
  const poolControl=p.locator('[data-do=advanced-screen][data-id=desk]')
  await poolControl.filter({hasText:'Request control'}).waitFor()
  await p.evaluate(()=>{fixture.a.targets[0].trusted=true})
  await refresh(p)
  await poolControl.filter({hasText:'Connect'}).waitFor()
  await p.evaluate(()=>{fixture.a.targets[0].trusted=false})
  await refresh(p)
  await poolControl.filter({hasText:'Request control'}).press('Enter')
  await p.getByText(/Waiting for approval/).waitFor()
  await p.evaluate(()=>fixture.approve())
  await refresh(p)
  await openDesktop(p)
  await back(p)
  await p.evaluate(()=>window.dispatchEvent(new Event('lumaStopAssist')))
  await p.evaluate(()=>window.lumaNavigate('home'))
  assert.equal(await p.inputValue('#input'),'')
  assert.notEqual(await p.innerText('#target'),originalMachine)
  await p.fill('#input','Click “Next”')
  await p.evaluate(()=>{fixture.a.session.id='another-screen'})
  await refresh(p)
  await p.waitForFunction(()=>document.querySelector('.live-bar [data-do="assist-stop"]')?.dataset.id==='another-screen')
  await p.click('#send')
  assert.equal(await p.inputValue('#input'),'Click “Next”')
  assert(!await p.evaluate(()=>fixture.calls.some(c=>c.op==='plan')))
  await p.fill('#input','')
  await p.evaluate(()=>{fixture.a.session.id='view'})
  await refresh(p)
  await openDesktop(p)
  await p.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320 && document.querySelector('.live-bar [data-do="assist-stop"]')?.dataset.id==='view')
  await back(p)
  await p.fill('#input','Click “Compose”')
  await p.click('#send')
  await action(p,'discard').click()
  await p.waitForFunction(()=>fixture.calls.some(d=>d.op==='discard'))
  assert.deepEqual(await p.evaluate(()=>fixture.calls.filter(d=>d.op==='plan').map(d=>d.text)),['Click “Compose”'])
  await p.evaluate(()=>{fixture.calls=fixture.calls.filter(d=>!['plan','discard'].includes(d.op))})
  await back(p)
  await p.fill('#input','Agent: scroll down')
  await p.click('#send')
  await action(p,'discard').click()
  await task(p)
  const calls=await p.evaluate(()=>fixture.calls.filter(d=>!['frame','heartbeat'].includes(d.op)))
  assert.deepEqual(calls.map(d=>d.op),['request','plan','discard','goal','takeover','resumeGoal','stopGoal'])
  assert(calls.every(c=>c.target==='desk'))
  assert(calls[1].chatId && calls[1].chatId===calls[2].chatId && calls[1].chatId!==calls[3].chatId)
  assert(calls.slice(3).every(c=>c.chatId===calls[3].chatId && c.id==='view'))
  assert.deepEqual(await p.evaluate(()=>fixture.indicator),[])
  await p.evaluate(()=>{fixture.a.targets=[]})
  await refresh(p)
  await p.locator('#live-frame').waitFor({state:'detached'})
  await back(p)
  await action(p,'stop').click()
  await p.waitForFunction(()=>document.querySelector('#input').value==='Keep this draft')
  assert.equal(await p.innerText('#target'),originalMachine)
  await done(p)
  // The deep link is navigation only. The machine must independently
  // approve the request before it can send a frame or allow an app task.
  const remotes=await desktop('macos')
  await remotes.evaluate(()=>window.lumaNavigate('desktops'))
  const cards=remotes.locator('#desktops')
  const machine=cards.locator('li').filter({hasText:'Desk & Studio'})
  await machine.waitFor()
  assert.equal(new URL(remotes.url()).pathname,'/remotes/desktops')
  assert.deepEqual(await remotes.evaluate(()=>fixture.calls),[])
  assert(await cards.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await machine.getByRole('button',{name:'Request control'}).click()
  await machine.getByRole('button',{name:'Cancel request'}).waitFor()
  assert.equal(await remotes.locator('#live-frame').count(),0)
  await remotes.evaluate(()=>fixture.approve())
  await refresh(remotes)
  await remotes.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
  await remotes.evaluate(()=>window.lumaNavigate('chats'))
  await remotes.waitForFunction(()=>fixture.calls.some(d=>d.op==='heartbeat' && d.id==='view' && d.target==='desk'))
  assert.equal(await remotes.locator('#live-frame[src]').count(),0)
  await remotes.evaluate(()=>window.lumaNavigate('desktops'))
  await remotes.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
  await machine.getByRole('button',{name:'View screen'}).click()
  await remotes.locator('#live-assist.expanded').waitFor()
  await action(remotes,'zoom').click()
  await action(remotes,'task').click()
  await remotes.getByRole('checkbox',{name:'Save task, app name and progress in a new chat'}).waitFor()
  assert.equal(await remotes.isChecked('#live-save-chat'),false)
  await remotes.check('#live-save-chat')
  await remotes.fill('#live-goal','Open the month')
  await action(remotes,'goal').click()
  await action(remotes,'open-chat').click()
  await remotes.locator('#content').getByText('Open the month',{exact:true}).first().waitFor()
  await openDesktop(remotes)
  await action(remotes,'takeover').click()
  await action(remotes,'resumeGoal').click()
  await action(remotes,'stopGoal').click()
  await back(remotes)
  await remotes.locator('#content').getByText('Calendar · Stopped · 1 step',{exact:true}).waitFor()
  await remotes.evaluate(()=>{
    const chatId=fixture.a.session.work.chatId
    fixture.state.chatSessions=[{state:'running',chatId,turnId:crypto.randomUUID(),target:'desk',accountId:'owner',self:'mac'}]
  })
  await refresh(remotes)
  await remotes.locator('#session-stop').waitFor()
  await remotes.fill('#input','Keep the first task draft')
  await remotes.evaluate(()=>window.lumaNavigate('desktops'))
  await action(remotes,'task').click()
  await remotes.getByRole('checkbox',{name:'Save task, app name and progress in a new chat'}).check()
  assert.doesNotMatch(await remotes.innerText('dialog[open]'),/Open the month/)
  await remotes.fill('#live-goal','Switch to the next week')
  await action(remotes,'goal').click()
  await action(remotes,'open-chat').click()
  await remotes.locator('#content').getByText('Switch to the next week',{exact:true}).first().waitFor()
  assert.doesNotMatch(await remotes.innerText('#content'),/Open the month/)
  assert.equal(await remotes.inputValue('#input'),'')
  await openDesktop(remotes)
  await action(remotes,'stopGoal').click()
  await back(remotes)
  await remotes.locator('#content').getByText('Calendar · Stopped · 1 step',{exact:true}).waitFor()
  const threads=await remotes.evaluate(()=>JSON.parse(localStorage.chats))
  assert.equal(threads.length,2)
  assert.deepEqual(threads.map(c=>c.items[0].text),['Switch to the next week','Open the month'])
  assert.notEqual(threads[0].id,threads[1].id)
  await remotes.evaluate(()=>window.lumaNavigate('desktops'))
  await machine.getByRole('button',{name:'Stop sharing'}).click()
  await remotes.locator('#live-frame').waitFor({state:'detached'})
  const operations=await remotes.evaluate(()=>fixture.calls.filter(d=>!['frame','heartbeat'].includes(d.op)))
  assert.deepEqual(operations.map(d=>d.op),['request','goal','takeover','resumeGoal','stopGoal','goal','stopGoal','stop'])
  assert(operations.every(c=>c.target==='desk'))
  assert(operations.slice(1,5).every(c=>c.chatId===threads[1].id && c.id==='view'))
  assert(operations.slice(5,7).every(c=>c.chatId===threads[0].id && c.id==='view'))
  await remotes.evaluate(()=>window.lumaNavigate('chats'))
  await remotes.locator('#chat-library .cl-list [data-chat="'+threads[1].id+'"]').click()
  assert.equal(await remotes.inputValue('#input'),'Keep the first task draft')
  await done(remotes)
  // A paired Mac can show a connection prompt before the iPhone does.
  // Opening its desktop must leave the exact step pending for the user.
  const phoneStep='If your iPhone asks whether to trust this computer, review the request there.'
  const native=await desktop('macos',phoneStep,'macos')
  await native.locator('#handoff-request').filter({hasText:'Request desktop access'}).waitFor()
  assert.match(await native.innerText('#agent-handoff'),/Mac.*accessory.*iPhone.*trust/is)
  const recheck=native.getByRole('button',{name:'Continue setup'})
  await recheck.waitFor()
  await fit(native)
  await native.evaluate(()=>{fixture.a.targets[0].trusted=true})
  await refresh(native)
  await native.locator('#handoff-request').filter({hasText:'Open desktop'}).waitFor()
  assert.deepEqual(await native.evaluate(()=>fixture.calls),[])
  await native.locator('#handoff-request').press('Enter')
  await native.locator('#handoff-stop').waitFor()
  assert.deepEqual(await native.evaluate(()=>fixture.calls[0]),{op:'request',target:'desk',handoffId:'ephemeral'})
  await native.evaluate(()=>{fixture.approve();fixture.a.session.manual=true})
  await refresh(native)
  await native.locator('#agent-handoff').getByRole('button',{name:'View screen'}).press('Enter')
  await viewer(native).waitFor()
  await openDesktop(native)
  assert.equal(await native.evaluate(()=>fixture.decision),undefined)
  assert(await action(native,'task').isHidden())
  await back(native)
  await native.fill('#input','Click “Next”')
  await native.locator('#session-queue').press('Enter')
  assert(!await native.evaluate(()=>fixture.calls.some(c=>c.op==='plan')))
  assert.equal(await native.inputValue('#input'),'Click “Next”')
  await native.fill('#input','')
  await recheck.press('Enter')
  await native.waitForFunction(()=>fixture.decision==='continue')
  assert.deepEqual(await native.evaluate(()=>fixture.response),{op:'respond',chatId:'thread',turnId:'one',handoffId:'ephemeral',decision:'continue'})
  await openDesktop(native)
  await native.locator('.live-bar [data-do="assist-stop"]').click()
  await done(native)
  // Only a Mac host gets the extra Mac guidance. The viewer is on macOS
  // in both cases, so this also catches use of the viewer's own platform.
  const phone=await desktop('macos',phoneStep)
  await phone.locator('#handoff-confirm:enabled').waitFor()
  assert.equal(await phone.innerText('#handoff-message'),phoneStep)
  assert(await phone.isHidden('#handoff-request'))
  assert.deepEqual(await phone.evaluate(()=>fixture.calls),[])
  await done(phone)

  const manual=await desktop('macos',true)
  await mascot(manual,'#session-bar','handback')
  await manual.locator('#handoff-request').filter({hasText:'Request screen'}).waitFor()
  await manual.evaluate(()=>{fixture.a.targets[0].trusted=true})
  await refresh(manual)
  await manual.locator('#handoff-request').filter({hasText:'Connect'}).waitFor()
  assert.doesNotMatch(await manual.innerText('#handoff-screen-note'),/must approve/)
  await manual.locator('#handoff-request').press('Enter')
  await manual.locator('#handoff-stop').waitFor()
  await manual.evaluate(()=>{fixture.a.session.connecting=true})
  await refresh(manual)
  await manual.locator('#handoff-screen-note').filter({hasText:'Connecting to the desktop'}).waitFor()
  assert(await manual.isDisabled('#handoff-confirm'))
  await manual.evaluate(()=>fixture.approve())
  await refresh(manual)
  await openDesktop(manual)
  await manual.getByText(/Agent steps are off/).waitFor()
  assert(await action(manual,'task').isHidden())
  await back(manual)
  // Older coordinators must still require Stop. An explicit manual-only
  // grant can be handed back while the same person continues watching.
  assert(await manual.isDisabled('#handoff-confirm'))
  await manual.evaluate(()=>{fixture.a.session.manual=true})
  await refresh(manual)
  await manual.locator('#handoff-confirm:enabled').waitFor()
  await manual.locator('#handoff-confirm').press('Enter')
  await manual.waitForFunction(()=>fixture.decision==='continue')
  await manual.locator('#handoff-request').waitFor({state:'hidden'})
  await openDesktop(manual)
  assert(await action(manual,'task').isHidden())
  await manual.locator('.live-bar [data-do="assist-stop"]').press('Enter')
  await manual.locator('#live-frame').waitFor({state:'detached'})
  assert.deepEqual(await manual.evaluate(()=>fixture.calls.filter(d=>!['frame','heartbeat'].includes(d.op)).map(d=>d.op)),['request','stop'])
  await done(manual)
  assert.deepEqual(errors,[])
}finally{await browser.close()}

await portalFixture(async({page,cloud,desk,web,chatId,turnId,open,settled,refresh,history})=>{
  const handle=cloud.handle.bind(cloud)
  const screen={id:desk.id,name:'Desk PC',platform:'windows',canRequest:true,namedButtons:true,automation:true}
  const a={available:true,canRequest:false,targets:[screen]}
  const calls=[]
  const turn={chatId,turnId,target:desk.id,state:'running',updatedAt:new Date().toISOString(),detail:'You have control',
    agent:{steps:[],provider:'Fixture',serial:1,handoff:{kind:'computer',id:'manual'}}}
  let manual=false,decision
  const image=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=320
    canvas.height=180
    return canvas.toDataURL('image/jpeg')
  })
  cloud.handle=async(self,request,signal)=>{
    if(request.op==='state'){
      const snapshot=await handle(self,request,signal)
      snapshot.devices.find(d=>d.id===desk.id).online=true
      snapshot.assistance=a
      if(manual){
        snapshot.agent={...snapshot.agent,enabled:true,canConfigure:true}
        snapshot.chatSessions=[turn]
      }
      return snapshot
    }
    if(request.op==='sessions' && request.data.op==='respond' && manual){
      decision=request.data.decision
      delete turn.agent.handoff
      turn.agent.serial++
      return {ok:true}
    }
    if(request.op==='sessions' && request.data.op==='status' && manual){
      const session=structuredClone(turn)
      if(session.agent.handoff) Object.assign(session.agent.handoff,{message:'Review the layout',machineId:desk.id,machine:screen.name,
        action:'Keep personal details off screen.',canRequestScreen:true})
      return {session}
    }
    if(request.op!=='assist') return handle(self,request,signal)
    const body=request.data
    calls.push(body)
    if(body.op==='request'){
      a.session={id:manual?'manual-view':body.trustedOnly?'trusted-view':'view',target:desk.id,active:!manual,connecting:manual,agent:true,sender:web.id,automation:true,until:Date.now()+60000}
      return a
    }
    if(body.op==='frame') return {image,work:a.session.work}
    if(body.op==='heartbeat') return {ok:true}
    if(body.op==='plan') return {plan:'plan',steps:['Scroll down']}
    if(body.op==='discard') return {ok:true}
    if(body.op==='stop'){a.session=null;return {ok:true}}
    a.session.work={stage:body.op==='takeover'?'waiting':body.op==='stopGoal'?'stopped':'running',
      detail:'Check <sample>',steps:2,chatId:body.chatId}
    return {ok:true,work:a.session.work}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const saved=history().revision
  await page.selectOption('#target','mac')
  await page.setViewportSize({width,height:740})
  await page.fill('#text','Existing draft')
  assert.equal(await page.locator('#screen-access,#request-screen').count(),0)
  await page.evaluate(()=>location.hash='machines')
  const poolControl=page.locator('[data-screen-target="'+desk.id+'"]')
  await poolControl.filter({hasText:'Request control'}).waitFor()
  screen.trusted=true
  await refresh()
  await poolControl.filter({hasText:'Connect'}).waitFor()
  assert.match(await poolControl.getAttribute('title'),/without another approval/)
  screen.trusted=false
  await refresh()
  await poolControl.filter({hasText:'Request control'}).press('Enter')
  await viewer(page).waitFor()
  await openDesktop(page)
  await back(page)
  assert.equal(await page.inputValue('#target'),desk.id)
  assert.equal(await page.inputValue('#text'),'')
  assert.doesNotMatch(await page.innerText('#transcript'),/Organize a note/)
  await page.fill('#text','Click the Compose button')
  await page.click('#send')
  await action(page,'discard').click()
  for(let i=0;i<100 && !calls.some(c=>c.op==='discard');i++) await page.waitForTimeout(20)
  assert.deepEqual(calls.filter(c=>c.op==='plan').map(c=>c.text),['Click “Compose”'])
  assert(calls.some(c=>c.op==='discard'))
  calls.splice(0,calls.length,...calls.filter(d=>!['plan','discard'].includes(d.op)))
  await back(page)
  await page.fill('#text','Agent: scroll down')
  await page.click('#send')
  await action(page,'discard').click()
  await task(page)
  const taskThread=calls.find(c=>c.op==='goal').chatId
  const planThread=calls.find(c=>c.op==='plan').chatId
  assert(planThread && taskThread && new Set([planThread,taskThread,chatId]).size===3)
  assert(calls.every(c=>c.target===desk.id && (!c.chatId || c.chatId===(['plan','discard'].includes(c.op)?planThread:taskThread))))
  assert.deepEqual(calls.filter(c=>!['frame','heartbeat'].includes(c.op)).map(c=>c.op),['request','plan','discard','goal','takeover','resumeGoal','stopGoal'])
  screen.canRequest=false
  await refresh()
  await page.locator('#live-frame').waitFor({state:'detached'})
  await back(page)
  await open(chatId)
  assert.equal(await page.inputValue('#text'),'Existing draft')
  assert.equal(await page.inputValue('#target'),'mac')
  screen.canRequest=true
  a.session={id:'stale-viewer',target:desk.id,sender:web.id,active:true,until:Date.now()+60000}
  await page.goto(site+'/workspace/remotes/desktops')
  await settled()
  const reconnect=page.locator('#desktops').getByRole('button',{name:'Reconnect',exact:true})
  await reconnect.waitFor()
  assert.equal(await page.locator('#live-frame').count(),0)
  const beforeReconnect=calls.length
  await reconnect.click()
  await page.locator('#desktops').getByRole('button',{name:'View screen',exact:true}).waitFor()
  assert.deepEqual(calls.slice(beforeReconnect).filter(c=>['stop','request'].includes(c.op)).map(c=>[c.op,c.id,c.target]),[
    ['stop','stale-viewer',desk.id],['request',undefined,desk.id]
  ])
  await page.locator('#desktops').getByRole('button',{name:'Stop sharing',exact:true}).click()
  await page.locator('#desktops').getByRole('button',{name:'Request control',exact:true}).waitFor()
  await open(chatId)
  screen.trusted=true
  await refresh()
  await page.selectOption('#target',desk.id)
  screen.blocked='locked'
  await refresh()
  const beforeTrusted=calls.length
  await page.locator('[data-chat-remote=desktops]').click()
  const lockedDesktop=viewer(page).locator('li').filter({hasText:/locked desktop.*Unlock/i})
  await lockedDesktop.waitFor()
  assert.equal(await lockedDesktop.getByRole('button',{name:'Connect',exact:true}).count(),0)
  assert.equal(calls.slice(beforeTrusted).filter(c=>c.op==='request').length,0)
  await back(page)
  delete screen.blocked
  await refresh()
  await page.locator('[data-chat-remote=desktops]').click()
  await viewer(page).waitFor()
  await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
  assert.deepEqual(calls.slice(beforeTrusted).find(c=>c.op==='request'),{op:'request',target:desk.id,trustedOnly:true})
  await page.locator('.live-bar [data-do="assist-stop"]').press('Enter')
  await page.locator('#live-frame').waitFor({state:'detached'})
  await back(page)
  screen.trusted=false
  await open(chatId)
  a.session=null
  screen.canRequest=true
  manual=true
  await refresh()
  await page.selectOption('#target',desk.id)
  await mascot(page,'#chat-session','handback')
  await page.locator('#handoff-request').filter({hasText:'Request screen'}).waitFor()
  screen.trusted=true
  await refresh()
  await page.locator('#handoff-request').filter({hasText:'Connect'}).waitFor()
  assert.doesNotMatch(await page.innerText('#agent-handoff'),/must approve/)
  await page.locator('#handoff-request').press('Enter')
  await page.locator('#agent-handoff').filter({hasText:'Connecting to the desktop'}).waitFor()
  Object.assign(a.session,{connecting:false,active:true})
  await refresh()
  await openDesktop(page)
  await page.locator('#live-feedback').filter({hasText:'Agent steps are off'}).waitFor()
  assert(await action(page,'task').isHidden())
  await back(page)
  assert(await page.locator('#handoff-confirm').isDisabled())
  a.session.manual=true
  await refresh()
  await page.locator('#handoff-confirm:enabled').waitFor()
  await page.locator('#handoff-confirm').press('Enter')
  // The request button is already hidden while sharing. The card disappears
  // after the coordinator receives Continue and clears the handoff marker.
  await page.locator('#agent-handoff').waitFor({state:'hidden'})
  await settled()
  assert.equal(decision,'continue')
  await openDesktop(page)
  assert(await action(page,'task').isHidden())
  const starts=calls.filter(c=>c.op==='request').length
  await viewer(page).locator('.cr-back').focus()

  await page.evaluate(()=>location.hash='machines')
  await poolControl.filter({hasText:'View screen'}).waitFor()
  assert.equal(await viewer(page).count(),0,'A hidden viewer must release its keyboard focus trap')
  for(let i=0;i<80 && !calls.some(c=>c.op==='heartbeat');i++) await page.waitForTimeout(50)
  assert(calls.some(c=>c.op==='heartbeat' && c.target===desk.id && c.id===a.session.id))
  assert.equal(await page.locator('#live-frame[src]').count(),0)
  await poolControl.press('Enter')
  await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
  assert(await viewer(page).locator('.cr-back').isVisible())
  assert.equal(calls.filter(c=>c.op==='request').length,starts)
  await page.locator('.live-bar [data-do="assist-stop"]').press('Enter')
  await page.locator('#live-frame').waitFor({state:'detached'})
  await fit(page)
  assert.equal(history().revision,saved)
  assert(!await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('week view')))
})
console.log('PASS Paired screens · Windows and Linux consent, linked requests, manual handoff, desktop and portal app tasks, host heartbeat, revocation and 320px')

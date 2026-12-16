// Intercepted desktops and encrypted fixture only. No native helper, real
// display, model, OS permissions, or actual keyboard input to a computer.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {portalFixture} from './portal-outbound-ui.js'
import {site} from '../hub/cloud.js'

const origin='http://127.0.0.1:19392'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
const width=320
const action=(page,name)=>page.locator('[data-do="assist-'+name+'"]')
async function desktop(platform,manual=false){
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
  await page.addInitScript(({platform,manual})=>{
    sessionStorage.setItem('luma','fixture')
    const here={id:'mac',name:'Home',platform,accountId:'owner',online:true,capabilities:['note']}
    const remote={...here,id:'desk',name:'Desk & Studio',platform:'windows'}
    const target={...remote,canRequest:true,namedButtons:true,automation:true}
    const a={available:true,hostAvailable:true,hostPlatform:platform,automation:true,upstream:{enabled:false},targets:[target],accounts:[]}
    const state={self:'mac',account:{id:'owner',name:'Alex',role:'owner'},profile:{},assistance:a,
      linkedMac:{accountName:'My studio',online:true},jobs:[],timers:[],goals:[],schedules:[],notes:[],clips:[],
      accounts:[{name:'Alex',id:'owner'}],managedDevices:[],shares:[],addresses:[],chatSessions:[],
      agent:{enabled:true,canConfigure:true,name:'Fixture',tools:[]},devices:[here,remote],pool:{machines:[{id:'desk',status:'ready'}],offers:[],reserve:{}}}
    const f=window.fixture={a,state,calls:[],unexpected:[],indicator:[]}
    if(platform==='macos') window.webkit={messageHandlers:{lumaAssist:{postMessage:note=>f.indicator.push(note.active)}}}
    if(manual){
      state.chatSessions.push({state:'running',chatId:'thread',turnId:'one',target:'desk',accountId:'owner',self:'mac',
        agent:{provider:'Fixture',steps:[],files:[],serial:1,handoff:{id:'ephemeral',kind:'computer'}}})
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
      if(path==='/v1/state') return Response.json(state)
      const body=JSON.parse(init.body||'{}')
      if(path==='/v1/sessions' && body.op==='status' && manual){
        const session=structuredClone(state.chatSessions[0])
        Object.assign(session.agent.handoff,{message:'Review the layout',machineId:'desk',machine:remote.name,
          action:'Keep personal information off screen.',canRequestScreen:true})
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
        case 'goal':case 'takeover':case 'resumeGoal':case 'stopGoal':
          a.session.work={stage:body.op==='takeover'?'waiting':body.op==='stopGoal'?'stopped':'running',
            chatId:body.chatId,application:'Calendar',steps:1,detail:'Check <sample>'}
          return Response.json({ok:true,work:a.session.work})
        case 'stop':a.session=null;break
        default:f.unexpected.push(body.op)
      }
      return Response.json(a)
    }
  },{platform,manual})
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
async function task(page){
  const btn=name=>action(page,name)
  await btn('task').press('Enter')
  const goal=page.locator('#live-goal')
  await goal.waitFor()
  assert.match(await page.locator('dialog[open]').innerText(),/AI provider.*visible control labels.*text fields/s)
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
try{
  {
    const page=await desktop('linux')
    await page.setViewportSize({width:1110,height:740})
    await page.evaluate(()=>{fixture.a.upstream.terminalAvailable=true})
    await refresh(page)
    await page.locator('aside [data-do=settings]').click()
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
    await page.locator('aside [data-do=settings]').click()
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
  const p=await desktop('macos')
  assert(await p.isHidden('#request-peer-screen'))
  await p.click('#target')
  await p.click('[data-do=select][data-id=desk]')
  await p.fill('#input','Keep this draft')
  await fit(p)
  await p.evaluate(()=>window.lumaNavigate('pool'))
  await p.locator('[data-do=advanced-screen][data-id=desk]').press('Enter')
  await p.getByText(/Waiting for approval/).waitFor()
  await p.evaluate(()=>fixture.approve())
  await refresh(p)
  await p.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
  await p.evaluate(()=>window.dispatchEvent(new Event('lumaStopAssist')))
  await task(p)
  assert.equal(await p.inputValue('#input'),'Keep this draft')
  const calls=await p.evaluate(()=>fixture.calls.filter(d=>d.op!=='frame'))
  assert.deepEqual(calls.map(d=>d.op),['request','goal','takeover','resumeGoal','stopGoal'])
  assert(calls.every(c=>c.target==='desk'))
  assert(calls.slice(1).every(c=>c.chatId===calls[1].chatId && c.id==='view'))
  assert.deepEqual(await p.evaluate(()=>fixture.indicator),[])
  await p.evaluate(()=>{fixture.a.targets=[]})
  await refresh(p)
  await p.locator('#live-frame').waitFor({state:'detached'})
  await action(p,'stop').click()
  await done(p)
  const manual=await desktop('macos',true)
  await mascot(manual,'#session-bar','handback')
  await manual.locator('#handoff-request').press('Enter')
  await manual.locator('#handoff-stop').waitFor()
  assert(await manual.isDisabled('#handoff-confirm'))
  await manual.evaluate(()=>fixture.approve())
  await refresh(manual)
  await manual.getByText(/Agent steps are off/).waitFor()
  assert(await action(manual,'task').isHidden())
  await manual.locator('#handoff-stop').press('Enter')
  await manual.locator('#handoff-confirm:enabled').waitFor()
  assert.deepEqual(await manual.evaluate(()=>fixture.calls.filter(d=>d.op!=='frame').map(d=>d.op)),['request','stop'])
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
  let manual=false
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
    if(request.op==='sessions' && request.data.op==='status' && manual){
      const session=structuredClone(turn)
      Object.assign(session.agent.handoff,{message:'Review the layout',machineId:desk.id,machine:screen.name,
        action:'Keep personal details off screen.',canRequestScreen:true})
      return {session}
    }
    if(request.op!=='assist') return handle(self,request,signal)
    const body=request.data
    calls.push(body)
    if(body.op==='request'){
      a.session={id:'view',target:desk.id,active:true,agent:true,sender:web.id,automation:true,until:Date.now()+60000}
      return a
    }
    if(body.op==='frame') return {image,work:a.session.work}
    if(body.op==='stop'){a.session=null;return {ok:true}}
    a.session.work={stage:body.op==='takeover'?'waiting':body.op==='stopGoal'?'stopped':'running',
      detail:'Check <sample>',steps:2,chatId:body.chatId}
    return {ok:true,work:a.session.work}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const saved=history().revision
  await page.selectOption('#target',desk.id)
  await page.setViewportSize({width,height:740})
  await page.fill('#text','Existing draft')
  assert.equal(await page.locator('#screen-access,#request-screen').count(),0)
  await page.evaluate(()=>location.hash='machines')
  await page.locator('[data-screen-target="'+desk.id+'"]').press('Enter')
  await page.waitForFunction(()=>document.getElementById('live-frame')?.naturalWidth===320)
  await task(page)
  assert(calls.every(c=>c.target===desk.id && (!c.chatId || c.chatId===chatId)))
  assert.deepEqual(calls.filter(c=>c.op!=='frame').map(c=>c.op),['request','goal','takeover','resumeGoal','stopGoal'])
  screen.canRequest=false
  await refresh()
  await page.locator('#live-frame').waitFor({state:'detached'})
  assert.equal(await page.inputValue('#text'),'Existing draft')
  a.session=null
  screen.canRequest=true
  manual=true
  await refresh()
  await mascot(page,'#chat-session','handback')
  await page.locator('#handoff-request').press('Enter')
  await page.locator('#live-feedback').filter({hasText:'Agent steps are off'}).waitFor()
  assert(await action(page,'task').isHidden())
  assert(await page.locator('#handoff-confirm').isDisabled())
  await page.locator('#handoff-stop').press('Enter')
  await page.locator('#handoff-confirm:enabled').waitFor()
  await fit(page)
  assert.equal(history().revision,saved)
  assert(!await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('week view')))
})
console.log('PASS Paired screens · Windows and Linux consent, linked requests, manual handoff, desktop and portal app tasks, host heartbeat, revocation and 320px')

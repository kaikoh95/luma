// Offline browser fixtures followed by a disposable loopback coordinator.
// No discovery, external connections, provider inference or device actions.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='http://127.0.0.1:19384',errors=[]
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    timezoneId:'Asia/Singapore',viewport:{width:1080,height:760}})
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.clock.setFixedTime(new Date('2030-01-15T12:00:00Z'))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname==='/'?'index.html':url.pathname.slice(1)
    if(url.origin!==origin || route.request().method()!=='GET' || !/^[a-z.-]+\.(html|js|css|png|woff2)$/.test(name)){
      errors.push('Unexpected request')
      return route.abort()
    }
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.addInitScript(()=>{
    sessionStorage.setItem('luma','fixture')
    const machine={id:'mac',name:'This Mac',platform:'macos',online:true,accountId:'owner',shared:false,capabilities:['note']}
    const state={self:'mac',account:{id:'owner',role:'owner',name:'Ada'},profile:{},accounts:[],timers:[],notes:[],goals:[],
      jobs:[],schedules:[],addresses:[],shares:[],clips:[],managedDevices:[],chatSessions:[],
      devices:[machine,{...machine,id:'second',name:'Office'}],pool:{id:'pool',coordinatorId:'mac',machines:[],offers:[],reserve:{}},
      agent:{name:'Fixture',enabled:true,modelLed:true,canSchedule:true,canConfigure:true,revision:'version',
        external:true,tools:['math.calculate'],startInAgent:true}}
    const f=window.fixture={state,asks:[],checks:[],writes:[],unexpected:[]}
    window.fetch=async(path,{method,body})=>{
      if(path==='/v1/state' && method==='GET') return f.offline?Response.json({error:'Offline'},{status:503}):Response.json(state)
      const data=JSON.parse(body||'{}')
      if(path==='/v1/ask' && method==='POST'){
        f.asks.push(data)
        const {chatId,turnId,target}=data
        const session={chatId,turnId,target,state:'complete',detail:'Finished',scheduleDraft:true,
          agent:{steps:[],provider:'Fixture',files:[],autoSteps:true,modelLed:true}}
        state.chatSessions=[session]
        const engine=f.background?{type:'model',name:'Fixture'}:{type:'command',name:'Schedule draft'}
        const result={engine,reply:'Review your draft.',job:null,timing:f.timing}
        f.response={session,result}
        return Response.json(f.background?{session,background:true}:{session,...result})
      }
      if(path==='/v1/sessions' && method==='POST' && data.op==='status'){
        f.checks.push(data)
        const result=structuredClone(f.response)
        if(f.wrong==='target') result.result.timing.target='mac'
        if(f.wrong==='sender') result.session.self='elsewhere'
        if(f.wrong==='engine') result.result.engine={type:'model',name:'Different model'}
        if(f.wrong==='turn') result.session.turnId='previous'
        if(f.wrong==='missing') return Response.json({error:'Missing draft'},{status:404})
        if(f.hold) await new Promise(resolve=>f.release=resolve)
        return Response.json(result)
      }
      if(path==='/v1/schedules' && method==='POST' && f.allow){
        f.allow=false
        f.writes.push(data)
        delete state.chatSessions[0].scheduleDraft
        delete f.response.result.timing
        return Response.json({ok:true})
      }
      f.unexpected.push(path)
      throw Error('Unexpected operation')
    }
  })
  const tick=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  const refresh=async()=>{await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await tick()}
  const review=page.getByRole('button',{name:'Review schedule',exact:true})
  const input=page.locator('#input'),dialog=page.locator('#dialog'),start=page.locator('#first-run')
  const consent=page.locator('#schedule-agent-consent'),save=page.locator('#schedule-agent-save')
  const close=async(escape=false)=>{
    if(escape) await page.keyboard.press('Escape')
    else await dialog.getByRole('button',{name:'Cancel',exact:true}).click()
    await dialog.waitFor({state:'hidden'})
  }
  const open=async()=>{await review.press('Enter');await page.locator('#schedule-agent').waitFor()}
  const calls=()=>page.evaluate(()=>({asks:fixture.asks,checks:fixture.checks,writes:fixture.writes,unexpected:fixture.unexpected}))
  const timing={mode:'agent',brief:'Read <sample> & summarize',target:'second',timeZone:'America/New_York',
    cadence:'weekly',minutes:0,firstAt:'2030-11-03T06:30:00.000Z'}
  const submit=async(t,background=false)=>{
    await page.evaluate(([timing,background])=>Object.assign(fixture,{timing,background}),[t,background])
    const before=(await calls()).asks.length
    await input.fill('Schedule a summary on Office '+before)
    await input.press('Enter')
    await page.waitForFunction(n=>fixture.asks.length===n+1,before)
    await review.waitFor()
    assert.equal(await review.count(),1)
    assert(!await dialog.isVisible())
  }
  await page.goto(origin)
  await submit(timing)
  const first=await calls()
  assert.equal(first.checks.length,0)
  assert(first.asks[0].agent && first.asks[0].target==='mac')
  const {chatId,turnId}=first.asks[0]
  await input.fill('Keep this private draft')
  await input.evaluate(el=>el.setSelectionRange(3,8))
  await open()
  assert.deepEqual((await calls()).checks,[{op:'status',chatId,turnId}])
  assert.equal(await page.inputValue('#schedule-task'),timing.brief)
  assert.equal(await page.inputValue('#schedule-machine'),'second')
  assert(await page.isDisabled('#schedule-machine'))
  assert.equal(await page.inputValue('#schedule-zone'),timing.timeZone)
  assert.equal(await page.inputValue('#repeat-type'),'weekly')
  assert.equal(await start.inputValue(),'2030-11-03T01:30')
  assert.equal(Number(await page.inputValue('#schedule-occurrence')),Date.parse(timing.firstAt))
  assert.equal(await page.locator('#schedule-preview tbody tr').count(),3)
  assert.match(await page.locator('#schedule-disclosure').textContent(),/charges/)
  assert(await save.isDisabled() && !await consent.isChecked())
  await close(true)
  await page.locator('[data-do=review-schedule]:focus').waitFor()
  assert.deepEqual(await input.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),['Keep this private draft',3,8])
  for(const wrong of ['target','sender','turn','engine','missing']){
    await page.evaluate(wrong=>fixture.wrong=wrong,wrong)
    await review.click()
    await tick()
    assert(!await dialog.isVisible())
  }
  await page.evaluate(()=>{delete fixture.wrong;fixture.state.agent.canSchedule=false})
  await refresh()
  assert(!await review.count())
  await page.evaluate(()=>{fixture.state.agent.canSchedule=true;fixture.state.account.role='member'})
  await refresh()
  assert(!await review.count())
  await page.evaluate(()=>{fixture.state.account.role='owner';fixture.offline=true})
  await refresh()
  assert(!await review.count())
  await page.evaluate(()=>fixture.offline=false)
  await refresh()
  await open()
  await consent.check()
  await page.locator('#schedule-agent').evaluate(form=>form.addEventListener('submit',()=>{
    fixture.state.agent.revision='changed'
  },{capture:true,once:true}))
  await save.click()
  await page.locator('#modal-error').filter({hasText:/changed/}).waitFor()
  assert(await save.isDisabled() && !await consent.isChecked())
  // Native dialog close events arrive asynchronously. An immediate click
  // in the composer must win even when it precedes the queued close event.
  await dialog.evaluate(el=>{
    el.querySelector('button[data-do="close"]').click()
    const input=document.querySelector('#input')
    input.focus()
    input.setSelectionRange(4,6)
  })
  await tick()
  assert.deepEqual(await input.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),[true,4,6])
  await page.setViewportSize({width:320,height:720})
  await submit({...timing,firstAt:undefined,date:'2030-01-15',day:1,needsTime:true},true)
  await open()
  assert.equal(await start.inputValue(),'')
  assert.match(await page.locator('#start-hint').textContent(),/Monday/)
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await consent.check()
  assert(await save.isDisabled())
  await start.fill('2030-01-21T09:00')
  assert(!await consent.isChecked())
  await consent.check()
  assert(await save.isEnabled())
  await page.evaluate(()=>fixture.state.devices[1].online=false)
  await refresh()
  assert(await save.isDisabled() && !await consent.isChecked())
  await close()
  await page.evaluate(()=>fixture.state.devices[1].online=true)
  await submit({...timing,firstAt:'2029-12-31T12:00:00.000Z',cadence:'once'})
  await open()
  assert.equal(await start.inputValue(),'')
  assert.match(await page.locator('#start-hint').textContent(),/passed/)
  await start.fill('2030-02-14T12:00')
  await consent.check()
  await page.locator('#schedule-agent').evaluate(form=>form.addEventListener('submit',()=>{
    fixture.state.chatSessions[0].turnId='newer'
  },{capture:true,once:true}))
  await save.click()
  await page.locator('#modal-error').filter({hasText:/changed/}).waitFor()
  assert(await save.isDisabled() && !await consent.isChecked())
  await close()
  assert(!await review.count())
  await submit(timing)
  await page.evaluate(()=>fixture.hold=true)
  await review.click()
  await page.waitForFunction(()=>!!fixture.release)
  await page.evaluate(()=>{
    localStorage.removeItem('chats')
    window.dispatchEvent(new StorageEvent('storage',{key:'chats',storageArea:localStorage}))
    fixture.hold=false
    fixture.release()
  })
  await tick()
  assert(!await dialog.isVisible() && !await review.count())
  assert.deepEqual((await calls()).writes,[])
  await submit({...timing,cadence:'interval',minutes:45})
  await open()
  const original=(await calls()).asks.at(-1)
  assert.equal(await page.inputValue('#minutes'),'45')
  await page.fill('#schedule-task','Edited task')
  await page.fill('#schedule-name','My schedule')
  await consent.check()
  await page.fill('#minutes','75')
  assert(!await consent.isChecked() && await save.isDisabled())
  await consent.check()
  await page.evaluate(()=>fixture.allow=true)
  await save.press('Enter')
  await dialog.waitFor({state:'hidden'})
  const end=await calls()
  assert.deepEqual(end.writes,[{op:'createAgent',prompt:'Edited task',name:'My schedule',target:'second',
    firstAt:timing.firstAt,timeZone:timing.timeZone,cadence:'interval',minutes:75,revision:'changed',consent:true,
    draft:{chatId:original.chatId,turnId:original.turnId}}])
  assert.deepEqual([...end.unexpected,...errors],[])
  await page.close()
  await coordinatorCheck()
  console.log('PASS Desktop schedule drafts · exact review, compact draft, fold, missing and stale times, scope, consent and single save')
}finally{await browser.close()}

async function coordinatorCheck(){
  const dir=mkdtempSync(join(tmpdir(),'luma-draft-'))
  const unexpected=async()=>{errors.push('Unexpected service call');throw Error('No provider access')}
  let app,page
  try{
    app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,sample:()=>({cores:4}),
      think:async(_,flags)=>flags.includes('--check')?{available:true}:unexpected(),providerKey:null,providerFetch:unexpected,
      agentOptions:{scanCLI:unexpected,scanApps:unexpected,scanWorkers:unexpected,cli:unexpected,worker:unexpected,fetcher:unexpected}})
    const {hub}=app,base='http://127.0.0.1:'+app.port
    hub.data.agentSettings={...hub.agent.settings(),enabled:true,startInAgent:true}
    page=await browser.newPage({viewport:{width:340,height:760},timezoneId:'Asia/Singapore',reducedMotion:'reduce'})
    page.setDefaultTimeout(6000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
    await page.addInitScript(token=>sessionStorage.setItem('luma',token),app.token)
    await page.goto(base)
    await page.locator('#agent-toggle[aria-pressed=true]').waitFor()
    await page.fill('#input','Every Monday at 8:10 am UTC, summarize my meeting notes')
    await page.press('#input','Enter')
    await page.getByRole('button',{name:'Review schedule'}).press('Enter')
    assert.equal(await page.inputValue('#schedule-task'),'summarize my meeting notes')
    assert.equal(await page.inputValue('#schedule-zone'),'UTC')
    assert.equal(await page.inputValue('#repeat-type'),'weekly')
    assert((await page.inputValue('#first-run')).endsWith('T08:10'))
    assert.equal(hub.data.schedules.length,0)
    assert(hub.state('mac').chatSessions[0].scheduleDraft)
    // Keep even a test started just before Monday 08:10 out of the execution window.
    const later=new Date(Date.parse(hub.data.chatRuns[0].timing.firstAt)+7*86400000)
    await page.fill('#first-run',later.toISOString().slice(0,16))
    await page.check('#schedule-agent-consent')
    await page.click('#schedule-agent-save')
    await page.locator('#schedule-agent').waitFor({state:'hidden'})
    assert.equal(hub.data.schedules.length,1)
    assert.equal(hub.data.schedules[0].firstAt,later.toISOString())
    assert.equal(hub.data.chatRuns[0].timing,undefined)
    assert(!hub.state('mac').chatSessions[0].scheduleDraft)
    assert.deepEqual(errors,[])
  }finally{
    await page?.close()
    app?.close()
    rmSync(dir,{recursive:true,force:true})
  }
}

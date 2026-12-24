// Exercise durable turns on a disposable loopback coordinator. Model replies
// are held by the fixture until the test releases or cancels them.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'
import {withKey} from './dashboard-key.js'

const dir=mkdtempSync(join(tmpdir(),'luma-desktop-sessions-'))
const slow='What should I plan for a free day?',resume='Which colors go well with blue?',orphan='How do clouds form?'
const waits=new Map(),aborted=[],calls=[],errors=[],asks=[],sessions=[],extra=[]
const think=async({text},args,signal)=>{
  if(args[0]==='--check') return {available:true}
  calls.push(text)
  if(['Note A local fixture','Note Plans changed','Note Lost response'].includes(text)) return {action:'note',value:text.slice(5)}
  if(text==='Set a 5 minute timer then note Make a list') return {action:'chat',reply:'Use a provider that supports multi-step tasks'}
  if(text==='Could this fail?') return {error:'Synthetic model failure.'}
  if(![slow,resume,orphan].includes(text)) return {action:'chat',reply:'A fast reply.'}
  return new Promise(resolve=>{
    waits.set(text,reply=>{waits.delete(text);resolve({action:'chat',reply})})
    signal.addEventListener('abort',()=>{
      aborted.push(text)
      waits.get(text)?.('Discard this interrupted answer.')
    },{once:true})
  })
}
async function openChats(page){
  if(!await page.locator('#chat-library').isVisible()) await page.locator('aside nav [data-do=chats]').click()
  return page.locator('#chat-library .cl-list button')
}
async function selectChat(page,id){
  await openChats(page)
  await page.locator('#chat-library .cl-list [data-chat="'+id+'"]').click()
}
// Exercise dashboard navigation with a frozen clock and a synthetic terminal
// receipt feed. Opening a row must never issue any mutation or status request.
async function checkpointShelf(browser,origin){
  const page=await browser.newPage({offline:true,viewport:{width:1100,height:770},reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)||'index.html'
    if(url.origin===origin && /^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)) return route.fulfill({path:'web/'+name})
    extra.push('Unexpected dashboard network request')
    return route.abort()
  })
  await page.clock.install({time:new Date('2026-01-02T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-01-02T10:00:01Z'))
  await page.addInitScript(()=>{
    const agent={resume:true,paused:true,steps:[{state:'done',title:'Checked'}]}
    const chats=Array.from({length:5},(_,i)=>({id:'r'+i,title:'Saved work '+i,target:'mac',agentMode:true,
      items:[{text:'Original prompt',reply:'Private receipt',target:'mac',assigned:'mac',phase:'stopped',received:true,turnId:'t'+i,agent}]}))
    localStorage.setItem('chats',JSON.stringify(chats))
    const state={self:'mac',account:{id:'owner',role:'owner'},devices:[{id:'mac',accountId:'owner',name:'Desk',online:true,capabilities:[]}],
      agent:{enabled:true,name:'Fixture'},profile:{},goals:[],jobs:[],notes:[],timers:[],schedules:[],clips:[],addresses:[],
      chatSessions:chats.map((c,i)=>({chatId:c.id,turnId:'t'+i,target:'mac',agent,state:'stopped'}))}
    const fixture=window.shelf={state,writes:[],reads:0}
    window.fetch=async(path,init)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'fixture'})
      if(path!=='/v1/state' || init.method!=='GET'){fixture.writes.push(path);throw Error('Unexpected request')}
      fixture.reads++
      if(fixture.offline) throw Error('Synthetic disconnection')
      return Response.json(state)
    }
  })
  const tick=()=>page.clock.runFor(2100)
  const activity=()=>page.evaluate(()=>{
    document.querySelector('aside [data-do=settings]').click()
    document.querySelector('#settings-links [data-do=activity]').click()
  })
  await withKey(page,'fixture')
  await page.goto(origin+'/')
  await selectChat(page,'r4')
  await page.fill('#input','Keep my draft')
  await page.locator('#input').evaluate(el=>el.setSelectionRange(2,6,'backward'))
  await activity()
  const shelf=page.locator('.ready-sessions')
  assert.equal(await shelf.locator('.badge').textContent(),'5')
  assert.equal(await page.locator('.live-sessions').count(),0)
  assert.doesNotMatch(await shelf.innerText(),/Private receipt|Original prompt/)
  await page.setViewportSize({width:320,height:740})
  await shelf.locator('summary').press('Space')
  await page.focus('#ready-r4')
  await page.evaluate(()=>{window.row=document.activeElement})
  await tick()
  assert.ok(await page.evaluate(()=>row.isConnected && document.activeElement===row && shelf.reads===2))
  await page.evaluate(()=>{shelf.state.devices[0].name='A very long machine name '.repeat(4)})
  await tick()
  assert.ok(await page.evaluate(()=>{
    const content=document.getElementById('content')
    return document.activeElement.id==='ready-r4' && document.querySelector('[data-key=ready-more]').open &&
      content.scrollWidth<=content.clientWidth+1
  }))
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(()=>history.state.chat),'r4')
  assert.deepEqual(await page.locator('#input').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['Keep my draft',2,6,'backward'])
  assert.equal(await page.locator('[data-do=continue-agent]').count(),1)
  assert.ok(await page.locator('#dialog').isHidden())
  await activity()
  await page.evaluate(()=>{shelf.offline=true})
  await tick()
  assert.equal(await shelf.count(),0)
  await page.evaluate(()=>{shelf.offline=false})
  await tick()
  assert.equal(await shelf.count(),1)
  // A simultaneous clear in another window can precede its storage event.
  await page.evaluate(()=>{localStorage.removeItem('chats');document.querySelector('#ready-r0').click()})
  assert.equal(await page.locator('#page').innerText(),'History')
  assert.equal(await shelf.count(),0)
  assert.deepEqual(await page.evaluate(()=>shelf.writes),[])
  await page.close()
}

let app,browser,drop=false
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,sample:()=>({cores:4}),
    think,providerKey:null,providerFetch:async()=>{throw Error('No remote AI')}})
  // A fallback-only coordinator still supports durable replies and device approval.
  app.hub.data.agentSettings={...app.hub.agent.settings(),enabled:false}
  const phone=app.hub.pair({code:app.hub.createInvite().code,name:'Test phone',platform:'windows',capabilities:['note','timer']})
  const origin='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const context=await browser.newContext({viewport:{width:1160,height:800},reducedMotion:'reduce'})
  const page=await context.newPage()
  page.setDefaultTimeout(7000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin){extra.push('Unexpected external browser request');return route.abort()}
    if(url.pathname==='/v1/sessions') sessions.push(req.postDataJSON())
    if(url.pathname==='/v1/ask'){
      asks.push(req.postDataJSON())
      if(drop){
        drop=false
        await route.fetch()
        return route.abort()
      }
    }
    return route.continue()
  })
  const click=action=>page.locator('[data-do="'+action+'"]:visible').first().click()
  const choose=async id=>{
    await page.click('#target')
    await page.click('#target-menu [data-id="'+id+'"]')
  }
  const message=async text=>{
    await page.fill('#input',text)
    await page.press('#input','Enter')
  }
  const task=label=>page.locator('#session-state').filter({hasText:label}).waitFor()
  const idle=()=>page.locator('#session-bar').waitFor({state:'hidden'})
  const reply=value=>page.locator('.answer').filter({hasText:value}).last().waitFor()
  const openChat=id=>selectChat(page,id)
  const history=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('chats')))
  const refresh=async()=>{
    await page.reload()
    await page.waitForSelector('#target svg',{state:'attached'})
  }
  await withKey(page,app.token)
  await page.goto(origin+'/')
  await page.waitForSelector('#target svg')
  await choose(phone.deviceId)
  await message(slow)
  await task('Running')
  assert.match(await page.innerText('#session-hint'),/follow-up/)
  assert(await page.locator('#session-stop').isVisible())
  assert(await page.locator('#send').isHidden())
  const first=asks[0]
  assert.equal(first.background,true)
  assert.equal(first.steer,false)
  assert.equal(first.target,phone.deviceId)
  assert.ok(!('previousTurnId' in first))
  assert.equal((await history())[0].items[0].turnId,first.turnId)
  await refresh()
  await task('Running')
  assert.match(await page.innerText('#target'),/Test phone/)
  assert.equal(asks.length,1)

  // A second chat queues independently. Stop only that turn.
  const revision='Note Plans changed'
  await page.fill('#input',revision)
  await click('new')
  await choose('mac')
  const queued='What is another idea?'
  await message(queued)
  await task('Queued')
  assert.notEqual(asks[1].chatId,first.chatId)
  assert.equal(asks[1].context,'')
  await page.fill('#input','Draft for later')
  await click('stop-turn')
  await idle()
  assert.equal(await page.inputValue('#input'),'Draft for later')
  assert.deepEqual(sessions.find(s=>s.op==='stop'),{op:'stop',chatId:asks[1].chatId,turnId:asks[1].turnId})
  assert.ok(!calls.includes(queued))
  assert.ok(waits.has(slow))

  // A second command now waits for the model, then requires the usual review.
  await click('new')
  await message('Note A local fixture')
  await task('Queued')
  assert(!calls.includes('Note A local fixture'))
  const receipt=asks[2]
  assert.equal(receipt.target,'mac')
  await openChat(first.chatId)
  assert.equal(await page.inputValue('#input'),revision)
  assert.match(await page.innerText('#target'),/Test phone/)
  assert.equal(await page.getAttribute('#session-queue','aria-label'),'Queue follow-up')
  await page.click('#composer .la-more')
  await page.click('#session-steer')
  assert.equal(await page.getAttribute('#session-queue','aria-label'),'Steer this chat')
  await page.click('#session-queue')
  await task('Waiting')
  const steered=asks.at(-1)
  assert.equal(steered.chatId,first.chatId)
  assert.notEqual(steered.turnId,first.turnId)
  assert.equal(steered.previousTurnId,first.turnId)
  assert.equal(steered.steer,true)
  assert.equal(steered.target,phone.deviceId)
  assert.ok(steered.context.includes(slow))
  assert.ok(!steered.context.includes(queued))
  assert.deepEqual(aborted,[slow])
  const pending=app.hub.data.jobs.find(j=>j.target===phone.deviceId)
  assert.equal(pending.status,'pending')
  await page.setViewportSize({width:355,height:720})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const stop=await page.locator('#session-bar [data-do="stop-turn"]').boundingBox()
  assert.ok(stop && stop.x>=0 && stop.x+stop.width<=355)
  assert.equal(await page.locator('#session-takeover').isVisible(),false)
  await click('stop-turn')
  await idle()
  assert.equal(pending.status,'cancelled')
  assert.ok(!await page.getByText('Discard this interrupted answer.').count())
  await page.setViewportSize({width:1160,height:800})

  // A turn can complete while the browser is elsewhere, even after a reload.
  await openChat(receipt.chatId)
  await task('Waiting')
  await click('run')
  await reply('Saved in Luma Notes.')
  await idle()
  await message(resume)
  await task('Running')
  const long=asks.at(-1)
  await openChat(first.chatId)
  await refresh()
  assert.ok(waits.has(resume))
  waits.get(resume)('Amber works well.')
  await page.waitForFunction(id=>JSON.parse(localStorage.getItem('chats')).find(c=>c.id===id)?.items.at(-1)?.reply==='Amber works well.',long.chatId)
  await openChat(receipt.chatId)
  await reply('Amber works well.')
  await idle()
  assert.ok(sessions.some(s=>s.op==='status' && s.turnId===long.turnId && s.chatId===long.chatId))
  assert.equal(calls.filter(t=>t===resume).length,1)
  await message('Could this fail?')
  await reply('Synthetic model failure.')
  await openChats(page)
  await page.locator('#chat-library [data-chat="'+long.chatId+'"] .cl-state').filter({hasText:'Failed'}).waitFor()

  // Lose the response after the server accepted a request. Look it up, never replay.
  await click('new')
  drop=true
  await message('Note Lost response')
  await reply('Save note · Lost response')
  await page.waitForSelector('.job [data-do=run]')
  assert.equal(asks.filter(a=>a.text==='Note Lost response').length,1)
  assert.equal(app.hub.data.jobs.filter(j=>j.value==='Lost response').length,1)
  await click('decline')
  await idle()
  await click('new')
  // Ordinary Chat cannot create a fixed plan or dispatch the first step.
  // Even a Goal prefix is ordinary text for the model.
  const compound='Set a 5 minute timer then note Make a list'
  const jobsBefore=app.hub.data.jobs.length,goalsBefore=app.hub.data.goals.length
  await message(compound)
  await reply('Use a provider that supports multi-step tasks')
  await idle()
  assert.equal(await page.locator('[data-do=sched-view]').count(),0)
  const asksBefore=asks.length
  await message('Goal: '+compound)
  await reply('A fast reply.')
  await idle()
  assert(await page.locator('#goal-agent').isHidden())
  assert.equal(asks.length,asksBefore+1)
  assert.equal(calls.at(-1),'Goal: '+compound)
  assert.equal(app.hub.data.goals.length,goalsBefore)
  assert.equal(app.hub.data.jobs.length,jobsBefore)

  // Enter queues a new turn in this chat, without stopping the active one.
  await click('new')
  await choose('mac')
  await message(slow)
  await task('Running')
  const queuedAfter=asks.at(-1),beforeQueue=asks.length
  const follow='What is next?'
  await page.setViewportSize({width:320,height:735})
  await page.fill('#input','Cancel this')
  assert.ok(await page.evaluate(()=>document.querySelector('#session-stop').getBoundingClientRect().right<=innerWidth))
  await page.click('#session-queue')
  await page.locator('#queued-follow-up').filter({hasText:'Cancel this'}).waitFor()
  await page.click('#cancel-follow-up')
  assert(await page.locator('#queued-follow-up').isHidden())
  await message(follow)
  await page.locator('#queued-follow-up').filter({hasText:follow}).waitFor()
  assert.equal(await page.inputValue('#input'),'')
  assert.equal(asks.length,beforeQueue)
  assert.ok(!JSON.stringify(await history()).includes(follow))
  await page.fill('#input','Compare tomorrow')
  await page.setViewportSize({width:1160,height:800})
  await click('new')
  await page.fill('#input','Unrelated chat')
  waits.get(slow)('Orchids and peonies')
  await page.waitForFunction(id=>JSON.parse(localStorage.chats).find(c=>c.id===id).items.at(-1)?.reply==='A fast reply.',queuedAfter.chatId)
  assert.equal(await page.inputValue('#input'),'Unrelated chat')
  const delivered=asks.at(-1)
  assert.equal(asks.length,beforeQueue+1)
  assert.equal(delivered.chatId,queuedAfter.chatId)
  assert.equal(delivered.text,follow)
  assert.equal(delivered.steer,false)
  assert.ok(delivered.context.includes('Orchids and peonies'))
  assert.ok(!('previousTurnId' in delivered))
  await openChat(queuedAfter.chatId)
  assert.equal(await page.inputValue('#input'),'Compare tomorrow')
  await message(resume)
  await task('Running')
  await message('Keep after stop')
  await click('stop-turn')
  await idle()
  assert.equal(await page.inputValue('#input'),'Keep after stop')
  assert.ok(!asks.some(a=>a.text==='Keep after stop'))

  await message(resume)
  await task('Running')
  await message('Recover this queued text')
  await page.fill('#input','Newer draft')
  await click('stop-turn')
  await idle()
  assert.equal(await page.inputValue('#input'),'Newer draft')
  assert.match(await page.innerText('#queued-follow-up'),/Needs review/)
  await page.fill('#input','')
  await page.click('#edit-follow-up')
  assert.equal(await page.inputValue('#input'),'Recover this queued text')
  assert.ok(!asks.some(a=>a.text==='Recover this queued text'))

  // Escape belongs to the open surface first. Only an unmodified press
  // in the active chat interrupts the same turn as its visible Stop button.
  await message(resume)
  await task('Running')
  const running=asks.at(-1),beforeEscape=asks.length,abortCount=aborted.length
  const requestCount=sessions.length,stops=()=>sessions.slice(requestCount).filter(s=>s.op==='stop')
  assert.equal(await page.getAttribute('#session-stop','data-id'),running.turnId)
  assert(await page.isVisible('#session-stop'))
  await message('Queued before Escape')
  await page.locator('#queued-follow-up').filter({hasText:'Queued before Escape'}).waitFor()
  await page.fill('#input','Keep this while stopping')
  await page.click('#target')
  await page.locator('#target-menu').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#target-menu').waitFor({state:'hidden'})
  await page.click('#target')
  await page.click('#target-menu [data-do=dest-edit]')
  await page.locator('#dialog[open]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('#dialog').waitFor({state:'hidden'})
  for(const modifier of ['Shift','Control','Alt','Meta']) await page.press('#input',modifier+'+Escape')
  await page.waitForResponse(origin+'/v1/state')
  assert.equal(await page.inputValue('#input'),'Keep this while stopping')
  assert.ok(waits.has(resume))
  assert.deepEqual(stops(),[])
  await page.press('#input','Escape')
  await idle()
  assert.deepEqual(stops(),[{op:'stop',chatId:running.chatId,turnId:running.turnId}])
  assert.deepEqual(aborted.slice(abortCount),[resume])
  assert.equal(await page.inputValue('#input'),'Keep this while stopping')
  await page.locator('#queued-follow-up').filter({hasText:'Needs review · Queued before Escape'}).waitFor()
  assert.equal(asks.length,beforeEscape)
  await page.click('#cancel-follow-up')

  // A missing device requires an explicit selection. Clearing local chats
  // still leaves a running coordinator task reachable without its transcript.
  app.hub.unpair(phone.deviceId)
  await refresh()
  await openChat(first.chatId)
  const count=asks.length
  await message('Note check destination')
  await page.locator('#toast').filter({hasText:'Choose a destination'}).waitFor()
  assert.equal(asks.length,count)
  await click('new')
  await choose('mac')
  // Another coordinator window is already open when a new request starts.
  const other=await page.context().newPage()
  other.setDefaultTimeout(7000)
  other.on('pageerror',err=>errors.push(err.message))
  await other.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
  await withKey(other,app.token)
  await other.goto(origin+'/')
  await other.waitForSelector('#target svg')
  await other.fill('#input','Kept in this window')
  await message(orphan)
  await task('Running')
  await other.waitForFunction(text=>JSON.parse(localStorage.chats).some(c=>c.title.includes(text)),orphan)
  assert.equal(await other.inputValue('#input'),'Kept in this window')
  await (await openChats(other)).filter({hasText:orphan}).click()
  await other.locator('#session-state').filter({hasText:'Running'}).waitFor()
  await page.click('#account-button')
  await page.click('#account-panel [data-do=account-page]')
  await page.click('#workspace-account #privacy')
  await page.click('.local-history summary')
  await click('clear-history')
  await click('erase')
  await (await openChats(page)).filter({hasText:'Background task'}).waitFor()
  await (await openChats(other)).filter({hasText:'Background task'}).waitFor()
  assert.ok(!(await other.locator('main').innerText()).includes(orphan))
  await other.reload()
  await (await openChats(other)).filter({hasText:'Background task'}).waitFor()
  assert.ok(!JSON.stringify(await history()).includes(orphan))
  await other.close()
  await openChat(asks.at(-1).chatId)
  await click('stop-turn')
  await idle()
  assert.ok(aborted.includes(orphan))
  assert.equal(new Set(asks.map(a=>a.turnId)).size,asks.length)
  await checkpointShelf(browser,origin)
  assert.deepEqual(errors,[])
  assert.deepEqual(extra,[])
  await page.close()
  console.log('PASS Desktop sessions · independent queue, steering, Stop, Escape, reload, receipt recovery, review, routing and local history')
}finally{
  for(const finish of waits.values()) finish('End fixture.')
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}

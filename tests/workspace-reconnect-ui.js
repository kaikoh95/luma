// Two temporary coordinators and an in-memory account. Playwright intercepts
// every request. Only the synthetic coordinators process encrypted task boxes.
import assert from 'node:assert/strict'
import {createCipheriv,randomBytes,randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {fixture,sha} from './cloud-fixture.js'
import {site} from '../hub/cloud.js'
import {workspaceRoute} from '../site/public/workspace-routes.js'
import {Problem} from '../hub/core.js'
import {createChats} from '../site/public/workspace-chat.js'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const context=await browser.newContext({viewport:{width:1170,height:840},reducedMotion:'reduce',serviceWorkers:'block'})
const page=await context.newPage()
page.setDefaultTimeout(6500)
const binding=randomBytes(32).toString('base64url'),key=randomBytes(32)
const pools=new Map(),hubs=[],errors=[]
const stops=[]
let sends=0,blocked,drop=false,fail=false,online=true,conditionalReads=0,conditionalWrites=0,failPools=false
page.on('pageerror',e=>errors.push(e.message))
function deferNext(){
  const wait=Promise.withResolvers(),signal=Promise.withResolvers()
  stops.push(wait.resolve)
  blocked={entered:signal.resolve,wait:wait.promise}
  return {ready:signal.promise,resume:wait.resolve}
}
async function createPool(title){
  const source=await fixture()
  hubs.push(source)
  source.hub.pool.configure('mac',{name:title,reserve:source.hub.pool.reserve,autoRun:false})
  const member=await source.pair('owner','web','Web fixture')
  const id=randomBytes(16).toString('hex'),iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from('luma.workspace.pool.v1|'+site))
  const data=JSON.stringify({...member.peer,id:member.id,title})
  const box=Buffer.concat([iv,cipher.update(data),cipher.final(),cipher.getAuthTag()]).toString('base64url')
  const entry={source,pin:member.peer.pin,self:member.id,id,metadata:{id,box,expires:Date.now()+600000},history:{revision:0,box:null}}
  pools.set(id,entry)
  return entry
}
async function intercept(route,login=binding){
  const req=route.request(),url=new URL(req.url())
  if(url.origin!==site){errors.push('Unexpected browser origin');return route.abort()}
  const respond=(json,status=200)=>route.fulfill({json,status})
  if(url.pathname==='/api/session'){
    assert.equal(req.headers()['x-luma-workspace'],'1')
    return respond({user:{name:'Alex',email:'alex@example.test'},sync:true,binding:login,
      ...(req.headers()['x-luma-pools']?{poolKey:key.toString('base64url')}:{})})
  }
  if(url.pathname==='/api/tasks'){
    assert.equal(req.headers()['x-luma-binding'],login)
    const p=req.postDataJSON()
    if(p.op==='pools'){
      if(failPools){failPools=false;return respond({},503)}
      return respond({pools:Array.from(pools.values(),row=>row.metadata)})
    }
    if(p.op==='send'){
      sends++
      if(!online) errors.push('Attempted a task while offline')
      const row=[...pools.values()].find(r=>r.pin===p.pin)
      if(!row) return respond({},403)
      if(fail){fail=false;return respond({},503)}
      const gate=blocked
      blocked=null
      const result=await row.source.send(p)
      if(drop){drop=false;return route.abort('connectionreset')}
      if(gate){gate.entered();await gate.wait}
      return respond(result)
    }
    const row=pools.get(p.id)
    if(!row) return respond({},403)
    if(p.op==='transcript'){
      if(p.baseHash && p.revision===row.history.revision && sha(row.history.box)===p.baseHash){
        conditionalReads++
        return respond({unchanged:true,revision:p.revision,baseHash:p.baseHash})
      }
      return respond(row.history)
    }
    assert.equal(p.op,'saveTranscript')
    if(p.revision!==row.history.revision) return respond({},409)
    if(p.baseHash){assert.equal(p.baseHash,sha(row.history.box));conditionalWrites++}
    row.history={revision:p.revision+1,box:p.box}
    return respond({revision:row.history.revision})
  }
  if(['/workspace-clips.js','/workspace-clips.css','/assist.js','/run-stream.js','/usage-chart.js','/usage-chart.css','/usage-search.js','/phone-preview.js','/chat-remotes.js','/browser-review.js','/browser-review.css','/conductor.js','/conductor.css','/voice-session.js','/sidebar.js','/icons.js','/theme.js','/theme.css','/agent-files.js','/agent-routing.js','/agent-routing.css','/tmux-card.js','/session-view.js','/workspace-home.css','/chat-history.js','/desktop-button.js','/chat-rich.js','/chat-rich.css','/work-preview.css','/work-preview.js','/session-view.css','/workflows.css','/workflows.js','/workflow-plan.js','/diagram-export.js','/workflow-canvas.js','/workflow-canvas.css','/diagram.js','/constellation.css','/constellation.js','/host-move.css','/host-move.js','/host-plan.js','/schedule-time.js','/usage-report.js','/table-data.js','/table-preview.js','/table-preview.css','/note-source.css','/note-source.js','/note-passages.js','/note-previews.js','/note-library.js','/note-library.css','/note-lines.js','/note-recorder.css','/note-editor.css','/note-recorder.js','/note-editor.js','/note-rich.js'].includes(url.pathname)) return route.fulfill({path:'web'+url.pathname})
  const path=workspaceRoute(url.pathname)?'workspace.html':url.pathname.slice(1)
  assert.match(path,/^[a-z0-9.-]+$/)
  return route.fulfill({path:'site/public/'+path})
}
const health=state=>page.waitForSelector('#sync-health[data-state="'+state+'"]',{state:state==='fresh'?'attached':'visible'})
const settled=()=>page.waitForSelector('#refresh[aria-busy=false]:enabled',{state:'attached'})
const selection=()=>page.locator('#text').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection,el.scrollTop])
const showHistory=async tab=>{
  await tab.keyboard.press('Control+,')
  await tab.click('#settings-links [data-nav=activity]')
}
const switchPool=async(row,name)=>{
  await page.click('#account-button')
  assert(await page.locator('#account-panel #pool-picker').isVisible())
  await page.selectOption('#pool-picker',row.id)
  assert(await page.locator('#account-panel').isHidden())
  await page.waitForFunction(name=>document.querySelector('#target option')?.textContent===name,name)
  await settled()
}
const fresh=async()=>{await health('fresh');await settled()}
async function signedInProfile(){
  const login=randomBytes(32).toString('base64url')
  const profile=await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'})
  const tab=await profile.newPage()
  tab.setDefaultTimeout(7000)
  tab.on('pageerror',e=>errors.push(e.message))
  const client={tab,profile,count:{},limit:null}
  await tab.route('**/*',async route=>{
    try{
      const request=route.request()
      const path=new URL(request.url()).pathname
      if(path.startsWith('/api/')){
        const op=path==='/api/session'?'session':request.postDataJSON().op
        client.count[op]=(client.count[op]||0)+1
        if(client.limit===op){
          client.limit=null
          client.limitedAt=performance.now()
          return route.fulfill({json:{},status:429,headers:{'Retry-After':'4'}})
        }
        if(op==='transcript' && client.limitedAt && !client.retryMs) client.retryMs=performance.now()-client.limitedAt
        if(client.block?.op===op){
          const gate=client.block
          client.block=null
          gate.entered()
          await gate.wait
        }
      }
      await intercept(route,login)
    }catch(e){errors.push(e.message);await route.abort().catch(()=>{})}
  })
  client.hold=op=>{
    const wait=Promise.withResolvers(),signal=Promise.withResolvers()
    stops.push(wait.resolve)
    client.block={op,wait:wait.promise,entered:signal.resolve}
    return {ready:signal.promise,resume:wait.resolve}
  }
  client.fresh=async()=>{
    await tab.waitForSelector('#sync-health[data-state=fresh]',{state:'attached'})
    await tab.waitForSelector('#refresh[aria-busy=false]:enabled',{state:'attached'})
  }
  await tab.goto(site+'/workspace#chat')
  await client.fresh()
  assert.equal(client.count.transcript,1,'Opening a pool must not immediately pull history twice')
  return client
}
async function concurrentProfiles(){
  const {source,self}=await createPool('Shared pool')
  const {hub}=source
  let asks=0,cancels=0,approvals=0
  // Keep a real coordinator chat open without invoking a provider or device.
  hub.ask=async()=>{
    asks++
    return new Promise(resolve=>hub.sessions.signal().addEventListener('abort',()=>{
      cancels++
      resolve({reply:'Obsolete response'})
    },{once:true}))
  }
  const approve=hub.approveOwn.bind(hub)
  hub.approveOwn=(...args)=>{approvals++;return approve(...args)}
  const main=await signedInProfile(),tab=main.tab
  const waitForStop=()=>tab.waitForSelector('#session-stop:enabled:visible')
  const slow=main.hold('saveTranscript')
  await tab.fill('#text','Please wait for instructions')
  await tab.click('#send')
  await slow.ready
  await waitForStop()
  await main.fresh()
  const parked=main.hold('send')
  await tab.locator('#refresh').evaluate(button=>button.click())
  await parked.ready
  const clicked=performance.now()
  await tab.click('#session-stop')
  await tab.locator('#session-detail').filter({hasText:'Stopped.'}).waitFor()
  const stopped=Math.round(performance.now()-clicked)
  assert.equal(cancels,1)
  assert(stopped<1750)
  console.log('Stop reached the temporary coordinator and updated the chat in',stopped,'ms with a state read and history save stalled')
  parked.resume()
  slow.resume()
  await main.fresh()
  await tab.fill('#text','Another long-running request')
  await tab.click('#send')
  await waitForStop()
  await main.fresh()
  const others=await Promise.all([signedInProfile(),signedInProfile(),signedInProfile()])
  const clients=[main,...others]
  for(const {tab} of others) assert(await tab.isVisible('#session-stop'))
  const totals=key=>clients.reduce((sum,c)=>sum+(c.count[key]||0),0)
  const before={send:totals('send'),history:totals('transcript'),sessions:totals('session')}
  await tab.waitForTimeout(10800)
  const polls=totals('send')-before.send,pulls=totals('transcript')-before.history
  assert(polls>=12 && polls<=21,'Steady polling should remain responsive and leave room for user actions. Count '+polls)
  assert(pulls>=3 && pulls<=5,'Poll progress independently from history. Count '+pulls)
  assert(totals('session')-before.sessions>=2*polls-4)
  assert.equal(asks,2)
  console.log('Four browsers with one active turn for 10.8s:',polls,'state reads,',pulls,'transcript reads')
  const reader=others[1]
  await reader.fresh()
  const held=reader.hold('transcript')
  await reader.tab.locator('#refresh').evaluate(button=>button.click())
  await held.ready
  await reader.fresh()
  const inProgress=reader.count.transcript
  await reader.tab.locator('#refresh').evaluate(button=>button.click())
  await reader.fresh()
  assert.equal(reader.count.transcript,inProgress,'Concurrent history pulls should coalesce')
  held.resume()
  // The history limit is separate from coordinator delivery. A manual refresh
  // during this interval can still update progress and recheck membership.
  const observer=others[0]
  await observer.fresh()
  observer.limit='transcript'
  await observer.tab.locator('#refresh').evaluate(button=>button.click())
  await observer.fresh()
  await observer.tab.getByText('Chat history is waiting to sync.',{exact:true}).waitFor()
  assert.equal(await observer.tab.locator('#sync-label').textContent(),'Syncing chats')
  const historyReads=observer.count.transcript
  await observer.tab.locator('#refresh').evaluate(button=>button.click())
  await observer.fresh()
  assert.equal(observer.count.transcript,historyReads)
  await main.fresh()
  main.limit='send'
  await tab.locator('#refresh').evaluate(button=>button.click())
  await tab.waitForSelector('#sync-health[data-state=retry]')
  const denied=main.count.send,checks=main.count.pools
  await tab.evaluate(()=>{
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
  })
  await tab.waitForSelector('#refresh[aria-busy=false]:enabled',{state:'attached'})
  assert.equal(main.count.send,denied)
  assert(main.count.pools>checks)
  await tab.click('#session-stop')
  await tab.locator('#session-detail').filter({hasText:'Stopped.'}).waitFor()
  await tab.waitForSelector('#ask:not([aria-busy])')
  assert.equal(cancels,2)
  assert.equal(main.count.send,denied+1,'Only Stop can bypass an automatic read cooldown')
  await main.fresh()
  assert(performance.now()-main.limitedAt>=3950)
  await observer.tab.locator('#sync-label').filter({hasText:'Synced'}).waitFor({state:'attached'})
  assert.notEqual(await observer.tab.locator('#status').textContent(),'Chat history is waiting to sync.')
  assert(observer.retryMs>=3950 && observer.retryMs<6200,'Retry history independently of the idle coordinator poll. Delay '+observer.retryMs)
  assert.equal(main.count.send,denied+2)
  for(const peer of others) await peer.tab.locator('#session-detail').filter({hasText:'Stopped.'}).waitFor()
  assert.equal(hub.data.chatRuns.length,2)
  await Promise.all(others.map(c=>c.profile.close()))
  // Lose an approval acknowledgement after the coordinator has consumed it.
  // Reconnecting should read the one receipt, never resend the approval.
  const {job}=hub.enqueue(self,hub.device('mac',self),'Only once',
    {action:'note',value:'One approval',summary:'Save a note'})
  await showHistory(tab)
  await tab.locator('#refresh').evaluate(button=>button.click())
  await main.fresh()
  tab.once('dialog',dialog=>dialog.accept())
  drop=true
  await tab.locator('#jobs').getByRole('button',{name:/Run on /}).click()
  await tab.waitForSelector('#ask:not([aria-busy])',{state:'attached'})
  assert.equal(job.status,'done')
  await main.profile.setOffline(true)
  await tab.waitForSelector('#sync-health[data-state=offline]')
  await main.profile.setOffline(false)
  await main.fresh()
  assert.equal(approvals,1)
  assert.equal(hub.data.notes.filter(n=>n.text==='One approval').length,1)
  assert.equal(await tab.locator('#jobs').getByRole('button',{name:/Run on /}).count(),0)
  assert(!/Obsolete response/.test(await tab.textContent('body')))
  const state=hub.state.bind(hub)
  hub.state=id=>({...state(id),goals:[{id:'active-step',owner:self,state:'active',createdAt:new Date().toISOString(),
    brief:'Synthetic draft',target:self,index:0,mode:'write',steps:[{title:'Draft',kind:'draft',state:'running'}]}]})
  await tab.locator('#refresh').evaluate(button=>button.click())
  await main.fresh()
  const stepPolls=main.count.send,priorHistory=main.count.transcript
  await tab.waitForTimeout(3250)
  assert.equal(main.count.send,stepPolls+1,'Active goals should keep refreshing even when chat is idle')
  assert.equal(main.count.transcript,priorHistory)
  console.log('PASS Independent cooldowns, immediate Stop, session and pool verification, no replay after a lost approval.')
  await main.profile.close()
}
async function readyFixture(){
  const row=await createPool('Activity fixture'),{hub}=row.source
  const chats=createChats({pool:row.id,key:await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']),
    load:async()=>row.history,save:async({revision,box})=>(row.history={revision:revision+1,box})})
  const turns=[],controls=[],agent={enabled:true,name:'Local model',provider:'current',maxSteps:8,tools:[]}
  async function add(text,state,extra={},save=true){
    const chatId=randomUUID(),turnId=randomUUID()
    await chats.append(chatId,{role:'user',turnId,text})
    if(save) await chats.append(chatId,{role:'assistant',turnId,text:'Review saved work.'})
    const turn={chatId,turnId,state,target:'mac',updatedAt:new Date().toISOString(),detail:'Internal session text',
      agent:{provider:agent.name,rounds:3,resume:true,steps:[],files:[],...extra}}
    turns.unshift(turn)
    return turn
  }
  await add('Actually running','running',{resume:false},false)
  await add('Ordinary stop','stopped')
  await add('Approval pending','failed',{pending:randomUUID()})
  await add('Other sender','failed').then(t=>t.self='foreign')
  await add('Earlier checkpoint','complete')
  await add('Verified report for the quarterly review','failed')
  const interrupted=await add('Interrupted work','failed')
  const paused=await add('My paused report','stopped',{paused:true})
  const state=hub.state.bind(hub)
  hub.state=id=>({...state(id),agent,chatSessions:turns})
  hub.sessions.ask=()=>{controls.push('ask');return {}}
  hub.sessions.handle=(id,data)=>{
    if(data.op!=='status') controls.push(data.op)
    return {session:turns.find(t=>t.turnId===data.turnId),result:{reply:'Confirmed after reconnect.'}}
  }
  const client=await signedInProfile(),{tab}=client
  const ready=tab.locator('#ready-progress'),badges=tab.locator('#chat-library .cl-list button[data-state=paused]')
  const open=()=>showHistory(tab)
  const refresh=async()=>{await tab.evaluate(()=>document.querySelector('#refresh').click());await client.fresh()}
  const review=id=>ready.locator('[data-chat="'+id+'"]')
  const draft=()=>tab.locator('#text').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection])
  await tab.keyboard.press('Control+1')
  assert.equal(await badges.count(),1)
  assert.equal(await badges.locator('bdi').textContent(),'My paused report')
  assert.equal(await badges.locator('.cl-state').textContent(),'Paused')
  await badges.click()
  await tab.fill('#text','Keep the earlier draft')
  await tab.locator('#text').evaluate(el=>el.setSelectionRange(5,13,'backward'))
  const before=await draft()
  await open()
  assert.equal(await tab.textContent('#work-count'),'1')
  assert.equal(await tab.textContent('#ready-count'),'4')
  assert.equal(await ready.locator('button:visible').count(),3)
  assert.deepEqual(await ready.locator('button').evaluateAll(items=>items.map(b=>b.dataset.status)),
    ['Paused','Interrupted','Interrupted','Checkpoint'])
  assert(!/Internal session|Other sender|Ordinary stop|Approval pending/.test(await ready.textContent()))
  const first=review(paused.chatId)
  await first.evaluate(button=>{button.focus();window.savedButton=button})
  await refresh()
  assert(await first.evaluate(button=>button===window.savedButton && button===document.activeElement))
  await review(interrupted.chatId).press('Enter')
  await tab.waitForSelector('#text:focus')
  assert.equal(await tab.inputValue('#text'),'')
  await tab.fill('#text','Other draft')
  await open()
  await first.press('Enter')
  assert.deepEqual(await draft(),before)
  assert.equal(await tab.textContent('#agent-continue'),'Continue')
  await open()
  await tab.setViewportSize({width:320,height:700})
  await ready.locator('summary').press('Enter')
  await tab.keyboard.press('Tab')
  assert.equal(await tab.textContent('#ready-more button:focus strong'),'Earlier checkpoint')
  assert(await ready.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  // A new receipt is painted optimistically in chat before it is committed.
  // It cannot become a checkpoint link while that save is in flight.
  const waiting=await add('Held receipt','failed',{},false)
  const held=client.hold('saveTranscript')
  await refresh()
  await held.ready
  assert.equal(await review(waiting.chatId).count(),0)
  held.resume()
  await review(waiting.chatId).waitFor()
  paused.agent.resume=false
  await refresh()
  assert.equal(await first.count(),0)
  await tab.evaluate(()=>window.savedButton.click())
  assert(await ready.isVisible())
  await tab.keyboard.press('Control+1')
  await tab.locator('#chat-library .cl-list button').first().waitFor()
  assert.equal(await badges.count(),0)
  await open()
  await client.profile.setOffline(true)
  await ready.waitFor({state:'hidden'})
  assert.equal(await ready.locator('button').count(),0)
  await client.profile.setOffline(false)
  await client.fresh()
  await ready.waitFor()
  pools.delete(row.id)
  await tab.evaluate(()=>window.dispatchEvent(new Event('online')))
  await tab.waitForSelector('#connect:visible')
  assert.equal(await ready.locator('button').count(),0)
  assert.deepEqual(controls,[])
  await client.profile.close()
  console.log('PASS Ready to continue is confirmed, separate, keyboard accessible, review-only and scoped to this pool.')
}
async function pauseFixture(){
  const row=await createPool('Pause fixture'),{hub}=row.source
  const chats=createChats({pool:row.id,key:await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']),
    load:async()=>row.history,save:async({revision,box})=>(row.history={revision:revision+1,box})})
  const agent={enabled:true,provider:'current',name:'Local model',tools:['files.read'],maxSteps:8,revision:randomUUID()}
  const sessions=[],asks=[],pauses=[],replies=new Map(),gate=Promise.withResolvers()
  stops.push(gate.resolve)
  const paused='Paused by you. Review the verified work before continuing.'
  const start=async text=>{
    const t={chatId:randomUUID(),turnId:randomUUID(),target:'mac',state:'running',updatedAt:new Date().toISOString(),
      detail:'Planning',agent:{provider:agent.name,canPause:true,steps:[{title:'Read the report',state:'done'}]}}
    await chats.append(t.chatId,{role:'user',text,turnId:t.turnId})
    sessions.unshift(t)
    return t
  }
  const lost=await start('Lost acknowledgement'),fast=await start('Finish first'),t=await start('Pause this report')
  t.state='queued'
  delete t.agent.canPause
  const state=hub.state.bind(hub)
  hub.state=id=>({...state(id),agent,chatSessions:sessions})
  hub.sessions.handle=async(id,data)=>{
    const turn=sessions.find(item=>item.chatId===data.chatId && item.turnId===data.turnId)
    if(data.op==='pause'){
      pauses.push(data)
      if(turn===t) await gate.promise
      if(turn===fast){
        turn.state='complete'
        replies.set(turn,'Finished before pause arrived.')
        throw new Problem(409,'Already finished.')
      }
      if(turn===lost) drop=true
      Object.assign(turn,{state:'stopped',detail:paused})
      Object.assign(turn.agent,{canPause:false,resume:true,paused:true})
      replies.set(turn,paused)
    }
    return {session:turn,result:replies.has(turn)?{reply:replies.get(turn)}:undefined}
  }
  hub.sessions.ask=(id,data)=>{
    asks.push(data)
    const next={...t,turnId:data.turnId,state:'complete',detail:'Finished',agent:{...t.agent,resume:false,paused:false}}
    sessions[0]=next
    return {session:next,reply:'Completed on request.'}
  }
  const client=await signedInProfile(),{tab}=client
  const refresh=async()=>{await tab.locator('#refresh').evaluate(button=>button.click());await client.fresh()}
  const pause=tab.locator('#session-pause'),next=tab.locator('#agent-continue')
  const transcript=text=>tab.locator('#transcript').getByText(text,{exact:true})
  const chat=title=>tab.locator('#chat-library .cl-list button').filter({hasText:title})
  await tab.keyboard.press('Control+1')
  await chat('Finish first').evaluate(el=>window.trySwitch=el.onclick)
  await chat('Pause this report').click()
  assert(await pause.isHidden())
  assert(await tab.isVisible('#session-stop'))
  t.agent.canPause=true
  await refresh()
  await tab.click('#ask .la-more')
  await pause.waitFor()
  await tab.keyboard.press('Escape')
  t.state='waiting'
  await refresh()
  assert(await pause.evaluate(el=>el.hidden))
  t.state='running'
  await refresh()
  await tab.setViewportSize({width:320,height:680})
  await tab.fill('#text','Keep my draft')
  await tab.click('#ask .la-more')
  await tab.click('#session-steer')
  assert(await tab.locator('#chat-session').evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  await tab.click('#ask .la-more')
  await pause.press('Enter')
  await tab.waitForSelector('#session-pause:disabled',{state:'attached'})
  await pause.evaluate(el=>el.click())
  // A delayed activation must not change the active chat while Pause is in flight.
  await tab.evaluate(()=>window.trySwitch())
  gate.resolve()
  await tab.waitForSelector('#agent-continue:focus')
  assert.deepEqual(pauses,[{op:'pause',chatId:t.chatId,turnId:t.turnId}])
  assert.equal(await tab.textContent('#session-detail'),paused)
  assert(await pause.isHidden() && await tab.isHidden('#session-stop'))
  await next.click()
  assert.equal(await tab.inputValue('#text'),'Keep my draft')
  await tab.fill('#text','')
  await next.click()
  await tab.fill('#text','Continue with the report')
  assert.equal(asks.length,0)
  await tab.click('#send')
  await transcript('Completed on request.').waitFor()
  await client.fresh()
  assert.equal(asks.length,1)
  assert.equal(asks[0].resumeTurnId,t.turnId)
  assert.equal(asks[0].agentRevision,agent.revision)
  await tab.setViewportSize({width:1170,height:840})
  await tab.keyboard.press('Control+1')
  await chat('Finish first').click()
  await tab.click('#ask .la-more')
  await pause.click()
  await transcript('Finished before pause arrived.').waitFor()
  assert(await pause.isHidden() && await next.isHidden())
  assert.equal(await transcript(paused).count(),0)
  await tab.keyboard.press('Control+1')
  await chat('Lost acknowledgement').click()
  await tab.click('#ask .la-more')
  await pause.click()
  await next.waitFor()
  await refresh()
  assert.equal(await transcript(paused).count(),1)
  assert.deepEqual(pauses.map(p=>p.turnId),[t.turnId,fast.turnId,lost.turnId])
  assert.equal(asks.length,1)
  lost.agent.paused=false // A stopped turn without an explicit pause is final.
  await refresh()
  assert(await next.isHidden())
  await client.profile.close()
  pools.delete(row.id)
  console.log('PASS Pause eligibility, keyboard and mobile use, draft retention, explicit Continue, finish race and no replay.')
}
async function resumeFixture(){
  const row=await createPool('Resume fixture'),{hub}=row.source
  const chats=createChats({pool:row.id,key:await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']),
    load:async()=>row.history,save:async({revision,box})=>(row.history={revision:revision+1,box})})
  const chatId=randomUUID(),turnId=randomUUID(),target='mac',asks=[],reads=[]
  await chats.append(chatId,{role:'user',turnId,text:'Finish the report'})
  const agent={enabled:true,provider:'current',name:'Local model',tools:['files.read'],maxSteps:8,revision:randomUUID()}
  const first={chatId,turnId,target,state:'failed',detail:'Task needs attention',updatedAt:new Date().toISOString(),
    agent:{provider:agent.name,resume:true,steps:[{title:'Read the report',state:'done',target}]}}
  const state=hub.state.bind(hub)
  let turn=first,reply,self=row.self
  hub.state=id=>({...state(id),self,agent,chatSessions:turn?[turn]:[]})
  hub.sessions.handle=(id,data)=>{
    reads.push(data)
    return {session:turn,result:{reply}}
  }
  hub.sessions.ask=(id,data)=>{
    asks.push(data)
    turn={...first,turnId:data.turnId,state:'complete',agent:{...first.agent,resume:false}}
    reply='The report is ready.'
    drop=true // The ask reached the coordinator, but its acknowledgement did not.
    return {session:turn,reply}
  }
  const client=await signedInProfile(),{tab}=client
  const next=tab.locator('#agent-continue')
  const detail=text=>tab.locator('#session-detail').filter({hasText:text}).waitFor()
  const refresh=async()=>{await tab.locator('#refresh').evaluate(button=>button.click());await client.fresh()}
  const send=async()=>{await tab.click('#send');await tab.waitForSelector('#ask:not([aria-busy])')}
  await detail('confirmed reply')
  assert(await next.isHidden())
  assert.equal(asks.length,0)
  const interrupted='Interrupted by a coordinator restart. Review saved files.'
  reply=interrupted
  await refresh()
  await next.waitFor()
  assert.deepEqual(reads[0],{op:'status',chatId,turnId})
  await tab.reload()
  await next.waitFor()
  assert.equal(await tab.locator('#transcript').getByText(interrupted,{exact:true}).count(),1)
  await next.click()
  assert.equal(asks.length,0)
  await detail('Local model')
  await tab.fill('#text','')
  await tab.fill('#text','Summarize the verified report')
  agent.revision=randomUUID()
  await send()
  await detail('settings changed')
  assert.equal(await tab.inputValue('#text'),'Summarize the verified report')
  assert.equal(asks.length,0)
  await next.click()
  await tab.fill('#text','')
  await next.click()
  turn=null
  await send()
  await detail('task changed')
  assert.equal(asks.length,0)
  await next.click()
  turn=first
  await refresh()
  await next.click()
  const saved=row.history
  await chats.refresh()
  await chats.clear(chatId)
  await chats.append(chatId,{role:'user',text:'Unrelated prompt'})
  await send()
  await detail('original prompt')
  assert.equal(asks.length,0)
  await next.click()
  assert(await next.isHidden())
  // Reopen from a verified snapshot, like a second browser after recovery.
  row.history=saved
  await tab.reload()
  await next.waitFor()
  await next.click()
  await tab.fill('#text','')
  await tab.fill('#text','Finish using the earlier result')
  assert.equal(asks.length,0)
  await send()
  await tab.locator('#transcript').getByText('The report is ready.',{exact:true}).waitFor()
  assert.equal(asks.length,1)
  const sent=asks[0]
  assert.equal(sent.agent,true)
  assert.equal(sent.resumeTurnId,turnId)
  assert.equal(sent.agentRevision,agent.revision)
  assert.equal(sent.chatId,chatId)
  assert.equal(sent.target,target)
  assert.equal(sent.text,'Finish using the earlier result')
  assert.notEqual(sent.turnId,turnId)
  await refresh()
  assert.equal(asks.length,1)
  assert(await next.isHidden())
  assert.equal(await tab.locator('#transcript').getByText(interrupted,{exact:true}).count(),1)
  assert.equal(await tab.locator('#transcript').getByText(sent.text,{exact:true}).count(),1)
  // A legacy coordinator has no settings revision. Its original prompt
  // and receipt still work, but a changed peer cannot inherit a confirmation.
  turn=first
  reply=interrupted
  row.history=saved
  delete agent.revision
  await tab.reload()
  await next.click()
  await send()
  await tab.locator('#transcript').getByText('The report is ready.',{exact:true}).waitFor()
  assert.equal(asks.length,2)
  assert.equal(asks[1].resumeTurnId,turnId)
  assert(!Object.hasOwn(asks[1],'agentRevision'))
  turn=first
  row.history=saved
  await tab.reload()
  await next.click()
  self=randomUUID()
  await tab.click('#send')
  await tab.waitForSelector('#desk',{state:'hidden'})
  assert.equal(asks.length,2)
  await client.profile.close()
  pools.delete(row.id)
  console.log('PASS Explicit Agent Continue needs a retained prompt, verified reply, unchanged chat and settings. No replay after reconnect.')
}
async function progressFixture(row,self,target){
  const {hub}=row.source
  const chats=createChats({pool:row.id,key:await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']),
    load:async()=>row.history,save:async({revision,box})=>(row.history={revision:revision+1,box})})
  const sessions=[],updatedAt=new Date().toISOString()
  async function add(title,state,detail,props={}){
    const chatId=randomUUID()
    if(title) await chats.append(chatId,{role:'user',text:title})
    sessions.push({chatId,state,detail,updatedAt,target,turnId:randomUUID(),...props})
    return chatId
  }
  const jobId=randomUUID(),goalId=randomUUID(),offerId=randomUUID(),older=randomUUID()
  const review=await add('Agent proposal','running','Waiting for approval',{agent:{provider:'Local',pending:jobId,
    steps:[{state:'running',target,jobId,title:'Prepare a note',detail:'Hidden detail'}]}})
  await add('Handoff','review','Choose a machine in Constellation',{offerId})
  await add('Blocked plan','failed','Goal needs attention',{goalId})
  await add('Summarize a long 📄 report and find the important action items','running','Reading the report')
  await add('Next task','queued','Next in line')
  await add('Check note','waiting','Waiting for a receipt')
  await add('Expired choice','stopped','Expired')
  await add('Another sender','waiting','Invisible',{jobId:'foreign'})
  await add(null,'running','Not in my conversations')
  const state=hub.state.bind(hub),poolState=hub.pool.state.bind(hub.pool)
  hub.state=id=>{
    const current=state(id)
    if(id!==self) return current
    current.chatSessions=sessions
    current.goals=[{id:goalId,state:'blocked',owner:self,brief:'Blocked plan',createdAt:updatedAt,index:0,mode:'agent',target,
      steps:[{state:'failed',kind:'action',title:'Open the report',target}]}]
    current.jobs=[{id:jobId,target,from:self,action:'note',status:'pending',summary:'Take a note',value:'Example only'},
      {id:'foreign',from:'unrelated',status:'pending',summary:'Other activity',target},
      ...Array.from({length:12},(_,i)=>({id:'receipt-'+i,target,from:self,status:'done',summary:'Done '+i})),
      {id:older,from:self,status:'pending',summary:'Earlier approval',action:'note',target,value:'Original'}]
    return current
  }
  hub.pool.state=id=>({...poolState(id),offers:[{id:randomUUID(),original:target,summary:'Different offer'},
    {id:offerId,original:target,summary:'Matching offer'}]})
  const activity=async()=>{
    await page.click('#sidebar-toggle[aria-expanded=false]')
    await showHistory(page)
    await page.waitForSelector('#work-progress:visible')
  }
  await page.locator('#refresh').evaluate(button=>button.click())
  await fresh()
  await page.setViewportSize({width:340,height:720})
  await activity()
  const work=page.locator('#work-progress')
  assert.deepEqual(await work.locator('button').evaluateAll(els=>els.map(el=>el.dataset.status)),['Review','Review','Blocked','Running','Queued','Waiting'])
  assert.equal(await work.locator('button:visible').count(),4)
  assert(!/Hidden detail|Example only|Another sender|Expired choice|Not in my conversations/.test(await work.textContent()))
  assert(await work.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
  const expand=work.locator('summary')
  await expand.press('Enter')
  assert.equal(await work.locator('button:visible').count(),6)
  await page.keyboard.press('Tab')
  assert.equal(await page.locator(':focus strong').textContent(),'Next task')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#text:visible')
  assert.match(await page.textContent('#session-detail'),/Next in line/)
  await activity()
  await work.locator('[data-chat="'+review+'"]').press('Enter')
  await page.waitForSelector('.agent-request:focus')
  assert.match(await page.textContent('.agent-request'),/Example only/)
  await activity()
  await work.getByRole('button',{name:/Handoff/}).press('Enter')
  await page.waitForSelector('[data-page=machines] #offers article:focus')
  assert.match(await page.textContent('#offers article:focus'),/Matching offer/)
  await activity()
  await work.getByRole('button',{name:/Blocked plan/}).press('Enter')
  await page.waitForSelector('#goals article:focus')
  assert.match(await page.textContent('#goals article:focus'),/Open the report/)
  await activity()
  await work.getByRole('button',{name:/Next task/}).press('Enter')
  await add('Approve earlier note','waiting','Waiting for review',{jobId:older})
  await page.locator('#refresh').evaluate(button=>button.click())
  await fresh()
  await activity()
  await work.getByRole('button',{name:/Approve earlier note/}).press('Enter')
  const card=page.locator('#jobs article:focus')
  await card.waitFor()
  assert.match(await card.textContent(),/Earlier approval/)
  assert.equal(await card.getAttribute('data-job'),older)
  await card.locator('button').first().focus()
  await page.evaluate(()=>{window.approval=document.activeElement;document.getElementById('refresh').click()})
  await fresh()
  assert(await page.evaluate(()=>document.activeElement===window.approval && window.approval.isConnected))
  await page.click('#sidebar-toggle[aria-expanded=false]')
  await page.click('#new-chat')
  hub.state=state
  hub.pool.state=poolState
  await page.locator('#refresh').evaluate(button=>button.click())
  await fresh()
  assert.equal(await work.locator('button').count(),0)
  assert.equal(hub.data.jobs.length,1)
  console.log('PASS History filtering, priority, keyboard, phone layout, approvals and machine choice links.')
}
try{
  const a=await createPool('Studio'),b=await createPool('Travel')
  const other=await a.source.pair()
  await page.route('**/*',route=>intercept(route).catch(e=>{errors.push(e.message);return route.abort().catch(()=>{})}))
  const original=[a.metadata,b.metadata]
  for(const row of [a,b]) row.metadata={id:row.id,expires:row.metadata.expires,offline:true}
  a.metadata.expires=Date.UTC(9999,11,31)
  failPools=true
  await page.goto(site+'/workspace#chat')
  await page.locator('#load-failed').waitFor()
  await page.locator('#offline-pools').waitFor()
  const access=await page.locator('#offline-pools details').textContent()
  assert.match(access,/Linked until you disconnect/)
  assert.doesNotMatch(access,/9999/)
  assert.equal(sends,0)
  assert(!await page.locator('#desk').isVisible())
  assert(!/Studio|Travel/.test(await page.locator('#offline-pools').innerText()))
  await page.getByRole('button',{name:'Try again',exact:true}).click()
  await page.getByText('Still waiting for your coordinator.',{exact:true}).waitFor()
  const offlineB=b.metadata
  b.metadata=original[1]
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
  await page.getByRole('button',{name:'Open Travel',exact:true}).waitFor()
  assert.equal(sends,0,'Waking a different coordinator must not switch the selected pool')
  b.metadata=offlineB
  a.metadata=original[0]
  await fresh()
  assert.equal(sends,1,'Offline discovery must recover automatically with exactly one state request')
  assert.match(await page.locator('#pool-duration').textContent(),/^Expires /)
  assert.match(await page.locator('#pool-picker').textContent(),/Offline/)
  await page.setViewportSize({width:320,height:568})
  await page.click('#sidebar-toggle')
  await page.locator('#account-button').press('ArrowDown')
  assert(await page.locator('#account-panel #pool-picker:focus').isVisible())
  assert(await page.locator('#account-panel').evaluate(el=>{
    const {left,right,bottom}=el.getBoundingClientRect()
    return left>=0 && right<=innerWidth && bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1
  }))
  await page.keyboard.press('Escape')
  assert(await page.locator('#account-button:focus').isVisible())
  await page.setViewportSize({width:1170,height:840})
  b.metadata=original[1]
  console.log('PASS Offline cold start shows no machine names, sends nothing and reconnects without a new invitation.')
  await page.selectOption('#target',other.id)
  await page.fill('#text','Draft A\nSecond line\nThird line')
  await page.locator('#text').evaluate(el=>el.setSelectionRange(2,8,'backward'))
  const before=await selection()
  const previous=sends
  a.metadata={id:a.id,expires:original[0].expires,offline:true}
  await page.evaluate(()=>window.dispatchEvent(new Event('online')))
  await health('retry')
  assert.equal(sends,previous,'The relay already confirmed this machine is offline')
  a.metadata=original[0]
  await fresh()
  assert.equal(sends,previous+1)
  assert.deepEqual(await selection(),before)
  const start=sends
  online=false
  await context.setOffline(true)
  await health('offline')
  assert(await page.isDisabled('#send'))
  await page.press('#text','Enter')
  assert.equal(sends,start)
  const wake=performance.now()
  online=true
  await context.setOffline(false)
  await fresh()
  const wakeMs=Math.round(performance.now()-wake)
  assert(wakeMs<3000)
  assert.deepEqual(await selection(),before)
  assert.equal(await page.inputValue('#target'),other.id)
  assert.equal(sends,start+1)
  assert(await page.locator('#text').evaluate(el=>el===document.activeElement))
  console.log('Browser online to verified fresh state',wakeMs,'ms with one state request')
  // An old read may return after the user moves to an unrelated pool.
  const delay=deferNext()
  await page.locator('#refresh').evaluate(button=>button.click())
  await delay.ready
  const switchStart=performance.now()
  await switchPool(b,'Travel')
  const switchMs=Math.round(performance.now()-switchStart)
  assert.equal(await page.inputValue('#text'),'')
  await page.fill('#text','Draft B')
  delay.resume()
  await page.waitForTimeout(110)
  assert.equal(await page.inputValue('#text'),'Draft B')
  assert.deepEqual(await page.locator('#target option').allTextContents(),['Travel'])
  await switchPool(a,'Studio')
  assert.deepEqual(await selection(),before)
  assert.equal(await page.inputValue('#target'),other.id)
  console.log('Verified different pool while previous read was stalled',switchMs,'ms')
  // Offline and foreground events can arrive together. Do not start a burst.
  const startCount=sends
  await page.evaluate(()=>{
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await fresh()
  assert.equal(sends,startCount+1)
  assert.deepEqual(await selection(),before)
  fail=true
  await page.locator('#refresh').evaluate(button=>button.click())
  await health('retry')
  assert(await page.isDisabled('#send'))
  assert(await page.locator('#refresh').isVisible())
  assert(await page.locator('.topbar').evaluate(bar=>{
    const rect=q=>bar.querySelector(q).getBoundingClientRect()
    const header=bar.getBoundingClientRect(),luma=rect('.la-launch'),sync=rect('#sync-health'),retry=rect('#refresh')
    return Math.abs(luma.left+luma.right-header.left-header.right)<=1 &&
      Math.min(sync.top,retry.top)>=luma.bottom && sync.right<=retry.left && retry.right<=header.right
  }),'Retry and sync details fit below the centred launcher')
  await page.click('#refresh')
  await fresh()
  assert(await page.locator('#refresh').isHidden())
  assert(await page.locator('#sync-health').isHidden())
  assert.deepEqual(await selection(),before)
  a.source.hub.ai.enabled=()=>true
  a.source.hub.think=async query=>{
    assert(query.modelFirst)
    return {action:'note',value:'only once',reply:''}
  }
  await page.fill('#text','Note only once')
  drop=true
  await page.click('#send')
  await page.waitForSelector('#session-stop:visible')
  await fresh()
  assert.equal(a.source.hub.data.jobs.length,1)
  const job=a.source.hub.data.jobs[0]
  assert.equal(job.target,other.id)
  await showHistory(page)
  const progress=page.locator('#work-list button')
  await progress.waitFor()
  assert.match(await progress.textContent(),/Note only once.*Desk PC.*Waiting/)
  await progress.evaluate(el=>{el.focus();window.firstRow=el})
  await page.evaluate(()=>document.getElementById('refresh').click())
  await fresh()
  assert(await progress.evaluate(el=>el===window.firstRow && el===document.activeElement))
  await page.keyboard.press('Enter')
  await page.waitForSelector('#text:visible')
  assert.equal(await page.inputValue('#target'),other.id)
  assert(await page.locator('#text').evaluate(el=>el===document.activeElement))
  await switchPool(b,'Travel')
  assert.equal(await progress.count(),0)
  assert.equal(await page.inputValue('#text'),'Draft B')
  await a.source.hub.resolve(other.id,job.id,{status:'running'})
  await a.source.hub.resolve(other.id,job.id,{status:'done',result:'Received once'})
  await switchPool(a,'Studio')
  await page.locator('#transcript').getByText('Received once',{exact:true}).waitFor()
  assert.equal(await progress.count(),0)
  assert.equal(a.source.hub.data.jobs.length,1)
  assert.equal(b.source.hub.data.jobs.length,0)
  assert(conditionalReads>0 && conditionalWrites>0)
  await progressFixture(a,job.from,other.id)
  await page.setViewportSize({width:340,height:720})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  await page.fill('#text','Never show this draft in Travel')
  const pending=deferNext()
  await page.locator('#refresh').evaluate(button=>button.click())
  await pending.ready
  pools.delete(a.id)
  await page.evaluate(id=>{
    const channel=new BroadcastChannel('luma.workspace.sessions')
    channel.postMessage({removed:id})
    channel.close()
  },a.id)
  await page.waitForFunction(()=>document.querySelector('#target option')?.textContent==='Travel')
  pending.resume()
  await fresh()
  assert.equal(await page.inputValue('#text'),'')
  assert(!/Received once|only once|Never show/.test(await page.textContent('body')))
  pools.delete(b.id)
  await page.evaluate(()=>window.dispatchEvent(new Event('online')))
  await page.waitForSelector('#connect:visible')
  assert.equal(await page.locator('#machines article,#target option,#chat-library .cl-list button,#transcript .message').count(),0)
  assert.equal(await page.locator('#sync-health').isVisible(),false)
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[0,0,''])
  await resumeFixture()
  await pauseFixture()
  await readyFixture()
  await concurrentProfiles()
  assert.deepEqual(errors,[])
  console.log('PASS Offline, resumed tab, conditional sync, receipt recovery, draft isolation, revocation and stale reads.')
}finally{
  for(const resolve of stops) resolve()
  await browser.close()
  for(const f of hubs) f.close()
}

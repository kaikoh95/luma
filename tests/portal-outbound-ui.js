import {workspaceRoute} from '../site/public/workspace-routes.js'
// All HTTP requests are intercepted. A temporary coordinator handles the
// encrypted messages. The pending action and PC receipt below are synthetic.
import assert from 'node:assert/strict'
import {createCipheriv,randomBytes,randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {fixture,reading} from './cloud-fixture.js'
import {createChats} from '../site/public/workspace-chat.js'

export async function portalFixture(test,{hasTouch=false}={}){
  const source=await fixture()
  const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  try{
    const {hub}=source,web=await source.pair('owner','web','Inbox'),desk=await source.pair()
    const key=randomBytes(32),iv=randomBytes(12),binding=randomBytes(32).toString('base64url')
    const pool=randomBytes(16).toString('hex'),cipher=createCipheriv('aes-256-gcm',key,iv)
    cipher.setAAD(Buffer.from('luma.workspace.pool.v1|'+site))
    const invite=JSON.stringify({...web.peer,id:web.id,title:'Home'})
    const box=Buffer.concat([iv,cipher.update(invite),cipher.final(),cipher.getAuthTag()]).toString('base64url')
    let history={revision:0,box:null}
    const chats=createChats({pool,key:await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']),
      load:async()=>history,save:async({revision,box})=>(history={revision:revision+1,box})})
    const chatId=randomUUID(),turnId=randomUUID(),other=randomUUID()
    await chats.append(other,{role:'user',text:'Different conversation'})
    await chats.append(chatId,{role:'user',turnId,text:'Organize a note'})
    const errors=[],fixture={drop:()=>false}
    const page=await browser.newPage({hasTouch,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:1160,height:820}})
    page.setDefaultTimeout(6000)
    await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      const reply=json=>route.fulfill({json})
      if(url.origin===site){
        if(path==='/api/session') return reply({user:{name:'Alex',email:'alex@example.test'},binding,sync:true,
          ...(fixture.methods?{provider:'supabase',supabase:{passportClientId:'test'},
            ...(req.headers()['x-luma-methods'] && req.headers()['x-luma-binding']===binding?{methods:fixture.methods}:{})}:{}),
          ...(req.headers()['x-luma-pools']?{poolKey:key.toString('base64url')}:{})})
        if(path==='/api/tasks' && req.headers()['x-luma-binding']===binding){
          const p=req.postDataJSON()
          if(p.op==='pools') return reply({pools:[{id:pool,box,expires:Date.now()+600000}]})
          if(p.op==='transcript' && p.id===pool) return reply(history)
          if(p.op==='saveTranscript' && p.id===pool && history.revision===p.revision){
            history={revision:p.revision+1,box:p.box}
            return reply({revision:history.revision})
          }
          if((p.op==='send' || p.op==='noteFile') && p.pin===web.peer.pin){
            const result=await source.send(p)
            if(fixture.drop()) return route.abort('connectionreset')
            return reply(result)
          }
        }
        if(['/universe-map.js','/universe-page.js','/universe-client.js','/universe-crypto.js','/universe.css','/account-methods.js','/install-page.js','/install-page.css','/builds.js','/release.js','/assist.js','/usage-chart.js','/usage-chart.css','/usage-search.js','/phone-preview.js','/chat-remotes.js','/beam-view.js','/beam.css','/browser-review.js','/browser-surface.js','/browser-surface.css','/browser-review.css','/conductor.js','/conductor.css','/workspace-clips.js','/workspace-clips.css','/voice-session.js','/sidebar.js','/icons.js','/theme.js','/theme.css','/agent-files.js','/agent-routing.js','/agent-routing.css','/tmux-card.js','/session-view.js','/workspace-home.css','/chat-history.js','/desktop-button.js','/chat-rich.js','/chat-rich.css','/work-preview.css','/work-preview.js','/session-view.css','/workflows.css','/workflows.js','/workflow-plan.js','/diagram-export.js','/workflow-canvas.js','/workflow-canvas.css','/diagram.js','/constellation.css','/constellation.js','/host-move.css','/host-move.js','/host-plan.js','/schedule-time.js',
            '/run-stream.js','/usage-report.js','/table-data.js','/table-preview.js','/table-preview.css','/note-source.css','/note-source.js','/note-passages.js','/note-previews.js','/note-attachments.js','/note-library.js','/note-library.css','/note-lines.js','/note-recorder.css','/note-editor.css','/note-recorder.js','/note-editor.js','/note-rich.js'].includes(path))
          return route.fulfill({path:'web'+path})
        if(workspaceRoute(path)) return route.fulfill({path:'site/public/workspace.html'})
        if(/^\/[a-z0-9.-]+$/.test(path)) return route.fulfill({path:'site/public'+path})
      }
      errors.push('Unexpected request')
      await route.abort()
    })
    const open=async id=>{
      if(!await page.isVisible('#chat-library')) await page.keyboard.press('Control+1')
      await page.locator('#chat-library .cl-list [data-chat="'+id+'"]').click()
    }
    const settled=()=>page.waitForSelector('#refresh[aria-busy=false]:enabled',{state:'attached'})
    const refresh=async()=>{await settled();await page.locator('#refresh').evaluate(button=>button.click());await settled()}
    try{
      await test({fixture,page,hub,web,desk,local:{origin:source.origin,token:source.token},pair:source.pair,cloud:source.cloud,chatId,turnId,other,open,settled,refresh,chats,history:()=>history})
    }finally{
      // A route can still be delivering a reply after the last assertion.
      // Keep later requests offline while existing handlers finish against the live fixture.
      await page.context().setOffline(true)
      await page.unrouteAll({behavior:'wait'})
    }
    assert.deepEqual(errors,[])
  }finally{
    await browser.close()
    source.close()
  }
}

if(import.meta.main) await portalFixture(async({fixture,page,hub,web,desk,chatId,turnId,other,open,settled,refresh,history})=>{
  const value='<img src=x alt="literal">\n'+('文'.repeat(850))+'\nLast line'
  const {job}=hub.enqueue(web.id,hub.device(desk.id,web.id),'Fixture',
    {action:'note',summary:'Save a note',value})
  const step={title:'Prepare a note',state:'running',jobId:job.id,target:desk.id}
  const turn={chatId,turnId,state:'running',target:'mac',updatedAt:new Date().toISOString(),
    agent:{provider:'Local',steps:[step],pending:job.id}}
  const state=hub.state.bind(hub),approve=hub.approveOwn.bind(hub)
  const approvals=[]
  let revision='alpha',drop=false
  hub.state=id=>{
    hub.pool.record(desk.id,{...reading,autoRun:true})
    const snapshot=state(id)
    if(id!==web.id) return snapshot
    return {...snapshot,agent:{...snapshot.agent,enabled:true,revision},chatSessions:[turn]}
  }
  hub.approveOwn=(self,id)=>{
    approvals.push([self,id])
    return approve(self,id)
  }
  fixture.drop=()=>{
    if(drop && approvals.length){drop=false;return true}
  }
  await page.goto(site+'/workspace')
  const button=(parent,name)=>parent.getByRole('button',{name,exact:true})
  const card=page.getByRole('group',{name:'Proposed Agent action'})
  const review=page.getByRole('dialog',{name:'Confirm this action'})
  const start=button(card,'Review details'),submit=button(review,'Approve & run on Desk PC')
  await settled()
  // An unapproved device proposal still has a running turn.
  await page.getByRole('button',{name:'1 Reviews needed'}).click()
  assert.equal(await page.locator('#chat-library [aria-pressed=true]').getAttribute('data-filter'),'attention')
  assert.equal(await page.locator('#chat-library .cl-list > li:visible').count(),1)
  await open(chatId)
  await page.fill('#text','Draft stays here')
  await page.locator('#text').evaluate(el=>el.setSelectionRange(2,8,'backward'))
  assert.equal(await button(card,'Take over').count(),0)
  for(let i=0;i<2;i++){
    await button(card,'Steer').press('Enter')
    assert.equal(await page.getAttribute('#session-steer','aria-checked'),'true')
    assert.deepEqual(await page.locator('#text').evaluate(el=>[el===document.activeElement,el.value,
      el.selectionStart,el.selectionEnd,el.selectionDirection]),[true,'Draft stays here',2,8,'backward'])
  }
  await page.click('#ask .la-more')
  await page.click('#session-steer')
  await start.press('Enter')
  await review.locator('h2:focus').waitFor()
  for(const parent of [card,review]){
    assert.deepEqual(await parent.locator('dd').allTextContents(),['Desk PC','Note',value])
    assert.equal(await parent.locator('img').count(),0)
  }
  await page.keyboard.press('Tab')
  assert(await review.locator('pre:focus').count())
  await page.keyboard.press('Escape')
  await review.waitFor({state:'detached'})
  assert(await start.evaluate(el=>el===document.activeElement))
  await open(other)
  assert.equal(await card.count(),0)
  await page.keyboard.press('Control+,')
  await page.click('#settings-links [data-nav=activity]')
  await button(page.locator('#jobs'),'Run on Desk PC').click()
  assert.equal(await review.locator('pre').textContent(),value)
  await button(review,'Cancel').click()
  await open(chatId)
  assert.equal(await page.inputValue('#text'),'Draft stays here')
  await page.setViewportSize({width:320,height:660})
  await start.click()
  for(const parent of [card,review])
    assert(await parent.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  assert.deepEqual(await review.evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  // Change the coordinator policy and then the destination between review
  // and confirmation. Neither stale approval may be delivered.
  revision='beta'
  await submit.click()
  await review.waitFor({state:'detached'})
  await settled()
  await start.click()
  step.target='mac'
  await submit.click()
  await review.waitFor({state:'detached'})
  await settled()
  assert.deepEqual(approvals,[])
  assert.equal(await card.count(),0)
  step.target=desk.id
  await refresh()
  await start.click()
  drop=true
  await submit.evaluate(el=>{el.click();el.click()})
  await card.getByText('Waiting for the machine’s receipt').waitFor()
  await refresh()
  assert.equal(await card.getByRole('button').count(),0)
  assert.equal(job.status,'pending')
  assert(job.approvedUntil>Date.now())
  await page.locator('#workspace-home').evaluate(button=>button.click())
  await page.getByRole('button',{name:'0 Reviews needed'}).waitFor()
  await open(chatId)
  await hub.resolve(desk.id,job.id,{status:'running'})
  await refresh()
  await card.getByText('Waiting for the machine’s receipt').waitFor()
  assert.deepEqual(approvals,[[web.id,job.id]])
  assert.equal(await page.inputValue('#text'),'Draft stays here')
  await hub.resolve(desk.id,job.id,{status:'done',result:'Saved on PC'})
  delete turn.agent.pending
  step.state='done'
  step.detail='Saved on PC'
  await refresh()
  assert.equal(await card.count(),0)
  await page.getByText(/Saved on PC/).first().waitFor({state:'attached'})
  assert.equal(history().revision,2,'Action data does not belong in the transcript')
  console.log('Portal sender review passed exact proposal, keyboard, phone, draft, isolation, stale state and one-shot approval checks.')
})

if(import.meta.main) await portalFixture(async({page,hub,cloud,web,desk,chatId,turnId,open,settled,refresh,history})=>{
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  const turn={chatId,turnId,state:'running',target:desk.id,updatedAt:new Date().toISOString(),
    agent:{provider:'Fixture model',steps:[]}}
  const decisions=[]
  const device=hub.data.devices.find(d=>d.id===desk.id)
  let revision='alpha'
  function proposal(value){
    const {job}=hub.enqueue(web.id,hub.device(desk.id,web.id),'Fixture',{action:'note',summary:'Save a note',value})
    turn.agent.pending=job.id
    turn.agent.steps.push({title:'Save a note',state:'running',jobId:job.id,target:desk.id})
    return job
  }
  const first=proposal('First item')
  hub.state=id=>{
    const snapshot=state(id)
    if(id!==web.id) return snapshot
    return {...snapshot,agent:{...snapshot.agent,enabled:true,canConfigure:true,revision},chatSessions:[structuredClone(turn)]}
  }
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    if(op==='approve') decisions.push({op,id:request.id})
    if(op==='sessions' && data.op==='takeover'){
      decisions.push(data)
      await hub.resolve(self,data.jobId,{status:'cancelled'})
      delete turn.agent.pending
      delete turn.agent.takeoverJob
      turn.agent.handoff={kind:'computer',id:randomUUID()}
      return {ok:true}
    }
    if(op==='sessions' && data.op==='status' && turn.agent.handoff){
      const session=structuredClone(turn)
      Object.assign(session.agent.handoff,{message:'Complete the step yourself.',action:'Only hand back after finishing.',
        machine:'Desk PC',machineId:desk.id,canRequestScreen:false})
      return {session}
    }
    return handle(self,request,signal)
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const card=page.getByRole('group',{name:'Proposed Agent action'})
  const button=name=>card.getByRole('button',{name,exact:true})
  const approve=button('Approve once'),take=button('Take over')
  const twice=control=>control.evaluate(el=>{el.click();el.click()})
  await page.fill('#text','Keep this draft')
  revision='beta'
  await approve.press('Enter')
  await settled()
  assert.deepEqual(decisions,[],'A changed Agent revision requires a fresh decision')
  device.capabilities=['timer']
  await approve.click()
  await settled()
  assert.equal(await approve.count(),0)
  assert.deepEqual(decisions,[],'A lost destination grant blocks one-click approval')
  device.capabilities=['note','timer']
  await refresh()
  await twice(approve)
  await card.getByText('Waiting for the machine’s receipt').waitFor()
  assert.equal(await page.locator('dialog[open]').count(),0)
  assert.deepEqual(decisions,[{op:'approve',id:first.id}])
  assert(first.approvedUntil>Date.now())
  await hub.resolve(desk.id,first.id,{status:'running'})
  await hub.resolve(desk.id,first.id,{status:'done',result:'Saved on PC'})
  turn.agent.steps[0].state='done'
  const next=proposal('Second item')
  turn.agent.takeoverJob=first.id
  await refresh()
  assert.equal(await take.count(),0)
  turn.agent.takeoverJob=next.id
  await refresh()
  await page.setViewportSize({width:320,height:680})
  await take.waitFor()
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  assert.deepEqual(await card.evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  delete turn.agent.takeoverJob
  await take.press('Enter')
  await settled()
  assert.equal(await take.count(),0)
  assert.equal(decisions.length,1,'Taking over requires the same live marker on recheck')
  turn.agent.takeoverJob=next.id
  await refresh()
  await twice(take)
  await page.locator('#agent-handoff').getByText('Complete the step yourself.').waitFor()
  assert.equal(await card.count(),0)
  assert.equal(next.status,'cancelled')
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  assert.deepEqual(decisions,[{op:'approve',id:first.id},{op:'takeover',jobId:next.id,chatId,turnId}])
  assert.equal(history().revision,2)
  console.log('Portal inline approval, destination grants, exact takeover, keyboard, narrow layout and receipt checks passed.')
})

// A scoped choice comes only from the current coordinator proposal. Capture
// its encrypted request at the receiver without authorizing a real device.
if(import.meta.main) await portalFixture(async({page,hub,cloud,web,desk,chatId,turnId,open,settled,refresh})=>{
  const {job}=hub.enqueue(web.id,hub.device(desk.id,web.id),'Fixture',{action:'note',summary:'Save a note',value:'Fixture'})
  const turn={chatId,turnId,state:'running',target:desk.id,updatedAt:new Date().toISOString(),
    agent:{provider:'Fixture model',pending:job.id,steps:[{title:'Write a note',state:'running',jobId:job.id,target:desk.id}]}}
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud),decisions=[]
  let grant
  hub.state=id=>{
    const snapshot=state(id)
    if(id!==web.id) return snapshot
    snapshot.jobs=snapshot.jobs.map(j=>j.id===job.id?{...j,canApproveChat:!!grant,approvalScope:grant}:j)
    return {...snapshot,agent:{...snapshot.agent,enabled:true,canConfigure:true},chatSessions:[structuredClone(turn)]}
  }
  cloud.handle=async(self,request,signal)=>{
    if(request.op!=='approve') return handle(self,request,signal)
    decisions.push([self,request.id,request.data])
    return {ok:true}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const card=page.getByRole('group',{name:'Proposed Agent action'})
  const button=name=>card.getByRole('button',{name,exact:true})
  const allow=button('Approve for this chat')
  await button('Approve once').waitFor()
  assert.equal(await allow.count(),0)
  grant='Create notes on <Desk PC>'
  await refresh()
  await allow.waitFor()
  assert.match(await card.innerText(),/Create notes on <Desk PC>/)
  await allow.evaluate(el=>el.click())
  assert.deepEqual(decisions,[])
  grant='Create notes on Desk PC'
  await allow.press('Enter')
  await settled()
  assert.deepEqual(decisions,[],'Changing a scope during a check invalidates the click')
  await page.setViewportSize({width:320,height:680})
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  await button('Review details').press('Enter')
  const dialog=page.getByRole('dialog',{name:'Confirm this action'})
  await dialog.getByRole('button',{name:'Approve for this chat'}).waitFor()
  grant=undefined
  await dialog.getByRole('button',{name:'Approve for this chat'}).press('Space')
  await dialog.waitFor({state:'hidden'})
  await settled()
  assert.equal(await allow.count(),0)
  assert.deepEqual(decisions,[],'A withdrawn grant cannot be submitted from a dialog')
  grant='Create notes on Desk PC'
  await refresh()
  await allow.press('Enter')
  await settled()
  assert.deepEqual(decisions,[[web.id,job.id,{scope:'chat'}]])
  console.log('Portal approval grants passed explicit scope, revocation, stale response, keyboard, 320px and encrypted transport checks.')
})

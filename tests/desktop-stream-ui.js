// Offline state and held reads exercise actual desktop, direct and linked UI.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'

const origin='http://127.0.0.1:19384'
const errors=[]
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})

async function open(mode,live=true,agentCase){
  const desktop=mode==='desktop',linked=mode==='linked'
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    viewport:desktop?{width:1110,height:800}:{width:320,height:720}})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  const assets=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const name=['/','/linked'].includes(url.pathname)?desktop?'index.html':'peer.html':url.pathname.slice(1)
    if(url.origin!==origin || !/^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected network request')
      return route.abort()
    }
    assets.push(name)
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.clock.install({time:new Date('2026-05-04T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-05-04T10:00:01Z'))
  await page.addInitScript(({desktop,linked,live,agentCase})=>{
    const self=desktop?'mac':'viewer',base=linked?'/v1/linked/':'/v1/'
    const device={accountId:'owner',accountName:'Ada',shared:false,online:true,capabilities:['note']}
    const agent={live,serial:1,provider:'Fixture',steps:[],files:[],usage:{calls:1,output:7},
      ...(desktop?{startedAt:new Date(Date.now()-3599000).toISOString()}:{})}
    const turn={chatId:'conversation',turnId:'run',target:'mac',detail:'Starting the task',state:'queued',agent}
    const job={id:'pending',from:'mac',target:'tablet',action:'note',summary:'Save a note',value:'Demo',status:'pending',canReview:true}
    const data={self,account:{id:'owner',name:'Ada'},profile:{},accounts:[],jobs:[job],timers:[],goals:[],
      schedules:[],notes:[],managedDevices:[],shares:[],addresses:[],clips:[],chatSessions:[turn],
      pool:{machines:[],offers:[],reserve:{}},agent:{enabled:true,name:'Fixture',tools:[]},
      devices:[{...device,id:'mac',platform:'macos',name:'Studio Mac'},{...device,id:'tablet',name:'Tablet & Desk',platform:'windows'},
        ...(!desktop?[{...device,id:self,name:'Viewer',platform:linked?'macos':'web'}]:[])]}
    if(desktop){
      const earlier=Array.from({length:20},(_,i)=>({text:'Previous '+i,reply:'Original answer '+i,phase:'complete',received:true}))
      localStorage.setItem('chats',JSON.stringify([{id:'conversation',title:'Live demo',target:'mac',items:[
        ...earlier,{text:'Agent: check the table',turnId:'run',phase:'queued',target:'mac'}
      ]},{id:'another',title:'Another chat',items:[{text:'Hello',reply:'Welcome',received:true}]}]))
    }
    if(agentCase){
      if(agentCase==='member') Object.assign(data.account,{id:'other',role:'member'})
      else data.account.role='owner'
      Object.assign(data.agent,{modelLed:true,external:true,name:'Agent provider'})
      data.intelligence={enabled:true,local:false,name:'Chat provider'}
      if(agentCase==='resume') data.agent.startInAgent=false
      else data.chatSessions=[]
    }
    const f=window.fixture={data,turn,watch:[],operations:[],asks:[],hidden:false}
    Object.defineProperty(document,'hidden',{get:()=>f.hidden})
    f.hide=hidden=>{f.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'))}
    f.push=(cursor,text,ended=false,index=f.watch.length-1,accountId='owner')=>{
      const state=ended?'complete':'running'
      const session={...turn,self,accountId,state,detail:'Public status',agent:{...agent,serial:cursor,
        checks:f.checks,usage:{calls:cursor,output:12},steps:[{title:'Fixture',detail:'Internal step detail'}]}}
      if(ended) data.chatSessions=[session]
      const events=[{seq:cursor,kind:'tool',state,text,target:'tablet'}]
      f.watch[index].reply({ok:true,json:async()=>({session,events,cursor,ended})})
    }
    window.fetch=async(path,init)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'offline'})
      if(path===base+'state' && init.method==='GET') return f.signedOut?Response.json({},{status:401}):Response.json(data)
      const body=JSON.parse(init.body||'{}')
      if(!desktop && path===base+'ask' && f.answer){
        f.operations.push('ask')
        f.asks.push(body)
        const session={self,accountId:data.account.id,state:'complete',chatId:body.chatId,turnId:body.turnId,
          ...f.answer.session}
        if(!f.mismatch) data.chatSessions=[session]
        const {session:_,...answer}=f.answer
        return Response.json({session,...answer})
      }
      if(path!==base+'sessions' || init.method!=='POST'){
        f.operations.push('unexpected')
        throw Error('Unexpected operation')
      }
      f.operations.push(body.op)
      if(body.op==='watch'){
        // Resolve even cancelled reads on demand, to simulate a late packet.
        return new Promise(reply=>f.watch.push({body,reply,signal:init.signal}))
      }
      if(body.op==='status'){
        const response=Response.json({session:data.chatSessions[0],result:f.status||{reply:'Verified final receipt'}})
        if(f.holdStatus) return new Promise(resolve=>{f.releaseStatus=()=>resolve(response)})
        return response
      }
      if(!desktop && body.op==='stop'){
        const session={...turn,self,accountId:data.account.id,state:'stopped',detail:'Stopped after one save',
          agent:{...agent,checks:f.checks}}
        data.chatSessions=[session]
        return Response.json({session,result:{reply:session.detail}})
      }
      throw Error('Unexpected session operation')
    }
  },{desktop,linked,live,agentCase})
  if(linked || desktop) await withKey(page,'offline')
  await page.goto(origin+(linked?'/linked':'/'))
  if(desktop){
    await page.click('aside [data-do=chats]')
    await page.click('.cl-list [data-chat=conversation]')
  }
  if(live) await page.locator('.run-progress').waitFor()
  await page.clock.runFor(40)
  return {page,assets}
}

async function exercise(mode){
  const {page,assets}=await open(mode)
  const desktop=mode==='desktop'
  assert.equal(await page.locator('main header [data-do=new]').count(),0)
  assert(assets.includes('chat-progress.js') && assets.includes('run-stream.js'))
  const card=page.locator('.run-progress')
  const checks=page.getByRole('group',{name:'Execution checks'})
  assert.equal(await checks.count(),0)
  const stage=card.locator('.progress-stage')
  assert.equal(await card.evaluate(el=>el.open),false)
  assert(await card.evaluate(el=>el.offsetHeight<=48))
  await card.locator('summary').press('Enter')
  assert(await card.evaluate(el=>el.open))
  const count=()=>page.evaluate(()=>fixture.watch.length)
  const tick=(ms=300)=>page.clock.runFor(ms)
  assert.equal(await count(),1)
  assert.deepEqual(await page.evaluate(()=>fixture.watch[0].body),{op:'watch',turnId:'run',chatId:'conversation',after:0})
  assert.equal(await card.locator('time').textContent(),desktop?'59 min':'')
  assert.equal(await card.locator('[role=status][aria-live=polite]').count(),1)
  assert.equal(await card.locator('time[aria-live=off]').count(),1)
  const control=page.locator(desktop?'#session-bar [data-do=stop-turn]':'#session-bar [data-do=steer-turn]')
  await control.focus()
  await page.evaluate(()=>{
    const f=fixture
    f.node=document.querySelector('.run-progress')
    f.focus=document.activeElement
    f.top=document.querySelector('#content').scrollTop=70
    f.checks={total:4,verified:1,items:[
      {kind:'inspection',name:'private query',verified:true},
      {kind:'save',name:'Q'.repeat(84)+'.csv',verified:false},
      {kind:'calculation',verified:false},{kind:'action',verified:false}
    ]}
    f.push(2,'Reading <b>data</b>')
  })
  await tick()
  assert.equal(await stage.textContent(),'Reading <b>data</b>')
  assert.equal(await stage.locator('b').count(),0)
  assert.equal(await card.locator('bdi').innerText(),'Tablet & Desk')
  assert.equal(await card.locator('small span').innerText(),'2 model calls')
  assert.equal(await checks.getAttribute('aria-live'),'off')
  assert.equal(await checks.locator('li').count(),4)
  assert.equal(await checks.locator('li[data-verified=true]').count(),1)
  assert.match(await checks.textContent(),/1 of 4 checks verified.*Inspection.*Save Q+\.csv.*Calculation.*Device action/s)
  assert.doesNotMatch(await checks.textContent(),/private query|%/)
  assert(await checks.evaluate(el=>el.previousElementSibling.matches('.run-progress')))
  assert.equal(await page.locator('.answer:has(.run-progress) .bubble:visible').count(),0)
  assert.equal(await page.locator('.answer:has(.run-progress)').count(),1)
  assert(await page.evaluate(()=>fixture.focus===document.activeElement && fixture.node.isConnected &&
    !localStorage.getItem('chats')?.includes('Reading <b>') && !document.body.innerText.includes('Internal step detail')))
  if(desktop) assert.equal(await page.locator('#content').evaluate(el=>el.scrollTop),70)
  assert.equal(await page.evaluate(()=>fixture.watch.at(-1).body.after),2)
  await page.evaluate(()=>{
    fixture.checks.items[2].verified=true
    fixture.checks.verified++
    fixture.push(3,'Comparing totals')
  })
  await tick(800)
  assert(await card.evaluate(el=>el.open),'Polling preserves the expanded progress line')
  assert.equal(await stage.innerText(),'Comparing totals')
  assert.equal(await card.locator('[role=status]').textContent(),'Comparing totals · Tablet & Desk')
  assert.equal(await card.locator('time').textContent(),desktop?'1 hr':'')
  assert.equal(await card.locator('ol li').count(),1)
  assert.match(await checks.textContent(),/2 of 4 checks verified/)
  assert(await page.evaluate(()=>['#content','.run-progress','.agent-checks','.agent-checks li:nth-child(2)'].every(s=>{
    const el=document.querySelector(s)
    return el.scrollWidth<=el.clientWidth+1
  })))
  await page.evaluate(()=>fixture.hide(true))
  assert(await page.evaluate(()=>fixture.watch.at(-1).signal.aborted))
  const hidden=await count()
  await tick(1000)
  assert.equal(await count(),hidden)
  await page.evaluate(()=>fixture.hide(false))
  await tick()
  assert.equal(await count(),hidden+1)
  assert.equal(await stage.innerText(),'Comparing totals','A slower state refresh cannot roll the live label back')
  assert.match(await checks.textContent(),/2 of 4 checks verified/,'The same applies to checks')
  if(desktop){
    // The same Agent turn can now require a decision. Its job card takes
    // the place of the reply bubble, and must coexist with live progress.
    await page.evaluate(()=>{
      fixture.turn.state='running'
      fixture.turn.agent.pending='pending'
      window.dispatchEvent(new Event('focus'))
    })
    await tick()
    const review=page.locator('[data-do=review-outbound]')
    assert(await page.locator('.answer:has(.run-progress) .job').isVisible())
    assert.equal(await count(),hidden+1,'A replacement card did not create another watcher')
    await review.click()
    await page.locator('#outbound-confirm').focus()
    await page.evaluate(()=>fixture.push(4,'Reviewing totals'))
    await tick()
    assert.equal(await page.evaluate(()=>fixture.watch.at(-1).body.after),4)
    assert(await page.evaluate(()=>document.activeElement.id==='outbound-confirm'))
    await page.keyboard.press('Escape')
    await page.evaluate(()=>{delete fixture.turn.agent.pending})
    await page.click('aside [data-do=chats]')
    await page.locator('.cl-list [data-chat=another]').click()
    assert(await page.evaluate(()=>fixture.watch.at(-1).signal.aborted))
    await page.evaluate(()=>fixture.push(5,'Late update from old chat'))
    await tick()
    assert.equal(await card.count(),0)
    assert.equal(await checks.count(),0)
    assert.doesNotMatch(await page.locator('#content').innerText(),/Late update|Comparing totals/)
    await page.click('aside [data-do=chats]')
    await page.locator('.cl-list [data-chat=conversation]').click()
    await tick()
    await page.evaluate(()=>fixture.push(5,'Other account',false,undefined,'guest'))
    await tick()
    assert.equal(await checks.count(),0)
    assert.doesNotMatch(await stage.innerText(),/Other account/)
    await page.evaluate(()=>fixture.push(6,'Resumed'))
    await tick()
    assert.equal(await stage.innerText(),'Resumed')
  }
  if(mode==='direct'){
    await page.evaluate(()=>{fixture.signedOut=true;fixture.hide(true);fixture.hide(false)})
    await tick()
    assert.equal(await card.count(),0)
    assert.equal(await checks.count(),0)
    assert(await page.locator('#connect').isVisible())
  }else{
    await page.evaluate(()=>{
      fixture.checks={total:4,verified:3}
      fixture.push(7,'Complete',true)
    })
    await tick()
    await page.getByText('Verified final receipt',{exact:true}).waitFor()
    assert.equal(await card.count(),0)
    if(desktop){
      assert.equal(await checks.count(),0)
      await page.locator('.agent-trace>summary').press('Enter')
    }
    assert.match(await checks.innerText(),/3 of 4 checks verified.*Summary only/s)
    assert.equal(await checks.locator('li').count(),0)
    assert.match(await checks.textContent(),/Review the result for quality/)
    const operations=await page.evaluate(()=>fixture.operations)
    assert.deepEqual(operations.filter(op=>op!=='watch'),['status'])
    const total=await count()
    await tick(4000)
    assert.equal(await count(),total)
    if(desktop){
      await page.clock.resume()
      assert.deepEqual(await page.evaluate(async()=>(await axe.run('.agent-checks')).violations.map(v=>v.id)),[])
    }
  }
  await page.close()
}

async function newPhoneChat(page){
  await page.getByRole('button',{name:'Toggle navigation'}).click()
  const menu=page.getByRole('navigation',{name:'Main'})
  await menu.getByRole('button',{name:'New chat',exact:true}).click()
  await menu.waitFor({state:'hidden'})
  await page.locator('#welcome').waitFor()
  assert.equal(await page.locator('#input').inputValue(),'')
}

async function peerReceipts(mode){
  const {page}=await open(mode)
  const checks=page.getByRole('group',{name:'Execution checks'})
  const summary={total:2,verified:1,items:[{kind:'save',name:'Totals.csv',verified:true},{kind:'action',verified:false}]}
  await page.evaluate(checks=>{fixture.checks=checks},summary)
  if(mode==='direct') await page.evaluate(()=>fixture.push(2,'Finished',true))
  else await page.locator('[data-do=stop-turn]').click()
  await page.clock.runFor(350)
  await page.locator('.bubble').filter({hasText:mode==='direct'?'Verified final receipt':'Stopped after one save'}).waitFor()
  assert.equal(await page.locator('#content [data-do=usage]').count(),0)
  assert.equal(await page.locator('aside [data-do=usage]').count(),1)
  assert.equal(await checks.count(),1)
  assert.match(await checks.textContent(),/1 of 2 checks verified.*Save Totals.csv.*No receipt/s)
  assert.equal(await page.locator('.run-progress').count(),0)
  const first=await checks.elementHandle()
  await page.clock.runFor(4000)
  assert(await first.evaluate(el=>el.isConnected))
  const send=async(reply,session,mismatch=false)=>{
    await page.evaluate(options=>{fixture.answer=options;fixture.mismatch=options.mismatch},{reply,session,mismatch})
    await page.locator('#input').fill('Fixture')
    await page.locator('#input').press('Enter')
    await page.clock.runFor(100)
    await page.getByText(mismatch?'The chat changed. Check the latest result.':reply,{exact:true}).waitFor()
  }
  // A foreground result is authoritative immediately. A subsequent ordinary
  // chat turn must leave its two predecessors' distinct receipts unchanged.
  await send('Immediate',{agent:{checks:{total:1,verified:1,items:[{kind:'calculation',verified:true}]}}})
  await send('Regular answer',{})
  assert.equal(await checks.count(),2)
  assert.equal(await page.locator('.answer:has(.agent-checks) .bubble').last().textContent(),'Immediate')
  assert.match(await checks.last().textContent(),/Calculation/)
  await send('Mismatched receipt',{[mode==='direct'?'accountId':'turnId']:'unrelated',agent:{checks:summary}},true)
  assert.doesNotMatch(await page.locator('#content').innerText(),/Mismatched receipt/)
  assert.equal(await checks.count(),2)
  assert.deepEqual(await page.evaluate(()=>fixture.operations.filter(op=>op!=='watch')),
    [mode==='direct'?'status':'stop','ask','ask','ask'])
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,Object.keys(sessionStorage)]),[0,[]])
  if(mode==='linked') await newPhoneChat(page)
  else await page.evaluate(()=>{
    fixture.data.pool.id='replacement'
    fixture.data.chatSessions=[]
    fixture.hide(true)
    fixture.hide(false)
  })
  await page.clock.runFor(100)
  await checks.first().waitFor({state:'detached'})
  assert.equal(await page.locator('.agent-checks').count(),0)
  assert.doesNotMatch(await page.locator('#content').textContent(),/Totals.csv|Immediate/)
  await page.close()
}

async function peerAgent(mode){
  const {page}=await open(mode,false,'new')
  const draft=page.locator('#input')
  const selected=async enabled=>{
    assert.equal(await page.locator('#agent-toggle').count(),0)
    // The mocked response body resolves on the browser event loop, even with
    // the page clock paused. Wait for the new state before checking the label.
    const notice=page.locator('#provider-notice')
    const expected=enabled?/Agent provider/:/Chat provider/
    await notice.filter({hasText:expected}).waitFor({state:'attached'})
    assert.match(await notice.textContent(),expected)
    assert.equal(await draft.getAttribute('aria-describedby'),'provider-notice')
  }
  const change=async enabled=>{
    await page.evaluate(enabled=>{
      fixture.data.agent.startInAgent=enabled
      fixture.data.account.name='Owner '+enabled
      fixture.hide(false)
    },enabled)
    await page.clock.runFor(100)
    await page.locator('#privacy').filter({hasText:'Owner '+enabled}).waitFor({state:'attached'})
  }
  const send=async(text,agent)=>{
    await page.evaluate(reply=>fixture.answer={reply},'Reply to '+text)
    await draft.press('Enter')
    await page.clock.runFor(100)
    await page.getByText('Reply to '+text,{exact:true}).waitFor()
    assert.deepEqual(await page.evaluate(()=>{const m=fixture.asks.at(-1);return [m.text,m.agent===true]}),[text,agent])
    assert(await page.locator('#provider-notice').isHidden())
    assert.equal(await draft.getAttribute('aria-describedby'),null)
  }
  await draft.waitFor()
  await selected(true)
  assert.match(await page.locator('#provider-notice').textContent(),/Agent provider.*External.*Charges/)
  assert(await page.locator('#composer').evaluate(node=>node.scrollWidth<=node.clientWidth+1))
  await draft.fill('Keep this task')
  await change(false)
  await selected(true)
  await send('Keep this task',true)
  await newPhoneChat(page)
  await selected(true)
  await draft.fill('Existing draft')
  await page.getByRole('button',{name:'Toggle navigation'}).click()
  await page.locator('aside').getByRole('button',{name:'Close navigation'}).click()
  assert.equal(await draft.inputValue(),'Existing draft')
  await change(true)
  await selected(true)
  await send('Existing draft',true)
  await newPhoneChat(page)
  await selected(true)
  await draft.fill('Unsent')
  await page.evaluate(()=>{fixture.data.agent.enabled=false;fixture.hide(false)})
  await page.clock.runFor(100)
  await selected(false)
  assert.equal(await draft.inputValue(),'Unsent')
  await send('Unsent',false)
  assert.deepEqual(await page.evaluate(()=>fixture.operations),['ask','ask','ask'])
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,Object.keys(sessionStorage)]),[0,[]])
  await page.close()
  const resumed=await open(mode,false,'resume')
  await resumed.page.locator('#session-bar').waitFor()
  assert.equal(await resumed.page.locator('#agent-toggle').count(),0)
  assert(await resumed.page.locator('#provider-notice').isHidden())
  assert.equal(await resumed.page.locator('#provider-notice').textContent(),'')
  assert.equal(await resumed.page.locator('#input').getAttribute('aria-describedby'),null)
  await resumed.page.close()
  const member=await open(mode,false,'member')
  await member.page.locator('#input').waitFor()
  assert.ok(await member.page.locator('#agent-toggle').isHidden())
  assert.doesNotMatch(await member.page.locator('#provider-notice').textContent(),/Agent provider/)
  await member.page.close()
}

async function linkedJobs(){
  const {page}=await open('linked',false,'new')
  const target=page.locator('#target'),draft=page.locator('#input')
  assert.equal(await target.inputValue(),'mac')
  assert.match(await target.locator('option:checked').textContent(),/Coordinator.*Studio Mac/)
  assert.match(await target.locator('[value=viewer]').textContent(),/Viewer.*Here/)
  assert.equal(await page.locator('#agent-toggle').count(),0)
  const send=async(id,background)=>{
    await page.evaluate(({id,background})=>{
      const job={id,from:'viewer',target:'mac',action:'note',summary:'Save a note',createdAt:new Date().toISOString(),status:'pending'}
      fixture.data.jobs=[job]
      const session={state:'waiting',target:job.target,jobId:id,detail:'Waiting for approval'}
      fixture.status={reply:session.detail,job}
      fixture.answer={session,...(background?{background:true}:fixture.status)}
    },{id,background})
    await draft.fill('Note '+id)
    await draft.press('Enter')
    await page.clock.runFor(100)
    await page.locator('[data-job="'+id+'"] .status.pending').waitFor()
    const {turnId,target}=await page.evaluate(()=>fixture.asks.at(-1))
    assert.equal(target,'mac')
    return page.locator('[data-reply="'+turnId+'"]')
  }
  const first=await send('first',true)
  assert.match(await first.textContent(),/Waiting for approval/)
  await draft.fill('Preserve this')
  await page.evaluate(()=>{
    const job=fixture.data.jobs[0]
    fixture.data.jobs=[{...job,from:'someone-else',status:'done',result:'Wrong sender'},
      {...job,id:'wrong',status:'done',result:'Wrong job'}]
    fixture.hide(false)
  })
  await page.clock.runFor(100)
  assert.doesNotMatch(await page.locator('#content').textContent(),/Wrong/)
  await page.evaluate(()=>{
    Object.assign(fixture.data.jobs[0],{from:'viewer',status:'running',result:''})
    fixture.hide(false)
  })
  await page.clock.runFor(100)
  assert.match(await first.textContent(),/Running/)
  await page.evaluate(()=>{
    Object.assign(fixture.data.jobs[0],{status:'done',result:'Saved <b>first</b>.'})
    fixture.data.chatSessions[0].state='complete'
    fixture.hide(false)
  })
  await page.clock.runFor(100)
  assert.equal(await first.textContent(),'Saved <b>first</b>.')
  assert.equal(await first.locator('b').count(),0)
  assert.equal(await draft.inputValue(),'Preserve this')
  const second=await send('second',false)
  await page.evaluate(()=>{
    fixture.data.jobs[0].status='declined'
    fixture.data.chatSessions[0].state='failed'
    fixture.hide(false)
  })
  await page.clock.runFor(100)
  assert.match(await second.textContent(),/declined/i)
  assert.equal(await first.textContent(),'Saved <b>first</b>.')
  assert.deepEqual(await page.evaluate(()=>fixture.operations),['ask','status','ask'])
  // Removing an idle selection must not silently make another machine the target.
  await target.selectOption('tablet')
  await page.evaluate(()=>{fixture.data.devices.splice(1,1);fixture.hide(false)})
  await page.clock.runFor(100)
  assert.equal(await target.inputValue(),'')
  await draft.fill('Keep me')
  await draft.press('Enter')
  await page.clock.runFor(100)
  assert.equal(await draft.inputValue(),'Keep me')
  assert.equal(await page.evaluate(()=>fixture.asks.length),2)
  assert.ok(await target.evaluate(t=>t===document.activeElement))
  await page.close()
}

async function lateReceipt(){
  const {page}=await open('direct')
  await page.evaluate(()=>{
    fixture.holdStatus=true
    fixture.checks={total:1,verified:1,items:[{kind:'save',name:'Other-account.md',verified:true}]}
    fixture.push(2,'Done',true)
  })
  await page.clock.runFor(350)
  await page.locator('#session-bar').waitFor({state:'hidden'})
  await page.evaluate(()=>{
    fixture.data.account.id='new-account'
    fixture.data.account.name='Replacement'
    fixture.data.chatSessions=[]
    fixture.hide(true)
    fixture.hide(false)
  })
  await page.clock.runFor(100)
  await page.locator('#greeting').filter({hasText:'Replacement'}).waitFor({state:'attached'})
  await page.evaluate(()=>fixture.releaseStatus())
  await page.clock.runFor(100)
  assert.equal(await page.locator('.agent-checks').count(),0)
  assert.doesNotMatch(await page.locator('#content').textContent(),/Other-account|Verified final receipt/)
  await page.close()
}
try{
  const legacy=await open('desktop',false)
  assert(!legacy.assets.includes('chat-progress.js') && !legacy.assets.includes('run-stream.js'))
  assert.equal(await legacy.page.evaluate(()=>fixture.watch.length),0)
  assert.equal(await legacy.page.locator('.agent-checks').count(),0)
  await legacy.page.close()
  const {page}=await open('direct',false)
  await page.evaluate(()=>{fixture.turn.state='complete';fixture.hide(false)})
  await page.getByText('Verified final receipt',{exact:true}).waitFor()
  assert.equal(await page.locator('.agent-checks').count(),0)
  assert.deepEqual(await page.evaluate(()=>fixture.operations),['status'])
  await page.close()
  for(const mode of ['desktop','direct','linked']) await exercise(mode)
  for(const mode of ['direct','linked']) await peerReceipts(mode)
  for(const mode of ['direct','linked']) await peerAgent(mode)
  await linkedJobs()
  await lateReceipt()
  assert.deepEqual(errors,[])
  console.log('PASS Agent stream · desktop, direct browser, linked Mac, owner defaults, disclosures, focus, scroll, elapsed time, verification checks, revocation and scoped final receipts')
}finally{await browser.close()}

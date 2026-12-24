// Deterministic workload with a simulated clock, in-memory requests and native
// bridge stubs. No live coordinator, system clipboard, model or screen access.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'

const origin='http://127.0.0.1:19382'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
async function open(native,library=false){
  const page=await browser.newPage({offline:true,viewport:{width:1160,height:800},reducedMotion:'reduce',serviceWorkers:'block'})
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)||'index.html'
    if(url.origin!==origin || !/^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({path:'web/'+name})
  })
  await page.clock.install({time:new Date('2026-01-02T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-01-02T10:00:01Z'))
  await page.addInitScript(({native,library})=>{
    const items=(n,f)=>Array.from({length:n},(_,i)=>f(i))
    const now=new Date().toISOString()
    const chats=items(35,i=>({
      id:'c'+i,title:'Chat '+i,target:'mac',
      items:items(60,j=>({text:'Turn '+i+' / '+j,reply:'Result '+j+' · '+'word '.repeat(60),phase:'complete',
        received:true,target:'mac',assigned:'mac',turnId:'t'+i+'-'+j}))
    }))
    const sessions=chats.map((chat,i)=>{
      const msg=chat.items.at(-1)
      if(native && i<=12){
        msg.phase='running'
        delete msg.received
        delete msg.reply
        if(!i) msg.agent={provider:'Fixture',autoSteps:true,steps:items(31,j=>({state:'done',title:'Step '+j})),files:[]}
      }
      return {chatId:chat.id,turnId:msg.turnId,state:msg.phase,target:'mac',agent:msg.agent}
    })
    if(library){
      chats[17].title='Café <b>Studio</b>'
      chats[17].agentMode=true
      Object.assign(sessions[17],{state:'stopped',agent:{paused:true}})
      Object.assign(chats[17].items.at(-1),{phase:'stopped',agent:{paused:true}})
      sessions[18].state=chats[18].items.at(-1).phase='review'
    }
    localStorage.setItem('chats',JSON.stringify(chats))
    const data={
      self:'mac',account:{id:'owner',name:'Fixture'},profile:{intelligence:true,autoClip:true},clipSync:true,
      clips:items(50,i=>({id:'clip'+i,kind:'text',text:'needle '+i+' '+('x'.repeat(890)),from:'mac',createdAt:now})),
      jobs:items(100,i=>({id:'j'+i,action:'note',target:'mac',from:'mac',createdAt:now,summary:'Note '+i,status:'done'})),
      timers:[],goals:[],schedules:[],notes:[],accounts:[],managedDevices:[],shares:[],addresses:[],
      devices:[{id:'mac',name:'Fixture Mac',platform:'macos',online:true,capabilities:['note','timer']}],
      metrics:{sessions:chats.map(chat=>({id:chat.id,here:true,category:'Chat',calls:2,input:20,updatedAt:now}))},
      pool:{machines:[{id:'mac',status:'ready',series:[]}],offers:[],reserve:{cpu:15,memory:15,disk:15}},
      chatSessions:sessions,agent:{enabled:true,name:'Fixture',tools:[],modelLed:true,startInAgent:false},
      appCatalog:{apps:items(1000,i=>'App '+i)},canThink:true,unattended:['note','timer']
    }
    const metrics={reads:0,writes:0,inFlight:0,peak:0,turns:0,waiting:0,maxWaiting:0,clips:[],timers:[],posts:0}
    const run=window.fixture={data,metrics,hidden:false}
    Object.defineProperty(document,'hidden',{get:()=>run.hidden})
    const write=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){if(k==='chats') metrics.writes++;return write.call(this,k,v)}
    if(native) window.webkit={messageHandlers:{
      lumaClipboard:{postMessage:msg=>metrics.clips.push(msg)},
      lumaTimer:{postMessage:msg=>metrics.timers.push(msg)}
    }}
    window.fetch=async(path,init)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'fixture'})
      if(path==='/v1/state'){
        metrics.peak=Math.max(metrics.peak,++metrics.inFlight)
        data.pool.machines[0].series=[++metrics.reads,42]
        const reply=Response.json(data)
        if(run.block) await new Promise(resolve=>{run.release=resolve})
        metrics.inFlight--
        if(run.fail) throw Error('Synthetic connection interruption')
        return reply
      }
      const body=JSON.parse(init.body)
      if(path==='/v1/sessions' && body.op==='status'){
        metrics.turns++
        metrics.maxWaiting=Math.max(metrics.maxWaiting,++metrics.waiting)
        const session=sessions.find(s=>s.turnId===body.turnId && s.chatId===body.chatId)
        await new Promise(resolve=>setTimeout(resolve,5))
        metrics.waiting--
        return Response.json({session,result:{reply:'Recovered '+session.chatId}})
      }
      if(path==='/v1/clipboard' && body.text==='Synthetic event'){
        metrics.posts++
        data.clips.unshift({...data.clips[0],id:'fresh'+metrics.posts,text:'needle fresh'})
        data.clips.pop()
        return Response.json({ok:true})
      }
      fixture.unexpected=path
      throw Error('Unexpected operation')
    }
    run.chat=id=>{
      if(!document.querySelector('#chat-library')) document.querySelector('aside nav [data-do=chats]').click()
      document.querySelector('#chat-library .cl-list [data-chat="'+id+'"]').click()
    }
    run.observe=()=>{
      const areas=['#content','aside nav','#devices','#target-menu','#alerts','#privacy']
      run.mutations=0
      const obs=new MutationObserver(changes=>run.mutations+=changes.length)
      for(const selector of areas) obs.observe(document.querySelector(selector),{childList:true,subtree:true,characterData:true})
      run.disconnect=()=>obs.disconnect()
    }
    run.hide=value=>{
      run.hidden=value
      document.dispatchEvent(new Event('visibilitychange'))
    }
  },{native,library})
  await withKey(page,'fixture')
  await page.goto(origin+'/')
  await page.locator('#target svg').first().waitFor({state:'attached'})
  return page
}
async function chatIndex(){
  const page=await open(true,true)
  const library=page.locator('#chat-library')
  const search=library.getByRole('searchbox',{name:'Search chats'})
  const rows=library.getByRole('listitem')
  const choose=async(name,count)=>{
    const button=library.getByRole('group',{name:'Filter chats'}).getByRole('button',{name,exact:true})
    await button.press('Enter')
    assert.equal(await button.getAttribute('aria-pressed'),'true')
    assert.equal(await button.locator('.cl-count').innerText(),String(count))
    assert.equal(await rows.count(),count)
    assert.equal(await library.getByRole('status').textContent(),count+' of 35')
  }
  assert.deepEqual(await page.locator('aside nav [data-do]').evaluateAll(nodes=>nodes.map(n=>n.dataset.do)),
    ['new','chats','browsers','notes','goals','schedules','workflows','clipboard'])
  const numbered=page.locator('aside nav [data-do]:not([data-do=new])')
  assert.deepEqual(await numbered.evaluateAll(nodes=>nodes.map(el=>el.getAttribute('aria-keyshortcuts'))),
    [1,2,3,4,5,6,7].map(n=>`Meta+${n} Control+${n} Alt+Shift+${n}`))
  const hints=page.locator('aside kbd[data-hotkey]:visible')
  const mod=await page.evaluate(()=>/Mac|iPhone|iPad/.test(navigator.platform)?'Meta':'Control')
  assert.equal(await hints.count(),0)
  await page.keyboard.down(mod)
  assert.equal(await hints.count(),12)
  assert.deepEqual(await hints.evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el,'::after').content.replaceAll('"',''))),
    [mod==='Meta'?'⌘⇧H':'Ctrl ⇧ H',...['K','1','2','3','4','5','6','7','9',mod==='Meta'?'⇧C':'⇧ C',','].map(key=>(mod==='Meta'?'⌘':'Ctrl ')+key)])
  await page.keyboard.press('b')
  assert(await page.locator('#app.folded').count())
  await page.keyboard.press('b')
  assert.equal(await page.locator('#app.folded').count(),0)
  await page.keyboard.up(mod)
  assert.equal(await hints.count(),0)
  await page.keyboard.down(mod)
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  assert.equal(await hints.count(),0)
  await page.keyboard.up(mod)
  await page.keyboard.press('Control+,')
  assert.equal(new URL(page.url()).pathname,'/settings')
  assert.deepEqual(await page.locator('#settings-links [data-do]').evaluateAll(nodes=>nodes.map(n=>n.dataset.do)),
    ['account-page','activity','install'])
  await page.locator('#settings-links [data-do=activity]').press('Enter')
  assert.equal(await page.innerText('#page'),'History')
  assert.equal(new URL(page.url()).pathname,'/activity')
  await page.evaluate(()=>window.lumaNavigate('home'))
  await page.fill('#input','A draft stays here')
  // Thirteen running chats and one paused chat need no review. Only the
  // actionable conversation should appear under Reviews needed.
  await page.keyboard.press(mod+'+Shift+h')
  assert.equal(new URL(page.url()).pathname,'/overview')
  await page.getByRole('button',{name:'1 Reviews needed'}).press('Enter')
  assert.equal(await rows.count(),1)
  assert.match(await rows.innerText(),/Chat 18/)
  assert.equal(await library.locator('[aria-pressed=true]').getAttribute('data-filter'),'attention')
  await page.evaluate(()=>window.lumaNavigate('home'))
  await page.keyboard.press('Control+1')
  assert.equal(new URL(page.url()).pathname,'/chats')
  assert.match(await page.getAttribute('nav [data-do=chats]','aria-keyshortcuts'),/Control\+1/)
  assert.equal(await rows.count(),35)
  await choose('Running',13)
  await choose('Needs you',1)
  assert.match(await rows.innerText(),/Chat 18/)
  await choose('Paused',1)
  assert.match(await rows.innerText(),/Café <b>Studio<\/b>.*Agent.*Paused/s)
  assert.equal(await rows.locator('b').count(),0)
  await choose('All',35)
  await search.fill('Turn 17')
  assert.equal(await rows.count(),0,'Message bodies must not be indexed')
  await search.press('Escape')
  assert.equal(await rows.count(),35)
  await search.fill('studio CAFE')
  assert.equal(await rows.count(),1)
  await search.evaluate(el=>el.setSelectionRange(1,5))
  await page.clock.runFor(2100)
  assert.deepEqual(await search.evaluate(el=>[document.activeElement===el,el.selectionStart,el.selectionEnd]),[true,1,5])
  await page.setViewportSize({width:320,height:710})
  assert(await library.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await rows.getByRole('button').press('Enter')
  assert.equal(await page.evaluate(()=>history.state.chat),'c17')
  assert.equal(await page.innerText('#page'),'Café <b>Studio</b>')
  await page.keyboard.press('Alt+Shift+1')
  assert.equal(await rows.count(),35)
  await page.keyboard.press('Control+0')
  assert.equal(new URL(page.url()).pathname,'/usage')
  await page.evaluate(()=>window.lumaNavigate('home'))
  assert.equal(await page.inputValue('#input'),'A draft stays here')
  await page.evaluate(()=>dispatchEvent(new CustomEvent('lumaSidebar',{detail:'H'})))
  assert.equal(new URL(page.url()).pathname,'/overview')
  await page.evaluate(()=>dispatchEvent(new CustomEvent('lumaSidebar',{detail:'1'})))
  await library.locator('.cl-new').press('Enter')
  assert.equal(await page.inputValue('#input'),'')
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined)
  await page.close()
  console.log('PASS Desktop Chats · shortcuts, filters, title search, focus, draft and opening the selected thread')
}
async function usageTimeline(){
  const page=await open(false)
  const tick=()=>page.clock.runFor(2100)
  const chart=page.locator('#usage-chart')
  const slider=chart.getByRole('slider')
  await page.evaluate(()=>document.querySelector('aside [data-do="usage"]').click())
  assert.equal(await page.locator('.usage-row').count(),35)
  assert.ok(await chart.isHidden(),'Older coordinators retain totals and the session log')
  await page.evaluate(()=>{
    const m=fixture.data.metrics
    m.total={requests:7,input:620,output:15,calls:5,external:2,cost:0.00016,unpriced:1}
    m.timeline={today:'2026-01-02',since:'2025-12-19',days:[
      {date:'2025-12-31',requests:3,calls:2,measured:1,input:420,output:10,external:1,cost:0.00016},
      {date:'2026-01-01',requests:2,calls:1,failed:1,missingUsage:1,external:1,unpriced:1},
      {date:'2026-01-02',requests:2,calls:2,measured:2,input:200,output:5}
    ]}
  })
  await tick()
  assert.ok(await chart.isVisible())
  assert.ok(await chart.locator('[data-period="7"][aria-pressed="true"]').count())
  assert.ok(await chart.locator('[data-metric="tokens"][aria-pressed="true"]').count())
  assert.ok(await slider.getAttribute('aria-valuetext'))
  assert.ok(await slider.getAttribute('aria-label') || await slider.getAttribute('aria-labelledby'))
  await page.setViewportSize({width:320,height:740})
  await chart.locator('[data-period="30"]').press('Enter')
  await chart.locator('[data-metric="cost"]').press('Space')
  await slider.focus()
  await page.keyboard.press('ArrowLeft')
  assert.ok(await chart.locator('[data-selected][data-date="2026-01-01"]').count())
  assert.match(await slider.getAttribute('aria-valuetext'),/unknown/i)
  assert.ok(await page.evaluate(()=>['#content','#usage-chart'].every(selector=>{
    const el=document.querySelector(selector)
    return el.scrollWidth<=el.clientWidth+1
  })))
  await page.evaluate(()=>{
    fixture.host=document.querySelector('#usage-chart')
    fixture.slider=document.activeElement
    fixture.observe()
  })
  const reads=await page.evaluate(()=>fixture.metrics.reads)
  await tick()
  assert.equal(await page.evaluate(()=>fixture.metrics.reads),reads+1)
  assert.equal(await page.evaluate(()=>fixture.mutations),0,'Unrelated polls leave Usage untouched')
  await page.evaluate(()=>{
    fixture.disconnect()
    fixture.data.metrics.sessions[0].input++
    fixture.data.metrics.total.input++
  })
  await tick()
  assert.ok(await page.evaluate(()=>document.activeElement===fixture.slider && fixture.host.isConnected))
  await page.evaluate(()=>{
    fixture.row=document.querySelector('.usage-row')
    fixture.row.open=true
    fixture.data.metrics.timeline.days.at(-1).cost=0.02
  })
  await tick()
  assert.ok(await page.evaluate(()=>fixture.host.isConnected && fixture.row.isConnected && fixture.row.open &&
    document.activeElement===document.querySelector('#usage-chart [role="slider"]')))
  assert.ok(await chart.locator('[data-selected][data-date="2026-01-01"]').count())
  assert.ok(await chart.locator('[data-period="30"][aria-pressed="true"]').count())
  assert.ok(await chart.locator('[data-metric="cost"][aria-pressed="true"]').count())
  await page.keyboard.press('End')
  assert.ok(await chart.locator('[data-selected][data-date="2026-01-02"]').count())
  await page.evaluate(()=>{delete fixture.data.metrics.timeline})
  await tick()
  assert.ok(await chart.isHidden())
  assert.equal(await chart.locator('button,[role="slider"]').count(),0)
  assert.ok(await page.isVisible('.usage-summary'))
  await page.close()
  console.log('PASS Desktop usage · sparse UTC days, no extra polls, keyboard, 320px fit, stable focus and session disclosures')
}

async function workUsage(){
  const page=await open(false)
  await page.evaluate(()=>{
    const m=fixture.data.metrics
    const counts={calls:1,measured:1,input:24,output:6,external:1,cost:0,missingUsage:0,unpriced:1}
    const main={...counts,actor:'luma',target:'Studio',provider:'Claude Code'}
    const task={...counts,actor:'delegated',target:'Office PC',host:'Studio',provider:'Codex agent',parentChatId:'c0',
      execution:{model:'demo-v3',effort:'high',permission:'read-only',reported:{model:true}}}
    Object.assign(m.sessions[0],counts,{work:[main]})
    Object.assign(m.sessions[1],counts,{work:[task]})
    m.actors=[main,task]
    m.total={calls:2,measured:2,input:48,output:12,external:2,unpriced:2}
    fixture.chat('c0')
  })
  await page.clock.runFor(2100)
  await page.evaluate(()=>document.querySelector('aside [data-do=usage]').click())
  await page.setViewportSize({width:320,height:740})
  const current=page.locator('#usage-current')
  assert.match(await current.innerText(),/Luma · Studio · Claude Code.*1 recent delegated task · 30 tokens · Cost unknown · Counted separately/s)
  assert.match(await page.locator('.usage-actors').innerText(),/Delegated tasks.*30 tokens.*No extra subscription/s)
  await page.locator('#usage-search').fill('Office high')
  const visible=page.locator('#usage-results .usage-row:visible')
  assert.equal(await visible.count(),1)
  await visible.locator('summary').press('Enter')
  const work=visible.locator('.usage-work')
  await work.waitFor()
  assert.match(await work.textContent(),/Delegated task · Office PC.*Codex agent via Studio.*Model demo-v3.*Permissions read-only.*From chat/)
  assert(await visible.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await visible.getByRole('button',{name:'Open parent chat'}).press('Enter')
  assert.equal(await page.evaluate(()=>history.state.chat),'c0')
  await page.close()
  console.log('PASS Desktop AI work · provider, delegated usage and source chat')
}
async function usageSearch(){
  const page=await open(false)
  const tick=()=>page.clock.runFor(2100)
  const go=()=>page.evaluate(()=>document.querySelector('aside [data-do=usage]').click())
  const search=page.getByRole('searchbox',{name:'Search sessions'})
  const results=page.locator('#usage-results')
  const visible=results.locator('.usage-row:visible')
  await page.evaluate(()=>{
    const m=fixture.data.metrics
    const chats=JSON.parse(localStorage.chats)
    chats[0].title='Réunion <b>Q4</b> 東京'
    chats[0].agentMode=true
    chats[0].target='removed'
    chats[33].title='Legacy thread'
    chats[34].title='Unrelated goal'
    chats[32].items=[]
    chats[32].title='Empty thread'
    localStorage.setItem('chats',JSON.stringify(chats))
    dispatchEvent(new StorageEvent('storage',{key:'chats',storageArea:localStorage}))
    Object.assign(m.sessions[0],{model:'Orchid',models:[{model:'Orchid'},{model:'Quasar 2'}]})
    delete m.sessions[33].category
    m.sessions[34].category='Goal'
    m.sessions.push({...m.sessions[0],here:false,model:'Other model',models:[]})
    Object.assign(m.sessions[0],{model:'Orchid · lab/orchid-3',
      execution:{model:'lab/orchid-3',effort:'low',permission:'read-only',reported:{model:true}}})
    m.timeline={today:'2026-01-02',since:'2025-12-19',days:[{date:'2026-01-02',requests:2,input:9}]}
  })
  await tick()
  await page.evaluate(()=>{
    fixture.chat('c0')
    const input=document.querySelector('#input')
    input.value='private unsent draft'
    input.focus()
    input.setSelectionRange(2,6,'backward')
  })
  await go()
  await page.setViewportSize({width:320,height:740})
  await page.locator('#usage-chart [data-period="30"]').press('Enter')
  const before=await page.evaluate(()=>{
    fixture.slider=document.querySelector('#usage-chart [role=slider]')
    fixture.row=document.querySelector('.usage-row')
    return fixture.metrics.reads
  })
  assert.equal(await search.getAttribute('placeholder'),'Search chats, machines or models')
  assert.equal(await search.getAttribute('maxlength'),'180')
  assert.equal(await visible.count(),36)
  assert.equal(await results.locator('b').count(),0,'Titles remain text')
  assert.equal(await results.locator('.usage-open').count(),32)
  for(const term of ['c0','Turn 0','private unsent','Empty thread','Legacy thread','Unrelated goal']){
    await search.fill(term)
    assert.equal(await visible.count(),0)
  }
  assert.match(await page.locator('#usage-sessions').innerText(),/No sessions match/)
  await search.fill('Other model')
  assert.equal(await visible.count(),1)
  assert.match(await visible.innerText(),/Another device/)
  assert.doesNotMatch(await visible.innerText(),/Réunion/)
  assert.equal(await visible.locator('button').count(),0)
  await search.press('Escape')
  assert.equal(await visible.count(),36)
  await search.fill('goal')
  assert.equal(await visible.count(),1)
  assert.equal(await visible.locator('button').count(),0)
  await page.locator('.usage-find button').press('Enter')
  assert.equal(await search.inputValue(),'')
  assert.ok(await search.evaluate(el=>document.activeElement===el))
  await search.fill('REUNION quasar')
  await search.press('Enter')
  assert.equal(await visible.count(),1)
  assert.match(await page.locator('.usage-heading [role=status]').textContent(),/1 of 36 sessions/)
  assert.ok(await page.evaluate(()=>fixture.row.isConnected && fixture.slider.isConnected))
  assert.equal(await page.evaluate(()=>fixture.metrics.reads),before,'Filtering does not fetch or poll')
  await visible.locator('summary').press('Space')
  assert.match(await visible.innerText(),/Quasar 2/)
  assert.match(await visible.innerText(),/Last model · Orchid · lab\/orchid-3 · Effort low \(configured\) · Permissions read-only/)
  await search.evaluate(el=>{el.focus();el.setSelectionRange(2,6,'backward')})
  await page.evaluate(()=>fixture.data.metrics.sessions[4].calls++)
  await tick()
  assert.ok(await search.evaluate(el=>document.activeElement===el && el.selectionStart===2 && el.selectionEnd===6 && el.selectionDirection==='backward'))
  assert.equal(await search.inputValue(),'REUNION quasar')
  assert.equal(await page.locator('.usage-row[open]').count(),1,'Foreign row sharing an ID stays closed')
  assert.ok(await page.evaluate(()=>fixture.slider.isConnected && ['#content','#usage-sessions','#usage-results'].every(s=>{
    const el=document.querySelector(s)
    return el.scrollWidth<=el.clientWidth+1
  })))
  const openChat=visible.getByRole('button',{name:/Open chat/})
  await openChat.focus()
  await page.evaluate(()=>fixture.data.metrics.sessions[0].input++)
  await tick()
  assert.ok(await openChat.evaluate(el=>document.activeElement===el))
  await openChat.press('Enter')
  assert.equal(await page.evaluate(()=>history.state.chat),'c0')
  assert.deepEqual(await page.locator('#input').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['private unsent draft',2,6,'backward'])
  assert.ok(await page.locator('#composer.la-composer').isVisible())
  assert.equal(await page.locator('#agent-context').count(),0)
  assert.match(await page.locator('#target').innerText(),/Choose device/)
  await go()
  await search.fill('réunion')
  await visible.locator('summary').press('Enter')
  await page.evaluate(()=>{
    // Clear the original on disk immediately before click, without waiting for a storage event.
    localStorage.setItem('chats',JSON.stringify(JSON.parse(localStorage.chats).slice(1)))
    document.querySelector('.usage-row[open] .usage-open').click()
  })
  assert.equal(await visible.count(),0)
  assert.match(await page.locator('#toast').innerText(),/no longer available/)
  await page.evaluate(()=>{fixture.data.metrics.sessions=[]})
  await tick()
  await search.press('Escape')
  assert.match(await page.locator('#usage-sessions').innerText(),/first session/)
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined,'Only state was requested')
  await page.close()
  console.log('PASS Desktop session search · exact retained chat, keyboard, model history, recipient, paused polling and stale deletion')
}

async function chatPermissionChoices(){
  const page=await open(false)
  await page.evaluate(()=>{
    const oldFetch=window.fetch,{data}=fixture
    Object.assign(data.agent,{canConfigure:true,revision:'rev-one',provider:'fixture',
      permissionModes:[{id:'review',label:'Review'},{id:'edit',label:'Edit files'}],chatPermission:'review'})
    data.devices.push({...data.devices[0],id:'peer',name:'Second'})
    fixture.asks=[]
    window.fetch=async(path,init)=>{
      if(path!=='/v1/ask') return oldFetch(path,init)
      const body=JSON.parse(init.body)
      const {chatId,turnId,target}=body
      fixture.asks.push(body)
      const session={chatId,turnId,target,state:'complete',updatedAt:new Date().toISOString(),agent:{provider:'Fixture',steps:[],files:[]}}
      data.chatSessions=[session,...data.chatSessions.filter(s=>s.chatId!==chatId)]
      return Response.json({session,reply:'Confirmed '+body.text})
    }
  })
  const tick=()=>page.clock.runFor(2100)
  await tick()
  const select=page.locator('.ar-chat-picker select')
  const checkPermission=async(value,choose)=>{
    await page.click('#composer .la-more')
    await page.click('#composer .la-options')
    assert.equal(await select.inputValue(),value)
    assert.deepEqual(await select.locator('option').allTextContents(),['Use saved permissions','Review','Edit files'])
    if(choose) await select.selectOption(choose)
    await page.getByRole('button',{name:'Apply',exact:true}).click()
  }
  await page.setViewportSize({width:320,height:740})
  await checkPermission('','edit')
  const send=async text=>{
    await page.fill('#input',text)
    await page.press('#input','Enter')
    await page.clock.runFor(150)
    return page.evaluate(()=>fixture.asks.at(-1))
  }
  const first=await send('First request')
  assert.equal(first.agent,true)
  assert.equal(first.agentPermission,'edit')
  assert.equal(first.agentRevision,'rev-one')
  const next=await send('Second request')
  assert.equal(next.chatId,first.chatId)
  assert.equal(next.agentPermission,'edit')
  await page.evaluate(()=>document.querySelector('aside [data-do=new]').click())
  await checkPermission('')
  const other=await send('Separate request')
  assert.notEqual(other.chatId,first.chatId)
  assert.ok(!('agentPermission' in other) && !('agentRevision' in other))
  await page.evaluate(id=>fixture.chat(id),first.chatId)
  await checkPermission('edit')
  await page.evaluate(()=>document.querySelector('#target-menu [data-id=peer]').click())
  await checkPermission('')
  await page.evaluate(()=>document.querySelector('#target-menu [data-id=mac]').click())
  await checkPermission('','edit')
  await page.evaluate(()=>fixture.data.agent.revision='rev-two')
  await tick()
  await checkPermission('','edit')
  await page.evaluate(()=>fixture.data.agent.canConfigure=false)
  await tick()
  assert.ok(await page.locator('#composer .la-options').isHidden())
  const restricted=await send('Without permission selector')
  assert.equal(restricted.agent,true)
  assert.ok(!('agentPermission' in restricted) && !('agentRevision' in restricted))
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/agentPermission|rev-one|rev-two/)
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined)
  await page.close()
  console.log('PASS Desktop permissions · explicit per-chat overrides, machine and configuration changes, no persistence')
}
async function firstDraft(){
  const page=await open(false)
  const input=page.locator('#input')
  const tick=()=>page.clock.runFor(2100)
  const go=()=>page.evaluate(()=>document.querySelector('aside [data-do=usage]').click())
  await page.evaluate(()=>fixture.data.devices.push({id:'phone',name:'Phone',platform:'windows',online:true,capabilities:['note']}))
  await tick()
  await page.evaluate(()=>{
    document.querySelector('#target-menu [data-id=phone]').click()
    if(document.querySelector('#agent-toggle')) throw Error('Unexpected mode selector')
  })
  await input.fill('First draft')
  await input.evaluate(el=>el.setSelectionRange(1,5,'backward'))
  await go()
  await page.evaluate(()=>{
    const row=document.querySelector('.usage-row')
    row.open=true
    row.querySelector('.usage-open').click()
  })
  assert.equal(await input.inputValue(),'')
  assert.ok(await page.locator('#composer.la-composer').isVisible())
  assert.equal(await page.locator('#agent-context').count(),0)
  await input.fill('Different draft')
  await page.evaluate(()=>fixture.data.devices.pop())
  await tick()
  await page.goBack()
  await page.goBack()
  assert.deepEqual(await input.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),['First draft',1,5,'backward'])
  assert.ok(await page.locator('#composer.la-composer').isVisible())
  assert.equal(await page.locator('#agent-context').count(),0)
  assert.match(await page.locator('#target').innerText(),/Choose device/)
  await input.press('Enter')
  assert.match(await page.locator('#toast').innerText(),/Choose a destination/)
  await go()
  await page.evaluate(()=>document.querySelector('aside [data-do=new]').click())
  assert.equal(await input.inputValue(),'')
  assert.ok(await page.locator('#composer.la-composer').isVisible())
  assert.equal(await page.locator('#agent-context').count(),0)
  for(const change of ['account','pool','clear']){
    await input.fill('Discard on '+change)
    await go()
    await page.locator('#usage-search').fill('Chat')
    await page.evaluate(change=>{
      fixture.old=document.querySelector('.usage-open')
      if(change==='account') fixture.data.account.id='other'
      else if(change==='pool') fixture.data.pool.coordinatorId='other'
      else{
        localStorage.removeItem('chats')
        dispatchEvent(new StorageEvent('storage',{key:'chats',storageArea:localStorage}))
      }
    },change)
    await tick()
    if(change!=='clear') assert.equal(await page.locator('#usage-search').inputValue(),'')
    await page.evaluate(()=>fixture.old.click())
    assert.equal(await page.locator('#page').innerText(),'Usage')
    await page.goBack()
    assert.equal(await input.inputValue(),'')
  }
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined,'Opening a chat never sends a draft')
  await page.close()
  console.log('PASS Desktop first draft · Back retains text, selection and destination, New and account changes discard it')
}

async function interruptedAgent(){
  const page=await open(false)
  const tick=()=>page.clock.runFor(2100)
  const review=page.locator('[data-do=continue-agent]')
  const send=page.locator('#resume-send')
  const cancel=()=>page.locator('#dialog .modal-body [data-do=close]').click()
  const count=()=>page.evaluate(()=>fixture.asks.length)
  await page.evaluate(()=>{
    const {data}=fixture
    data.agent.revision='before-restart'
    data.devices.push({id:'phone',name:'Other destination',platform:'windows',online:true,capabilities:['note']})
    const chats=JSON.parse(localStorage.chats)
    const chat=chats[14],session=data.chatSessions[14]
    const step={state:'done',title:'Calculate',detail:'42'}
    const agent={provider:'Fixture',autoSteps:true,steps:[step],files:[]}
    Object.assign(session,{turnId:'interrupted',state:'running',requestedTarget:'mac',target:'phone',agent})
    chat.agentMode=true
    chat.items.push({text:'Calculate the answer and prepare a summary',turnId:session.turnId,target:'mac',phase:'running',agent})
    localStorage.setItem('chats',JSON.stringify(chats))
    dispatchEvent(new StorageEvent('storage',{key:'chats',storageArea:localStorage}))
    fixture.chat('c14')
    const fetch=window.fetch
    fixture.asks=[]
    fixture.status=[]
    fixture.session=session
    window.fetch=async(path,init)=>{
      const req=init?.body && JSON.parse(init.body)
      if(path==='/v1/sessions' && req.op==='status' && req.turnId==='interrupted'){
        fixture.status.push(req)
        await new Promise(resolve=>{fixture.receipt=resolve})
        return Response.json({session:{...session,agent:{...agent,resume:true}},result:{reply:'Interrupted after verifying 42.'}})
      }
      if(path==='/v1/ask'){
        fixture.asks.push(req)
        const next=data.chatSessions.find(s=>s.chatId===req.chatId)
        Object.assign(next,{turnId:req.turnId,target:req.target,requestedTarget:req.target,state:'complete',agent:{...agent,resume:false}})
        return Response.json({session:next,reply:'Finished explicitly.'})
      }
      return fetch(path,init)
    }
  })
  await tick()
  await page.evaluate(()=>{fixture.fail=true})
  await tick()
  await page.evaluate(()=>{
    fixture.fail=false
    fixture.data.agent.revision='after-restart'
    Object.assign(fixture.session,{state:'failed',detail:'Coordinator restarted.',
      agent:{provider:'Fixture',resume:true,steps:[],files:[]}})
  })
  await tick()
  assert.equal(await review.count(),0,'Compact terminal state alone is insufficient')
  assert.deepEqual(await page.evaluate(()=>fixture.status),[{op:'status',chatId:'c14',turnId:'interrupted'}])
  await page.evaluate(()=>fixture.receipt())
  await page.clock.runFor(60)
  assert.equal(await review.count(),1)
  await page.locator('.agent-trace>summary').click()
  assert.match(await page.locator('.agent-trace').innerText(),/42/)
  await page.evaluate(()=>{
    document.querySelector('aside [data-do=usage]').click()
    fixture.chat('c14')
    document.querySelector('#target-menu [data-id=phone]').click()
  })
  const draft=page.locator('#input')
  await draft.fill('A separate draft')
  await draft.evaluate(el=>el.setSelectionRange(2,6,'backward'))
  await review.click()
  assert.doesNotMatch(await page.locator('#resume-scope').innerText(),/Other destination/)
  await page.evaluate(()=>{fixture.fail=true})
  await tick()
  assert.equal(await review.count(),0)
  assert.ok(await send.isDisabled())
  await page.evaluate(()=>{fixture.fail=false})
  await tick()
  assert.ok(await send.isDisabled(),'Reconnection cannot revive a stale review')
  await cancel()
  await review.click()
  await page.evaluate(()=>{fixture.data.agent.revision='changed-with-same-name'})
  await send.click()
  await page.locator('#modal-error').filter({hasText:/changed/}).waitFor()
  assert.ok(await send.isDisabled())
  await cancel()
  await review.click()
  await page.evaluate(()=>{fixture.block=true})
  await send.click()
  assert.ok(await send.isDisabled())
  await cancel()
  await page.evaluate(()=>{fixture.block=false;fixture.release()})
  await page.clock.runFor(60)
  assert.equal(await count(),0,'Reconnect, review, stale settings and Cancel never run Agent')
  await review.click()
  await page.locator('#resume-prompt').fill('Summarize only the verified result.')
  await page.evaluate(()=>{document.querySelector('#resume-send').click();document.querySelector('#resume-send').click()})
  await tick()
  assert.equal(await count(),1)
  const [request]=await page.evaluate(()=>fixture.asks)
  assert.deepEqual([request.chatId,request.resumeTurnId,request.target,request.agentRevision,request.agent,request.steer,request.text],
    ['c14','interrupted','mac','changed-with-same-name',true,false,'Summarize only the verified result.'])
  assert.notEqual(request.turnId,'interrupted')
  assert.equal(await review.count(),0)
  assert.deepEqual(await draft.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),['A separate draft',2,6,'backward'])
  assert.match(await page.locator('#target').innerText(),/Other destination/)
  await page.evaluate(()=>{
    // A legacy coordinator, a verified provider failure and an erased prompt.
    delete fixture.data.agent.revision
    fixture.data.devices[1].online=false
    const chats=JSON.parse(localStorage.chats)
    for(const index of [15,16,17]){
      const turnId='unavailable-'+index
      const agent={provider:'Fixture',resume:true,steps:[{state:'done',title:'Verified'}],files:[]}
      const target='phone',reply='Provider temporarily unavailable.'
      Object.assign(fixture.data.chatSessions[index],{turnId,target,state:'failed',detail:reply,agent})
      chats[index].items.push({text:index===15?'':'Review the saved text',phase:'failed',turnId,agent,target,assigned:target,received:true,reply,detail:reply})
    }
    localStorage.setItem('chats',JSON.stringify(chats))
    dispatchEvent(new StorageEvent('storage',{key:'chats',storageArea:localStorage}))
    fixture.chat('c16')
  })
  await tick()
  assert.equal(await review.count(),0,'Offline recipient')
  await page.evaluate(()=>{
    fixture.data.devices[1].online=true
    fixture.chat('c15')
  })
  await tick()
  assert.equal(await review.count(),0,'Cleared prompt')
  await page.evaluate(()=>fixture.chat('c16'))
  await review.click()
  await send.click()
  await tick()
  assert.equal(await count(),2)
  const legacy=await page.evaluate(()=>fixture.asks.at(-1))
  assert.equal(legacy.resumeTurnId,'unavailable-16')
  assert.match(await page.locator('.chat-turn:last-child .answer').innerText(),/Finished explicitly/)
  assert.equal(Object.hasOwn(legacy,'agentRevision'),false)
  await page.evaluate(()=>fixture.chat('c17'))
  await review.click()
  await page.evaluate(()=>localStorage.removeItem('chats'))
  await send.click()
  await tick()
  assert.equal(await count(),2,'A concurrent history clear invalidates Send immediately')
  assert.equal(await review.count(),0)
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined)
  await page.close()
  console.log('PASS Desktop Agent recovery · verified receipt, original destination, review, revision, cancel and exact-once explicit Send')
}

async function pauseAgent(){
  const page=await open(true)
  const tick=()=>page.clock.runFor(2100)
  const chat=i=>page.evaluate(i=>fixture.chat('c'+i),i)
  const pause=page.locator('[data-do=pause-turn]'),stop=page.locator('[data-do=stop-turn]')
  const review=page.locator('[data-do=continue-agent]'),draft=page.locator('#input')
  const cursor=()=>draft.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection])
  const calls=()=>page.evaluate(()=>fixture.ops)
  await chat(0)
  assert.equal(await pause.count(),0,'Legacy session')
  await page.evaluate(()=>{
    const {data}=fixture
    data.agent.revision='fixture'
    const sessions=data.chatSessions
    for(const row of sessions.slice(0,4)){
      row.agent={provider:'Fixture',canPause:true,steps:[{state:'done',title:'Verified'}],files:[]}
    }
    sessions[1].state='queued'
    const original=window.fetch
    fixture.ops=[]
    window.fetch=async(path,init)=>{
      if(!['/v1/ask','/v1/sessions'].includes(path)) return original(path,init)
      const req=JSON.parse(init.body),session=sessions.find(s=>s.chatId===req.chatId)
      fixture.ops.push(req)
      if(path==='/v1/ask'){
        Object.assign(session,{turnId:req.turnId,state:'complete',agent:{provider:'Fixture',steps:[]}})
        return Response.json({session,reply:'Explicitly continued.'})
      }
      if(req.op==='pause' && req.chatId==='c0') await new Promise(resolve=>{fixture.finishPause=resolve})
      if(req.op==='pause' && req.chatId==='c1'){
        session.agent.canPause=false
        return Response.json({error:'A step has started.'},{status:409})
      }
      if(req.chatId==='c2'){
        session.state='complete'
        session.agent={steps:[],resume:false}
        return Response.json({session,result:{reply:'Already finished.'}})
      }
      const paused=req.op==='pause'
      // Even a stale resume bit on a plain Stop must never offer Continue.
      session.state='stopped'
      Object.assign(session.agent,{paused,canPause:false,resume:true})
      session.detail=paused?'Paused by you. Review the verified work before continuing.':'Stopped.'
      return Response.json({session,result:{reply:session.detail}})
    }
  })
  await tick()
  await page.setViewportSize({width:320,height:730})
  assert.equal(await pause.count(),1)
  assert.match(await pause.getAttribute('title'),/verified work/)
  assert.match(await stop.getAttribute('title'),/without a Continue/)
  assert.ok(await page.evaluate(()=>{
    const bar=document.querySelector('#session-bar')
    const stop=bar.querySelector('[data-do="stop-turn"]').getBoundingClientRect()
    return bar.scrollWidth<=bar.clientWidth+1 && stop.width>=38 && stop.right<=innerWidth
  }))
  await draft.fill('Keep this paused draft')
  await draft.evaluate(el=>el.setSelectionRange(3,6,'backward'))
  const original=await cursor()
  await page.click('#composer .la-more')
  await pause.focus()
  await page.evaluate(()=>{fixture.data.chatSessions[0].agent.canPause=false})
  await tick()
  assert.equal(await pause.count(),0)
  assert.ok(await draft.evaluate(el=>el===document.activeElement))
  assert.deepEqual(await cursor(),original)
  await page.evaluate(()=>{fixture.data.chatSessions[0].agent.canPause=true})
  await tick()
  await page.evaluate(()=>{fixture.fail=true})
  await tick()
  assert.equal(await pause.count(),0,'The coordinator disconnected')
  await page.evaluate(()=>{fixture.fail=false})
  await tick()
  assert.deepEqual(await calls(),[])
  await page.click('#composer .la-more')
  await pause.press('Space')
  assert.ok(await pause.isDisabled() && await stop.isDisabled())
  assert.deepEqual(await calls(),[{op:'pause',chatId:'c0',turnId:'t0-59'}])
  await chat(1)
  assert.equal(await pause.getAttribute('data-id'),'t1-59')
  assert.ok(await pause.isEnabled() && await stop.isEnabled())
  await draft.fill('Keep the other draft')
  await page.click('#composer .la-more')
  await pause.press('Enter')
  await tick()
  assert.equal(await pause.count(),0,'A stale request was rejected between tools')
  assert.ok(await stop.isEnabled())
  assert.match(await page.locator('#session-state').innerText(),/Queued/)
  await page.evaluate(()=>fixture.finishPause())
  await tick()
  assert.equal(await draft.inputValue(),'Keep the other draft')
  assert.equal(await review.count(),0)
  await page.evaluate(()=>document.querySelector('aside nav [data-do=chats]').click())
  assert.equal(await page.locator('#chat-library [data-chat=c0] .cl-state').textContent(),'Paused')
  await chat(1)
  assert.equal(await draft.inputValue(),'Keep the other draft')
  assert.equal((await calls()).length,2,'A failed pause never falls back to Stop or retries')
  await stop.click()
  await tick()
  assert.equal(await review.count(),0,'Stopped by user')
  await chat(2)
  await page.click('#composer .la-more')
  await pause.click()
  await tick()
  assert.match(await page.locator('.chat-turn:last-child .answer').innerText(),/Already finished/)
  assert.equal(await review.count(),0,'Completion won the race')
  await chat(0)
  assert.deepEqual(await cursor(),original)
  assert.match(await page.locator('.chat-turn:last-child .answer').innerText(),/Paused by you/)
  assert.equal(await review.count(),1)
  await page.evaluate(()=>{
    fixture.data.agent.enabled=false
    Object.assign(fixture.data.chatSessions[0].agent,{steps:[],resume:false})
  })
  await tick()
  assert.equal(await review.count(),0)
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.chats)[0].items.at(-1).agent.resume),false)
  await page.evaluate(()=>{
    fixture.data.agent.enabled=true
    fixture.data.chatSessions[0].agent.resume=true
  })
  await tick()
  assert.equal(await review.count(),1,'The provider became available after Pause')
  await page.evaluate(()=>{
    fixture.data.chatSessions[0].agent.usage={calls:2,measured:2,input:900,output:109,cached:400,ms:275,cost:0}
  })
  await tick()
  await page.locator('.chat-turn:last-child .agent-trace>summary').click()
  const receipt=page.locator('.chat-turn:last-child .agent-usage')
  assert.match(await receipt.innerText(),/1,009 tokens/)
  await receipt.locator('summary').click()
  await page.evaluate(()=>{
    Object.assign(fixture.data.chatSessions[0].agent.usage,{calls:3,missingUsage:1,unpriced:1,external:1})
  })
  await tick()
  assert.match(await receipt.innerText(),/1,009 tokens \+ unknown/)
  assert.match(await receipt.innerText(),/Cost unknown/)
  assert.equal(await receipt.evaluate(el=>el.open),true,'The receipt stays expanded on late usage')
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.chats)[0].items.at(-1).agent.usage.calls),3)
  assert.match(await page.locator('.chat-turn:last-child .agent-trace').innerText(),/Verified/,'Compact updates preserve the receipt')
  await review.click()
  await page.locator('#resume-prompt').fill('Use verified work only.')
  assert.deepEqual((await calls()).map(op=>op.op),['pause','pause','stop','pause'])
  await page.locator('#resume-send').click()
  await tick()
  const operations=await calls()
  assert.equal(operations.length,5)
  const resumed=operations.at(-1)
  assert.deepEqual([resumed.chatId,resumed.resumeTurnId,resumed.agentRevision,resumed.text,resumed.steer],
    ['c0','t0-59','fixture','Use verified work only.',false])
  assert.equal(await review.count(),0)
  assert.deepEqual(await cursor(),original)
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined)
  await page.close()
  console.log('PASS Desktop Agent Pause · safe boundary, stale responses, Stop separation, 320px, focus, independent drafts and explicit Continue')
}

async function scheduledRuns(){
  const page=await open(true)
  const go=name=>page.evaluate(name=>document.querySelector('nav [data-do="'+name+'"]').click(),name)
  const tick=()=>page.clock.runFor(2100)
  await page.evaluate(()=>{
    const {data}=fixture
    const stamp=delta=>new Date(Date.now()+delta*60000).toISOString()
    Object.assign(data.agent,{revision:'grant',canConfigure:true,canSchedule:true})
    data.devices.push({id:'phone',name:'Studio phone',platform:'windows',online:false,accountId:'owner'})
    const create=(id,status,state,target='mac')=>{
      const turnId='run-'+id,chatId='chat-'+id,scheduleName=id+' schedule'
      const entry={id:turnId,chatId,at:stamp(-10),result:'Stored result <em>literal</em>'}
      const schedule={id,status,name:scheduleName,owner:'mac',lastGoalId:turnId,history:[entry],
        template:{mode:'agent',brief:'Review '+id,target,agent:data.agent},cadence:status==='finished'?'once':'daily',
        nextAt:status==='finished'?'':stamp(90),timeZone:'UTC'}
      const row={scheduleId:id,scheduleName,turnId,chatId,target,state,agent:{},self:'mac'}
      data.chatSessions.push(row)
      data.schedules.push(schedule)
      return {schedule,row,entry}
    }
    const phone=create('remote','finished','running','phone')
    phone.row.agent.pending='j0'
    phone.entry.scheduledAt=stamp(-19)
    Object.assign(data.jobs[0],{status:'pending',target:'phone'})
    const missed=create('missed','active','failed')
    missed.entry.skippedAt=stamp(-2)
    const waiting=create('waiting','active','complete')
    waiting.schedule.waitingForChat=true
    waiting.schedule.nextAt=stamp(-1)
    const earlier=create('reopened','paused','running')
    earlier.entry.manual=true
    earlier.schedule.history.push({id:'older',at:stamp(-24),result:'Complete'})
    create('closed','finished','complete')
    create('other','active','running').schedule.owner='guest'
  })
  await tick()
  await go('schedules')
  const remote=page.locator('#schedule-remote'),missed=page.locator('#schedule-missed')
  const state=card=>card.locator('.run-state').innerText()
  assert.equal(await state(remote),'Waiting for device')
  assert.match(await remote.innerText(),/Studio phone is offline/)
  assert.match(await remote.innerText(),/Scheduled for/)
  assert.match(await remote.innerText(),/No future runs/)
  assert.equal(await remote.locator('[data-do=sched-run]').count(),0)
  assert.equal(await state(missed),'Needs attention')
  assert.match(await missed.innerText(),/Skipped .*while this run was unfinished/)
  assert.equal(await page.locator('#schedule-other').count(),0)
  assert.equal(await page.locator('#latest-chat-run-reopened').getAttribute('data-id'),'run-reopened')
  assert.match(await page.locator('#schedule-reopened').innerText(),/Started manually/)
  assert.equal(await page.locator('#schedule-reopened [data-do=sched-run]').count(),0)
  assert.equal(await page.locator('#schedule-closed [data-do=sched-run]').count(),1)
  assert.equal(await page.locator('#schedule-waiting [data-do=sched-run]').count(),0)
  await page.evaluate(()=>{
    fixture.card=document.querySelector('#schedule-missed')
    fixture.card.querySelector('details').open=true
    document.querySelector('#latest-chat-run-remote').focus()
    fixture.data.devices[1].online=true
    fixture.data.chatSessions.find(s=>s.turnId==='run-closed').self='other'
  })
  await tick()
  assert.equal(await state(remote),'Waiting for approval')
  assert.match(await page.locator('#schedule-closed').innerText(),/Chat unavailable/)
  assert.equal(await page.locator('#schedule-closed [data-do=sched-chat],#schedule-closed em').count(),0)
  assert.ok(await page.evaluate(()=>fixture.card.isConnected && fixture.card.querySelector('details').open &&
    document.activeElement.id==='latest-chat-run-remote'))
  await page.evaluate(()=>{fixture.data.jobs[0].status='running'})
  await tick()
  assert.equal(await state(remote),'Awaiting receipt')
  await page.evaluate(()=>{
    const {data}=fixture
    data.jobs[0].status='done'
    data.chatSessions.find(s=>s.turnId==='run-remote').state='complete'
  })
  await tick()
  assert.equal(await state(remote),'Complete')
  assert.equal(await remote.locator('[data-do=sched-run]').count(),1)
  await page.evaluate(()=>window.lumaNavigate('settings'))
  await page.locator('#settings-links [data-do=activity]').press('Enter')
  assert.equal(await page.locator('#scheduled-next [data-id=waiting]').count(),0)
  assert.equal(await page.locator('#scheduled-next [data-id=missed]').count(),1)
  await page.evaluate(()=>{
    fixture.monitor=document.querySelector('#work-panel .live-sessions')
    document.querySelector('#scheduled-next [data-id=missed]').focus()
    fixture.data.schedules.find(s=>s.id==='closed').history[0].result='Updated'
  })
  await tick()
  assert.ok(await page.evaluate(()=>fixture.monitor.isConnected && document.activeElement.dataset.id==='missed'))
  await page.setViewportSize({width:330,height:698})
  const fits=()=>page.evaluate(()=>document.querySelector('#content').scrollWidth<=document.querySelector('#content').clientWidth+1)
  assert.ok(await fits(),'Scheduled dashboard fits narrow screens')
  await page.evaluate(()=>document.querySelector('#scheduled-next [data-id=missed]').click())
  assert.equal(await page.evaluate(()=>document.activeElement.id),'schedule-missed')
  assert.ok(await fits(),'Scheduled run details fit narrow screens')
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined)
  await page.close()
  console.log('PASS Desktop schedules · offline recovery, active and completed runs, blocked slots, catch-up, history, focus and dashboard links')
}
async function activityLists(){
  const page=await open(true)
  const tick=()=>page.clock.runFor(2100)
  const ids=selector=>page.locator(selector+' .job').evaluateAll(nodes=>nodes.map(n=>n.dataset.job))
  const outbound=page.locator('[data-job=j0] [data-do=review-outbound]')
  const count=()=>page.locator('#count').textContent()
  await page.evaluate(()=>{
    const {data}=fixture
    data.devices.push({...data.devices[0],id:'paired',name:'Tablet',accountId:'owner'},
      {...data.devices[0],id:'unused',name:'Other'})
    Object.assign(data.jobs[0],{target:'paired',status:'pending',value:'Example',canReview:true})
    Object.assign(data.jobs[1],{from:'paired',status:'pending'})
    data.goals=[{id:'goal',mode:'agent',owner:'mac',state:'complete',steps:[{}],index:0,brief:'Example'}]
    document.querySelector('aside [data-do=settings]').click()
    document.querySelector('#settings-links [data-do=activity]').click()
  })
  await tick()
  assert.deepEqual(await ids('#activity-requests'),['j0','j1'])
  assert.equal(await count(),'2','Both the incoming and reviewable outbound request need a decision')
  assert.match(await page.locator('#handoff-next').innerText(),/2 requests need your input/)
  await outbound.focus()
  await page.evaluate(()=>{
    const {data}=fixture
    fixture.cards=[...document.querySelectorAll('#content .job')]
    fixture.live=document.querySelector('.live-sessions')
    fixture.button=document.activeElement
    document.querySelector('#work-panel details').open=true
    data.goals[0].state='cancelled'
    data.devices[2].online=false
  })
  await tick()
  const retained=()=>page.evaluate(()=>fixture.cards.filter(c=>c.isConnected).length)
  assert.equal(await retained(),100,'A hidden goal and unrelated device left every request alone')
  await page.evaluate(()=>{
    fixture.data.jobs[1].status='running'
    fixture.data.goals[0].state='blocked'
    fixture.data.lanProblem='Unavailable'
  })
  await tick()
  assert.equal(await retained(),99)
  assert.equal(await count(),'1','The pending outbound request remains reviewable')
  assert.ok(await page.evaluate(()=>fixture.live.isConnected && document.activeElement===fixture.button))
  assert.match(await page.locator('#activity-goals').innerText(),/Needs help/)
  assert.equal(await page.locator('#activity-problem').innerText(),'Unavailable')
  await page.evaluate(()=>{
    const {data}=fixture
    Object.assign(data.jobs[1],{status:'done',result:'Finished on host'})
    data.devices[1].online=false
    data.lanProblem=''
  })
  await tick()
  assert.deepEqual(await ids('#activity-requests'),['j0'])
  assert.equal((await ids('#activity-history'))[0],'j1')
  assert.equal(await retained(),98)
  assert.equal(await count(),'','An offline destination cannot accept a review')
  assert.equal(await outbound.count(),0)
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.job),'j0','Lost review eligibility leaves focus on its own card')
  assert.match(await page.locator('[data-job=j1]').innerText(),/Finished on host/)
  assert.equal(await page.locator('#activity-problem').textContent(),'')
  await page.evaluate(()=>{fixture.data.devices[1].online=true;fixture.data.devices[1].name='New name'})
  await tick()
  assert.match(await outbound.innerText(),/New name/)
  await page.evaluate(()=>{fixture.data.devices[1].shared=true})
  await tick()
  assert.equal(await outbound.count(),0)
  await page.evaluate(()=>{
    const {data}=fixture
    fixture.moving=document.querySelector('[data-job=j4]')
    fixture.moving.focus()
    data.jobs[0].status='done'
    data.jobs.pop()
    data.jobs.unshift(data.jobs.splice(4,1)[0])
  })
  await tick()
  assert.match(await page.locator('#activity-requests').innerText(),/No pending/)
  assert.deepEqual((await ids('#activity-history')).slice(0,3),['j4','j0','j1'])
  assert.equal(await page.locator('.job').count(),99)
  assert.ok(await page.evaluate(()=>document.activeElement===fixture.moving),'Reordered rows keep keyboard focus')
  assert.ok(await page.evaluate(()=>fixture.live.isConnected && document.querySelector('#work-panel details').open))
  await page.evaluate(()=>{
    fixture.data.pool.id='changed'
    fixture.data.jobs=[fixture.data.jobs[0]]
    document.querySelector('[data-job=j4]').focus()
  })
  await tick()
  assert.equal(await retained(),0,'A new pool cannot reuse receipts even with matching IDs')
  assert.ok(await page.evaluate(()=>!fixture.live.isConnected && !document.querySelector('#work-panel details').open &&
    !document.activeElement.closest('.job')))
  await page.evaluate(()=>{
    fixture.card=document.querySelector('.job')
    document.querySelector('aside [data-do=usage]').click()
    document.querySelector('aside [data-do=settings]').click()
    document.querySelector('#settings-links [data-do=activity]').click()
  })
  assert.ok(await page.evaluate(()=>!fixture.card.isConnected && !!document.querySelector('.job')))
  await page.evaluate(()=>{fixture.data.account.id='other';fixture.data.jobs=[];fixture.data.chatSessions=[]})
  await tick()
  assert.equal(await page.locator('.job,.live-sessions').count(),0)
  assert.match(await page.locator('#activity-history').innerText(),/No finished actions yet/)
  assert.equal(await page.evaluate(()=>fixture.unexpected),undefined)
  await page.close()
  console.log('PASS Desktop History · keyed receipts, approvals, counters, order, focus and scope changes')
}
try{
  await chatIndex()
  await usageTimeline()
  await usageSearch()
  await workUsage()
  await chatPermissionChoices()
  await firstDraft()
  await interruptedAgent()
  await pauseAgent()
  await scheduledRuns()
  await activityLists()
  const page=await open(true)
  const stats=()=>page.evaluate(()=>fixture.metrics)
  await page.evaluate(()=>{
    fixture.chat('c0')
    const input=document.querySelector('#input')
    input.value='keep this draft'
    input.dispatchEvent(new Event('input',{bubbles:true}))
    input.focus()
    input.setSelectionRange(2,6,'backward')
    document.querySelector('.agent-trace').open=true
    fixture.answer=document.querySelector('.answer')
    fixture.last=document.querySelector('.chat-turn:last-child .answer')
    document.querySelector('#content').scrollTop=80
    fixture.observe()
  })
  // Let Chromium finish reading each response before the next poll. No
  // always-on screen timer drives unrelated tasks between these deadlines.
  for(const period of [2000,2000,2000,100]) await page.clock.runFor(period)
  assert.equal((await stats()).reads,4,'Initial read and three foreground polls')
  assert.equal((await stats()).writes,0,'Unchanged sessions never rewrite the transcript')
  assert.equal(await page.evaluate(()=>fixture.mutations),0,'Pool changes must leave all chat regions untouched')
  await page.evaluate(()=>{
    fixture.disconnect()
    const {data}=fixture
    data.chatSessions[0].agent.steps.push({state:'running',title:'Checking the latest change'})
    for(const s of data.chatSessions.slice(1,13)) s.state='complete'
    data.metrics.sessions[0].input=99
    data.jobs[0].status='pending'
    data.assistance={session:{name:'Test device',id:'request',active:false,until:Date.now()+8000}}
  })
  // Allow the three asynchronous batches of four receipts to resolve.
  for(const period of [1930,50,50,50,20]) await page.clock.runFor(period)
  assert.deepEqual(await page.evaluate(()=>[
    fixture.answer===document.querySelector('.answer'),fixture.last.isConnected,
    document.querySelector('.agent-trace').open,document.querySelector('#content').scrollTop,
    document.activeElement.id,document.activeElement.selectionStart,document.activeElement.selectionEnd,
    document.activeElement.selectionDirection
  ]),[true,false,true,80,'input',2,6,'backward'])
  assert.match(await page.locator('.agent-trace').innerText(),/Checking the latest change/)
  assert.match(await page.locator('.agent-trace').innerText(),/32 steps/)
  assert.equal(await page.locator('#content [data-do=usage]').count(),0,'Usage updates must not add a chat footer')
  assert.match(await page.locator('#live-assist').innerText(),/Test device/)
  assert.equal(await page.locator('#count').innerText(),'1')
  const batch=await stats()
  assert.equal(batch.turns,12)
  assert.ok(batch.maxWaiting>0 && batch.maxWaiting<=4)
  assert.ok(batch.writes<=2,'Persist the summary and one batch of replies')
  assert.ok(await page.evaluate(()=>JSON.parse(localStorage.chats).slice(1,13).every(c=>c.items.at(-1).reply==='Recovered '+c.id)))
  await page.evaluate(()=>{
    document.querySelector('[data-do=clipboard]').click()
    const search=document.querySelector('#search')
    search.focus()
    search.value='needle'
    search.dispatchEvent(new Event('input',{bubbles:true}))
    search.setSelectionRange(1,4,'backward')
    search.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))
    fixture.selected=search.getAttribute('aria-activedescendant')
    fixture.search=search
    fixture.row=document.getElementById(fixture.selected)
    fixture.block=true
    fixture.hide(true)
  })
  await page.clock.runFor(4500)
  await page.evaluate(()=>{
    for(let i=0;i<12;i++) dispatchEvent(new Event('focus'))
    for(let i=0;i<3;i++) dispatchEvent(new CustomEvent('lumaClipboard',{detail:{text:'Synthetic event'}}))
  })
  assert.equal((await stats()).reads,batch.reads+1)
  assert.equal((await stats()).posts,3,'Each native capture is posted once')
  await page.evaluate(()=>{
    fixture.data.timers=[{id:'T1',endsAt:Date.now()+65000}]
    fixture.data.assistance={}
    fixture.block=false
    fixture.release()
  })
  await page.clock.runFor(60)
  const merged=await stats()
  assert.equal(merged.reads,batch.reads+2,'One fresh state after mutation')
  assert.equal(merged.peak,1,'No overlapping state reads')
  assert.equal(merged.timers.length,1)
  assert.equal(await page.locator('.clip-entry').count(),50)
  assert.match(await page.locator('.clip-entry').first().innerText(),/needle fresh/)
  assert.equal(await page.locator('#live-assist').innerText(),'')
  assert.ok(await page.evaluate(()=>{
    const input=fixture.search
    return document.activeElement===input && input.selectionStart===1 && input.selectionEnd===4 &&
      input.selectionDirection==='backward' && input.getAttribute('aria-activedescendant')===fixture.selected &&
      fixture.row===document.querySelector('.clip-entry.highlight')
  }),'Search selection, highlight and row survived a remote insert')
  const beforeTick=await page.locator('#alerts time').innerText()
  await page.clock.runFor(1100)
  assert.notEqual(await page.locator('#alerts time').innerText(),beforeTick,'Native countdown keeps ticking while hidden')
  await page.evaluate(()=>{fixture.data.timers=[];fixture.data.profile.autoClip=false})
  await page.clock.runFor(2100)
  assert.deepEqual((await stats()).timers[1],{id:'T1',cancel:true})
  assert.deepEqual((await stats()).clips,[{enabled:true,media:false},{enabled:false,media:false}])
  assert.equal((await stats()).turns,12)
  await page.evaluate(()=>{fixture.data.clipSync=false;fixture.data.clips=[];fixture.hide(false)})
  await page.clock.runFor(30)
  assert.equal(await page.locator('#search').count(),0)
  assert.match(await page.locator('#content').innerText(),/Shared history is off/)
  await page.close()

  const busy=await open(true)
  await busy.evaluate(()=>{
    document.querySelector('aside [data-do=settings]').click()
    document.querySelector('#settings-links [data-do=activity]').click()
    document.querySelector('#work-panel details').open=true
    document.querySelector('#live-c7').focus()
    fixture.job=document.querySelector('.job')
    fixture.live=document.querySelector('#live-c7')
  })
  assert.equal(await busy.locator('#work-panel .badge').innerText(),'13')
  await busy.clock.runFor(2100)
  assert.ok(await busy.evaluate(()=>document.activeElement===fixture.live && fixture.job.isConnected))
  await busy.evaluate(()=>{fixture.data.chatSessions[7].detail='Reading notes'})
  await busy.clock.runFor(2100)
  assert.ok(await busy.evaluate(()=>document.activeElement.id==='live-c7' &&
    document.querySelector('#work-panel details').open && fixture.job.isConnected))
  assert.match(await busy.locator('#live-c7').innerText(),/Reading notes/)
  await busy.setViewportSize({width:330,height:698})
  assert.ok(await busy.evaluate(()=>{
    const page=document.querySelector('#content')
    return page.scrollWidth<=page.clientWidth+1
  }))
  await busy.evaluate(()=>document.querySelector('#live-c7').click())
  assert.equal(await busy.locator('#page').innerText(),'Chat 7')
  await busy.close()

  const idle=await open(false)
  const initialPrivacy=await idle.locator('#privacy-status').textContent()
  await idle.evaluate(()=>fixture.hide(true))
  await idle.clock.runFor(9900)
  assert.equal(await idle.evaluate(()=>fixture.metrics.reads),1)
  await idle.clock.runFor(200)
  assert.equal(await idle.evaluate(()=>fixture.metrics.reads),2)
  await idle.evaluate(()=>{fixture.data.profile.name='Mira';fixture.hide(false)})
  await idle.clock.runFor(20)
  assert.match(await idle.locator('#greeting').innerText(),/Mira/)
  await idle.evaluate(()=>{fixture.fail=true})
  await idle.clock.runFor(2100)
  assert.match(await idle.locator('#privacy-status').textContent(),/Disconnected/)
  await idle.evaluate(()=>{fixture.fail=false})
  await idle.clock.runFor(2100)
  assert.equal(await idle.locator('#privacy-status').textContent(),initialPrivacy)
  assert.deepEqual(errors,[])
  console.log('PASS Desktop · 2,100 turns, 100 tasks, 50 clips · 0 unrelated DOM mutations, 1 state read at a time, 12 recoveries with peak '+batch.maxWaiting+' and '+batch.writes+' chat writes · selection, Agent, hidden tabs, timer and clipboard bridges')
} finally { await browser.close() }

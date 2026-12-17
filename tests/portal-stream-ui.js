// Run over the same encrypted, intercepted transport as sender approvals.
// Model turns and delayed deliveries are entirely synthetic.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,web,desk,chatId,turnId,other,open,settled,refresh,chats,history})=>{
  const turn={chatId,turnId,state:'running',target:'mac',detail:'Preparing the workspace',updatedAt:new Date().toISOString(),
    agent:{provider:'Local',steps:[],maxSteps:8,serial:0}}
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  const calls=[],watches=[],holds=[]
  let imports=0
  page.on('request',r=>{if(r.url()===site+'/run-stream.js') imports++})
  hub.state=id=>({...state(id),chatSessions:[structuredClone(turn)]})
  cloud.handle=(id,request,signal)=>{
    const {op,data}=request
    calls.push([id,op,data])
    if(op==='sessions'){
      if(data.op==='status') return {session:turn,result:{reply:'Verified final answer'}}
      if(data.op==='watch'){
        const response=Promise.withResolvers()
        watches.push({after:data.after,send:response.resolve})
        return response.promise
      }
    }
    const result=handle(id,request,signal)
    if(op==='state' && holds.length){
      const held=holds.shift()
      held.entered()
      return held.wait.then(()=>result)
    }
    return result
  }
  async function nextWatch(after){
    for(let i=0;i<200 && !watches.length;i++) await delay(25)
    const watch=watches.shift()
    assert.equal(watch?.after,after)
    return watch.send
  }
  async function holdRefresh(){
    await settled()
    const start=Promise.withResolvers(),end=Promise.withResolvers()
    holds.push({entered:start.resolve,wait:end.promise})
    await page.locator('#refresh').evaluate(button=>button.click())
    await start.promise
    return end.resolve
  }
  function packet(cursor,text,ended=false){
    const session=structuredClone(turn)
    // The stream summary can contain a detail. Only the safe stage labels
    // are for the inline status, and none belong in synced history.
    session.detail='Fixture private context'
    session.agent.serial=cursor
    return {session,cursor,ended,events:[
      {seq:cursor-1,kind:'tool',text:'Machine check completed',state:'complete'},
      {seq:cursor,kind:ended?'terminal':'progress',state:session.state,target:desk.id,text}
    ]}
  }
  await page.goto(site+'/workspace')
  const panel=page.locator('#chat-live'),stage=text=>panel.getByText(text,{exact:true}).waitFor()
  const checks=page.getByRole('group',{name:'Execution checks'})
  await settled()
  await open(chatId)
  await page.waitForSelector('#session-stop:visible')
  assert.equal(imports,0,'Older coordinator summaries need no streaming module')
  assert.equal(await checks.count(),0)
  turn.agent.live=true
  turn.agent.checks={total:11,verified:0}
  await refresh()
  assert.match(await checks.innerText(),/0 of 11 checks verified.*Summary only/s)
  const stale=await nextWatch(0)
  await open(other)
  stale(packet(2,'Wrong chat'))
  await settled()
  assert.equal(await panel.isVisible(),false)
  assert.equal(await checks.count(),0)
  assert.equal(await page.locator('#transcript').getByText('Wrong chat').count(),0)
  await open(chatId)
  const first=await nextWatch(0)
  await page.setViewportSize({width:320,height:660})
  await page.fill('#text','Keep my draft')
  await page.locator('#text').evaluate(el=>el.setSelectionRange(2,6,'backward'))
  turn.agent.checks={total:11,verified:2,items:[
    {kind:'save',name:'Summary.md',verified:true},{kind:'inspection',name:'private details',verified:true},
    {kind:'save',name:'<b>untitled</b>.txt',verified:false},{kind:'calculation',verified:false},
    {kind:'action',verified:false},{kind:'save',verified:false},
    {kind:'save',name:'long'.repeat(21)+'.csv',verified:false},{kind:'save',name:'../private.csv',verified:false}
  ]}
  const reading=packet(2,'Checking the result')
  reading.session.agent.usage={calls:1,input:435,output:5,external:1,measured:1,reportedCosts:1,reportedUSD:0.01,cost:0.01,ms:231}
  first(reading)
  await stage('Checking the result')
  const line=panel.locator('details')
  assert(await line.evaluate(el=>!el.open && el.offsetHeight<=48))
  assert.equal(await checks.count(),0)
  await line.locator('summary').evaluate(el=>el.click())
  assert(await line.evaluate(el=>el.open))
  assert.match(await page.innerText('.agent-brief'),/440 tokens.*\$0\.01/s)
  assert.match(await page.textContent('.agent-usage'),/Includes \$0\.01 reported by the provider for 1 call/)
  assert.doesNotMatch(await page.textContent('.agent-usage'),/~/)
  assert.equal(await page.locator('#live-elapsed').isVisible(),false)
  assert.match(await panel.textContent(),/Desk PC/)
  assert.match(await panel.textContent(),/Earlier · Machine check completed/)
  assert.equal(await panel.locator('[role=status]').getAttribute('aria-live'),'polite')
  assert.deepEqual(await page.locator('#text:focus').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['Keep my draft',2,6,'backward'])
  assert.equal(await page.locator('#transcript .assistant').count(),0)
  assert.equal(await checks.getAttribute('aria-live'),'off')
  assert.equal(await checks.locator('li').count(),8)
  assert.equal(await checks.locator('li[data-verified=true]').count(),2)
  assert.match(await checks.innerText(),/2 of 11 checks verified.*Showing 8 of 11.*Save Summary.md.*Save file/s)
  assert.doesNotMatch(await checks.textContent(),/private|untitled|%/)
  assert.equal(await checks.locator('b').count(),0)
  assert(await checks.evaluate(el=>[el,...el.querySelectorAll('li')].every(node=>
    node.scrollWidth<=node.clientWidth+1 && node.getBoundingClientRect().right<=innerWidth+1)))
  assert.deepEqual(await page.evaluate(async()=>(await axe.run('.agent-checks')).violations.map(v=>v.id)),[])
  assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  const second=await nextWatch(2),release=await holdRefresh()
  turn.agent.startedAt=new Date(Date.now()-150000).toISOString()
  turn.agent.checks.verified++
  turn.agent.checks.items[3].verified=true
  const later=packet(4,'Checking <literal> & result')
  later.session.agent.usage={...reading.session.agent.usage,calls:2,measured:2,input:671,output:29}
  second(later)
  await stage('Checking <literal> & result')
  assert(await line.evaluate(el=>el.open),'Polling preserves the expanded progress line')
  assert.match(await checks.innerText(),/3 of 11 checks verified/)
  const current=await checks.elementHandle()
  release()
  await settled()
  assert(await current.evaluate(el=>el.isConnected),'Stale snapshots leave live checks intact')
  assert.match(await page.innerText('.agent-brief'),/700 tokens/,'A stale state read must not downgrade streamed counters')
  assert.equal(await page.textContent('#live-stage'),'Checking <literal> & result')
  assert.equal(await page.textContent('#live-elapsed'),'2 min elapsed')
  assert.equal(await page.locator('#chat-live [aria-live] time, #chat-live literal').count(),0)
  assert(!/Fixture private context|Wrong chat/.test(await page.textContent('body')))
  assert.equal(history().revision,2)
  const otherSender=await nextWatch(4)
  const wrong=packet(5,'Other sender')
  wrong.session.self='another sender'
  wrong.session.agent.checks={total:1,verified:1}
  wrong.session.agent.usage={...later.session.agent.usage,input:99999}
  otherSender(wrong)
  const offline=await nextWatch(5)
  assert.match(await checks.innerText(),/3 of 11 checks verified/)
  assert.match(await page.innerText('.agent-brief'),/700 tokens/)
  assert.doesNotMatch(await panel.innerText(),/Other sender/)
  await page.context().setOffline(true)
  await page.waitForSelector('#sync-health[data-state=offline]')
  offline(packet(6,'Disconnected update'))
  await panel.waitFor({state:'hidden'})
  await page.context().setOffline(false)
  await page.waitForSelector('#sync-health[data-state=fresh]',{state:'attached'})
  const final=await nextWatch(0),releaseLate=await holdRefresh()
  turn.state='complete'
  turn.agent.serial=8
  turn.agent.checks={total:2,verified:1,items:[
    {kind:'save',name:'Summary.md',verified:true},{kind:'action',verified:false}]}
  final(packet(8,'Agent finished',true))
  // The terminal event must force a fresh read despite the stalled one.
  const reply=page.locator('#transcript .assistant .body')
  try{await reply.filter({hasText:'Verified final answer'}).waitFor()}
  finally{releaseLate()}
  await settled()
  await refresh()
  assert.equal(imports,1)
  assert.equal(await reply.count(),1)
  assert.equal(await panel.isVisible(),false)
  assert.equal((await panel.textContent()).trim(),'')
  assert.equal(await page.inputValue('#text'),'Keep my draft')
  assert.match(await checks.textContent(),/1 of 2 checks verified.*No receipt.*Review the result for quality/s)
  assert.equal(await checks.locator('li').count(),2,'No duplicate checks after final status')
  turn.agent.checks={total:2,verified:3}
  await refresh()
  assert.equal(await checks.count(),0,'Malformed totals cannot claim verification')
  assert.equal(history().revision,3)
  await chats.refresh()
  assert.deepEqual(chats.messages(chatId).map(m=>m.text),['Organize a note','Verified final answer'])
  for(const [id,op,data] of calls){
    assert.equal(id,web.id)
    if(op==='state') continue
    assert.equal(op,'sessions')
    assert(['status','watch'].includes(data.op))
    assert.equal(data.chatId,chatId)
    assert.equal(data.turnId,turnId)
  }
  console.log('Portal streaming passed legacy, scope, keyboard, phone, elapsed time, verification checks, stale reads, offline and single final receipt checks.')
})

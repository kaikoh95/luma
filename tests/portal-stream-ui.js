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
    await page.click('#refresh')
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
  await settled()
  await open(chatId)
  await page.waitForSelector('#session-stop:visible')
  assert.equal(imports,0,'Older coordinator summaries need no streaming module')
  turn.agent.live=true
  await refresh()
  const stale=await nextWatch(0)
  await open(other)
  stale(packet(2,'Wrong chat'))
  await settled()
  assert.equal(await panel.isVisible(),false)
  assert.equal(await page.locator('#transcript').getByText('Wrong chat').count(),0)
  await open(chatId)
  const first=await nextWatch(0)
  await page.setViewportSize({width:320,height:660})
  await page.fill('#text','Keep my draft')
  await page.locator('#text').evaluate(el=>el.setSelectionRange(2,6,'backward'))
  first(packet(2,'Checking the result'))
  await stage('Checking the result')
  assert.equal(await page.locator('#live-elapsed').isVisible(),false)
  assert.match(await panel.textContent(),/Desk PC/)
  assert.match(await panel.textContent(),/Earlier · Machine check completed/)
  assert.equal(await panel.locator('[role=status]').getAttribute('aria-live'),'polite')
  assert.deepEqual(await page.locator('#text:focus').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    ['Keep my draft',2,6,'backward'])
  assert.equal(await page.locator('#transcript .assistant').count(),0)
  assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  const second=await nextWatch(2),release=await holdRefresh()
  turn.agent.startedAt=new Date(Date.now()-150000).toISOString()
  second(packet(4,'Checking <literal> & result'))
  await stage('Checking <literal> & result')
  release()
  await settled()
  assert.equal(await page.textContent('#live-stage'),'Checking <literal> & result')
  assert.equal(await page.textContent('#live-elapsed'),'2 min elapsed')
  assert.equal(await page.locator('#chat-live [aria-live] time, #chat-live literal').count(),0)
  assert(!/Fixture private context|Wrong chat/.test(await page.textContent('body')))
  assert.equal(history().revision,2)
  const offline=await nextWatch(4)
  await page.context().setOffline(true)
  await page.waitForSelector('#sync-health[data-state=offline]')
  offline(packet(6,'Disconnected update'))
  await panel.waitFor({state:'hidden'})
  await page.context().setOffline(false)
  await page.waitForSelector('#sync-health[data-state=fresh]')
  const final=await nextWatch(0),releaseLate=await holdRefresh()
  turn.state='complete'
  turn.agent.serial=8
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
  console.log('Portal streaming passed legacy, scope, keyboard, phone, elapsed time, stale reads, offline and single final receipt checks.')
})

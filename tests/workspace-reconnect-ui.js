// Two temporary coordinators and an in-memory account. Playwright intercepts
// every request. Only the synthetic coordinators process encrypted task boxes.
import assert from 'node:assert/strict'
import {createCipheriv,randomBytes,randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {fixture,sha} from './cloud-fixture.js'
import {site} from '../hub/cloud.js'
import {createChats} from '../site/public/workspace-chat.js'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const context=await browser.newContext({viewport:{width:1170,height:840},reducedMotion:'reduce',serviceWorkers:'block'})
const page=await context.newPage()
page.setDefaultTimeout(6500)
const binding=randomBytes(32).toString('base64url'),key=randomBytes(32)
const pools=new Map(),hubs=[],errors=[]
const stops=[]
let sends=0,blocked,drop=false,fail=false,online=true,conditionalReads=0,conditionalWrites=0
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
  const entry={source,pin:member.peer.pin,id,metadata:{id,box,expires:Date.now()+600000},history:{revision:0,box:null}}
  pools.set(id,entry)
  return entry
}
async function intercept(route){
  const req=route.request(),url=new URL(req.url())
  if(url.origin!==site){errors.push('Unexpected browser origin');return route.abort()}
  const respond=(json,status=200)=>route.fulfill({json,status})
  if(url.pathname==='/api/session'){
    assert.equal(req.headers()['x-luma-workspace'],'1')
    return respond({user:{name:'Alex',email:'alex@example.test'},sync:true,binding,
      ...(req.headers()['x-luma-pools']?{poolKey:key.toString('base64url')}:{})})
  }
  if(url.pathname==='/api/tasks'){
    assert.equal(req.headers()['x-luma-binding'],binding)
    const p=req.postDataJSON()
    if(p.op==='pools') return respond({pools:Array.from(pools.values(),row=>row.metadata)})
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
  if(url.pathname==='/assist.js') return route.fulfill({path:'web/assist.js',contentType:'text/javascript'})
  const path=url.pathname==='/workspace'?'workspace.html':url.pathname.slice(1)
  assert.match(path,/^[a-z0-9.-]+$/)
  return route.fulfill({path:'site/public/'+path})
}
const health=state=>page.waitForSelector('#sync-health[data-state="'+state+'"]:visible')
const settled=()=>page.waitForSelector('#refresh[aria-busy=false]:enabled')
const selection=()=>page.locator('#text').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection,el.scrollTop])
const switchPool=async(row,name)=>{
  await page.selectOption('#pool-picker',row.id)
  await page.waitForFunction(name=>document.querySelector('#target option')?.textContent===name,name)
  await settled()
}
const fresh=async()=>{await health('fresh');await settled()}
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
  const jobId=randomUUID(),goalId=randomUUID(),offerId=randomUUID()
  const review=await add('Agent proposal','running','Waiting for approval',{agent:{provider:'Local',pending:jobId,
    steps:[{state:'running',target,jobId,title:'Prepare a note',detail:'Hidden detail'}]}})
  await add('Handoff','review','Choose a machine in Machine pool',{offerId})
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
    current.goals=[{id:goalId,state:'blocked',owner:self,brief:'Blocked plan',createdAt:updatedAt,index:0,mode:'routine',target,
      steps:[{state:'failed',kind:'action',title:'Open the report',target}]}]
    current.jobs=[{id:jobId,target,from:self,action:'note',status:'pending',summary:'Take a note',value:'Example only'},
      {id:'foreign',from:'unrelated',status:'pending',summary:'Other activity',target}]
    return current
  }
  hub.pool.state=id=>({...poolState(id),offers:[{id:randomUUID(),original:target,summary:'Different offer'},
    {id:offerId,original:target,summary:'Matching offer'}]})
  const activity=async()=>{
    await page.click('#sidebar-toggle[aria-expanded=false]')
    await page.click('[data-nav=activity]')
    await page.waitForSelector('#work-progress:visible')
  }
  await page.click('#refresh')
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
  hub.state=state
  hub.pool.state=poolState
  await page.click('#refresh')
  await fresh()
  assert.equal(await work.locator('button').count(),0)
  assert.equal(hub.data.jobs.length,1)
  console.log('PASS Activity filtering, priority, keyboard, phone layout, approvals and machine choice links.')
}
try{
  const a=await createPool('Studio'),b=await createPool('Travel')
  const other=await a.source.pair()
  await page.route('**/*',route=>intercept(route).catch(e=>{errors.push(e.message);return route.abort().catch(()=>{})}))
  await page.goto(site+'/workspace')
  await fresh()
  await page.selectOption('#target',other.id)
  await page.fill('#text','Draft A\nSecond line\nThird line')
  await page.locator('#text').evaluate(el=>el.setSelectionRange(2,8,'backward'))
  const before=await selection()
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
  await page.click('#refresh')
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
  await page.click('#refresh')
  await health('retry')
  assert(await page.isDisabled('#send'))
  await fresh()
  assert.deepEqual(await selection(),before)
  await page.fill('#text','Note only once')
  drop=true
  await page.click('#send')
  await page.waitForSelector('#session-stop:visible')
  await fresh()
  assert.equal(a.source.hub.data.jobs.length,1)
  const job=a.source.hub.data.jobs[0]
  assert.equal(job.target,other.id)
  await page.click('[data-nav=activity]')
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
  await page.click('#refresh')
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
  assert.equal(await page.locator('#machines article,#target option,#recent-chats button,#transcript .message').count(),0)
  assert.equal(await page.locator('#sync-health').isVisible(),false)
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[0,0,''])
  assert.deepEqual(errors,[])
  console.log('PASS Offline, resumed tab, conditional sync, receipt recovery, draft isolation, revocation and stale reads.')
}finally{
  for(const resolve of stops) resolve()
  await browser.close()
  for(const f of hubs) f.close()
}

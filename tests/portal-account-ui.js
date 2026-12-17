// Offline end-to-end browser check. Run after npm --prefix site run build.
// Chromium sees the real origin and CSP. Every HTTP request is intercepted,
// with a local server for Luma and an in-memory identity provider.
import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {request} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright'
import {portal} from '../site/server.js'
import {hostedPassport} from '../site/public/passport-session.js'
import {start} from './apple-fixture.js'
import {cloudExchange} from '../hub/cloud.js'

const protectedLink=process.env.LUMA_TEST_BROWSER_KEY==='1'
const host='https://luma.kaikoh.io'
const provider='https://fixtureproject.supabase.co'
const passportClientId=randomUUID()
const config={acl:true,url:provider,publishableKey:'sb_publishable_fixture_only',google:true,passkeys:true,email:true}
const path=mkdtempSync(join(tmpdir(),'luma-web-'))
const app=portal({supabase:config,dir:path,secret:randomBytes(32).toString('base64url')})
const shared=portal({supabase:{...config,passportClientId},dir:join(path,'shared'),secret:randomBytes(32).toString('base64url')})
await Promise.all([app,shared].map(server=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))))
let activePortal=shared
const hosted=hostedPassport(host,{passportClientId})
const logoutURL='https://kaikoh.io/api/auth/passport-logout'
const logoutStarted=Promise.withResolvers(),logoutRelease=Promise.withResolvers()
let logoutCount=0
// A coordinator, two active browser profiles and onboarding share a single
// loopback address. Give the next group of interactions its own minute
// when accelerated clicks would otherwise exhaust the real relay budget.
let firstDelivery
app.on('request',req=>{
  if(req.url==='/api/tasks') firstDelivery??=Date.now()
})
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const ctx=await browser.newContext({viewport:{width:392,height:830},reducedMotion:'reduce'})
const errors=[]
const conflicts=[]
let holdSave,verifyLogin
function monitor(tab){
  tab.on('pageerror',e=>errors.push(e.message))
  tab.on('console',m=>{
    if(m.type()!=='error') return
    // Chromium reports a resource error even for a handled write conflict.
    // Match it once, on the tab that received that exact API response.
    if(m.location().url===host+'/api/tasks' &&
       m.text()==='Failed to load resource: the server responded with a status of 409 (Conflict)'){
      const hit=conflicts.find(c=>c.tab===tab && !c.reported)
      if(hit){hit.reported=true;return}
    }
    errors.push(m.text().slice(0,150))
  })
}
const axeFindings=[]
async function accessibility(page,screen){
  await page.waitForTimeout(100)
  const results=await page.evaluate(async()=>{
    const {violations}=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})
    return violations.map(v=>[v.id,v.nodes.slice(0,8).map(n=>n.target.join(' '))])
  })
  if(results.length) axeFindings.push([screen,results])
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,screen+'.png')})
}
let probe
const cloudSend=payload=>new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port:app.address().port,path:'/api/tasks',method:'POST',
    headers:{host:new URL(host).host,'content-type':'application/json'}},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('end',()=>{
        if(res.statusCode!==200)return reject(new Error('Unexpected relay status '+res.statusCode))
        resolve(JSON.parse(Buffer.concat(chunks).toString()))
      })
      res.on('error',reject)
    })
  req.on('error',reject)
  req.end(JSON.stringify(payload))
})
const slowAsk='Which mountains would be fun to paint?',cancelAsk='Why does the sky look blue?'
const pairedTurns=new Map([
  ['What would be fun to sketch?','Try a lighthouse by the sea.'],
  ['Which colors would work well?','Try teal and soft amber.']
])
const resumeAsk='How does rain fall?',delayed=new Map(),cancelled=[]
const checksSent=[]
const pausePrompt='List the files and wait to summarize them.',lateDecision=Promise.withResolvers()
let pausedSignal
let holdCheck
const think=async({text},args,signal)=>{
  if(args[0]==='--check') return {available:true}
  if(args[0]==='--agent'){
    const plan=JSON.parse(text)
    const finish=answer=>({tool:'finish',input:'{}',answer})
    if(plan.goal==='Note the account workspace test')
      return plan.completed.length?finish('Saved in Luma Notes.'):
        {tool:'machines.act',input:JSON.stringify({command:plan.goal}),answer:''}
    if(plan.goal==='Check my tmux sessions') return {tool:'sessions.list',input:'{}',answer:''}
    if(plan.goal==='Every day at 9 am, set a 10 minute timer')
      return {tool:'scheduleDraft',input:JSON.stringify({brief:'set a 10 minute timer',when:'every day at 9 am'}),answer:''}
    if([slowAsk,cancelAsk,resumeAsk].includes(plan.goal)) return new Promise(resolve=>{
      delayed.set(plan.goal,reply=>{delayed.delete(plan.goal);resolve(finish(reply))})
      signal.addEventListener('abort',()=>{cancelled.push(plan.goal);delayed.get(plan.goal)?.('Obsolete response.')},{once:true})
    })
    if(pairedTurns.has(plan.goal)) return finish(pairedTurns.get(plan.goal))
    if(['What can you do?','What is a complementary color?'].includes(plan.goal)) return finish('A synthetic answer.')
    if(plan.goal==='Finish now with the answer Ready.'){
      checksSent.push({id:'current',plan})
      if(holdCheck){holdCheck.entered.resolve();await holdCheck.release.promise}
      return {tool:'finish',input:'{}',answer:'Ready'}
    }
    if(plan.goal==='Review the saved files'){
      if(plan.continued) return {tool:'finish',input:'{}',answer:'Follow-up confirmed.'}
      return {tool:'files.list',input:'{}',answer:''}
    }
    if(plan.goal===pausePrompt){
      if(plan.continued) return {tool:'finish',input:'{}',answer:'Resumed after review.'}
      if(!plan.completed.length) return {tool:'files.list',input:'{}',answer:''}
      pausedSignal=signal
      await lateDecision.promise
      return {tool:'finish',input:'{}',answer:'Discard this obsolete answer.'}
    }
    if(plan.goal==='Total the model calls in the tracked rows of my daily report.'){
      const name=plan.files.find(name=>name.endsWith('.csv'))
      assert(name)
      if(!plan.completed.length) return {tool:'data.query',answer:'',input:JSON.stringify({
        name,where:{column:'coverage',equals:'tracked'},aggregate:'sum',column:'model_calls'})}
      const result=JSON.parse(JSON.parse(plan.observations).result)
      return {tool:'finish',input:'{}',answer:'Model calls in the report · '+result.rows[0].sum}
    }
    assert.equal(plan.goal,'Make result.md')
    if(plan.files.includes('result.md')) return {tool:'finish',input:'{}',answer:'The report is ready.'}
    return {tool:'files.write',input:JSON.stringify({name:'result.md',text:'My report'}),answer:''}
  }
  assert.equal(text,'How about another regular reply?')
  return {action:'chat',reply:'A fallback answer.'}
}
const cliTurns=[]
const hub=await start({dir:mkdtempSync(join(path,'hub-')),port:0,lanPort:0,hosts:()=>[],execute:null,think,
  agentOptions:{
    scanCLI:async()=>[{id:'claude',name:'Claude Code',available:true,detail:'Simulated assistant'}],
    scanWorkers:async()=>[{id:'worker:codex',kind:'worker',external:true,name:'Codex agent',detected:true,available:true,detail:'Synthetic native provider'}],
    worker:async(id,prompt)=>{
      checksSent.push({id,plan:JSON.parse(prompt.user)})
      throw new Error('Private fixture worker diagnostics')
    },
    cli:async(id,prompt)=>{
      assert.equal(id,'claude')
      cliTurns.push(JSON.parse(prompt.user).goal)
      return {text:JSON.stringify({tool:'finish',input:'{}',answer:'Simulated assistant reply '+cliTurns.length})}
    }
  },providerFetch:async()=>Response.json({models:[]}),
  hostPlatform:'macos',cloudSend,sample:()=>({cpuPercent:7})})
hub.hub.readTmux=async()=>({inventory:{total:3,attached:2,checkedAt:new Date().toISOString()}})
hub.hub.data.accounts[0].name='Studio'
let user={id:randomUUID(),aud:'authenticated',role:'authenticated',is_anonymous:false,
  user_metadata:{name:'Cleo'},email:'cleo@example.test',email_confirmed_at:new Date().toISOString()}
const b64=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
const now=Math.floor(Date.now()/1000)
const makeAccess=(extra={})=>[b64({alg:'ES256'}),b64({...user,...extra,sub:user.id,session_id:randomUUID(),iss:provider+'/auth/v1',iat:now,exp:now+3600}),'fixture'].join('.')
let access=makeAccess()
let checks=0
const members=new Map()
let methodState={passkey:false,password:true,google:false}
const nativeFetch=globalThis.fetch
globalThis.fetch=async(url,init)=>{
  assert.equal(init.headers.Authorization,'Bearer '+access)
  if(url===provider+'/rest/v1/rpc/kaikoh_sign_in_methods')
    return methodState ? Response.json(methodState) : new Response(null,{status:404})
  if(url.startsWith(provider+'/rest/v1/pool_access?')){
    assert.equal(init.headers['Accept-Profile'],'luma')
    assert.equal(init.headers['Content-Profile'],'luma')
    if(init.method==='POST'){
      const row=JSON.parse(init.body)
      assert.deepEqual(Object.keys(row).sort(),['expires_at','grant_id'])
      members.set(row.grant_id,{...row,user:user.id})
      return Response.json([row],{status:201})
    }
    if(init.method==='PATCH'){
      const id=new URL(url).searchParams.get('grant_id').slice(3)
      assert.equal(members.get(id)?.user,user.id)
      members.delete(id)
      return Response.json([{grant_id:id}])
    }
    return Response.json([...members.values()].filter(m=>m.user===user.id))
  }
  assert.equal(url,provider+'/auth/v1/user')
  checks++
  return Response.json(user)
}
async function proxy(route,r,url){
  const tab=r.frame().page()
  const op=url.pathname==='/api/tasks'?r.postDataJSON():null
  if(op?.op==='saveTranscript' && tab===probe) await holdSave?.()
  if(url.pathname==='/api/session' && tab===probe && verifyLogin) await verifyLogin.promise
  const headers=await r.allHeaders()
  // Chromium adds Fetch Metadata after Playwright's interception point.
  // Reconstruct the missing header only for a verified same-origin page fetch.
  if(url.pathname==='/api/session' && r.method()==='GET' && r.resourceType()==='fetch' &&
     headers['sec-fetch-site']===undefined && new URL(r.frame().url()).origin===url.origin){
    headers['sec-fetch-site']='same-origin'
  }
  headers.host='luma.kaikoh.io'
  headers['accept-encoding']='identity'
  for (const key in headers) if(key.startsWith(':')) delete headers[key]
  const answer=await new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:activePortal.address().port,headers,method:r.method(),path:url.pathname+url.search},res=>{
      const chunks=[]
      res.on('data',chunk=>chunks.push(chunk))
      res.on('end',()=>{
        const h={...res.headers}
        if(h['set-cookie']) h['set-cookie']=h['set-cookie'].join('\n')
        resolve({status:res.statusCode,headers:h,body:Buffer.concat(chunks)})
      })
    })
    req.on('error',reject)
    req.end(r.postDataBuffer())
  })
  // A browser-followed 302 can skip interception and mix live HTML with
  // the local fixture. Workspace sign-in must go to its canonical route.
  assert.notEqual(answer.status,302,'Unexpected redirect on '+url.pathname)
  if(process.env.LUMA_TEST_TRACE && (answer.status>=400 || op?.op==='saveTranscript' || op?.op==='transcript'))
    console.log('Fixture HTTP',tab===probe?'first':'second',op?.op||url.pathname,op?.revision,'→',answer.status)
  if(answer.status===409 && op?.op==='saveTranscript' && Number.isSafeInteger(op.revision)){
    conflicts.push({tab,id:op.id,revision:op.revision,recovered:false,reported:false})
  }else if(answer.status>=400){
    errors.push('Unexpected fixture HTTP '+answer.status+' on '+(op?.op||url.pathname))
  }else if(op?.op==='transcript' && answer.status===200){
    const snapshot=JSON.parse(answer.body)
    for(const c of conflicts){
      if(c.tab===tab && c.id===op.id && snapshot.revision>c.revision && snapshot.box) c.recovered=true
    }
  }
  return route.fulfill(answer)
}
async function concurrentHistory(page,fresh){
  // Hold the first tab's assistant write until a second tab saves a new
  // turn. This reliably exercises a stale revision even on a quiet machine.
  const held=Promise.withResolvers(),release=Promise.withResolvers()
  const prompts=[...pairedTurns.keys()]
  const turns=hub.hub.data.chatRuns.length
  let writes=0
  holdSave=()=>{
    if(++writes===2){held.resolve(true);return release.promise}
  }
  try{
    await page.fill('#text',prompts[0])
    await page.click('#send')
    assert(await Promise.race([held.promise,delay(8500,false,{ref:false})]),'Expected a pending assistant write')
    await fresh.fill('#text',prompts[1])
    await fresh.click('#send')
    await fresh.waitForSelector('#ask:not([aria-busy])')
  }finally{
    holdSave=null
    release.resolve()
  }
  await page.waitForSelector('#ask:not([aria-busy])')
  assert(conflicts.some(c=>c.tab===page && c.recovered),'The stale writer must fetch the newer encrypted transcript')
  for(const tab of [page,fresh]){
    await tab.locator('#refresh[aria-busy=false]:enabled').evaluate(button=>button.click())
    const log=tab.locator('#transcript')
    await log.locator('.message.assistant').nth(2).waitFor()
    assert.equal(await log.locator('.message.assistant').count(),3)
    for(const [prompt,reply] of pairedTurns){
      assert.equal(await log.getByText(prompt,{exact:true}).count(),1)
      assert.equal(await log.getByText(reply,{exact:true}).count(),1)
    }
  }
  assert.equal(hub.hub.data.chatRuns.length,turns+2)
  assert.equal(hub.hub.data.jobs.length,0)
  console.log('Two profiles merged concurrent transcript writes without repeating either turn.')
}
const respond=(route,json,status=200)=>route.fulfill({status,json,headers:{
  'access-control-allow-origin':host,'access-control-allow-headers':'*','access-control-allow-methods':'POST, OPTIONS, GET, PUT'
}})
// A background poll can already be reading the old coordinator settings.
// Start a new read only when the workspace accepts the click.
async function refreshWorkspace(page){
  await page.waitForFunction(()=>{
    const button=document.querySelector('#refresh[aria-busy=false]:enabled')
    if(!button) return false
    button.click()
    return button.getAttribute('aria-busy')==='true'
  },undefined,{polling:100})
}
async function chatList(page){
  await page.waitForSelector('#desk:visible')
  if(!await page.isVisible('#rail [data-nav=chats]')) await page.click('#sidebar-toggle')
  await page.click('#rail [data-nav=chats]')
  const list=page.locator('#chat-library .cl-list')
  await list.waitFor()
  return list.locator('button[data-chat]')
}
async function openConversation(page,title){
  const chats=await chatList(page)
  await chats.filter({hasText:title}).click()
}
const accountChat='Note the account workspace test'
async function agentPreferences(page){
  const runtime=hub.hub.agent,settings=()=>hub.hub.data.agentSettings
  const handle=runtime.handle,saves=[],initialSettings=structuredClone(settings())
  let scans=0,heldScan
  runtime.handle=function(self,data,...args){
    if(data.op==='set' && self!=='mac') saves.push(structuredClone(data))
    if(data.op==='scan' && self!=='mac'){
      scans++
      if(heldScan){
        heldScan.entered.resolve(true)
        return heldScan.reply.promise
      }
    }
    return handle.call(this,self,data,...args)
  }
  const setup=async()=>{
    const previous=scans
    await page.click('#agent-setup')
    await page.waitForSelector('#agent-options:enabled:visible')
    assert.equal(scans,previous+1,'Opening owner settings scans the coordinator once')
  }
  async function failedScan(trigger){
    const previous=scans,gate=heldScan={entered:Promise.withResolvers(),reply:Promise.withResolvers()}
    try{
      await page.click(trigger)
      assert(await Promise.race([gate.entered.promise,delay(5500,false,{ref:false})]),'Expected a fresh scan')
      assert.equal(await page.getAttribute('#agent-form','aria-busy'),'true')
      assert(await page.isDisabled('#agent-save'))
      assert(await page.locator('#agent-options').evaluate(fieldset=>fieldset.disabled))
      assert(await page.isDisabled('#agent-scan'))
      await page.locator(trigger).evaluate(button=>button.click())
    }finally{
      heldScan=null
      gate.reply.resolve({})
    }
    await page.locator('#agent-feedback').filter({hasText:'Couldn’t scan the coordinator'}).waitFor()
    assert.equal(scans,previous+1)
    assert.equal(saves.length,0)
  }
  const save=async()=>{
    await page.click('#agent-save')
    await page.waitForSelector('#agent-config[open]',{state:'detached'})
    await page.waitForSelector('#agent-setup:focus')
  }
  const draft='Keep my current draft in Chat'
  const model=page.locator('#ask .la-options span')
  const check=page.getByRole('button',{name:'Check connection'})
  const result=page.locator('#agent-check-result')
  const synthetic={goal:'Finish now with the answer Ready.',availableTools:[]}
  async function pendingCheck(inspect){
    const gate=holdCheck={entered:Promise.withResolvers(),release:Promise.withResolvers()}
    try{
      await check.focus()
      await page.keyboard.press('Enter')
      assert(await Promise.race([gate.entered.promise.then(()=>true),delay(5500,false,{ref:false})]))
      await inspect()
    }finally{
      gate.release.resolve()
      holdCheck=null
    }
  }
  await page.fill('#text',draft)
  await page.keyboard.press('Control+,')
  await failedScan('#agent-setup')
  assert(await page.isHidden('#agent-options'))
  assert(await page.isVisible('#agent-reload:focus'))
  await page.click('#agent-reload')
  await page.waitForSelector('#agent-options:enabled:visible')
  assert.equal(scans,2)
  assert(await page.isVisible('#agent-config-title:focus'))
  assert(await page.isHidden('#agent-reload'))
  const limited='#agent-mode,#agent-enabled,#agent-start,#agent-access,#agent-consent,#agent-worker-consent,#agent-auto,#agent-limit,#agent-catalog input:not([value^="mcp."])'
  assert.equal(await page.locator(limited).count(),0)
  assert.equal(await page.textContent('#agent-config-title'),'Luma intelligence')
  assert.match(await page.textContent('#agent-route-info'),/Use your own AI on .+\./)
  assert(await page.isDisabled('#agent-save'))
  const discovery=page.locator('#agent-discovery')
  await discovery.locator('summary').press('Enter')
  const version=(await runtime.describe('mac')).coordinatorVersion
  assert.match(version,/^\d+\.\d+\.\d+$/)
  assert((await page.textContent('#agent-coordinator')).startsWith('Coordinator v'+version))
  assert.equal(await page.locator('#agent-count,#agent-catalog details:not(.agent-extras) summary>small').count(),0)
  assert.equal(await page.locator('#agent-catalog li').count(),0)
  assert.equal(await page.textContent('#agent-mcp-count'),'0 MCP tools approved')
  assert.match(await page.textContent('#agent-scanned'),/Last checked/)
  assert.equal(await page.locator('#agent-config input:is([type=text],[type=url],[type=password])').count(),0)
  await accessibility(page,'agent-settings')
  const turnsBefore=hub.hub.data.chatRuns.length
  assert.equal(checksSent.length,0)
  assert.match(await page.textContent('#agent-check-hint'),/one synthetic prompt.*chats, files or Luma tools.*20 seconds/)
  await pendingCheck(async()=>{
    assert(await check.isDisabled())
    assert(await page.isDisabled('#agent-save'))
    assert.match(await result.textContent(),/Checking connection/)
    await check.evaluate(button=>button.click())
  })
  await result.filter({hasText:'Connected.'}).waitFor()
  assert.match(await result.textContent(),/ms.*~[\d,]+ tokens.*\$0\.00 USD/)
  assert(await check.evaluate(el=>document.activeElement===el))
  assert(await discovery.locator('ul').first().isVisible())
  assert(await page.isDisabled('#agent-save'))
  assert.deepEqual(checksSent,[{id:'current',plan:synthetic}])
  hub.hub.thinking=true
  try{
    await check.click()
    await result.filter({hasText:'busy'}).waitFor()
  }finally{hub.hub.thinking=false}
  await page.click('#agent-scan')
  await page.locator('#agent-feedback').filter({hasText:'Scan complete'}).waitFor()
  assert(await discovery.locator('ul').first().isVisible())
  assert(await page.isVisible('#agent-scan:focus'))
  assert.equal(await page.inputValue('#agent-provider'),'current')
  await page.getByRole('button',{name:'Choose Codex agent'}).click()
  await failedScan('#agent-scan')
  assert.equal(await page.inputValue('#agent-provider'),'worker:codex')
  assert(await page.isEnabled('#agent-save'))
  assert(await page.isHidden('#agent-reload'))
  await page.click('#agent-scan')
  await page.locator('#agent-feedback').filter({hasText:'Scan complete'}).waitFor()
  assert.equal(await page.inputValue('#agent-provider'),'worker:codex')
  assert.deepEqual(settings(),initialSettings,'Rescanning never applies the unsaved selection')
  assert.match(await page.innerText('#agent-plan-heading'),/Codex agent/)
  assert(await page.isHidden('#agent-check'))
  assert.match(await page.textContent('#agent-check-hint'),/Save this provider/)
  assert.equal(await result.textContent(),'')
  assert.match(await page.textContent('#agent-provider-note'),/Codex agent.*charges.*its own tools, settings and permissions.*Luma handles actions in the app/)
  await page.setViewportSize({width:320,height:670})
  assert(await page.locator('.agent-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert((await page.textContent('#agent-coordinator')).includes(version))
  await accessibility(page,'agent-worker-phone')
  assert.equal(await page.textContent('#agent-save'),'Use provider')
  assert.equal(saves.length,0)
  await save()
  assert.equal(settings().provider,'worker:codex')
  assert.equal(settings().workerConsent,true)
  assert.equal(saves.at(-1).autoSteps,true)
  assert(!('maxSteps' in saves.at(-1)))
  assert.deepEqual(saves.at(-1).tools,(await runtime.describe('mac')).catalog.filter(t=>t.available && !t.id.startsWith('mcp.')).map(t=>t.id))
  assert.equal(settings().startInAgent,true)
  await page.setViewportSize({width:1340,height:850})
  await page.locator('#agent-summary').filter({hasText:'Codex agent'}).waitFor()
  await openConversation(page,accountChat)
  assert.equal(await page.inputValue('#text'),draft)
  assert.match(await model.textContent(),/Codex agent/)
  assert(await page.isHidden('#external-model'))
  await page.click('#new-chat')
  assert.match(await model.textContent(),/Codex agent/)
  assert.equal(await page.inputValue('#text'),'')
  assert(await page.isVisible('#external-model'))
  assert.match(await page.textContent('#external-model'),/Luma Intelligence sends your prompt, recent messages and tool results to Codex agent, your selected provider on .+\. Your provider’s rates and limits apply\./)
  assert.match(await page.getAttribute('#text','aria-describedby'),/external-model/)
  await page.fill('#text','Control Mac: stop')
  assert(await page.isHidden('#external-model'))
  assert.match(await page.textContent('#agent-description'),/screen command/)
  await page.fill('#text','')
  assert.match(await model.textContent(),/Codex agent/)
  await page.fill('#text','Unsent Chat draft')
  await page.keyboard.press('Control+,')
  await setup()
  assert(await page.isDisabled('#agent-save'))
  assert.match(await page.textContent('#agent-check-hint'),/External provider charges may apply/)
  await page.setViewportSize({width:320,height:670})
  await check.click()
  await result.filter({hasText:'Cost unknown'}).waitFor()
  assert.match(await result.textContent(),/ms.*Tokens unknown/)
  assert.doesNotMatch(await result.textContent(),/Private fixture|\$0\.00/)
  assert.deepEqual(checksSent,[{id:'current',plan:synthetic},{id:'worker:codex',plan:synthetic}])
  assert.equal(hub.hub.data.chatRuns.length,turnsBefore)
  assert(await page.locator('.agent-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await accessibility(page,'agent-check-phone')
  await page.setViewportSize({width:1340,height:850})
  await page.selectOption('#agent-provider','')
  assert(await page.isHidden('#agent-connection'))
  assert.equal(await page.textContent('#agent-save'),'Use fallback model')
  await save()
  assert.equal(settings().enabled,false)
  assert.equal(settings().startInAgent,true)
  await setup()
  assert.equal(await page.inputValue('#agent-provider'),'')
  await page.selectOption('#agent-provider','current')
  // An independent owner changes settings while this draft is open.
  await runtime.handle('mac',{op:'set',provider:'current',enabled:true,tools:['files.list'],startInAgent:false,autoSteps:true,consent:true})
  await page.click('#agent-save')
  await page.waitForSelector('#agent-reload:enabled:visible')
  assert(await page.isDisabled('#agent-save'))
  assert.equal(settings().startInAgent,false)
  await page.click('#agent-reload')
  await page.waitForSelector('#agent-options:enabled:visible')
  assert.equal(await page.inputValue('#agent-provider'),'current')
  await pendingCheck(async()=>runtime.invalidate())
  await page.waitForSelector('#agent-reload:enabled:visible')
  assert.equal(await result.textContent(),'')
  assert(await page.isDisabled('#agent-save'))
  await page.click('#agent-reload')
  await page.waitForSelector('#agent-options:enabled:visible')
  assert.equal(checksSent.length,3)
  console.log('Agent checks use one synthetic prompt and keep drafts, dismiss stale results and disclose external charges.')
  assert.equal(await page.locator(limited).count(),0)
  assert(await page.isDisabled('#agent-save'))
  await page.keyboard.press('Escape')
  assert.equal(settings().autoSteps,true)
  assert(!settings().workerConsent)
  await refreshWorkspace(page)
  await page.locator('#agent-summary').filter({hasText:'Apple Intelligence'}).waitFor()
  await openConversation(page,'Unsent draft')
  assert.equal(await page.inputValue('#text'),'Unsent Chat draft')
  assert.equal(await model.textContent(),'Apple Intelligence')
  await page.fill('#text','')
  await openConversation(page,accountChat)
  assert.equal(await page.inputValue('#text'),draft)
  assert.equal(await model.textContent(),'Apple Intelligence')
  await page.fill('#text','')
  await page.keyboard.press('Control+,')
  assert(!settings().startInAgent)
  console.log('Provider changes preserve drafts and private screen commands. Legacy chat defaults do not suppress Agent.')
  await page.setViewportSize({width:1340,height:850})
  const describe=runtime.describe
  try{
    for(const legacy of [true,false]){
      runtime.describe=async self=>{
        const data=await describe.call(runtime,self)
        if(legacy){
          delete data.interactive
          delete data.coordinatorVersion
          delete data.canCheck
          delete data.modelLed
          delete data.startInAgent
          data.catalog.push({id:'mcp.example',name:'Look up a fixture',available:true},
            {id:'mcp.offline',name:'Offline connector',available:false},
            {id:'shortcuts.unsupported',name:'Unsupported action',available:false,detail:'Requires a different machine.'})
        }else{
          data.interactive=['askUser','browser']
          data.coordinatorVersion='8.7.6'
          data.catalog.push({id:'mcp.saved',name:'Saved tool',available:true},{id:'mcp.fresh',name:'Unapproved tool',available:true})
          data.tools.push('mcp.saved')
          Object.assign(data.providers.find(p=>p.id===data.provider),{available:false,detail:'Start the fixture provider.'})
        }
        return data
      }
      await setup()
      assert(await page.isHidden('#agent-connection'))
      await page.locator('#agent-catalog .agent-extras summary').press('Enter')
      assert.equal(await page.locator('#agent-count').count(),0)
      if(legacy){
        assert.doesNotMatch(await page.textContent('#agent-coordinator'),/ v\d/)
        const extra=page.locator('#agent-catalog input[value="mcp.example"]')
        assert(!await extra.isChecked())
        assert(await page.isDisabled('#agent-catalog input[value="mcp.offline"]'))
        assert.equal(await page.locator(limited).count(),0)
        assert(await page.isDisabled('#agent-save'))
        await extra.press('Space')
        assert.equal(await page.textContent('#agent-mcp-count'),'0 MCP tools approved')
        assert.equal(await page.textContent('.agent-extras summary small'),'1 selected')
        assert.equal(await page.textContent('#agent-save'),'Save changes')
        await save()
        const request=saves.at(-1)
        assert.equal(request.maxSteps,8)
        assert.equal(request.autoSteps,true)
        assert.equal(request.startInAgent,true)
        assert.deepEqual(request.tools,[...runtime.builtinIds,'mcp.example'])
      }else{
        assert((await page.textContent('#agent-coordinator')).startsWith('Coordinator v8.7.6'))
        assert(await page.isDisabled('#agent-save'))
        assert.equal(await page.textContent('#agent-mcp-count'),'1 MCP tool approved')
        assert.match(await page.textContent('#agent-provider-info'),/Unavailable.*Start the fixture provider/)
        await page.keyboard.press('Escape')
        await page.waitForSelector('#agent-setup:focus')
      }
    }
    assert.equal(checksSent.length,3)
  }finally{runtime.describe=describe}
  await setup()
  const permission=runtime.canConfigure
  runtime.canConfigure=()=>false
  await page.locator('#refresh').evaluate(button=>button.click())
  await page.waitForSelector('#agent-management',{state:'hidden'})
  assert.equal(await page.locator('#agent-config[open],#agent-provider option,#agent-catalog input').count(),0)
  assert.equal(await page.textContent('#agent-coordinator'),'')
  assert.equal(await page.textContent('#agent-mcp-count'),'')
  runtime.canConfigure=permission
  await refreshWorkspace(page)
  await page.waitForSelector('#agent-setup:visible')
  await openConversation(page,accountChat)
  await page.locator('#ask.la-composer .la-options:not([hidden])').waitFor({state:'attached'})
  await page.fill('#text','Review the saved files')
  await page.click('#send')
  await page.waitForSelector('#agent-continue:visible')
  await page.waitForSelector('#ask:not([aria-busy])')
  const turns=hub.hub.data.chatRuns.length
  const first=hub.hub.data.chatRuns[0]
  assert(first.agent.resume)
  await page.fill('#text','Keep this draft')
  await page.click('#agent-continue')
  assert.equal(await page.inputValue('#text'),'Keep this draft')
  await page.fill('#text','')
  await page.click('#agent-continue')
  assert(await page.isVisible('#text:focus'))
  assert.match(await page.inputValue('#text'),/Continue/)
  assert.equal(hub.hub.data.chatRuns.length,turns)
  await page.fill('#text','Continue with a short summary')
  await page.click('#send')
  await page.locator('#transcript').getByText('Follow-up confirmed.').waitFor()
  await page.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.chatRuns.length,turns+1)
  assert.equal(hub.hub.data.chatRuns[0].chatId,first.chatId)
  assert.equal(hub.hub.data.chatRuns[0].text,'Continue with a short summary')
  assert(await page.isHidden('#agent-continue'))
  await page.fill('#text',pausePrompt)
  await page.click('#send')
  try{
    await page.waitForSelector('#ask:not([aria-busy])')
    await page.waitForSelector('#session-stop:visible:enabled')
    await page.click('#ask .la-more')
    await page.click('#session-pause')
    await page.waitForSelector('#agent-continue:visible')
    await page.waitForSelector('#ask:not([aria-busy])')
    const paused=hub.hub.data.chatRuns[0]
    assert.equal(pausedSignal.aborted,true)
    assert.equal(paused.agent.paused,true)
    assert.equal(paused.agent.usage.calls,1)
    assert.equal(paused.agent.steps.length,1)
    assert.equal(paused.state,'stopped')
    assert.match(await page.textContent('#session-detail'),/Paused/)
    assert.match(await page.textContent('#agent-log .agent-usage'),/1 model call/)
  }finally{lateDecision.resolve()}
  await page.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.chatRuns[0].agent.usage.calls,2)
  // A paused chat goes back to idle polling. Request the next ordinary
  // snapshot explicitly so the test doesn't depend on the poll jitter.
  await page.locator('#refresh').evaluate(el=>el.click())
  await page.waitForFunction(()=>document.querySelector('#agent-log .agent-usage')?.textContent.includes('2 model calls'))
  assert.doesNotMatch(await page.textContent('#transcript'),/obsolete answer/)
  await page.keyboard.press('Control+,')
  await page.click('#settings-links [data-nav=activity]')
  const review=page.locator('#ready-progress button[data-status=Paused]').first()
  await review.waitFor()
  await review.focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('#agent-continue:visible')
  assert.equal(hub.hub.data.chatRuns.length,turns+2,'Reviewing a paused task must never start it')
  await page.click('#agent-continue')
  assert.equal(hub.hub.data.chatRuns.length,turns+2)
  await page.fill('#text','Finish from this checkpoint')
  await page.click('#send')
  await page.locator('#transcript').getByText('Resumed after review.').waitFor()
  await page.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.chatRuns.length,turns+3)
  await page.keyboard.press('Control+,')
  await page.click('#settings-links [data-nav=activity]')
  assert(await page.isHidden('#ready-progress'),'A completed continuation replaces its old checkpoint')
  await openConversation(page,accountChat)
  console.log('Verified Pause through the relay, late usage without a late answer, and one explicit continuation.')
  runtime.handle=handle
  console.log('Verified Luma intelligence, worker consent, built-ins, stale saves, disable, focus and explicit Continue.')
}
try {
  let grantType,passportChallenge
  const slugs={activity:'history',machines:'constellation',clips:'clipboard',organizer:'notes',
    browsers:'remotes/browsers',desktops:'remotes/desktops'}
  function workspaceURL(section){
    return host+'/workspace'+(section?'/'+(slugs[section]||section):'')
  }
  async function signedOut(tab,section,expected=section){
    await tab.goto(section.startsWith('#')?host+'/workspace'+section:workspaceURL(section))
    const href='/#signin-workspace'+(expected?'-'+expected:'')
    await tab.waitForSelector('#signin')
    await tab.waitForSelector('#account-login')
    assert(await tab.isHidden('#account-button'))
    assert.equal(await tab.textContent('#status'),'')
    assert.equal(await tab.getAttribute('#workspace-login','href'),href)
    assert.equal(await tab.isVisible('#workspace-login'),activePortal===app)
    assert.equal(await tab.getAttribute('#workspace-signup','href'),href.replace('signin','signup'))
    assert.equal(await tab.isVisible('#workspace-signup'),activePortal===app)
    assert.equal(await tab.isVisible('#auth-passport'),activePortal===shared)
  }
  const intercept=async route=>{
    const r=route.request(), url=new URL(r.url())
    if(url.origin===host) return proxy(route,r,url)
    if(r.url()===logoutURL){
      const headers={'access-control-allow-origin':host,'access-control-allow-credentials':'true',
        'access-control-allow-methods':'POST','access-control-allow-headers':'content-type'}
      if(r.method()==='OPTIONS') return route.fulfill({status:204,headers})
      assert.equal(r.method(),'POST')
      assert.equal(r.headers().authorization,undefined)
      assert.equal(r.headers()['content-type'],'application/json')
      assert.equal(r.postData(),'{}')
      assert.equal(r.headers().referer,host+'/')
      if(++logoutCount===1){
        logoutStarted.resolve()
        await logoutRelease.promise
        return route.fulfill({status:204,headers})
      }
      return route.fulfill({status:200,headers})
    }
    if(url.origin!==provider || !url.pathname.startsWith('/auth/v1/')){
      errors.push('Unknown host or API')
      return route.abort()
    }
    if(r.method()==='OPTIONS') return respond(route,{})
    const name=url.pathname.split('/').pop()
    if(url.pathname==='/auth/v1/oauth/authorize'){
      assert.equal(url.searchParams.get('client_id'),passportClientId)
      assert.equal(url.searchParams.get('redirect_uri'),host+'/')
      assert.equal(url.searchParams.get('scope'),'openid email profile')
      assert.equal(url.searchParams.get('response_type'),'code')
      assert.equal(url.searchParams.get('code_challenge_method'),'S256')
      assert.deepEqual([...url.searchParams.keys()].sort(),
        ['client_id','code_challenge','code_challenge_method','redirect_uri','response_type','scope','state'])
      passportChallenge=url.searchParams.get('code_challenge')
      const state=url.searchParams.get('state')
      assert.match(state,/^[a-zA-Z0-9_-]{43}$/)
      const callback=host+'/?code=example-passport&state='+state
      return route.fulfill({contentType:'text/html',body:
        '<!doctype html><script>location.replace('+JSON.stringify(callback)+')</script>'})
    }
    if(url.pathname==='/auth/v1/oauth/token'){
      const data=r.postDataJSON()
      assert.equal(createHash('sha256').update(data.code_verifier).digest('base64url'),passportChallenge)
      assert.deepEqual(data,{client_id:passportClientId,redirect_uri:host+'/',
        grant_type:'authorization_code',code:'example-passport',code_verifier:data.code_verifier})
      access=makeAccess({client_id:passportClientId})
      return respond(route,{access_token:access,refresh_token:'fixture',expires_in:3600,token_type:'bearer'})
    }
    if(name==='authorize'){
      assert.equal(url.searchParams.get('provider'),'google')
      assert.equal(url.searchParams.get('redirect_to'),host+'/')
      assert.equal(url.searchParams.get('code_challenge_method'),'s256')
      // Use a separate navigation so Playwright also intercepts the callback.
      return route.fulfill({contentType:'text/html',body:
        '<!doctype html><script>location.replace('+JSON.stringify(host+'/?code=example-google')+')</script>'})
    }
    const data=r.postDataJSON()||{}
    if(name==='signup'||name==='recover'){
      assert.equal(url.searchParams.get('redirect_to'),host+(name==='signup'?'/':'/?auth=recovery'))
      assert.equal(data.code_challenge_method,'s256')
      assert.ok(data.code_challenge)
      return respond(route,name==='signup'?user:{})
    }
    if(name==='token'){
      grantType=url.searchParams.get('grant_type')
      if(grantType==='pkce') assert.ok(data.code_verifier && data.auth_code)
      return respond(route,{access_token:access,refresh_token:'fixture',expires_in:3600,token_type:'bearer',user})
    }
    if(name==='logout') return respond(route,{})
    if(name==='user') return respond(route,user)
    errors.push(name)
    await route.abort()
  }
  const axe=fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))
  await ctx.addInitScript({path:axe})
  await ctx.route('**/*',intercept)
  const page=probe=await ctx.newPage()
  page.setDefaultTimeout(5500)
  monitor(page)
  // The shared portal leaves enrollment and recovery to the account site,
  // even when the individual providers are also enabled in Supabase.
  await signedOut(page,'#settings/history','activity')
  assert(await page.isHidden('#workspace-signup'))
  const entry=page.url()
  const inline=page.locator('#signin').getByRole('button',{name:'Continue with kaikoh.io',exact:true})
  for(const [width,scheme] of [[320,'dark'],[1180,'light']]){
    await page.setViewportSize({width,height:680})
    await page.emulateMedia({colorScheme:scheme})
    await inline.waitFor()
    assert.equal(page.url(),entry)
    assert(await page.isHidden('#account-panel'))
    assert.equal(await page.textContent('#auth-title'),'Sign in to Luma')
    assert.equal(await page.locator('#auth-dialog,[aria-controls=auth-dialog]').count(),0)
    assert(await inline.evaluate(el=>el.scrollWidth<=el.clientWidth &&
      el.getBoundingClientRect().left>=0 && el.getBoundingClientRect().right<=innerWidth))
    await accessibility(page,'workspace-login-'+scheme)
    assert.equal(await page.evaluate(()=>sessionStorage.length),0)
  }
  // A failed redirect leaves the real error and a retry on the same page.
  await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw Error('Storage unavailable')}})
  await page.locator('#account-login').press('Enter')
  await page.locator('#signin #auth-error').filter({hasText:'Couldn’t start sign-in'}).waitFor()
  assert(await page.isVisible('#account-login:focus'))
  assert(await inline.isEnabled())
  assert.equal(await page.locator('dialog[open]').count(),0)
  // A stored cookie can expire during a previous visit. The signed-out
  // page already explains the next step, without a warning or a menu.
  await page.route(host+'/api/session',r=>r.fulfill({json:{user:null,reauth:true,supabase:{...config,passportClientId}}}),{times:1})
  await page.reload()
  await inline.waitFor()
  assert.equal(await page.textContent('#status'),'')
  assert.equal(page.url(),entry)
  // The provider returns to /. Delay verification and observe the outgoing
  // page too. A fast redirect must not hide a flash of the public homepage.
  verifyLogin=Promise.withResolvers()
  try{
    await inline.click()
    await page.locator('#signin-loading .run-luma').waitFor()
    assert(await page.isVisible('#signin-loading [role=status]'))
    assert(await page.isHidden('#luma-landing'))
    assert(await page.isHidden('body > header'))
    await page.evaluate(()=>addEventListener('pagehide',()=>{
      const splash=document.querySelector('#signin-loading')
      if(splash.getClientRects().length && !document.querySelector('#luma-landing').getClientRects().length)
        sessionStorage.setItem('test-splash','visible')
    },{once:true}))
  }finally{verifyLogin.resolve();verifyLogin=null}
  await page.waitForURL(host+'/workspace/history')
  await page.waitForSelector('#connect:visible')
  assert.equal(await page.evaluate(()=>{
    const previous=sessionStorage.getItem('test-splash')
    sessionStorage.removeItem('test-splash')
    return previous
  }),'visible')
  assert.equal(await page.evaluate(()=>sessionStorage.length),0)
  await page.reload()
  await page.waitForSelector('#connect:visible')
  assert.equal(page.url(),host+'/workspace/history')
  assert.equal(checks,1)
  // Another tab can sign out even if this tab has only seen a signed-in session.
  await page.route(host+'/api/session',r=>r.fulfill({json:{user:null,supabase:{...config,passportClientId}}}),{times:1})
  await page.evaluate(()=>{
    const channel=new BroadcastChannel('luma.workspace.sessions')
    channel.postMessage({signedOut:true})
    channel.close()
  })
  await inline.waitFor()
  assert.equal(await page.textContent('#status'),'')
  assert(await page.isVisible('#account-login'))
  assert.equal(page.url(),host+'/workspace/history')
  await page.reload()
  await page.waitForSelector('#connect:visible')
  await page.click('#account-button')
  assert.equal(await page.isVisible('#logout-scope'),hosted)
  await page.route(host+'/api/session',route=>route.request().method()==='DELETE'?
    route.fulfill({json:{ok:false}}):route.fallback())
  await page.click('#signout')
  await page.locator('#status').filter({hasText:'Could not sign out'}).waitFor({state:'attached'})
  assert.equal(logoutCount,0)
  await page.unroute(host+'/api/session')
  if(!await page.isVisible('#signout')) await page.click('#account-button')
  await page.click('#signout')
  if(hosted){
    try{
      assert(await Promise.race([logoutStarted.promise.then(()=>true),delay(5000,false,{ref:false})]))
      assert(await page.evaluate(()=>document.body.inert))
      assert(await page.isHidden('#workspace-login'))
    }finally{logoutRelease.resolve()}
  }
  await page.waitForURL(host+'/')
  await page.waitForSelector('#signin:visible')
  assert.equal(logoutCount,hosted?1:0)
  console.log('Shared sign-in restores History through the OAuth callback and a workspace reload.')
  for(const hash of ['#signup-workspace-activity','#signup','#signin']){
    await page.goto('about:blank')
    await page.goto(host+'/'+hash)
    await page.waitForSelector('#auth-dialog[open]')
    assert.equal(await page.locator('#auth-options button:visible').count(),1)
    assert(await page.isVisible('#auth-passport'))
    for(const id of ['#auth-google','#auth-passkey','#auth-switch','#auth-form','#auth-divider','#forgot-password'])
      assert(await page.isHidden(id),id+' should be handled on kaikoh.io')
    assert.match(await page.textContent('#auth-subtitle'),/create an account on kaikoh[.]io/)
  }
  await accessibility(page,'passport')
  await page.getByRole('button',{name:'Continue with kaikoh.io'}).click()
  await page.waitForSelector('#member-home:visible')
  assert.equal(page.url(),host+'/')
  assert.equal(checks,2)
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[0,0,''])
  async function openPortalSettings(){
    await page.click('#account-button')
    await page.click('#account-settings-link')
    await page.waitForURL(host+'/account')
    await page.locator('#portal-settings h1').waitFor()
  }
  await openPortalSettings()
  assert(await page.isHidden('#register-passkey'))
  assert(await page.isVisible('#passport-settings'))
  const rows=page.locator('#passport-settings li')
  const checkMethods=async(statuses,actions)=>{
    await page.waitForSelector('#passport-settings ul[aria-busy="false"]')
    assert.deepEqual(await rows.locator('.method-state').allTextContents(),statuses)
    assert.deepEqual(await rows.locator('a').allTextContents(),actions)
    assert.deepEqual(await rows.locator('a').evaluateAll(links=>links.map(a=>a.href)),
      ['passkey','password','google'].map(name=>'https://kaikoh.io/account#'+name))
  }
  await checkMethods(['Not set up','Set up','Not linked'],['Add passkey','Change password','Link Google'])
  const firstMethod=rows.first()
  assert(await firstMethod.evaluate(row=>row.clientHeight<112 &&
    row.querySelector('a').getBoundingClientRect().left>row.querySelector('.method-title').getBoundingClientRect().right &&
    row.querySelector('p').textContent.includes('fingerprint')))
  await page.setViewportSize({width:320,height:640})
  assert(await page.locator('#passport-settings').evaluate(panel=>panel.scrollWidth<=panel.clientWidth))
  await accessibility(page,'sign-in methods')
  await page.setViewportSize({width:1280,height:840})
  methodState={passkey:true,password:false,google:true}
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await checkMethods(['Set up','Not set up','Linked'],['Manage passkeys','Set password','Manage Google'])
  methodState=null
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await checkMethods(Array(3).fill('Unavailable'),Array(3).fill('Manage'))
  await page.goto(host+'/workspace')
  await page.waitForSelector('#connect:visible')
  await page.click('#account-button')
  assert(await page.isVisible('#account-passport'))
  assert.equal(await page.getAttribute('#account-passport','href'),'/account')
  assert.equal(await page.getAttribute('#account-passport','target'),'_blank')
  assert(await page.isHidden('#account-passkey'))
  await page.goto(host+'/')
  await page.waitForSelector('#member-home:visible')
  await openPortalSettings()
  assert.equal(await page.isVisible('#logout-scope'),hosted)
  await page.click('#signout')
  await page.waitForSelector('#signin:visible')
  assert.equal(logoutCount,hosted?2:0)
  assert.equal(await page.isVisible('#logout-notice'),hosted)
  if(hosted) assert.equal(await page.getAttribute('#logout-notice a','href'),'https://kaikoh.io/account')
  assert.equal(page.url(),host+'/')
  activePortal=app
  access=makeAccess()
  await page.goto('about:blank')
  await page.goto(host+'/#signin')
  await page.waitForSelector('#auth-dialog[open]')
  assert(await page.isHidden('#auth-passport'))
  assert(await page.isVisible('#auth-google'))
  assert(await page.isVisible('#auth-passkey'))
  await page.click('#change-auth')
  await accessibility(page,'create-account')
  await page.fill('#auth-email',user.email)
  await page.fill('#auth-password','example-passphrase-1')
  await page.click('#auth-submit')
  await page.getByText('Check your email',{exact:true}).waitFor()
  await page.goto(host+'/?code=example-confirm')
  await page.waitForSelector('#member-home:visible')
  assert.equal(page.url(),host+'/')
  assert.equal(await page.textContent('#email'),user.email)
  assert.equal(checks,3)
  await openPortalSettings()
  assert(await page.isVisible('#register-passkey'))
  assert(await page.isHidden('#passport-settings'))
  assert(await page.isHidden('#logout-scope'))
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[0,0,''])
  await page.click('#signout')
  await page.waitForSelector('#signin:visible')
  await page.goto('about:blank')
  await page.goto(host+'/#signin')
  await page.click('#forgot-password')
  await page.fill('#auth-email',user.email)
  await page.click('#auth-submit')
  await page.getByText('Check your email',{exact:true}).waitFor()
  await page.goto(host+'/?auth=recovery&code=example-recovery')
  await page.getByRole('heading',{name:'Choose a new password'}).waitFor()
  assert.equal(page.url(),host+'/')
  await page.fill('#auth-password','example-passphrase-2')
  await page.fill('#auth-confirm','example-mismatch')
  await page.click('#auth-submit')
  assert.match(await page.textContent('#auth-error'),/don’t match/)
  assert.equal(checks,3)
  await page.fill('#auth-confirm','example-passphrase-2')
  await page.click('#auth-submit')
  await page.waitForSelector('#member-home:visible')
  assert.equal(checks,4)
  await openPortalSettings()
  await page.click('#signout')
  await page.waitForSelector('#signin:visible')
  await page.goto('about:blank')
  await page.route(host+'/api/session',route=>route.fulfill({json:{
    user:null,nonce:'fixture',supabase:{...config,signup:false,recovery:false}
  }}),{times:1})
  await page.goto(host+'/#signup-workspace')
  await page.getByRole('heading',{name:'Sign in to Luma'}).waitFor()
  assert.match(await page.textContent('#auth-subtitle'),/registrations are closed/)
  for(const id of ['#forgot-password','#change-auth'])
    assert(!await page.isVisible(id))
  await page.goto('about:blank')
  console.log('Verified disabled signup and password recovery with email redirects.')
  // Signed-out hash navigation carries only a recognized panel name.
  for(const [hash,screen] of [['notes','organizer'],['clipboard','clips'],['pool','machines'],['settings/pool','machines']])
    await signedOut(page,'#'+hash,screen)
  await signedOut(page,'#accounts','machines')
  await signedOut(page,'#browsers','browsers')
  await signedOut(page,'#remotes','browsers')
  await signedOut(page,'#settings/accounts','machines')
  await signedOut(page,'#settings/history','activity')
  const guest=page.getByRole('button',{name:'Login',exact:true}),menu=page.locator('#account-panel')
  assert.equal(await page.locator('#status').textContent(),'')
  assert.equal(await page.locator('luma-appearance').count(),1)
  assert(!await page.locator('luma-appearance').isVisible())
  for(const [width,colorScheme] of [[320,'dark'],[1152,'light']]){
    await page.setViewportSize({width,height:675})
    await page.emulateMedia({colorScheme})
    await page.waitForSelector('html[data-theme="'+colorScheme+'"]',{state:'attached'})
    assert(await guest.evaluate(el=>{
      const box=el.getBoundingClientRect()
      return box.top<40 && box.right>innerWidth-32 && box.right<=innerWidth
    }))
    assert(await menu.isHidden())
    assert(!await page.locator('#signout').isVisible())
    await accessibility(page,'guest-'+colorScheme)
    const appearance=page.locator('.header-appearance')
    await appearance.locator('summary').click()
    assert(await appearance.locator('luma-appearance').evaluate(el=>{
      const box=el.getBoundingClientRect()
      return box.left>=0 && box.right<=innerWidth
    }))
    assert.equal(await appearance.getByRole('group',{name:'Appearance'}).getByRole('button').count(),3)
    await page.keyboard.press('Escape')
    assert(await appearance.locator('luma-appearance').isHidden())
  }
  await page.setViewportSize({width:392,height:830})
  await guest.click()
  await page.waitForURL(host+'/#signin-workspace-activity')
  await page.getByRole('heading',{name:'Sign in to Luma'}).waitFor()
  await signedOut(page,'activity')
  await page.click('#workspace-signup')
  await page.waitForURL(host+'/#signup-workspace-activity')
  await page.getByRole('heading',{name:'Create your account'}).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForURL(host+'/')
  for(const section of ['','chats','browsers','desktops','goals','schedules','workflows','clips','organizer','machines','advanced','activity','usage','settings'])
    await signedOut(page,section)
  await page.click('#workspace-login')
  await page.waitForSelector('#auth-dialog[open]')
  await page.fill('#auth-email',user.email)
  await page.fill('#auth-password','example-passphrase-1')
  await page.click('#auth-submit')
  await page.waitForURL(host+'/workspace/settings')
  await page.waitForSelector('#connect:visible')
  // Before a coordinator is linked, the account button shares the brand row.
  // The sidebar avatar and its chevron must take no space in this layout.
  const profile=page.locator('.topbar').getByRole('button',{name:'Account',exact:true})
  await page.evaluate(()=>document.fonts.ready)
  for(const width of [320,1152]){
    await page.setViewportSize({width,height:675})
    for(const colorScheme of ['dark','light']){
      await page.emulateMedia({colorScheme})
      await page.waitForSelector('html[data-theme="'+colorScheme+'"]',{state:'attached'})
      await profile.click()
      assert(await page.locator('.topbar .header-appearance summary').isHidden())
      assert(await menu.locator('.appearance + #account-support').isVisible())
      assert.deepEqual(await menu.locator('[data-theme-choice] span:visible').allTextContents(),['Light','Dark','System'])
      assert(!await page.isVisible('#account-login'))
      assert(await profile.evaluate(button=>{
        const rect=button.getBoundingClientRect()
        const icon=button.querySelector(':scope > svg').getBoundingClientRect()
        const brand=document.querySelector('.topbar .brand img').getBoundingClientRect()
        const centerX=box=>box.left+box.width/2,centerY=box=>box.top+box.height/2
        const label=button.querySelector('.member-account-label').getBoundingClientRect()
        const contentCenter=label.width?(icon.left+label.right)/2:centerX(icon)
        return rect.height>=40 && rect.height<=48 && rect.width>=40 && rect.width<145 &&
          rect.right>=innerWidth-32 && rect.right<=innerWidth && icon.width>0 && icon.height>0 &&
          Math.abs(centerY(rect)-centerY(brand))<=1 && Math.abs(centerY(icon)-centerY(rect))<=1 &&
          Math.abs(contentCenter-centerX(rect))<=1
      }),'Signed-in profile and brand align before pairing at '+width+'px in '+colorScheme)
      assert(await menu.evaluate(el=>{
        const box=el.getBoundingClientRect(),trigger=document.getElementById('account-button').getBoundingClientRect()
        return box.top>=trigger.bottom && box.bottom<=innerHeight && box.left>=0 && box.right<=innerWidth &&
          el.scrollWidth<=el.clientWidth+1
      }),'The account menu fits below the trigger at '+width+'px in '+colorScheme)
      await page.keyboard.press('Escape')
      assert(await menu.isHidden())
    }
  }
  await page.setViewportSize({width:392,height:830})
  assert.equal(grantType,'password')
  assert.equal(checks,5)
  assert(!await page.isVisible('#desk'))
  assert.equal(await page.locator('#remember').count(),0)
  await accessibility(page,'setup')
  await page.click('#issue')
  await page.waitForSelector('#copy:visible')
  const ticket=await page.inputValue('#ticket')
  await hub.cloud.setup({ticket})
  const {link}=await hub.cloud.invite('owner',true)
  let backup
  assert(await page.isChecked('#link-private'),'Pasted links require a browser key by default')
  if(!protectedLink) await page.uncheck('#link-private')
  await page.fill('#link',link)
  await page.click('#join button')
  await page.waitForSelector('#target option',{state:'attached',timeout:11000})
  if(protectedLink){
    await page.waitForSelector('#backup-browser[open]')
    await accessibility(page,'backup')
    const download=page.waitForEvent('download')
    await page.click('#backup-save')
    const file=await download
    assert.match(file.suggestedFilename(),/^Luma-[a-f0-9]{6}\.lumakey$/)
    backup=await file.path()
    if(!await page.isVisible('#account-button')) await page.click('#sidebar-toggle')
    await page.click('#account-button')
    await page.click('#account-panel [data-nav=account]')
    await page.click('#save-pool-key')
    await page.click('#backup-close')
    await page.goBack()
  }
  assert.equal(members.size,1)
  const [grant]=members.keys()
  assert.equal(hub.hub.data.devices.length,1)
  assert.equal(hub.hub.data.shares.length,0)
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[protectedLink?1:0,0,''])
  await accessibility(page,'phone')
  assert.equal(await page.locator('#agent-mode').count(),0)
  await page.locator('.workspace-home').getByRole('button',{name:'New chat',exact:true}).click()
  assert.equal(page.url(),host+'/workspace/chat')
  await page.fill('#text','What can you do?')
  await page.click('#send')
  await page.waitForSelector('#transcript .message.assistant',{timeout:10000})
  await page.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.jobs.length,0)
  const original=await page.locator('#transcript .message.assistant .body').first().textContent()
  assert.equal(original,'A synthetic answer.')
  assert(hub.hub.data.chatRuns[0].agent)
  const other=await browser.newContext({viewport:{width:1340,height:850},reducedMotion:'reduce'})
  await other.addInitScript({path:axe})
  await other.route('**/*',intercept)
  const fresh=await other.newPage()
  fresh.setDefaultTimeout(8500)
  monitor(fresh)
  async function google(section,expected){
    await signedOut(fresh,section,expected)
    await fresh.click('#workspace-login')
    await fresh.click('#auth-google')
    await fresh.waitForURL(workspaceURL(expected))
    assert.equal(grantType,'pkce')
  }
  await google('usage','usage')
  if(protectedLink){
    await fresh.getByRole('heading',{name:'Unlock this Constellation'}).waitFor()
    assert(!await fresh.isVisible('#desk'))
    await accessibility(fresh,'locked')
    const input=fresh.locator('#offline-pools input[type=file]')
    await input.setInputFiles({name:'invalid.lumakey',mimeType:'application/octet-stream',buffer:Buffer.from('invalid')})
    await fresh.locator('#offline-pools [role=status]').filter({hasText:'for this account and Constellation'}).waitFor()
    assert(!await fresh.isVisible('#desk'))
    const choose=fresh.waitForEvent('filechooser')
    await fresh.getByRole('button',{name:'Choose key file'}).click()
    await fresh.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await (await choose).setFiles(backup)
    console.log('A fresh profile required a valid browser key for the protected pool.')
  }
  await fresh.waitForSelector('#usage:visible')
  await fresh.reload()
  await fresh.waitForSelector('#usage:visible')
  assert.equal(fresh.url(),host+'/workspace/usage')
  const initialChats=await chatList(fresh)
  assert.equal(await initialChats.count(),1)
  await initialChats.filter({hasText:'What can you do?'}).click()
  await fresh.waitForSelector('#target option',{state:'attached'})
  assert.equal(checks,6)
  assert(members.size===1 && members.has(grant),'Opening an existing pairing must reuse its grant')
  assert.equal(hub.hub.data.devices.length,1)
  assert.equal(await fresh.locator('#transcript .message.assistant .body').first().textContent(),original)
  assert.equal(await fresh.inputValue('#target'),'mac')
  assert.deepEqual(await fresh.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]),[protectedLink?1:0,0,''])
  await concurrentHistory(page,fresh)
  await accessibility(fresh,'desktop')
  const draft='Line one\nLine two\nLine three'
  await fresh.fill('#text',draft)
  await fresh.evaluate(()=>document.getElementById('text').setSelectionRange(5,12,'backward'))
  await fresh.click('#new-chat')
  assert.equal(await fresh.inputValue('#text'),'')
  await openConversation(fresh,'What can you do?')
  const selection=()=>fresh.locator('#text').evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd,el.selectionDirection,el.clientHeight,el.scrollHeight])
  assert.deepEqual(await selection(),[true,5,12,'backward',72,72])
  await fresh.click('#rail [data-nav=goals]')
  await openConversation(fresh,'What can you do?')
  assert.deepEqual(await selection(),[true,5,12,'backward',72,72])
  await fresh.click('#new-chat')
  await accessibility(fresh,'welcome')
  await fresh.fill('#text','Unsent words only in this tab')
  await openConversation(fresh,'What can you do?')
  assert.deepEqual(await selection(),[true,5,12,'backward',72,72])
  assert.equal(hub.hub.data.jobs.length,0)
  const unsent=(await chatList(fresh)).filter({hasText:'Unsent draft'})
  assert.doesNotMatch(await fresh.textContent('#chat-library'),/Unsent words only/)
  await unsent.click()
  assert.equal(await fresh.inputValue('#text'),'Unsent words only in this tab')
  await fresh.fill('#text','')
  await chatList(fresh)
  assert.equal(await unsent.count(),0)
  await fresh.click('#new-chat')
  console.log('Chats returned to a synced conversation with the original draft and selection.')
  assert.equal(await fresh.locator('#agent-mode').count(),0)
  await fresh.fill('#text',accountChat)
  await fresh.press('#text','Enter')
  await fresh.waitForSelector('#ask:not([aria-busy])')
  await fresh.waitForSelector('#transcript .message.assistant')
  assert.equal(hub.hub.data.jobs[0]?.target,'mac')
  assert.equal(hub.hub.data.jobs[0]?.status,'done')
  assert.equal(hub.hub.data.notes[0].text,'the account workspace test')
  await fresh.locator('#transcript').getByText('Saved in Luma Notes.').waitFor()
  await fresh.fill('#text','Check my tmux sessions')
  await fresh.press('#text','Enter')
  const tmux=fresh.locator('#transcript').getByRole('region',{name:'tmux session summary'})
  await tmux.waitFor()
  assert.deepEqual(await tmux.locator('dd').allTextContents(),['3','2','1'])
  await fresh.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.jobs.length,1)
  hub.hub.clipboard('mac',{enabled:true})
  hub.hub.clipboard('mac',{text:'Shared example for the owner'})
  await fresh.click('#rail [data-nav=clips]')
  await fresh.locator('#clips').getByText('Shared example for the owner').waitFor()
  await accessibility(fresh,'clips')
  await fresh.setViewportSize({width:360,height:720})
  await accessibility(fresh,'clips-phone')
  await fresh.setViewportSize({width:1340,height:850})
  assert.equal(fresh.url(),host+'/workspace/clipboard')
  await fresh.click('#rail [data-nav=organizer]')
  await fresh.locator('#organizer').getByText('the account workspace test').waitFor()
  assert.equal(fresh.url(),host+'/workspace/notes')
  await accessibility(fresh,'organizer')
  await fresh.click('#rail [data-nav=goals]')
  await fresh.waitForSelector('#new-goal')
  await accessibility(fresh,'goals')
  await openConversation(fresh,accountChat)
  async function askLong(text){
    await fresh.fill('#text',text)
    await fresh.press('#text','Enter')
    await fresh.waitForSelector('#session-stop:visible:enabled')
    assert(delayed.has(text))
  }
  await askLong(slowAsk)
  await fresh.reload()
  await fresh.waitForSelector('#session-stop:visible:enabled')
  await accessibility(fresh,'background-task')
  await fresh.click('#ask .la-more')
  await fresh.click('#session-steer')
  await fresh.fill('#text','What is a complementary color?')
  await fresh.press('#text','Enter')
  await fresh.locator('#transcript').getByText('A synthetic answer.').last().waitFor()
  await fresh.waitForSelector('#session-stop',{state:'hidden'})
  assert.deepEqual(cancelled,[slowAsk])
  await askLong(cancelAsk)
  await fresh.click('#session-stop')
  await fresh.locator('#session-detail').filter({hasText:'Stopped.'}).waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  assert.deepEqual(cancelled,[slowAsk,cancelAsk])
  assert(!await fresh.locator('#transcript').getByText('Obsolete response.').count())
  await askLong(resumeAsk)
  await fresh.goto('about:blank')
  delayed.get(resumeAsk)('A recovered reply after leaving.')
  await fresh.goto(host+'/workspace/chat')
  await fresh.locator('#transcript').getByText('A recovered reply after leaving.').waitFor()
  assert.equal(hub.hub.data.chatRuns.filter(t=>t.text===resumeAsk).length,1)
  console.log('Headless turn recovered, steered and interrupted on reload.')
  await fresh.fill('#text','Make result.md')
  await fresh.click('#send')
  await fresh.locator('#transcript').getByText(/The report is ready/).waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  assert((await selection())[0])
  assert.match(await fresh.textContent('#agent-log .agent-brief'),/tokens.*\$0\.00.*model time/)
  assert.match(await fresh.textContent('#agent-log .agent-usage'),/2 rounds.*2 model calls/)
  await fresh.click('#agent-log .chat-output[data-kind=file] .output-tag')
  await fresh.click('#agent-log .agent-file')
  await fresh.waitForSelector('#agent-preview[open]')
  assert.equal(await fresh.textContent('#agent-text'),'My report')
  await accessibility(fresh,'agent-file')
  await fresh.click('#agent-close')
  await fresh.setViewportSize({width:360,height:740})
  await fresh.waitForFunction(()=>document.querySelector('.agent-file').getBoundingClientRect().bottom<=document.querySelector('#controls').getBoundingClientRect().top+1)
  await accessibility(fresh,'agent-mobile')
  await fresh.setViewportSize({width:1340,height:850})
  const beforeReport=hub.hub.data.chatRuns.length
  await fresh.keyboard.press('Control+0')
  const downloading=fresh.waitForEvent('download')
  await fresh.click('#usage .uc-export')
  const report=await downloading
  const contents=await Array.fromAsync(await report.createReadStream())
  const bytes=Buffer.concat(contents)
  const lines=bytes.toString().trim().split('\r\n')
  assert.equal(lines.length,8)
  const calls=lines.slice(1).reduce((total,row)=>total+Number(row.split(',')[3]),0)
  assert(calls>0)
  await openConversation(fresh,accountChat)
  await fresh.click('#ask .la-more[aria-haspopup=menu]')
  await fresh.click('#chat-files')
  const choosing=fresh.waitForEvent('filechooser')
  await fresh.click('#chat-file-add:enabled')
  await (await choosing).setFiles({name:report.suggestedFilename(),mimeType:'text/csv',buffer:bytes})
  await fresh.waitForSelector('#chat-file-review:visible')
  await fresh.click('#chat-file-confirm')
  await fresh.locator('#chat-file-status').filter({hasText:'Added '+report.suggestedFilename()}).waitFor()
  await fresh.locator('#chat-file-list button').filter({hasText:report.suggestedFilename()}).click()
  const table=fresh.locator('#agent-preview .table-preview')
  await table.locator('tbody tr').first().waitFor()
  assert.equal(await table.locator('tbody tr').count(),7)
  assert.equal(await fresh.textContent('#agent-text'),bytes.toString())
  await accessibility(fresh,'report-preview')
  await fresh.click('#agent-close')
  await table.waitFor({state:'detached'})
  await fresh.click('#chat-file-close')
  assert.equal(hub.hub.data.chatRuns.length,beforeReport)
  await fresh.fill('#text','Total the model calls in the tracked rows of my daily report.')
  await fresh.click('#send')
  await fresh.locator('#transcript').getByText('Model calls in the report · '+calls,{exact:true}).waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  assert.equal(hub.hub.data.chatRuns.length,beforeReport+1)
  console.log('Report downloaded and imported with owner consent. Agent queried the CSV and matched the independently computed call count.')
  assert((await selection())[0])
  console.log('Verified agent file creation, signed-in recovery and multiline caret on the web.')
  // Coordinator-backed chats now require a relay poll and a receipt as
  // well. Separate the high-frequency test phases without relaxing limits.
  if(firstDelivery) await delay(Math.max(0,firstDelivery+60600-Date.now()))
  const preferencesStarted=Date.now()
  await agentPreferences(fresh)
  await delay(Math.max(0,preferencesStarted+60600-Date.now()))
  // A separate fallback model must not affect the active agent's disclosure.
  const normal=hub.hub.ai.info
  hub.hub.ai.info=(...args)=>({...normal(...args),name:'Other provider',local:false})
  await refreshWorkspace(fresh)
  const model=fresh.locator('#ask .la-options span'),warning=fresh.locator('#external-model')
  await fresh.locator('#ai-description').filter({hasText:'Other provider'}).waitFor({state:'attached'})
  assert.equal(await model.textContent(),'Apple Intelligence')
  assert(await warning.isHidden())
  assert.equal(await warning.textContent(),'')
  assert.match(await fresh.textContent('#ask .la-options'),/Apple Intelligence/)
  hub.hub.ai.info=normal
  await hub.hub.agent.handle('mac',{op:'set',provider:'claude',enabled:true,tools:['files.read'],startInAgent:false,consent:true})
  await refreshWorkspace(fresh)
  await fresh.locator('#ask .la-options:not([hidden])').filter({hasText:'Claude Code'}).waitFor({state:'attached'})
  assert.match(await fresh.textContent('#agent-log summary'),/Apple Intelligence/)
  assert.equal(await model.textContent(),'Claude Code')
  const noDisclosure=async()=>{
    assert(await warning.isHidden())
    assert.equal(await warning.textContent(),'')
    assert.doesNotMatch(await fresh.getAttribute('#text','aria-describedby')||'',/external-model/)
  }
  await noDisclosure()
  await fresh.click('#new-chat')
  assert.match(await warning.textContent(),/Luma Intelligence sends your prompt, recent messages and tool results to Claude Code, your selected provider on .+\. Your provider’s rates and limits apply\./)
  assert.match(await fresh.textContent('#ai-description'),/Apple Intelligence/)
  assert.match(await fresh.textContent('#agent-settings'),/Claude Code/)
  await fresh.fill('#text','Agent: draft only')
  assert(await warning.isVisible())
  await fresh.fill('#text','draft only')
  assert(await warning.isVisible())
  await fresh.fill('#text','Outline an example')
  await fresh.setViewportSize({width:340,height:710})
  await warning.filter({hasText:'Claude Code'}).waitFor()
  assert(await fresh.locator('#ask').evaluate(e=>e.scrollWidth<=e.clientWidth+1))
  await accessibility(fresh,'agent-disclosure-phone')
  await fresh.click('#send')
  await fresh.locator('#transcript').getByText('Simulated assistant reply 1').waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  await noDisclosure()
  await fresh.fill('#text','Keep the example short')
  await noDisclosure()
  await fresh.click('#send')
  await fresh.locator('#transcript').getByText('Simulated assistant reply 2').waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  assert.deepEqual(cliTurns,['Outline an example','Keep the example short'])
  await fresh.setViewportSize({width:1340,height:850})
  await fresh.reload()
  await fresh.locator('#transcript').getByText('Simulated assistant reply 2').waitFor()
  await noDisclosure()
  assert.equal(await model.textContent(),'Claude Code')
  await openConversation(fresh,accountChat)
  await noDisclosure()
  await hub.hub.agent.handle('mac',{op:'set',enabled:false})
  await refreshWorkspace(fresh)
  await fresh.locator('#agent-description').filter({hasText:'Apple Intelligence'}).waitFor()
  assert(await fresh.locator('#ask .la-options').evaluate(el=>el.hidden))
  assert.equal(await fresh.textContent('#agent-description'),'Apple Intelligence')
  assert(await warning.isHidden())
  console.log('Agent provider disclosure follows the configured provider, restored chats and fallback.')
  await fresh.fill('#text','How about another regular reply?')
  await fresh.press('#text','Enter')
  await fresh.locator('#status').filter({hasText:'Choose an agent provider'}).waitFor()
  assert.equal(await fresh.inputValue('#text'),'How about another regular reply?')
  await fresh.waitForSelector('#ask:not([aria-busy])')
  await fresh.reload()
  await fresh.waitForSelector('#ask .la-more[aria-haspopup=menu]:visible')
  await openConversation(fresh,accountChat)
  const priorCount=hub.hub.data.chatRuns.length
  await fresh.fill('#text','Draft for later')
  await fresh.press('#ask .la-more','ArrowUp')
  await fresh.keyboard.press('ArrowUp')
  await fresh.locator('#chat-files:focus').press('Enter')
  await fresh.waitForSelector('#chat-file-dialog[open] #chat-file-list button')
  await fresh.fill('#chat-file-search','RESULT')
  await accessibility(fresh,'chat-files')
  await fresh.click('#chat-file-list button')
  await fresh.waitForSelector('#agent-preview[open]')
  assert.equal(await fresh.textContent('#agent-text'),'My report')
  await fresh.keyboard.press('Escape')
  await fresh.waitForSelector('#agent-preview',{state:'hidden'})
  await fresh.keyboard.press('Escape')
  await fresh.waitForSelector('#chat-file-dialog',{state:'hidden'})
  assert.equal(await fresh.inputValue('#text'),'Draft for later')
  assert.equal(hub.hub.data.chatRuns.length,priorCount)
  console.log('Verified Chat files after disabling the provider and reloading without a model request.')
  await fresh.click('#new-chat')
  await fresh.fill('#text','How about another regular reply?')
  await fresh.press('#text','Enter')
  await fresh.locator('#transcript').getByText('A fallback answer.',{exact:true}).waitFor()
  await fresh.waitForSelector('#ask:not([aria-busy])')
  await fresh.waitForSelector('#agent-log',{state:'hidden'})

  await hub.hub.agent.handle('mac',{op:'set',provider:'current',enabled:true,consent:true})
  await refreshWorkspace(fresh)
  await fresh.locator('#ask.la-composer .la-options:not([hidden])').waitFor({state:'attached'})
  await fresh.fill('#text','Every day at 9 am, set a 10 minute timer')
  await fresh.press('#text','Enter')
  await fresh.click('#session-schedule')
  await fresh.waitForSelector('#schedule-time')
  assert.equal(await fresh.inputValue('#schedule-time'),'09:00')
  await accessibility(fresh,'schedule-dialog')
  await fresh.click('dialog[open] button[type=submit]')
  await fresh.waitForSelector('#schedules:visible')
  await fresh.getByRole('button',{name:'Pause',exact:true}).waitFor()
  assert.equal(hub.hub.data.schedules.length,1)
  assert.equal(hub.hub.data.schedules[0].template.target,'mac')
  assert.equal(hub.hub.data.schedules[0].autoRun,false)
  await accessibility(fresh,'schedules')
  const scheduleBeforeSkip=hub.hub.data.schedules[0]
  const due=scheduleBeforeSkip.nextAt
  const omit=fresh.getByRole('button',{name:'Skip next',exact:true})
  await omit.click()
  const reviewSkip=fresh.getByRole('button',{name:'Skip next run',exact:true})
  await reviewSkip.waitFor()
  await fresh.keyboard.press('Escape')
  assert.equal(scheduleBeforeSkip.nextAt,due)
  assert.equal(scheduleBeforeSkip.skippedSlot,undefined)
  await omit.click()
  await accessibility(fresh,'skip-next')
  await reviewSkip.click()
  await fresh.locator('#schedules').getByText(/Last skipped slot/).waitFor()
  assert.equal(scheduleBeforeSkip.skippedSlot,due)
  assert(Date.parse(scheduleBeforeSkip.nextAt)>Date.parse(due))
  assert.equal(scheduleBeforeSkip.history.length,0)
  assert.equal(scheduleBeforeSkip.autoRun,false)
  assert.equal(scheduleBeforeSkip.status,'active')
  console.log('Verified one explicit skip over the encrypted relay with no new run or approval change.')
  await fresh.reload()
  await fresh.waitForSelector('#schedules:visible #new-schedule')
  await fresh.locator('#schedules').getByText(/Last skipped slot/).waitFor()
  await fresh.getByRole('button',{name:'Pause',exact:true}).waitFor()
  await fresh.keyboard.press('Control+,')
  await fresh.click('#settings-links [data-nav=machines]')
  await fresh.waitForSelector('#machines article:visible')
  assert.equal(fresh.url(),host+'/workspace/constellation')
  await accessibility(fresh,'machines')
  await fresh.keyboard.press('Control+,')
  await fresh.click('#settings-links [data-nav=activity]')
  await fresh.waitForSelector('#jobs article:visible')
  assert.equal(fresh.url(),host+'/workspace/history')
  await accessibility(fresh,'activity')
  const sender=hub.hub.data.devices.find(d=>d.platform==='web').id
  const {job}=hub.hub.enqueue(sender,hub.hub.device('mac',sender),'A test note',
    {action:'note',value:'Reviewed here',summary:'Save note · Reviewed here'})
  await refreshWorkspace(fresh)
  const review=fresh.locator('#jobs').getByRole('button',{name:'Run on Mac',exact:true})
  await review.waitFor()
  fresh.once('dialog',async dialog=>{
    assert.match(dialog.message(),/Save note · Reviewed here/)
    await dialog.accept()
  })
  await review.click()
  await review.waitFor({state:'detached'})
  assert.equal(job.status,'done')
  assert.equal(hub.hub.data.notes[0].text,'Reviewed here')
  // The explicit fallback conversation is now the most recent thread.
  // Place the draft in the same original chat that Usage will reopen.
  await openConversation(fresh,accountChat)
  await fresh.fill('#text','Private draft before checking usage')
  await fresh.locator('#text').evaluate(el=>el.setSelectionRange(3,11,'backward'))
  const beforeUsage=hub.hub.data.chatRuns.length
  await fresh.keyboard.press('Control+0')
  await fresh.waitForSelector('#usage details')
  await accessibility(fresh,'usage')
  const sessions=fresh.locator('.usage-sessions')
  const search=sessions.getByRole('searchbox',{name:'Search sessions'})
  const openFromUsage=async title=>{
    await search.fill(title)
    const details=sessions.locator('details:not([hidden])')
    assert.equal(await details.count(),1)
    await details.locator('summary').press('Enter')
    await details.getByRole('button',{name:'Open chat'}).press('Enter')
    await fresh.waitForSelector('#text:focus')
  }
  await search.fill('Private draft')
  assert.equal(await sessions.locator('details:not([hidden])').count(),0)
  await openFromUsage('what can you do')
  assert.equal(await fresh.inputValue('#text'),'')
  assert.equal(await fresh.locator('#transcript .message.assistant .body').first().textContent(),original)
  await fresh.keyboard.press('Control+0')
  await openFromUsage('account workspace')
  assert.equal(await fresh.inputValue('#text'),'Private draft before checking usage')
  assert.deepEqual((await selection()).slice(0,4),[true,3,11,'backward'])
  assert.equal(hub.hub.data.chatRuns.length,beforeUsage)
  console.log('Usage opens the matched conversation and restores the original draft and selection.')
  await fresh.keyboard.press('Control+,')
  await fresh.click('#workspace-connection>summary')
  await fresh.waitForSelector('#disconnect:visible')
  console.log('Two independent profiles share one grant, synced chats and a completed action, a schedule and a private clipboard.')
  await accessibility(fresh,'settings')
  await fresh.focus('#account-button')
  await fresh.keyboard.press('Enter')
  await fresh.waitForSelector('#account-panel:visible')
  await fresh.keyboard.press('Escape')
  assert(await fresh.locator('#account-button').evaluate(el=>el===document.activeElement))
  await fresh.click('#account-button')
  await fresh.click('#signout')
  await fresh.waitForURL(host+'/')
  await fresh.waitForSelector('#signin:visible')
  await page.reload()
  await page.waitForSelector('#target option',{state:'attached'})
  const syncedChats=await chatList(page)
  assert.equal(await syncedChats.count(),4)
  assert.equal(await syncedChats.filter({hasText:'Outline an example'}).count(),1)
  assert.equal(await syncedChats.filter({hasText:'How about another regular reply?'}).count(),1)
  const owner=user,ownerAccess=access
  user={...owner,id:randomUUID()}
  access=makeAccess()
  await google('#usage?view=unexpected','')
  await fresh.waitForSelector('#connect:visible')
  assert.equal(fresh.url(),host+'/workspace')
  console.log('Workspace sign-in preserves allowed sections through password and Google PKCE, and drops invalid destinations.')
  assert.equal(await fresh.locator('#machines article').count(),0)
  assert.equal(await fresh.locator('#transcript .message').count(),0)
  await other.close()
  user=owner
  access=ownerAccess
  members.clear()
  await page.reload()
  await page.waitForSelector('#connect:visible')
  assert.equal(await page.locator('#machines article').count(),0)
  assert.equal(await page.locator('#transcript .message').count(),0)
  // Recreate the previous release's remembered record in this disposable profile.
  const oldLink=new URL((await hub.cloud.invite('owner',true)).link).searchParams
  const pin=oldLink.get('pin')
  const linked=await cloudExchange({pin},'pair',Buffer.from(JSON.stringify({
    code:oldLink.get('code'),name:'Web workspace',platform:'web',capabilities:[]
  })),cloudSend)
  await page.evaluate(async peer=>{
    const storage='luma.workspace.remember.v1'
    const {rememberKey}=await (await fetch('/api/session',{headers:{'X-Luma-Workspace':'1','X-Luma-Remember':'1'}})).json()
    const bytes=Uint8Array.from(atob(rememberKey.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
    const key=await crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt'])
    const text=new TextEncoder(),iv=crypto.getRandomValues(new Uint8Array(12))
    const enc=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:text.encode(storage+'|'+location.origin)},
      key,text.encode(JSON.stringify({peer,expires:Date.now()+60000})))
    const box=btoa(String.fromCharCode(...iv,...new Uint8Array(enc))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
    localStorage.setItem(storage,box)
  },{id:linked.deviceId,token:linked.token,pin})
  await page.reload()
  await page.waitForSelector('#legacy-link button')
  assert.equal(members.size,0)
  await page.click('#legacy-link button')
  await page.waitForSelector('#target option',{state:'attached'})
  assert.equal(members.size,1)
  assert.equal(hub.hub.data.devices.length,2)
  assert.equal(await page.evaluate(()=>localStorage.length),protectedLink?1:0)
  console.log('The prior saved browser grant migrated without creating another device.')
  // Stop background polling before dismantling the relay it is using.
  await page.close()
  await hub.cloud.setup({disable:true})
  console.log('Same-email different user denied, and ACL removal blocks the original user.')
  assert.deepEqual(conflicts.filter(c=>!c.recovered).map(c=>c.revision),[],'Every stale write must reload a newer transcript')
  assert.equal(logoutCount,hosted?2:0)
  assert.deepEqual(errors,[])
  assert.deepEqual(axeFindings,[])
  console.log('Accessibility checks passed for setup, mobile chat and desktop workspace pages.')
 } catch(error) {
  console.error('Fixture status',await probe?.locator('#status').textContent({timeout:600}).catch(()=>'-'))
  throw error
} finally {
  if(axeFindings.length) console.error(JSON.stringify(axeFindings))
  if(errors.length) console.error(errors)
  globalThis.fetch=nativeFetch
  await browser.close()
  hub.close()
  for(const server of [app,shared]){
    server.close()
    server.closeAllConnections()
  }
  rmSync(path,{recursive:true,force:true})
}

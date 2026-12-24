// A real disposable coordinator, fake assistants/providers, fake clipboard,
// and a simulated read-only MCP service. No installed program is discovered.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'
import {agentPanel} from '../web/agent.js'
import {releaseTag} from '../web/release.js'
import {withKey} from './dashboard-key.js'

// No new calls are required to render historical turns. Older saved chats may
// have steps but no counters. A run with no tool steps can still have usage.
const panel=agentPanel({esc:value=>String(value),icon:()=>''})
const renderUsage=usage=>panel.trace({turnId:'old',phase:'complete',agent:{provider:'Synthetic',usage,rounds:1}},0,new Map())
assert.equal(renderUsage(undefined),'')
assert.equal(renderUsage({calls:'bad'}),'')
const receiptSettings={model:'team/lab-v3',effort:'medium',permission:'read-only',reported:{model:true,effort:true}}
const linkedReceipt=panel.trace({turnId:'linked',linked:true,linkedExecution:receiptSettings},0,new Map())
assert.match(linkedReceipt,/Agent activity.*Model.*team\/lab-v3.*Effort.*medium.*Permissions.*read-only \(configured\)/s)
assert.doesNotMatch(linkedReceipt,/Model calls|No model calls/)
const old=panel.trace({agent:{maxSteps:8,autoSteps:false,steps:[{state:'done',title:'Old action'}]}},0,new Map())
assert.match(old,/Old action/)
assert.doesNotMatch(old,/Up to|Step limit|Max steps/)
const longRun=panel.trace({phase:'complete',agent:{stepCount:83,elapsedMs:11880000,inputWaitMs:126000,usage:{calls:7},
  steps:Array.from({length:32},()=>({state:'done',title:'Checked'}))}},0,new Map())
assert.match(longRun,/83 steps/)
assert.match(longRun,/Showing the latest 32 steps of 83/)
assert.match(longRun,/Total run time.*3 hr 18 min/)
assert.match(longRun,/Waiting for your input.*2 min 6 s/)
for(const inputWaitMs of [-20,0,1001,'500',null]){
  const invalid=panel.trace({phase:'complete',agent:{elapsedMs:1000,inputWaitMs,usage:{calls:1}}},0,new Map())
  assert.doesNotMatch(invalid,/Waiting for your input/)
}
assert.doesNotMatch(old,/agent-usage/)
assert.match(renderUsage({calls:0,cost:0}),/No model calls/)
for(const phase of ['queued','running','stopped','failed']){
  const receipt=panel.trace({turnId:'current',phase,agent:{provider:'Synthetic',usage:{calls:0,cost:0}}},0,new Map())
  assert.match(receipt,/No completed calls/)
  assert.doesNotMatch(receipt,/\$0\.00/)
}
assert.match(renderUsage({calls:0,failed:1,unavailable:1,missingUsage:1}),/Unavailable<\/dt><dd>1/)
assert.match(renderUsage({calls:1,measured:1,input:8,output:5,cost:0}),/13 tokens · \$0.00/)
assert.match(renderUsage({calls:1,missingUsage:1,external:1,unpriced:1,cost:0}),/Tokens unknown · Cost unknown/)
assert.match(renderUsage({calls:1,input:17,external:1,cost:0.00000032}),/~17 tokens · Under \$0.000001/)
assert.match(renderUsage({calls:1,input:17,external:1,cost:0.00000032}),/\$0.00000032/)
const devices=[{id:'mac',name:'Studio'},{id:'pc',name:'Office PC'}]
const receipts=agentPanel({state:()=>({devices,agent:{name:'Changed default'}}),esc:s=>String(s).replaceAll('<','&lt;'),icon:()=>''})
const actor={provider:'Claude Code',host:'mac',usage:{calls:1},execution:receiptSettings}
const delegated=receipts.trace({target:'mac',assigned:'pc',turnId:'child',delegated:true,agent:actor},0,new Map())
assert.match(delegated,/Delegated task · Office PC · Claude Code via Studio/)
assert.doesNotMatch(delegated,/Changed default|parentChatId/)
const own=receipts.trace({target:'mac',turnId:'owner',luma:true,agent:actor},0,new Map())
assert.match(own,/Luma · Studio · Claude Code/)
assert.doesNotMatch(own,/via Studio/)
const peer=receipts.trace({target:'pc',luma:true,agent:{...actor,host:'pc'}},0,new Map())
assert.match(peer,/Machine agent · Office PC · Claude Code/)
assert.doesNotMatch(peer,/via Office PC/)
const unavailable=receipts.trace({target:'removed-1',agent:{...actor,host:'removed-2',provider:'<label>'}},0,new Map())
assert.match(unavailable,/&lt;label>/)
assert.doesNotMatch(unavailable,/removed-|via Studio|Changed default|<label>/)

const dir=mkdtempSync(join(tmpdir(),'luma-agent-ui-'))
const originalFetch=globalThis.fetch
const content='Meeting notes · 東京\n<script>test.only()</script>\n'
const requests=[],actions=[],unexpected=[],errors=[]
let scans=0,app,browser,corrupt=false,legacy=true,offlineConnector=false,checkReply,fileReply,fileState
let interactive=['askUser','browser']
const think=async(input,args,signal)=>{
  if(args[0]==='--check') return {available:true}
  if(args[0]!=='--agent') return {action:'chat',reply:'Ordinary answer'}
  const {goal,observations,continued,followUp}=JSON.parse(input.text)
  if(continued) return {tool:'finish',input:'{}',answer:'Finished from verified results · '+followUp}
  if(goal==='Large reply') return {tool:'finish',input:'{}',answer:'文'.repeat(7000)+'🌟'+'a'.repeat(1299)}
  if(goal==='Keep my progress') return {tool:'math.calculate',input:'{"expression":"14+2"}'}
  if(goal==='Wait for a change'){
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    return {tool:'finish',answer:'This turn was stopped.'}
  }
  if(goal==='Prepare the report'){
    if(!observations) return {tool:'machines.act',input:JSON.stringify({command:'Note Review this sample'})}
    if(!observations.includes('files.write')) return {tool:'files.write',input:JSON.stringify({name:'brief.md',text:content})}
  }
  return {tool:'finish',input:'{}',answer:'Agent finished '+goal}
}
const fakeServer=async(url,request)=>{
  if(url!=='http://127.0.0.1:8484/mcp' || request.method!=='POST') unexpected.push('Unexpected connector request')
  const {method,id}=JSON.parse(request.body)
  if(method==='notifications/initialized') return new Response(null,{status:202})
  const tools=[{name:'catalog',annotations:{readOnlyHint:true},description:'Read inventory',inputSchema:{type:'object',properties:{}}},
    {name:'unsafe',annotations:{readOnlyHint:false},inputSchema:{type:'object'}}]
  const result=method==='initialize'?{protocolVersion:'2025-11-25',capabilities:{tools:{}}}:{tools}
  return Response.json({jsonrpc:'2.0',id,result})
}
try{
  globalThis.fetch=async()=>{unexpected.push('Unexpected coordinator request');throw Error('Offline fixture')}
  const providerFetch=async(url,init)=>{
    if(init.method==='GET' && ['http://127.0.0.1:1234/v1/models','http://127.0.0.1:8080/v1/models'].includes(url))
      return Response.json({object:'list',data:url.includes('1234')?[{object:'model',id:'sample-model'}]:[]})
    if(url!=='http://127.0.0.1:11434/api/tags' || init.method!=='GET') unexpected.push('Unexpected provider request')
    return Response.json({models:[{name:'studio:3b',size:3000000}]})
  }
  const synthetic={kind:'worker',name:'Fixture agent',detail:'Synthetic workspace',external:true,detected:true}
  const agentOptions={fetcher:fakeServer,scanWorkers:async()=>[
    {...synthetic,id:'worker:codex',available:true},
    {...synthetic,id:'worker:claude',name:'Offline agent',available:false}
  ],worker:async()=>{unexpected.push('Unexpected native agent');throw Error('Offline fixture')},scanApps:async()=>[
    {id:'codex',name:'Codex Desktop',detected:true,detail:'Desktop app only.'},
    {id:'lmstudio',name:'LM Studio',detected:false,detail:'Not installed.'}
  ],scanCLI:async()=>{
    scans++
    return [{id:'codex',name:'Codex',detected:true,available:false,detail:'Fixture unavailable'},
      {id:'claude',name:'Claude',available:true,detail:'Fixture installed'}]
  },cli:async()=>{unexpected.push('Unexpected CLI');throw Error('Offline fixture')}}
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,think,providerKey:null,providerFetch,
    agentOptions,sample:()=>({cores:4})})
  app.hub.data.profile.name='Alex'
  // A legacy mode preference cannot disable the selected provider.
  app.hub.data.agentSettings={...app.hub.agent.settings(),startInAgent:false}
  const builtins=app.hub.agent.catalog([]).filter(t=>t.available).map(t=>t.id)
  const origin='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'reduce'})
  page.setDefaultTimeout(7500)
  page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript(()=>{
    window.copied=[]
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copied.push(text)}})
  })
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin){unexpected.push('Unexpected browser request');return route.abort()}
    if(url.pathname==='/v1/ask') requests.push(req.postDataJSON())
    if(url.pathname==='/v1/state' && fileState){
      // An injected server-side edit must start with full rows and cannot
      // retain the digest of a different chat after rewriting that response.
      const response=typeof fileState==='function'?
        await route.fetch({headers:{...req.headers(),'x-luma-snapshot':''}}):await route.fetch()
      const json=await response.json()
      if(typeof fileState==='function') fileState(json)
      if(fileState==='disabled') json.agent.enabled=false
      if(fileState==='other') json.account.id='other'
      return route.fulfill({response,json})
    }
    if(url.pathname==='/v1/agent'){
      const data=req.postDataJSON()
      actions.push(data)
      if(data.op==='scan'){
        const response=await route.fetch(),json=await response.json()
        if(legacy){
          delete json.canCheck
          delete json.modelLed
          delete json.coordinatorVersion
          delete json.interactive
          delete json.startInAgent
          Object.assign(json,{autoSteps:false,maxSteps:15,tools:['files.list']})
        }else json.interactive=interactive
        if(offlineConnector) json.catalog=json.catalog.filter(t=>!t.id.startsWith('mcp.'))
        json.catalog.push({id:'unavailable.test',name:'Offline tool',group:'Workspace',available:false,
          description:'Read a sample.',detail:'Needs <b>another platform</b>.'})
        return route.fulfill({response,json})
      }
      if(data.op==='set' && legacy) return route.fulfill({json:{ok:true}})
      if(data.op==='check' && checkReply) return route.fulfill({json:await checkReply(data)})
      if(fileReply && ['read','files','import'].includes(data.op)) return fileReply(data,route)
      if(corrupt && data.op==='read'){
        const response=await route.fetch()
        return route.fulfill({response,json:{...await response.json(),text:corrupt==='digest'?'Z'+content.slice(1):'Changed bytes'}})
      }
    }
    return route.continue()
  })
  const click=async name=>{
    if(['new','chats'].includes(name) && await page.locator('aside .new').isHidden()) await page.click('header [data-do="sidebar"]')
    await page.locator('[data-do="'+name+'"]:visible').first().click()
  }
  const see=(selector,label)=>page.locator(selector).filter({hasText:label}).last().waitFor()
  const send=async text=>{
    await page.fill('#input',text)
    await page.press('#input','Enter')
  }
  const openPreferences=async()=>{
    if(!await page.isVisible('#account-button')) await page.click('header [data-do=sidebar]')
    await page.click('#account-button')
    await page.click('#account-panel [data-do=account-page]')
    await page.click('#workspace-account #privacy')
  }
  const open=async()=>{
    await openPreferences()
    await page.click('.agent-settings')
    await page.waitForSelector('#agent-provider')
  }
  const close=async()=>{await page.keyboard.press('Escape');await page.waitForSelector('#dialog',{state:'hidden'})}
  const returnToChat=async()=>{
    await page.goBack()
    await page.waitForSelector('#input')
  }
  const cursor=()=>page.locator('#input').evaluate(e=>[document.activeElement===e,e.selectionStart,e.selectionEnd,e.selectionDirection,e.scrollTop])
  const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    Array.from(document.querySelectorAll('dialog[open],#composer,.agent-trace')).every(e=>e.scrollWidth<=e.clientWidth+1))
  await withKey(page,app.token)
  await page.goto(origin+'/')
  await page.waitForSelector('#composer .la-options:not([hidden])',{state:'attached'})
  assert.ok(await page.isVisible('#composer .la-more[aria-haspopup=menu]'))
  assert.ok(await page.locator('#chat-files').evaluate(item=>item.hidden))
  assert.equal(scans,0)
  assert.equal(await page.locator('[data-do="mac-permissions"]:not([hidden])').count(),0)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('lumaAgentSetup')))
  await page.waitForSelector('#agent-discovery')
  assert.equal(await page.locator('#agent-start,#agent-enabled,#agent-access,#agent-consent,#agent-worker-consent').count(),0)
  const automatic=async()=>{
    assert.equal(await page.locator('#agent-auto-steps,#agent-limit,#agent-config input[type=number],.agent-groups input').count(),0)
    assert.doesNotMatch(await page.innerText('#agent-config'),/Up to \d+ steps|Step limit|Max steps|manual steps/i)
    await see('.agent-automatic','Use your own AI')
    assert.doesNotMatch(await page.innerText('#agent-config'),/What Agent can use|built-in tools|\d+ tools available|adjust volume|Agent mode/i)
    assert.equal(await page.locator('[data-builtin]').count(),0)
    if(legacy) assert.equal(await page.locator('#agent-version').count(),0)
    else assert.equal(await page.innerText('#agent-version'),'Coordinator '+releaseTag.slice(1))
    assert.equal(await page.getAttribute('#agent-save','aria-describedby'),'agent-provider-note')
  }
  await automatic()
  assert.equal(await page.locator('#agent-count').count(),0)
  assert.equal(await page.locator('#agent-check').count(),0)
  await page.click('#agent-discovery summary')
  await see('#agent-discovery','Codex Desktop')
  await see('#agent-discovery','Detected only')
  await see('#agent-discovery','Port 8080')
  assert.equal(await page.locator('#agent-discovery [data-choose-model="codex"]').count(),0)
  await page.click('[data-choose-model="lmstudio:sample-model"]')
  assert.equal(await page.inputValue('#agent-provider'),'lmstudio:sample-model')
  assert.match(await page.innerText('#agent-plan-heading'),/sample-model/i)
  assert.ok(await fits())
  // Earlier coordinators require the compatibility field when changing provider.
  assert.match(await page.innerText('#agent-provider-note'),/receives messages/)
  assert.equal(await page.innerText('#agent-save'),'Use provider')
  await page.click('#agent-save')
  await page.waitForSelector('#dialog',{state:'hidden'})
  const compatibility=actions.at(-1)
  assert.ok(compatibility.autoSteps && compatibility.startInAgent && compatibility.maxSteps===8)
  assert.deepEqual(compatibility.tools,builtins)
  actions.length=0
  legacy=false
  // Synthetic worker providers. The actual coordinator handles revision and scope checks.
  await page.setViewportSize({width:355,height:720})
  await open()
  const check=page.getByRole('button',{name:'Check connection',exact:true})
  const checks=()=>actions.filter(a=>a.op==='check')
  assert.equal(checks().length,0)
  assert.ok(await check.isVisible())
  assert.equal(await check.getAttribute('aria-describedby'),'agent-check-note')
  assert.match(await page.innerText('#agent-check-note'),/one synthetic prompt.*no chats, files or Luma tools.*20 seconds.*charges/i)
  await automatic()
  await check.click()
  await see('#agent-check-status','Connected')
  assert.deepEqual(checks(),[{op:'check',revision:app.hub.agent.revision,provider:'current',consent:true}])
  assert.match(await page.innerText('#agent-check-status small'),/ms · ~[\d,]+ tokens · \$0.00/)
  assert.equal(requests.length,0)
  assert.equal(app.hub.sessions.list('mac').length,0)
  app.hub.thinking=true
  try{
    await check.click()
    await see('#agent-check-status','busy')
  }finally{app.hub.thinking=false}
  const failure=data=>({provider:data.provider,revision:data.revision,ok:false,
    message:'Provider <b>unavailable</b>',elapsedMs:380,
    usage:{calls:1,input:29,output:2,measured:1,external:1,unpriced:1,cost:0}})
  checkReply=failure
  await check.click()
  await see('#agent-check-status','Provider <b>unavailable</b>')
  assert.equal(await page.locator('#agent-check-status b').count(),0)
  assert.ok(await page.isVisible('#agent-check-status.problem'))
  assert.equal(await page.innerText('#agent-check-status small'),'380 ms · 31 tokens · Cost unknown')
  assert.ok(await fits())
  checkReply=data=>({...failure(data),revision:'stale',message:'Old result'})
  await check.click()
  await see('#agent-check-status','settings changed')
  const late=Promise.withResolvers()
  checkReply=async data=>{await late.promise;return failure(data)}
  await check.click()
  await see('#agent-check-status','Checking the saved provider')
  assert.ok(await check.isDisabled())
  await check.evaluate(el=>el.click())
  await page.selectOption('#agent-provider','worker:codex')
  await see('#agent-check-first','Save this provider')
  assert.ok(!await check.isVisible())
  await page.selectOption('#agent-provider','current')
  late.resolve()
  await page.waitForSelector('#agent-check:enabled')
  assert.equal(await page.innerText('#agent-check-status'),'')
  assert.equal(checks().length,5)
  checkReply=undefined
  assert.ok(await page.isDisabled('#agent-save'))
  await automatic()
  await page.click('#agent-discovery summary')
  await see('#agent-discovery','Native agents')
  await page.click('[data-choose-model="worker:codex"]')
  await see('#agent-provider-note','its own tools, settings and permissions')
  assert.match(await page.innerText('#agent-provider-note'),/Luma handles actions in the app/)
  await see('#agent-provider-info','Synthetic workspace')
  assert.ok(await fits())
  assert.match(await page.innerText('#agent-provider-note'),/Provider charges may apply/)
  assert.equal(await page.innerText('#agent-save'),'Use provider')
  assert.ok(await page.locator('#agent-provider option[value="worker:claude"]').isDisabled())
  assert.ok(!await check.isVisible())
  assert.ok(!actions.some(a=>a.op==='set'))
  const stale=app.hub.agent.revision
  app.hub.agent.invalidate()
  const revised=app.hub.agent.revision
  await page.click('#agent-save')
  await see('#agent-feedback','Settings changed')
  assert.equal(actions.at(-1).revision,stale)
  interactive=['askUser']
  await page.click('#agent-scan')
  await see('#agent-feedback','Scan complete')
  await automatic()
  interactive=['browser']
  await page.click('#agent-scan')
  await see('#agent-feedback','Scan complete')
  await automatic()
  interactive=['askUser','browser']
  assert.equal(await page.inputValue('#agent-provider'),'worker:codex')
  await page.click('#agent-save')
  await page.waitForSelector('#dialog',{state:'hidden'})
  const saved=actions.at(-1)
  assert.equal(saved.autoSteps,true)
  assert.equal(Object.hasOwn(saved,'maxSteps'),false)
  assert.deepEqual(saved.tools,builtins)
  assert.equal(saved.revision,revised)
  assert.ok(saved.consent && saved.workerConsent && saved.tools.length)
  const disabling=app.hub.agent.revision
  await openPreferences()
  await see('.agent-settings','Automatic')
  await see('.agent-settings','External')
  await page.click('.agent-settings')
  await page.selectOption('#agent-provider','')
  assert.equal(await page.innerText('#agent-save'),'Use fallback model')
  await page.click('#agent-save')
  await page.waitForSelector('#dialog',{state:'hidden'})
  assert.equal(actions.at(-1).revision,disabling)
  assert.equal(actions.at(-1).enabled,false)
  assert.ok(!actions.at(-1).startInAgent)
  assert.ok(!actions.at(-1).workerConsent)
  await open()
  await page.selectOption('#agent-provider','current')
  await page.click('#agent-save')
  await page.waitForSelector('#dialog',{state:'hidden'})
  actions.length=0
  assert.ok(await page.isHidden('aside .close-nav'))
  await returnToChat()
  await page.setViewportSize({width:1160,height:800})
  await page.waitForSelector('#app:not(.nav-open)')
  await page.fill('#input','one\ntwo\nthree')
  await page.locator('#input').evaluate(e=>e.setSelectionRange(1,6,'backward'))
  const initial=await cursor()
  await openPreferences()
  await close()
  await returnToChat()
  assert.deepEqual(await cursor(),initial)
  await page.click('#target')
  app.hub.data.profile.name='Alex Sample'
  await page.waitForResponse(r=>r.url()===origin+'/v1/state')
  assert.ok(await page.locator('#target-menu button:focus').count())
  await page.keyboard.press('Escape')
  assert.deepEqual(await cursor(),initial)
  if(await page.isVisible('#agent-intro')) await click('agent-dismiss')
  await page.reload()
  await page.waitForSelector('#composer .la-options:not([hidden])',{state:'attached'})
  assert.ok(await page.isHidden('#agent-intro'))
  await send('An ordinary conversation')
  await see('.answer','Agent finished An ordinary conversation')
  assert.ok(requests[0].agent && requests[0].luma)
  await page.fill('#input','one\ntwo\nthree')
  await page.locator('#input').evaluate(e=>e.setSelectionRange(1,6,'backward'))
  await click('goals')
  await click('chats')
  await page.locator('.cl-list button').filter({hasText:'An ordinary conversation'}).click()
  assert.deepEqual(await cursor(),initial)
  assert.deepEqual(await page.locator('#input').evaluate(e=>[e.clientHeight,e.scrollHeight]),[76,76])
  await page.fill('#input',Array(10).fill('line').join('\n'))
  await page.locator('#input').evaluate(e=>{e.setSelectionRange(20,24);e.scrollTop=33})
  const scrolling=await cursor()
  await page.waitForResponse(r=>r.url()===origin+'/v1/state')
  assert.deepEqual(await cursor(),scrolling)
  await click('new')
  await click('chats')
  await page.locator('.cl-list button').filter({hasText:'An ordinary conversation'}).click()
  assert.deepEqual(await cursor(),scrolling)
  const automaticChat=async()=>{
    assert.equal(await page.locator('#agent-toggle').count(),0)
    assert.ok(await page.locator('#composer .la-options').evaluate(el=>!el.hidden))
  }
  await automaticChat()
  assert.deepEqual(await cursor(),scrolling)
  await click('new')
  await automaticChat()
  await page.reload()
  await page.waitForSelector('#composer .la-options:not([hidden])',{state:'attached'})
  await send('A task without a prefix')
  await see('.answer','Agent finished A task without a prefix')
  assert.ok(requests.at(-1).agent)
  await page.reload()
  await see('.answer','Agent finished A task without a prefix')
  await automaticChat()
  const previous=requests.at(-1).chatId
  await send('And another')
  await see('.answer','Agent finished And another')
  assert.equal(requests.at(-1).chatId,previous)
  assert.ok(requests.at(-1).agent)
  await click('new')
  await page.fill('#input','Keep this Agent draft')
  await open()
  await close()
  await returnToChat()
  await automaticChat()
  assert.equal(await page.inputValue('#input'),'Keep this Agent draft')
  await page.press('#input','Enter')
  await see('.answer','Agent finished Keep this Agent draft')
  assert.ok(requests.at(-1).agent)
  await send('Large reply')
  await see('.answer','文'.repeat(24))
  await send('Follow this lengthy result')
  await see('.answer','Agent finished Follow this lengthy result')
  assert.equal(requests.at(-1).context,'a'.repeat(1299))
  assert.ok(requests.at(-1).agent)
  actions.length=0
  await click('new')
  await automaticChat()
  await open()
  assert.equal(await page.inputValue('#agent-provider'),'current')
  app.hub.data.profile.name='Alex'
  await page.waitForResponse(r=>r.url()===origin+'/v1/state')
  assert.equal(await page.locator('#agent-access').count(),0)
  assert.equal(await page.locator('#agent-provider option[value="codex"]').count(),0)
  assert.ok(await page.locator('#agent-provider option[value="worker:claude"]').isDisabled())
  assert.ok(await page.isDisabled('#agent-save'))
  await page.selectOption('#agent-provider','local:studio:3b')
  await page.click('#agent-scan')
  await see('#agent-feedback','Scan complete')
  assert.equal(await page.inputValue('#agent-provider'),'local:studio:3b')
  assert.ok(scans>=2)
  await page.selectOption('#agent-provider','current')
  await page.click('#agent-servers summary')
  await page.fill('#agent-server-name','Inventory')
  for(const invalid of ['https://127.0.0.1:8484/mcp','http://example.invalid:8484','http://localhost:20','http://localhost:8484/?key=sample']){
    await page.fill('#agent-endpoint',invalid)
    await page.click('#agent-add')
    await see('#agent-feedback','Use HTTP')
  }
  assert.ok(!actions.some(a=>a.op==='add'))
  await page.fill('#agent-endpoint','http://localhost:8484/mcp')
  await page.click('#agent-add')
  await see('#agent-feedback','Confirm that you trust')
  await page.check('#agent-trust')
  await page.click('#agent-add')
  await see('#agent-feedback','Server registered')
  const connector=page.locator('input[data-tool][value^="mcp."]')
  assert.equal(await connector.count(),1)
  assert.equal(await connector.isChecked(),false)
  // A new connector is inert until the owner selects a tool and saves.
  assert.ok(await page.isDisabled('#agent-save'))
  await close()
  assert.deepEqual(app.hub.agent.state('mac').tools,builtins)
  actions.length=0
  await open()
  await page.click('.agent-connectors summary')
  assert.ok(!await connector.isChecked())
  await see('#agent-count','0 MCP tools authorized')
  await connector.check()
  await see('#agent-connector-count','1 selected · unsaved')
  await page.click('#agent-scan')
  await see('#agent-feedback','Scan complete')
  assert.ok(await connector.isChecked())
  await see('#agent-connector-count','1 selected · unsaved')
  await see('#agent-count','0 MCP tools authorized')
  assert.ok(await fits())
  assert.equal(await page.innerText('#agent-save'),'Save changes')
  await page.click('#agent-save')
  await page.waitForSelector('#dialog',{state:'hidden'})
  const configured=actions.find(a=>a.op==='set')
  assert.deepEqual(configured.tools.slice(0,-1),builtins)
  assert.match(configured.tools.at(-1),/^mcp\./)
  assert.equal(configured.autoSteps,true)
  assert.equal(configured.startInAgent,true)
  assert.equal(Object.hasOwn(configured,'maxSteps'),false)
  assert.ok(!configured.workerConsent)
  await returnToChat()
  await page.locator('#composer .la-options:not([hidden])').waitFor({state:'attached'})
  assert.doesNotMatch(await page.textContent('#composer .la-options'),/\d+ (built-in|tools|MCP)/)
  // Simulate changing usage independently of step changes on the existing
  // state poll. The normal coordinator still runs the task and approvals.
  const sessions=app.hub.sessions,summary=sessions.summary
  const liveUsage={calls:2,external:2,measured:1,input:88,output:10,cost:0.0125,ms:250}
  const finalUsage={...liveUsage,calls:3,failed:1,missingUsage:1,unpriced:1,cached:12,cacheWrite:4,ms:2450}
  sessions.summary=function(...args){
    const value=summary.apply(this,args)
    if(value.agent){
      value.agent.usage=value.state==='complete'?finalUsage:liveUsage
      value.agent.execution=receiptSettings
    }
    return value
  }
  const expandActivity=async()=>{
    const latest=page.locator('.chat-turn:last-child')
    const card=latest.locator('.agent-trace')
    await card.waitFor({state:'attached'})
    if(await latest.locator('.run-progress:not([open])').count()) await latest.locator('.run-progress>summary').click()
    if(!await card.evaluate(node=>node.open)) await card.locator('>summary').click()
  }
  await send('Prepare the report')
  await expandActivity()
  await page.waitForSelector('.agent-trace .running')
  assert.equal(requests.at(-1).agent,true)
  await page.waitForSelector('.agent-machine')
  assert.ok(await page.innerText('.agent-machine'))
  assert.equal(app.hub.data.notes.length,0)
  const usage=page.locator('.agent-usage')
  const usageToggle=usage.locator('summary')
  await see('.agent-usage summary','Usage so far')
  assert.match(await usageToggle.innerText(),/~98 tokens/)
  await usageToggle.press('Space')
  liveUsage.input=90
  await see('.agent-usage summary','~100 tokens')
  assert.ok(await usageToggle.evaluate(el=>el===document.activeElement && el.parentElement.open))
  assert.equal(await usage.count(),1)
  const approval=page.locator('#agent-decision')
  await approval.getByRole('button',{name:'Approve once',exact:true}).waitFor()
  assert.match(await approval.locator('#decision-value').innerText(),/Review this sample/)
  assert.equal(await page.locator('[data-do="run"]').count(),0)
  await approval.getByRole('button',{name:'Approve once',exact:true}).click()
  await see('.answer','Agent finished Prepare the report')
  await see('.agent-usage summary','Run usage')
  assert.ok(await usage.evaluate(el=>el.open))
  assert.match(await usageToggle.innerText(),/~98 tokens \+ unknown · ~\$0.0125 \+ unknown/)
  await see('.agent-usage','1 reported · 1 estimated · 1 missing')
  const breakdown=await usage.locator('dl div').evaluateAll(cells=>Object.fromEntries(cells.map(c=>
    [c.firstElementChild.textContent,c.lastElementChild.textContent])))
  assert.equal(breakdown['Cached input'],'12')
  assert.equal(breakdown.Model,'team/lab-v3')
  assert.equal(breakdown.Effort,'medium')
  assert.equal(breakdown.Permissions,'read-only (configured)')
  assert.equal(breakdown['Cache-write tokens'],'4')
  assert.equal(breakdown['Model time'],(2450).toLocaleString()+' ms')
  assert.equal(breakdown['Failed attempts'],'1')
  assert.equal(breakdown['Subtotal · USD'],'$0.0125')
  await page.setViewportSize({width:355,height:720})
  assert.ok(await fits())
  await page.setViewportSize({width:1160,height:800})
  delete sessions.summary
  assert.equal(app.hub.data.notes.length,1)
  await page.locator('.chat-output[data-kind=file] .output-tag').click()
  await page.waitForSelector('.agent-file')
  await page.reload()
  await page.locator('.chat-output[data-kind=file] .output-tag').click()
  await page.waitForSelector('.agent-file')
  await expandActivity()
  await see('.agent-usage summary','Run usage')
  assert.equal(await page.locator('.agent-trace li.done').count(),2)
  await usageToggle.press('Space')
  await see('.agent-usage','team/lab-v3')
  await usageToggle.press('Space')
  assert.equal(actions.filter(a=>a.op==='read').length,0)
  await click('agent-open')
  await page.waitForSelector('.agent-preview pre')
  assert.equal(await page.textContent('.agent-preview pre'),content)
  assert.equal(await page.locator('.agent-preview script').count(),0)
  await page.click('#agent-copy-preview')
  await close()
  assert.deepEqual(await page.evaluate(()=>window.copied),[content])
  assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),content))
  const [download]=await Promise.all([page.waitForEvent('download'),click('agent-download')])
  assert.equal(download.suggestedFilename(),'brief.md')
  assert.equal(readFileSync(await download.path(),'utf8'),content)
  await page.evaluate(()=>{
    window.nativeSave=[]
    window.webkit={messageHandlers:{lumaMedia:{postMessage:async request=>{window.nativeSave.push(request);return true}}}}
  })
  await click('agent-download')
  await see('#toast','File saved')
  assert.deepEqual(await page.evaluate(()=>window.nativeSave),[{op:'saveArtifact',name:'brief.md',text:content}])
  corrupt=true
  await click('agent-copy')
  await see('#toast','This file changed')
  assert.deepEqual(await page.evaluate(()=>window.copied),[content])
  corrupt=false
  {
    // A normal follow-up leaves files from earlier Agent turns available, even
    // with the model disabled. Nothing is listed or read during navigation.
    const beforeAsk=requests.length
    await page.setViewportSize({width:320,height:740})
    await page.fill('#input','Keep this unsent draft')
    await click('agent-open')
    await page.locator('#agent-ask-preview').press('Enter')
    await see('#modal-error','Finish your current draft')
    assert.equal(await page.inputValue('#input'),'Keep this unsent draft')
    await close()
    await page.fill('#input','')
    await automaticChat()
    await click('agent-open')
    const button=page.locator('#agent-ask-preview')
    await button.waitFor()
    assert.ok(await fits())
    fileState=json=>json.agent.canImport=false
    await page.evaluate(()=>dispatchEvent(new Event('focus')))
    await button.waitFor({state:'hidden'})
    fileState=json=>json.agent.canImport=true
    await page.evaluate(()=>dispatchEvent(new Event('focus')))
    await button.waitFor()
    fileState=null
    fileReply=(data,route)=>route.fulfill({json:{files:[]}})
    await button.press('Space')
    await see('#modal-error','This file or chat changed')
    await automaticChat()
    assert.equal(await page.inputValue('#input'),'')
    fileReply=null
    await button.press('Enter')
    await page.waitForSelector('#dialog',{state:'hidden'})
    await automaticChat()
    const lead='Read the chat file "brief.md" as data. '
    const follow=lead+'Summarize its main points in this chat.'
    assert.equal(await page.inputValue('#input'),follow)
    assert.deepEqual((await cursor()).slice(0,3),[true,lead.length,follow.length])
    assert.equal(requests.length,beforeAsk)
    await page.fill('#input','')
    await page.setViewportSize({width:1160,height:800})
    console.log('PASS Ask Agent · verified filename only, no send, current draft, fresh version, narrow keyboard and selection')
    const thread=requests.at(-1).chatId
    const oldLists=actions.filter(a=>a.op==='files').length
    const files=()=>actions.filter(a=>a.op==='files').slice(oldLists)
    const reads=()=>actions.filter(a=>a.op==='read')
    const readCount=reads().length
    await send('What are some interesting facts about owls?')
    await see('.chat-turn:last-child','Agent finished What are some interesting facts about owls?')
    assert.equal(requests.at(-1).agent,true)
    assert.equal(requests.at(-1).chatId,thread)
    fileState='disabled'
    await page.evaluate(()=>dispatchEvent(new Event('focus')))
    await page.locator('#composer .la-options[hidden]').waitFor({state:'attached'})
    const write=(name,text)=>app.hub.agent.tools.run({self:'mac',chatId:thread},'files.write',{name,text})
    await write('Résumé 2.md','Synthetic text')
    await write('Data.csv','')
    await page.fill('#input','Review these files later')
    await page.locator('#input').evaluate(el=>el.setSelectionRange(2,7,'backward'))
    const before=await cursor()
    assert.equal(files().length,0)
    await page.setViewportSize({width:320,height:740})
    const moreActions=page.locator('#composer .la-more[aria-haspopup]')
    const openLibrary=async()=>{
      await moreActions.click()
      await page.click('#chat-files')
    }
    await moreActions.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    await page.locator('#chat-files:focus').press('Enter')
    await see('#file-status','3 files')
    assert.ok(await page.isHidden('#file-add'),'Disabled Agent leaves the file browser read-only')
    assert.ok(await fits())
    assert.equal(await page.evaluate(()=>document.activeElement.id),'file-search')
    const list=page.locator('#file-list bdi')
    assert.deepEqual(await list.allTextContents(),['brief.md','Data.csv','Résumé 2.md'])
    assert.deepEqual(files(),[{op:'files',chatId:thread}])
    await page.fill('#file-search','RESUME')
    assert.deepEqual(await list.allTextContents(),['Résumé 2.md'])
    await page.fill('#file-search','Synthetic text')
    await see('#file-status','No filenames')
    await page.keyboard.press('Escape')
    assert.equal(await list.count(),3)
    await write('Résumé 10.md','New file')
    await page.fill('#file-search','résumé')
    await page.click('#file-refresh')
    await see('#file-status','2 of 4 files')
    assert.deepEqual(await list.allTextContents(),['Résumé 2.md','Résumé 10.md'])
    assert.equal(reads().length,readCount)
    await page.fill('#file-search','Data.csv')
    assert.ok(await page.locator('#file-list [data-file=copy]').isDisabled())
    await page.locator('#file-list [data-file=open]').press('Space')
    await see('.file-empty','empty')
    assert.ok(await page.isDisabled('#agent-copy-preview'))
    assert.equal(await page.locator('#agent-ask-preview').count(),0)
    await page.click('.file-back')
    await write('Weekly.csv','name,total\nMira,25\nLumi,43\n')
    await page.fill('#file-search','Weekly')
    await page.click('#file-refresh')
    await page.locator('#file-list [data-file=open]').press('Enter')
    const table=page.locator('#file-preview .table-preview')
    await table.locator('tbody tr').first().waitFor()
    assert.equal(await table.locator('tbody tr').count(),2)
    assert.equal(await page.locator('#agent-ask-preview').count(),0,'Disabled Agent leaves previews read-only')
    assert.equal(await page.textContent('.agent-preview pre'),'name,total\nMira,25\nLumi,43\n')
    assert.ok(await fits())
    await page.click('.file-back')
    await table.waitFor({state:'detached'})
    await page.fill('#file-search','brief')
    await page.locator('#file-list [data-file=open]').press('Enter')
    await see('.agent-preview pre','Meeting notes')
    assert.equal(await page.locator('.agent-preview script').count(),0)
    assert.equal(await page.textContent('.agent-preview pre'),content)
    assert.ok(await fits())
    await page.click('#agent-copy-preview')
    assert.deepEqual(await page.evaluate(()=>window.copied),[content,content])
    await page.click('.file-back')
    assert.equal(await page.inputValue('#file-search'),'brief')
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.file),'open')
    await page.click('#file-list [data-file=download]')
    await see('#modal-error','File saved')
    assert.deepEqual(await page.evaluate(()=>window.nativeSave.at(-1)),{op:'saveArtifact',name:'brief.md',text:content})
    assert.equal(await page.evaluate(()=>window.nativeSave.length),2)
    corrupt='digest'
    await page.click('#file-list [data-file=copy]')
    await see('#modal-error','could not be verified')
    assert.deepEqual(await page.evaluate(()=>window.copied),[content,content])
    corrupt=false
    fileReply=(_,route)=>route.fulfill({json:{files:[{name:'../untrusted.txt',size:0,sha256:'0'.repeat(64)}]}})
    await page.click('#file-refresh')
    await see('#file-status','Couldn’t load')
    assert.equal(await list.count(),0)
    fileReply=(_,route)=>route.fulfill({json:{files:[]}})
    await page.click('#file-refresh')
    await see('#file-status','No files in this chat')
    fileReply=null
    await close()
    assert.deepEqual(await cursor(),before)
    assert.equal(await page.inputValue('#input'),'Review these files later')
    assert.ok(!await page.evaluate(s=>JSON.stringify(localStorage).includes(s),content))
    for(const reason of ['close','switch','account']){
      await openLibrary()
      await see('#file-status','5 files')
      let release,requested,finished
      const started=new Promise(resolve=>requested=resolve)
      const done=new Promise(resolve=>finished=resolve)
      fileReply=async(data,route)=>{
        const response=await route.fetch()
        await new Promise(resolve=>{release=resolve;requested()})
        await route.fulfill({response})
        finished()
      }
      await page.locator('#file-list [data-file=download]').first().click()
      await started
      if(reason==='account'){
        fileState='other'
        await page.evaluate(()=>dispatchEvent(new Event('focus')))
        await page.waitForSelector('#dialog',{state:'hidden'})
        assert.ok(await page.locator('#chat-files').evaluate(item=>item.hidden))
      }else{
        await close()
        if(reason==='switch') await click('new')
      }
      release()
      await done
      fileReply=null
      fileState=null
      await page.evaluate(()=>dispatchEvent(new Event('focus')))
      if(reason==='switch'){
        assert.ok(await page.locator('#chat-files').evaluate(item=>item.hidden))
        await click('chats')
        await page.evaluate(id=>document.querySelector('.cl-list [data-chat="'+id+'"]').click(),thread)
      }
      await page.waitForSelector('#chat-files:not([hidden])',{state:'attached'})
      assert.equal(await page.evaluate(()=>window.nativeSave.length),2)
    }
    // A completed normal follow-up with hadAgent can accept one reviewed copy.
    const turnId=requests.at(-1).turnId,asks=requests.length
    const imports=()=>actions.filter(a=>a.op==='import')
    const draft='Review this sample here'
    await page.fill('#input',draft)
    await page.locator('#input').evaluate(el=>el.setSelectionRange(3,8,'backward'))
    const position=await cursor()
    const add=page.getByRole('button',{name:'Add file',exact:true})
    const confirm=page.getByRole('button',{name:'Add to chat',exact:true})
    const bytes=Buffer.from('Résumé · 東京 · fixture only\n')
    const record={name:'Study.md',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}
    const choose=async(name=record.name,buffer=bytes)=>{
      const chooser=page.waitForEvent('filechooser')
      await add.press('Enter')
      await (await chooser).setFiles({name,mimeType:'text/plain',buffer})
    }
    let access='legacy',outcome='success'
    const started=Promise.withResolvers(),release=Promise.withResolvers(),finished=Promise.withResolvers()
    let imported=[]
    fileState=json=>{
      json.agent.canImport=access!=='legacy'
      if(access==='revoked') json.agent.enabled=false
      const row=json.chatSessions.find(item=>item.chatId===thread)
      if(access==='changed') row.turnId='11111111-1111-4111-8111-111111111111'
      if(access==='busy') row.state='running'
      if(access==='regular'){delete row.agent;delete row.hadAgent}
    }
    fileReply=async(data,route)=>{
      if(data.op==='files') return route.fulfill({json:{files:imported}})
      if(data.op!=='import') return route.abort()
      if(outcome==='wait'){
        started.resolve()
        await release.promise
        await route.fulfill({json:{file:record}})
        finished.resolve()
        return
      }
      if(outcome==='conflict') return route.fulfill({status:409,json:{error:'Synthetic conflict'}})
      if(outcome==='success') imported=[record]
      return route.fulfill({json:{file:outcome==='corrupt'?{...record,sha256:'0'.repeat(64)}:record}})
    }
    const refreshState=async scope=>{
      access=scope
      await Promise.all([page.waitForResponse(res=>res.url()===origin+'/v1/state'),page.evaluate(()=>dispatchEvent(new Event('focus')))])
    }
    await refreshState('legacy')
    await openLibrary()
    await see('#file-status','No files')
    assert.equal(await add.count(),0)
    await refreshState('ready')
    await add.waitFor()
    await choose('Large.txt',Buffer.alloc(16385))
    await see('#modal-error','16 KiB')
    await choose('Invalid.txt',Buffer.from([255]))
    await see('#modal-error','UTF-8')
    await choose()
    await see('#file-review','external providers')
    assert.ok(await fits())
    assert.equal(await page.textContent('.file-summary bdi'),record.name)
    assert.equal(await page.textContent('.file-summary small'),bytes.length+' bytes')
    assert.ok(await page.isVisible('#file-heading:focus'))
    assert.equal((await page.textContent('#file-review')).includes('fixture only'),false)
    await page.click('#file-cancel')
    assert.ok(await add.evaluate(el=>el===document.activeElement))
    assert.equal(imports().length,0)
    for(const reason of ['busy','regular']){
      await refreshState(reason)
      await add.waitFor({state:'hidden'})
      await refreshState('ready')
      await add.waitFor()
    }
    for(const reason of ['revoked','changed']){
      await choose()
      const stale=await confirm.elementHandle()
      await refreshState(reason)
      await page.waitForSelector('#dialog',{state:'hidden'})
      await stale.evaluate(el=>el.click())
      assert.equal(imports().length,0)
      await refreshState('ready')
      await openLibrary()
    }
    for(const reason of ['conflict','corrupt','unlisted']){
      outcome=reason
      await choose()
      await confirm.click()
      await see('#file-status',reason==='conflict'?'changed':'Couldn’t confirm')
      assert.equal(await add.count(),0)
      await page.click('#file-refresh')
    }
    assert.equal(imports().length,3)
    outcome='wait'
    await choose()
    await confirm.evaluate(el=>{el.click();el.click()})
    await see('#file-progress','Adding')
    await started.promise
    await close()
    const beforeLate=files().length
    release.resolve()
    await finished.promise
    await refreshState('ready')
    assert.equal(files().length,beforeLate)
    assert.equal(imports().length,4)
    outcome='success'
    await openLibrary()
    await choose()
    await confirm.press('Enter')
    await see('#file-status','File added')
    assert.deepEqual(await list.allTextContents(),[record.name])
    assert.equal(imports().length,5)
    assert.deepEqual(imports().at(-1),{op:'import',name:record.name,chatId:thread,turnId,revision:app.hub.agent.revision,base64:bytes.toString('base64'),sha256:record.sha256})
    await choose()
    await see('#modal-error','already in use')
    assert.equal(imports().length,5)
    assert.ok(await fits())
    await close()
    assert.equal(requests.length,asks)
    assert.deepEqual(await cursor(),position)
    assert.equal(await page.inputValue('#input'),draft)
    assert.ok(!await page.evaluate(value=>JSON.stringify(localStorage).includes(value),bytes.toString('base64')))
    fileReply=fileState=null
    console.log('PASS Chat file imports · limits, consent, stale and revoked turns, duplicate guard, verified list, draft and focus.')
    await page.setViewportSize({width:1160,height:800})
  }
  await send('Wait for a change')
  await see('#session-state','Running')
  // Use the actual coordinator counters after restoring its normal summaries.
  const newest='.chat-turn:last-child .agent-usage'
  await expandActivity()
  await see(newest+' summary','No completed calls yet')
  await page.click('#composer .la-more')
  await page.click('#session-steer')
  await send('Follow the new instructions')
  await see('.answer','Agent finished Follow the new instructions')
  await expandActivity()
  await see(newest+' summary','Run usage')
  const actual=app.hub.sessions.list('mac').find(row=>row.turnId===requests.at(-1).turnId).agent.usage
  assert.equal(actual.calls,1)
  const realSummary=await page.innerText(newest+' summary')
  assert.ok(realSummary.includes((actual.input+actual.output).toLocaleString()+' tokens'))
  assert.match(realSummary,/\$0.00/)
  assert.ok(requests.at(-1).steer && requests.at(-1).agent)
  await send('Wait for a change')
  await see('#session-state','Running')
  await click('stop-turn')
  await page.waitForSelector('#session-bar',{state:'hidden'})
  await click('new')
  await send('Agent: Prepare the report')
  await expandActivity()
  await page.waitForSelector('.agent-trace .running')
  await page.click('#decision-steer')
  await send('Skip the proposed action')
  await see('.answer','Agent finished Skip the proposed action')
  await page.waitForSelector('.agent-trace .failed')
  assert.equal(await page.locator('.agent-trace .running,[data-do="run"],#decision-once,#decision-takeover').count(),0)
  assert.equal(app.hub.data.notes.length,1)
  assert.ok(requests.at(-1).steer && requests.at(-1).agent)
  // A repeated result gives a verified stopping point. Switching the target
  // for an unsent draft must not redirect a continuation to that machine.
  const phone=app.hub.pair({name:'Fixture phone',platform:'windows',capabilities:['note'],code:app.hub.createInvite().code})
  await send('Keep my progress')
  await page.waitForSelector('[data-do="continue-agent"]')
  const stopped=requests.at(-1),total=requests.length
  await page.click('#target')
  await page.click('#target-menu [data-id="'+phone.deviceId+'"]')
  await page.fill('#input','Keep my separate draft')
  await page.locator('#input').evaluate(e=>e.setSelectionRange(3,7,'backward'))
  const draft=await cursor()
  await click('continue-agent')
  assert.equal(requests.length,total)
  assert.doesNotMatch(await page.innerText('#resume-scope'),/Fixture phone/)
  await close()
  assert.deepEqual(await cursor(),draft)
  await click('continue-agent')
  await page.fill('#resume-prompt','   ')
  assert.ok(await page.isDisabled('#resume-send'))
  await page.fill('#resume-prompt','Finish using the previous calculation')
  assert.equal(requests.length,total)
  await page.click('#resume-send')
  await see('.answer','Finished from verified results · Finish using the previous calculation')
  const resumed=requests.at(-1)
  assert.equal(requests.length,total+1)
  assert.equal(resumed.resumeTurnId,stopped.turnId)
  assert.equal(resumed.chatId,stopped.chatId)
  assert.equal(resumed.target,stopped.target)
  assert.equal(resumed.text,'Finish using the previous calculation')
  assert.ok(resumed.agent && !resumed.steer)
  assert.equal(await page.inputValue('#input'),'Keep my separate draft')
  assert.deepEqual(await cursor(),draft)
  await see('#target','Fixture phone')
  assert.equal(await page.locator('[data-do="continue-agent"]').count(),0)
  await page.setViewportSize({width:355,height:720})
  assert.ok(await fits())
  await open()
  assert.ok(await fits())
  await automatic()
  assert.ok(await connector.isChecked())
  await see('#agent-count','1 MCP tool authorized')
  await page.click('.agent-connectors summary')
  assert.equal(await page.innerText('#agent-connector-count'),'1 selected')
  await connector.uncheck()
  await see('#agent-connector-count','0 selected · unsaved')
  await see('#agent-count','1 MCP tool authorized')
  await page.click('#agent-scan')
  await see('#agent-feedback','Scan complete')
  assert.ok(!await connector.isChecked())
  await see('#agent-connector-count','0 selected · unsaved')
  offlineConnector=true
  await page.click('#agent-scan')
  await see('#agent-count','1 MCP tool authorized (1 unavailable)')
  assert.equal(await connector.count(),0)
  assert.ok(await fits())
  offlineConnector=false
  await page.click('#agent-servers summary')
  await page.click('[data-remove]')
  await page.click('[data-remove]')
  await see('#agent-feedback','Server removed')
  assert.equal(await connector.count(),0)
  assert.equal(await page.locator('#agent-count').count(),0)
  await page.selectOption('#agent-provider','')
  await page.click('#agent-save')
  await page.waitForSelector('#dialog',{state:'hidden'})
  await returnToChat()
  await page.locator('#composer .la-options[hidden]').waitFor({state:'attached'})
  if(await page.isVisible('aside .close-nav')) await page.keyboard.press('Escape')
  const beforeFallback=requests.length
  await send('Keep this Luma conversation private')
  await see('#toast','Choose an agent provider')
  assert.equal(requests.length,beforeFallback)
  assert.equal(await page.inputValue('#input'),'Keep this Luma conversation private')
  await click('new')
  await send('Fallback conversation')
  await see('.chat-turn:last-child','Ordinary answer')
  assert.equal(requests.at(-1).agent,undefined)
  const askCount=requests.length
  await send('Agent: preserve this draft')
  await see('#toast','Agent is unavailable')
  assert.equal(requests.length,askCount)
  assert.equal(await page.inputValue('#input'),'Agent: preserve this draft')
  // Exercise the sizing fallback used by older macOS web views.
  await page.addInitScript(()=>{
    const supports=CSS.supports.bind(CSS)
    CSS.supports=(...args)=>args[0]!=='field-sizing' && supports(...args)
  })
  await page.reload()
  await page.waitForSelector('#input')
  await page.locator('#input').evaluate(e=>{e.style.fieldSizing='fixed'})
  await page.fill('#input','one\ntwo\nthree')
  await page.locator('#input').evaluate(e=>e.setSelectionRange(1,6,'backward'))
  await openPreferences()
  await page.evaluate(()=>window.dispatchEvent(new Event('lumaFocus')))
  assert.ok(!((await cursor())[0]))
  await close()
  await returnToChat()
  if(await page.isVisible('aside .close-nav')) await page.keyboard.press('Escape')
  assert.deepEqual(await cursor(),initial)
  assert.deepEqual(await page.locator('#input').evaluate(e=>[e.clientHeight,e.scrollHeight]),[76,76])
  await page.addInitScript(()=>{window.grants=[];window.webkit={messageHandlers:{lumaPermissions:{postMessage:value=>window.grants.push(value)}}}})
  await page.reload()
  await page.waitForSelector('#input')
  await openPreferences()
  assert.deepEqual(await page.evaluate(()=>window.grants),[])
  await page.click('#dialog [data-do="mac-permissions"]')
  assert.deepEqual(await page.evaluate(()=>window.grants),['open'])
  assert.deepEqual(unexpected,[])
  assert.deepEqual(errors,[])
  console.log('PASS Coordinator · caret, focus, discovery, connection checks, provider selection, automatic Agent chat, automatic tools, per-run usage, revisions, MCP, inline approval, Chat files, stale reads, file integrity, steering, stop and Continue')
}finally{
  await browser?.close()
  app?.close()
  globalThis.fetch=originalFetch
  rmSync(dir,{recursive:true,force:true})
}

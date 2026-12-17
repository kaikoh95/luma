// From the project root, run node tests/portal-agent-usage-ui.js.
// No login, server, provider or model. All requests use local source files.
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({locale:'en-US',reducedMotion:'reduce',viewport:{width:1140,height:800}})
page.setDefaultTimeout(3500)
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(m.type()==='error') errors.push(m.text())})
const markup=readFileSync(new URL('../site/public/workspace.html',import.meta.url),'utf8')
const filesButton=markup.match(/<button id="chat-files"[\s\S]*?<\/button>/)[0]
const dialogs=markup.match(/<dialog id="(?:chat-file-dialog|agent-preview)"[\s\S]*?<\/dialog>/g).join('')
const html=`<!doctype html><html lang="en"><meta charset="utf-8"><title>Agent test</title>
  <link rel="stylesheet" href="/workspace.css"><link rel="stylesheet" href="/table-preview.css"><link rel="stylesheet" href="/theme.css">
  <main id="chat"><div id="chat-feed">
  <section id="agent-log" aria-label="Agent activity" hidden></section></div>
  <p id="agent-description" hidden></p>
  ${filesButton}</main><textarea hidden id="text">Keep my draft</textarea>${dialogs}</html>`
const origin='https://portal.test'
await page.route('**/*',route=>{
  const url=new URL(route.request().url())
  if(url.origin===origin){
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:html})
    if(url.pathname==='/inter.woff2') return route.fulfill({path:'site/public/inter.woff2'})
    if(['/agent-files.js','/agent-routing.js','/usage-report.js','/table-preview.js','/table-preview.css','/table-data.js','/theme.css'].includes(url.pathname))
      return route.fulfill({path:fileURLToPath(new URL('../web'+url.pathname,import.meta.url))})
    if(['/workspace.css','/workspace-agent.js'].includes(url.pathname)){
      return route.fulfill({path:fileURLToPath(new URL('../site/public'+url.pathname,import.meta.url))})
    }
  }
  errors.push('Unexpected browser request')
  return route.abort()
})
const blank={calls:0,input:0,output:0,cached:0,cacheWrite:0,external:0,measured:0,cost:0,unpriced:0,missingUsage:0,failed:0,ms:0}
const measured={...blank,calls:2,input:1910,output:215,cached:900,cacheWrite:100,measured:2,ms:3271}
const mixed={...measured,calls:4,external:3,failed:1,missingUsage:1,unpriced:1,cost:0.007231}
const render=(usage,options={})=>page.evaluate(([usage,options])=>window.paint(usage,options),[usage,options])
const summary=page.locator('#agent-log summary'),brief=page.locator('.agent-brief'),usage=page.locator('.agent-usage')
const details=page.locator('#agent-log details')
const text=async locator=>(await locator.innerText()).replace(/\s+/g,' ')
async function checkLayout(width){
  await page.setViewportSize({width,height:800})
  const overflow=await page.locator('#agent-log, #chat, #agent-log *').evaluateAll(nodes=>
    nodes.filter(n=>n.clientWidth && !n.matches('details:not([open]) .agent-activity-meta') && n.scrollWidth>n.clientWidth+1).map(n=>n.tagName+'.'+n.className))
  assert.deepEqual(overflow,[],'No horizontal clipping at '+width+'px')
  const issues=await page.evaluate(async()=>{
    const result=await axe.run('#agent-log',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})
    return result.violations.map(v=>v.id)
  })
  assert.deepEqual(issues,[])
}
async function checkFiles(){
  const metadata=(name,text)=>({name,size:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex')})
  const body='Report ☕\n<em>Plain text</em>',report=metadata('Résumé 2.md',body)
  const files=[metadata('Résumé 10.md','Draft'),report,metadata('Empty.txt',''),metadata('data.json','{}')]
  const show=props=>page.evaluate(props=>window.conversation(props),props)
  const calls=()=>page.evaluate(()=>mock.calls)
  const open=page.locator('#chat-files'),browser=page.locator('#chat-file-dialog')
  const rows=page.locator('#chat-file-list button'),search=page.locator('#chat-file-search')
  const feedback=page.locator('#chat-file-status'),preview=page.locator('#agent-preview')
  const refresh=page.locator('#chat-file-refresh')
  const names=()=>rows.locator('strong').allTextContents()
  const file=rows.filter({hasText:report.name})
  await page.evaluate(({files,report,body})=>{
    window.mock={calls:[],files,result:{...report,text:body}}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{mock.copied=text}}})
    for(const item of document.querySelectorAll('[data-icon]')){
      const icon=document.createElementNS('http://www.w3.org/2000/svg','svg')
      icon.setAttribute('aria-hidden','true')
      item.replaceWith(icon)
    }
  },{files,report,body})
  await show({hadAgent:false})
  assert(await open.isHidden())
  await show({role:'member'})
  assert(await open.isHidden())
  await show({retained:false})
  assert(await open.isHidden())
  // The current turn is a regular chat, and Agent is now disabled.
  await show()
  assert(await open.isVisible())
  assert.deepEqual(await calls(),[])
  await open.press('Enter')
  await page.waitForSelector('#chat-file-search:focus')
  await file.waitFor()
  assert.deepEqual(await names(),['data.json','Empty.txt','Résumé 2.md','Résumé 10.md'])
  assert.match(await text(file),new RegExp(report.size+' bytes'))
  await search.fill('none')
  assert.match(await text(feedback),/No files match/)
  await search.fill('resume')
  await page.selectOption('#chat-file-sort','smallest')
  assert.deepEqual(await names(),['Résumé 10.md','Résumé 2.md'])
  assert.deepEqual(await calls(),[{op:'files',chatId:'retained'}])
  for(const width of [320,1140]){
    await page.setViewportSize({width,height:690})
    assert(await browser.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
    assert.deepEqual(await page.evaluate(async()=>(await axe.run('#chat-file-dialog',{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>v.id)),[])
  }
  await file.press('Enter')
  await preview.waitFor()
  assert.deepEqual((await calls()).at(-1),{op:'read',chatId:'retained',name:report.name})
  assert.equal(await page.textContent('#agent-text'),body)
  assert.equal(await preview.locator('em').count(),0)
  await page.click('#agent-copy')
  assert.equal(await page.evaluate(()=>mock.copied),body)
  const event=page.waitForEvent('download')
  await page.click('#agent-download')
  const download=await event
  assert.equal(download.suggestedFilename(),report.name)
  assert.equal(readFileSync(await download.path(),'utf8'),body)
  await page.keyboard.press('Escape')
  await page.waitForSelector('#chat-file-list button:focus')
  assert.equal(await search.inputValue(),'resume')
  await page.evaluate(()=>mock.result.sha256='0'.repeat(64))
  await file.click()
  await feedback.filter({hasText:'This file changed'}).waitFor()
  assert(await preview.isHidden())
  assert.equal(await rows.count(),0)
  await page.evaluate(()=>mock.fail=true)
  await refresh.click()
  await feedback.filter({hasText:'Could not load'}).waitFor()
  assert(!/Private fixture/.test(await text(browser)))
  await page.evaluate(()=>{mock.fail=false;mock.files=[{...mock.files[0],name:'invalid/name'}]})
  await refresh.click()
  await feedback.filter({hasText:'could not be verified'}).waitFor()
  assert.equal(await rows.count(),0)
  await page.evaluate(()=>mock.files=[])
  await refresh.click()
  await feedback.filter({hasText:'No files saved'}).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForSelector('#chat-files:focus')
  // Even if a delayed transport ignores cancellation, neither the list nor
  // a verified preview can follow the user to a different chat, turn or pool.
  await page.evaluate(({files,report})=>Object.assign(mock,{files,hold:true,result:{...mock.result,...report}}),{files,report})
  const release=()=>page.evaluate(()=>{mock.hold=false;mock.release();mock.release=null})
  await open.click()
  await page.waitForFunction(()=>mock.release)
  await show({chat:'other'})
  await release()
  assert(await browser.isHidden())
  assert.equal(await rows.count(),0)
  await open.click()
  await file.waitFor()
  await page.evaluate(()=>mock.hold=true)
  await file.click()
  await page.waitForFunction(()=>mock.release)
  await show({chat:'other',turnId:'new'})
  await release()
  assert(await preview.isHidden() && await browser.isHidden())
  assert.equal(await page.textContent('#agent-text'),'')
  await show({inline:true})
  const inline=page.locator('#agent-log .agent-file').filter({hasText:report.name})
  await inline.click()
  await preview.waitFor()
  await page.evaluate(()=>{window.pool='new';mock.copied=null})
  await page.click('#agent-copy')
  assert.equal(await page.evaluate(()=>mock.copied),null)
  await page.evaluate(()=>window.reset())
  assert.equal(await page.textContent('#agent-text'),'')
  assert(await preview.isHidden() && await open.isHidden())
  console.log('Chat files passed explicit loading, later chat turns, search, keyboard, accessibility, copy, download and stale responses.')
}
async function checkImports(){
  const dialog=page.locator('#chat-file-dialog'),review=dialog.locator('#chat-file-review')
  const open=page.locator('#chat-files'),feedback=dialog.locator('#chat-file-status')
  const add=dialog.getByRole('button',{name:'Add file',exact:true})
  const confirm=dialog.getByRole('button',{name:'Add to chat',exact:true})
  const cancel=dialog.getByRole('button',{name:'Cancel',exact:true})
  const display=options=>page.evaluate(props=>window.conversation({enabled:true,canImport:true,...props}),options)
  const imports=()=>page.evaluate(()=>mock.calls.filter(c=>c.op==='import'))
  const item=(name,text)=>({name,mimeType:'text/plain',buffer:Buffer.from(text)})
  const example=item('Résumé notes.md','These are local notes. ☕\n')
  const choose=async(file=example)=>{
    const [picker]=await Promise.all([page.waitForEvent('filechooser'),add.press('Enter')])
    assert.equal(picker.isMultiple(),false)
    await picker.setFiles(file)
  }
  const start=async()=>{
    await open.press('Enter')
    await dialog.locator('#chat-file-add:enabled').waitFor()
  }
  await page.evaluate(()=>{window.mock={calls:[],files:[]}})
  await display({canImport:undefined})
  await open.click()
  await feedback.filter({hasText:'No files saved'}).waitFor()
  assert.ok(await add.isHidden(),'Older coordinators only allow reads')
  for(const options of [{enabled:false},{state:'failed'},{state:'queued'},{state:'running'},{state:'waiting'},{state:'stopped'}]){
    await display(options)
    assert.ok(await add.isHidden())
  }
  await display()
  await choose(item('Too big.txt','a'.repeat(16385)))
  await feedback.filter({hasText:'16 KiB'}).waitFor()
  await choose(item('invalid.txt',[0xff]))
  await feedback.filter({hasText:'UTF-8'}).waitFor()
  await choose(item('notes.pdf','text'))
  await feedback.filter({hasText:'.txt'}).waitFor()
  await choose()
  await page.waitForSelector('#chat-file-question:focus')
  assert.match(await text(review),/Résumé notes.md/)
  assert.match(await text(review),new RegExp(example.buffer.length+' bytes'))
  assert.match(await text(review),/coordinator.*Agent.*external providers.*secrets/)
  assert.doesNotMatch(await text(review),/These are local notes/)
  assert.equal(await dialog.locator('input[type=file]').inputValue(),'')
  for(const width of [320,1140]){
    await page.setViewportSize({width,height:690})
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth))
    assert.deepEqual(await dialog.evaluate(async el=>(await axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>v.id)),[])
  }
  await cancel.press('Enter')
  assert.ok(await add.evaluate(el=>el===document.activeElement))
  await choose()
  await review.waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await review.isHidden() && await dialog.isVisible())
  assert.deepEqual(await page.evaluate(()=>mock.calls),[{op:'files',chatId:'retained'}])

  // Mobile system pickers may briefly hide the browser. Only an empty
  // picker can survive this. No preparation or submission while hidden.
  const [system]=await Promise.all([page.waitForEvent('filechooser'),add.click()])
  assert.equal(await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true})
    return window.holdPicker()
  }),true)
  await system.setFiles(example)
  assert.ok(await review.isHidden())
  assert.deepEqual(await page.evaluate(()=>mock.calls),[{op:'files',chatId:'retained'}])
  await page.evaluate(()=>{delete document.hidden})
  await display()
  await review.waitFor()
  assert.equal(await page.evaluate(()=>window.holdPicker()),false)
  assert.deepEqual(await page.evaluate(()=>mock.calls.map(c=>c.op)),['files','files'])
  assert.match(await text(review),/Résumé notes.md/)
  await cancel.click()

  // An explicit confirmation uploads one immutable copy, even if the
  // user hits Enter again before the receipt arrives.
  await choose()
  await page.evaluate(()=>mock.hold=true)
  await confirm.press('Enter')
  await page.waitForFunction(()=>mock.release)
  await confirm.press('Enter')
  const expected={op:'import',name:example.name,revision:'reviewed',base64:example.buffer.toString('base64'),
    sha256:createHash('sha256').update(example.buffer).digest('hex'),chatId:'retained',turnId:'regular'}
  assert.deepEqual(await imports(),[expected])
  const release=()=>page.evaluate(()=>{mock.hold=false;mock.release();mock.release=null})
  await release()
  await feedback.filter({hasText:'Added Résumé notes.md'}).waitFor()
  assert.equal(await dialog.locator('#chat-file-list strong').textContent(),example.name)
  assert.deepEqual(await page.evaluate(()=>mock.calls.map(c=>c.op)),['files','files','import','files'])
  await choose(item(example.name,'Different contents'))
  await feedback.filter({hasText:'already exists'}).waitFor()
  assert.equal((await imports()).length,1)
  assert.equal(await page.inputValue('#text'),'Keep my draft')

  for(const failure of ['wrong','lost','conflict']){
    await choose(item(failure+'.txt','data'))
    await page.evaluate(failure=>mock.importFailure=failure,failure)
    await confirm.click()
    await feedback.filter({hasText:'Refresh Chat files'}).waitFor()
    assert.ok(await add.isDisabled())
    assert.doesNotMatch(await text(dialog),/Private fixture/)
    assert.equal(await page.evaluate(()=>mock.calls.at(-1).op),'import','No automatic retry or list after unverified result')
    await display()
    await dialog.getByRole('button',{name:'Refresh'}).click()
    await dialog.locator('#chat-file-add:enabled').waitFor()
  }
  assert.equal((await imports()).length,4)
  await page.evaluate(()=>mock.importFailure=null)
  await choose(item('scope.txt','data'))
  await review.waitFor()
  await page.evaluate(()=>window.pool='another')
  await confirm.click()
  await dialog.waitFor({state:'hidden'})
  await start()
  await choose(item('scope.txt','data'))
  await review.waitFor()
  await display({state:'running'})
  assert.ok(await dialog.isHidden())
  await display()
  await start()
  await choose(item('scope.txt','data'))
  await review.waitFor()
  await display({canImport:false})
  assert.ok(await dialog.isHidden())
  await display()
  await start()
  await choose(item('scope.txt','data'))
  await review.waitFor()
  await page.evaluate(()=>mock.waitSession=true)
  await confirm.click()
  await page.waitForFunction(()=>mock.releaseSession)
  await display({turnId:'new'})
  await page.evaluate(()=>{mock.waitSession=false;mock.releaseSession()})
  assert.equal((await imports()).length,4)
  await start()
  await choose(item('scope.txt','data'))
  await page.evaluate(()=>mock.hold=true)
  await confirm.click()
  await page.waitForFunction(()=>mock.release)
  await display({chat:'other'})
  await release()
  assert.ok(await dialog.isHidden())
  assert.equal(await page.textContent('#chat-file-name'),'')
  assert.equal(await page.textContent('#chat-file-status'),'')
  assert.equal(await page.evaluate(()=>mock.calls.at(-1).op),'import')
  assert.equal(await page.inputValue('#text'),'Keep my draft')
  await page.evaluate(()=>window.reset())
  console.log('Chat file import passed eligibility, explicit review, cancel, duplicate, integrity, lost receipt, scope and accessibility checks.')
}
try{
  await page.goto(origin)
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core'))})
  await page.evaluate(async()=>{
    const {workspaceAgent}=await import('/workspace-agent.js')
    const unexpected=()=>{throw new Error('Rendering must never send a task')}
    const task=async(op,data)=>{
      if(!window.mock || op!=='agent') unexpected()
      mock.calls.push(data)
      if(mock.hold) await new Promise(resolve=>mock.release=resolve)
      if(mock.fail) throw new Error('Private fixture diagnostic')
      if(data.op==='files') return {files:mock.files}
      if(data.op==='read') return mock.result
      if(data.op==='import'){
        if(mock.importFailure==='lost') throw Error('Private fixture diagnostic')
        if(mock.importFailure==='conflict') throw Object.assign(Error('Private fixture diagnostic'),{status:409})
        const file={name:data.name,size:atob(data.base64).length,sha256:data.sha256}
        if(mock.importFailure==='wrong') return {file:{...file,sha256:'0'.repeat(64)}}
        mock.files=[...mock.files,file]
        return {file}
      }
      unexpected()
    }
    const panel=workspaceAgent({task,run:unexpected,screenCommand:()=>false,showProvider:()=>{},session:async()=>{
      if(window.mock?.waitSession) await new Promise(resolve=>mock.releaseSession=resolve)
    },
      connected:()=>true,current:()=>{const pool=window.pool;return ()=>{if(pool!==window.pool) throw Error()}},
      status:value=>{window.message=value}})
    const snapshot={devices:[{id:'mac',name:'Studio'}],self:'web',agent:{enabled:true},
      jobs:[{id:'1',from:'web',target:'mac',status:'pending',canReview:true,summary:'Save note',value:'Rain'}]}
    window.paint=(usage,{turnId='first',state='running',chat='work',turn={},devices=snapshot.devices,...props})=>{
      const agent={provider:'On-device',steps:[{title:'Checked machines',detail:'2 available',state:'done',target:'mac'}],
        files:[],maxSteps:8,rounds:2,autoSteps:true,usage,...props}
      panel.render({...snapshot,devices},chat,{turnId,state,agent,...turn})
    }
    window.reset=panel.reset
    window.holdPicker=panel.holdPicker
    window.conversation=({chat='retained',turnId='regular',state='complete',role='owner',hadAgent=true,retained=true,inline=false,enabled=false,canImport}={})=>{
      const turn={chatId:chat,turnId,state,hadAgent}
      if(inline) turn.agent={steps:[],files:mock.files}
      panel.render({...snapshot,account:{id:role,role},agent:{enabled,canImport,revision:'reviewed'}},chat,turn,retained)
    }
  })
  await render(undefined)
  assert.equal(await brief.count(),0,'Older coordinators have no turn-level usage')
  assert.equal(await details.evaluate(el=>el.open),false)
  assert.match(await text(summary),/On-device/)
  const delegated={turn:{parentChatId:'private-parent',target:'pc',requestedTarget:'mac'},provider:'Claude Code',host:'mac',
    devices:[{id:'mac',name:'Studio'},{id:'pc',name:'Office PC'}]}
  await render(measured,delegated)
  assert.match(await text(summary),/Delegated task · Office PC · Claude Code via Studio/)
  assert.doesNotMatch(await text(summary),/private-parent/)
  await checkLayout(320)
  await render(measured,{...delegated,devices:[{id:'pc',name:'Renamed PC'}]})
  assert.match(await text(summary),/Delegated task · Renamed PC · Claude Code/)
  assert.doesNotMatch(await text(summary),/via|Studio|Office PC|mac/)
  await render(measured,{turn:{luma:true,target:'mac'},provider:'Claude Code',host:'mac'})
  assert.match(await text(summary),/Luma · Studio · Claude Code/)
  assert.doesNotMatch(await text(summary),/via Studio/)
  await render(measured,{...delegated,turn:{luma:true,target:'pc'},host:'pc'})
  assert.match(await text(summary),/Machine agent · Office PC · Claude Code/)
  assert.doesNotMatch(await text(summary),/via Office PC/)
  await render(undefined)
  assert.equal(await details.evaluate(el=>el.open),false)
  await summary.press('Enter')
  await checkLayout(1140)
  const receipt=details.locator('.agent-settings-receipt')
  assert.equal(await receipt.count(),0)
  const execution={model:'lab/model-v2',effort:'high',permission:'read-only',reported:{model:true,effort:true}}
  await render(undefined,{execution})
  assert.deepEqual(await receipt.locator('dd').allTextContents(),['lab/model-v2','high','read-only (configured)'])
  await render(measured,{execution:{defaults:'cli',permission:'automatic'}})
  assert.deepEqual(await receipt.locator('dd').allTextContents(),['CLI default','CLI default','automatic (configured)'])
  await render(measured,{execution:{model:'gpt-test',effort:'low',permission:'automatic',cliDefault:{model:true,effort:true}}})
  assert.deepEqual(await receipt.locator('dd').allTextContents(),['gpt-test (CLI default)','low (CLI default)','automatic (configured)'])
  await checkLayout(320)
  await render(measured,{execution:{defaults:'cli'}})
  assert.deepEqual(await receipt.locator('dd').allTextContents(),['CLI defaults for model, effort and permissions'])
  await render(blank)
  assert.equal(await receipt.count(),0)
  assert.equal(await text(brief),'Waiting for model usage…')
  await page.evaluate(()=>document.fonts.ready)
  await summary.focus()
  const height=(await summary.boundingBox()).height
  await render(measured)
  assert.deepEqual(await receipt.locator('dd').allTextContents(),['Model, effort and permissions not reported'])
  assert.equal((await summary.boundingBox()).height,height,'The summary keeps its height when live readings arrive')
  assert.match(await text(brief),/2\.1K tokens.*\$0\.00.*3\.3 s model time/)
  assert.match(await text(usage),/1,910.*215.*3,271 ms.*2,125 tokens.*2 rounds.*2 model calls.*2 reported/)
  assert.match(await text(usage),/Included in input.*900 cached.*100 cache-write tokens/)
  assert(await summary.evaluate(el=>el===document.activeElement))
  await render(measured,{execution:{...execution,model:'x'.repeat(96)}})
  await checkLayout(320)
  assert(await summary.evaluate(el=>el===document.activeElement))
  await render(measured,{execution:{effort:'low',model:'<img src=x>'}})
  assert.deepEqual(await receipt.locator('dd').allTextContents(),['Not reported','low (configured)','Not reported'])
  assert.equal(await receipt.locator('img').count(),0)
  await checkLayout(1140)
  await page.keyboard.press('Enter')
  await render(mixed,{rounds:90,state:'complete',stepCount:83,elapsedMs:11880000,inputWaitMs:126000})
  assert.match(await text(summary),/83 steps.*3 hr 18 min elapsed/)
  assert(!await details.evaluate(el=>el.open))
  await page.keyboard.press('Space')
  assert.match(await text(details),/Showing the latest 1 step of 83/)
  assert.match(await text(usage),/Waiting for your input.*2 min 6 s/)
  await render(mixed,{rounds:90,state:'complete',stepCount:83,elapsedMs:11880000,inputWaitMs:11880001})
  assert.doesNotMatch(await text(usage),/Waiting for your input/)
  await page.keyboard.press('Space')
  await render(mixed,{rounds:4,state:'complete',autoSteps:false})
  assert(!await details.evaluate(el=>el.open))
  assert(await summary.evaluate(el=>el===document.activeElement))
  assert.match(await text(brief),/~2\.1K \+ unknown tokens.*\$0\.007231 \+ unknown/)
  await page.keyboard.press('Space')
  assert.match(await text(usage),/Input subtotal.*Output subtotal.*Subtotal · USD.*~\$0\.007231/)
  assert.doesNotMatch(await text(usage),/of 8 rounds/)
  assert.match(await text(usage),/4 rounds.*4 model calls.*3 external.*2 reported.*1 estimated.*1 failed.*1 without full token counts/)
  assert.match(await text(usage),/Cost unknown for 1 external attempt/)
  await checkLayout(360)
  await render({...mixed,input:191023456,output:1560031},{pending:'1',provider:'A long model name on an external provider'})
  const approve=page.getByRole('button',{name:'Approve this action'})
  await approve.focus()
  await render({...mixed,cost:0.0000004},{pending:'1',provider:'A long model name on an external provider'})
  assert(await approve.evaluate(el=>el===document.activeElement))
  assert.match(await text(brief),/<\$0\.000001 \+ unknown/)
  assert.match(await text(usage),/\$0\.0000004/)
  await checkLayout(320)
  await render({...measured,external:2,unpriced:2})
  assert.match(await text(brief),/Cost unknown/)
  assert.doesNotMatch(await text(usage),/\$0\.00/)
  await render({...measured,external:2,unpriced:1})
  assert.match(await text(brief),/\$0\.00 \+ unknown/)
  await render(blank,{state:'stopped'})
  assert.equal(await text(brief),'No completed calls recorded')
  assert.equal(await usage.count(),0)
  await render({...blank,failed:1,external:1,unavailable:1,unpriced:1,missingUsage:1,ms:83},{state:'failed'})
  assert.match(await text(usage),/0 model calls.*1 external attempt.*1 failed attempt.*1 unavailable/)
  assert.match(await text(brief),/Unknown tokens.*Cost unknown.*83 ms/)
  assert.doesNotMatch(await text(usage),/\$0\.00/)
  await render(blank,{chat:'other',state:'complete',turnId:'second',steps:[]})
  assert.equal(await text(brief),'No model calls')
  assert.doesNotMatch(await details.textContent(),/used the model/)
  assert.equal(await usage.count(),0)
  assert(!await details.evaluate(el=>el.open))
  await page.evaluate(()=>window.reset())
  assert.equal(await details.count(),0)
  await checkFiles()
  await checkImports()
  assert.deepEqual(errors,[])
  console.log('Portal Agent usage passed live, final, legacy, unknown, keyboard and narrow-screen checks.')
}finally{
  await browser.close()
}

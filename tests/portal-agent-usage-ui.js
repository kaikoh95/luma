// From the project root, run node tests/portal-agent-usage-ui.js.
// No login, server, provider or model. All requests use local source files.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({locale:'en-US',reducedMotion:'reduce',viewport:{width:1140,height:800}})
page.setDefaultTimeout(3500)
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(m.type()==='error') errors.push(m.text())})
const html=`<!doctype html><html lang="en"><title>Agent test</title>
  <link rel="stylesheet" href="/workspace.css">
  <main id="chat"><div id="chat-feed">
  <section id="agent-log" aria-label="Agent activity" hidden></section></div>
  <div hidden><button id="agent-mode"></button><p id="agent-description"></p>
    <dialog id="agent-preview"><button id="agent-copy"></button><button id="agent-download"></button>
      <button id="agent-close"></button><pre id="agent-text"></pre><h2 id="agent-filename"></h2></dialog></div>
  </main></html>`
const origin='https://portal.test'
await page.route('**/*',route=>{
  const url=new URL(route.request().url())
  if(url.origin===origin){
    if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:html})
    if(url.pathname==='/inter.woff2') return route.fulfill({path:'site/public/inter.woff2'})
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
    nodes.filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+1).map(n=>n.tagName+'.'+n.className))
  assert.deepEqual(overflow,[],'No horizontal clipping at '+width+'px')
  const issues=await page.evaluate(async()=>{
    const result=await axe.run('#agent-log',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})
    return result.violations.map(v=>v.id)
  })
  assert.deepEqual(issues,[])
}
try{
  await page.goto(origin)
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core'))})
  await page.evaluate(async()=>{
    const {workspaceAgent}=await import('/workspace-agent.js')
    const unexpected=()=>{throw new Error('Rendering must never send a task')}
    const panel=workspaceAgent({task:unexpected,run:unexpected,typedMode:()=>'',showProvider:()=>{}})
    const snapshot={devices:[{id:'mac',name:'Studio'}],self:'web',agent:{enabled:true},
      jobs:[{id:'1',from:'web',target:'mac',status:'pending',canReview:true,summary:'Save note',value:'Rain'}]}
    window.paint=(usage,{turnId='first',state='running',chat='work',...props})=>{
      const agent={provider:'On-device',steps:[{title:'Checked machines',detail:'2 available',state:'done',target:'mac'}],
        files:[],maxSteps:8,rounds:2,autoSteps:true,usage,...props}
      panel.render(snapshot,chat,{turnId,state,agent})
    }
    window.reset=panel.reset
  })
  await render(undefined)
  assert.equal(await brief.count(),0,'Older coordinators have no turn-level usage')
  assert.match(await text(summary),/On-device/)
  await render(blank)
  assert.equal(await text(brief),'Waiting for model usage…')
  await page.evaluate(()=>document.fonts.ready)
  await summary.focus()
  const height=(await summary.boundingBox()).height
  await render(measured)
  assert.equal((await summary.boundingBox()).height,height,'The summary keeps its height when live readings arrive')
  assert.match(await text(brief),/2\.1K tokens.*\$0\.00.*3\.3 s model time/)
  assert.match(await text(usage),/1,910.*215.*3,271 ms.*2,125 tokens.*2 rounds \(Auto\).*2 model calls.*2 reported/)
  assert.match(await text(usage),/Included in input.*900 cached.*100 cache-write tokens/)
  assert(await summary.evaluate(el=>el===document.activeElement))
  await checkLayout(1140)
  await page.keyboard.press('Enter')
  await render(mixed,{rounds:4,state:'complete',autoSteps:false})
  assert(!await details.evaluate(el=>el.open))
  assert(await summary.evaluate(el=>el===document.activeElement))
  assert.match(await text(brief),/~2\.1K \+ unknown tokens.*\$0\.007231 \+ unknown/)
  await page.keyboard.press('Space')
  assert.match(await text(usage),/Input subtotal.*Output subtotal.*Subtotal · USD.*~\$0\.007231/)
  assert.match(await text(usage),/4 of 8 rounds.*4 model calls.*3 external.*2 reported.*1 estimated.*1 failed.*1 without full token counts/)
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
  assert.deepEqual(errors,[])
  console.log('Portal Agent usage passed live, final, legacy, unknown, keyboard and narrow-screen checks.')
}finally{
  await browser.close()
}

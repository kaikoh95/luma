// Offline, synthetic UTC readings. The browser can only request local UI assets.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({hasTouch:true,locale:'en-US',timezoneId:'America/Los_Angeles',
  viewport:{width:1180,height:850},reducedMotion:'reduce',serviceWorkers:'block'})
const errors=[]
page.on('console',m=>{if(m.type()==='error') errors.push(m.text())})
page.on('pageerror',e=>errors.push(e.message))
await page.route('**/*',route=>{
  const {origin,pathname}=new URL(route.request().url())
  if(origin==='https://portal.test'){
    if(pathname==='/workspace.js') return route.fulfill({body:'',contentType:'text/javascript'})
    if(pathname==='/workspace') return route.fulfill({path:'site/public/workspace.html'})
    if(pathname==='/workspace-view.js' || /^\/usage-chart\.(js|css)$/.test(pathname)){
      const dir=pathname==='/workspace-view.js'?'site/public':'web'
      return route.fulfill({path:fileURLToPath(new URL('../'+dir+pathname,import.meta.url))})
    }
    if(/^\/[\w.-]+\.(css|png|woff2)$/.test(pathname)) return route.fulfill({path:'site/public'+pathname})
  }
  errors.push('Unexpected request')
  return route.abort()
})
page.setDefaultTimeout(3500)
const timeline={today:'2026-03-03',since:'2026-02-27',days:[
  {date:'2026-02-27',input:1100,output:120,calls:3,measured:2},
  {date:'2026-03-01',calls:1,missingUsage:1,unpriced:1,external:1},
  {date:'2026-03-02',input:480,output:21,calls:2,measured:1,missingUsage:1,external:2,cost:0.003245,unpriced:1},
  {date:'2026-03-03',input:310,output:80,calls:3,measured:3}
]}
const render=(timeline,requests=10)=>page.evaluate(([data,q])=>window.paint(data,q),[timeline,requests])
const plot=page.getByRole('slider'),chart=page.locator('.uc-card')
const metric=name=>chart.locator('[data-metric="'+name+'"]')
const selection=()=>chart.locator('[data-selected]').getAttribute('data-date')
const value=()=>plot.getAttribute('aria-valuetext')
async function checkLayout(width){
  await page.setViewportSize({width,height:800})
  const problems=await chart.evaluate(async card=>{
    const result=await axe.run(card,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})
    return result.violations.map(v=>v.id)
  })
  assert.deepEqual(problems,[])
  assert.deepEqual(await chart.evaluate(card=>[card,...card.querySelectorAll('*')].filter(el=>
    el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[],'No overflow at '+width+'px')
}
try{
  await page.goto('https://portal.test/workspace')
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core'))})
  if(!await page.locator('link[href="/usage-chart.css"]').count()) await page.addStyleTag({url:'/usage-chart.css'})
  await page.evaluate(async()=>{
    const {view}=await import('/workspace-view.js')
    document.getElementById('connect').hidden=true
    document.getElementById('desk').hidden=false
    view.go('usage')
    const session={id:'current',here:true,calls:1,measured:1,input:82,output:18}
    window.paint=(timeline,requests)=>view.render({metrics:{timeline,total:{...session,requests},sessions:[session]}},{chatId:'current'})
  })
  await render()
  assert.equal(await chart.count(),0)
  const meter=await page.textContent('#chat-meter')
  await render(timeline)
  assert.equal(await page.textContent('#chat-meter'),meter)
  assert.match(await page.textContent('#usage .stats'),/100AI tokens/)
  assert.equal(await chart.locator('[data-date]').count(),7)
  assert.equal(await selection(),timeline.today)
  assert.match(await value(),/Mar 3, 2026 · UTC, 390 tokens/)
  assert.match(await chart.locator('.uc-coverage').textContent(),/5 of 7 days tracked/)
  assert.match(await chart.locator('.uc-amount').textContent(),/~2,111 tokens \+ unknown/)
  await checkLayout(1180)
  await plot.press('Home')
  assert.match(await value(),/Feb 25, 2026 · UTC, Not tracked/)
  await plot.press('ArrowRight')
  await plot.press('ArrowRight')
  assert.match(await value(),/estimated 1,220 tokens/)
  await page.getByRole('button',{name:'Next day'}).click()
  assert.match(await value(),/Feb 28, 2026 · UTC, 0 tokens/)
  await plot.press('ArrowRight')
  assert.match(await value(),/Tokens unknown/)
  await metric('cost').click()
  assert.match(await value(),/Cost unknown/)
  await plot.press('ArrowRight')
  assert.match(await value(),/estimated \$0\.003245 USD \+ unknown/)
  await chart.locator('[data-period="30"]').click()
  assert.equal(await selection(),'2026-03-02')
  await plot.focus()
  await plot.evaluate(node=>{
    window.currentPlot=node
    window.chartChanges=0
    new MutationObserver(()=>window.chartChanges++).observe(node.closest('.uc-card'),{subtree:true,attributes:true,childList:true})
  })
  await render(timeline,11)
  assert.equal(await page.evaluate(()=>window.chartChanges),0)
  const next={...timeline,today:'2026-03-04',days:timeline.days.map(row=>row.cost?{...row,cost:0.00004512}:row)}
  await render(next,12)
  assert(await plot.evaluate(node=>node===window.currentPlot && node===document.activeElement))
  assert.equal(await selection(),'2026-03-02')
  assert.match(await value(),/\$0\.00004512 USD \+ unknown/)
  assert.equal(await chart.locator('[data-date]').count(),30)
  await checkLayout(320)
  await metric('calls').tap()
  const width=await plot.evaluate(node=>node.clientWidth)
  await plot.tap({position:{x:width*28.5/30,y:40}})
  assert.match(await value(),/Mar 3, 2026 · UTC, 3 calls/)
  await plot.press('End')
  assert.match(await value(),/Mar 4, 2026 · UTC, 0 calls/)
  await render({today:'2026-03-05',since:'2026-03-05',days:[]})
  assert.equal(await selection(),'2026-03-05')
  assert.equal(await chart.locator('[data-quality=none]').count(),29)
  await chart.locator('[data-period="7"]').tap()
  await checkLayout(320)
  const leap={today:'2024-03-01',since:'2020-01-01',days:[{date:'2024-02-29',calls:1,external:1,cost:0.01}]}
  await render(leap)
  await metric('cost').tap()
  await plot.press('ArrowLeft')
  assert.match(await value(),/Feb 29, 2024 · UTC, estimated \$0\.01 USD/)
  assert.equal(await chart.locator('.uc-max').textContent(),'$0.01')
  assert.equal(await chart.locator('[data-quality=none]').count(),0)
  await render({...leap,today:'2024-02-31'})
  assert.equal(await chart.count(),0)
  await render(leap)
  assert.equal(await metric('tokens').getAttribute('aria-pressed'),'true')
  await render()
  assert.equal(await chart.count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS Portal daily usage, UTC coverage, partial estimates, focus, keyboard, touch, accessibility and legacy fallback.')
}finally{await browser.close()}

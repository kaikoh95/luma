// Run node tests/table-preview-ui.js from the project root. Everything in
// the page, including the font and the optional dark theme, comes from disk.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({locale:'en-US',viewport:{width:1080,height:800},reducedMotion:'reduce',serviceWorkers:'block'})
page.setDefaultTimeout(3500)
const origin='https://preview.test',errors=[]
const html=`<!doctype html><html lang="en"><meta charset="utf-8"><title>File preview</title>
  <link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/panels.css">
  <link rel="stylesheet" href="/table-preview.css"><link rel="stylesheet" href="/appearance.css">
  <dialog aria-labelledby="title"><div id="modal">
    <h2 id="title">File preview</h2><div class="modal-body"><section class="agent-preview">
      <pre tabindex="0" dir="auto" aria-label="File contents"></pre>
    </section></div></div></dialog></html>`
page.on('pageerror',e=>errors.push(e.message))
page.on('console',m=>{if(m.type()==='error') errors.push(m.text())})
let requested=0
const deferred=Promise.withResolvers()
await page.route('**/*',async route=>{
  const url=new URL(route.request().url())
  if(url.origin===origin && route.request().method()==='GET'){
    if(url.pathname==='/') return route.fulfill({body:html,contentType:'text/html'})
    if(url.pathname==='/table-preview.js'){
      requested++
      await deferred.promise
    }
    if(['/agent-files.js','/app.css','/panels.css','/appearance.css','/inter.woff2','/table-preview.js','/table-preview.css','/table-data.js'].includes(url.pathname))
      return route.fulfill({path:fileURLToPath(new URL('../web'+url.pathname,import.meta.url))})
  }
  errors.push('Unexpected request')
  return route.abort()
})
const pane=page.locator('.table-preview'),pre=page.locator('pre')
const button=name=>pane.getByRole('button',{name,exact:true})
const status=pane.getByRole('status'),summary=pane.locator('.tp-summary')
const search=pane.getByRole('searchbox',{name:'Search rows'})
const rows=pane.locator('tbody tr[data-index]')
const indices=()=>rows.evaluateAll(list=>list.map(row=>Number(row.dataset.index)))
const mount=(name,text)=>page.evaluate(([name,text])=>window.show(name,text),[name,text])
async function cleanup(text){
  await page.evaluate(()=>{
    const stale=document.querySelector('[data-view="table"]')
    window.clearPreview()
    stale?.click() // Closing the preview also unbinds its old controls.
  })
  assert.equal(await pane.count(),0)
  assert.ok(await pre.isVisible())
  assert.equal(await pre.textContent(),text)
}
async function layout(width,theme){
  await page.setViewportSize({width,height:760})
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme)
  const problems=await pane.evaluate(async el=>(await axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>v.id))
  assert.deepEqual(problems,[],theme+' theme at '+width+'px')
  assert.ok(await pane.evaluate(el=>[el,el.closest('dialog')].every(box=>
    box.scrollWidth<=box.clientWidth+1 && box.getBoundingClientRect().right<=innerWidth)),'Keep scrolling inside the table')
}
try{
  await page.goto(origin)
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core'))})
  // Text previews never load the table modules. If a file is closed
  // while loading, its completion must not replace the next preview.
  await page.evaluate(async()=>{
    const {previewTable}=await import('/agent-files.js')
    const dialog=document.querySelector('dialog'),pre=document.querySelector('pre')
    dialog.showModal()
    pre.textContent='name,value\nSample,42'
    previewTable(pre,'notes.txt')
    window.startTable=()=>previewTable(pre,'weekly.csv')
  })
  assert.equal(requested,0)
  try{
    const pending=page.waitForRequest(origin+'/table-preview.js')
    await page.evaluate(()=>{window.dropTable=window.startTable()})
    await pending
    await page.evaluate(()=>{
      window.dropTable()
      document.querySelector('pre').textContent='col,value\nOther,5'
    })
  }finally{deferred.resolve()}
  await page.evaluate(async()=>{
    const {mountTable}=await import('/table-preview.js')
    await new Promise(r=>requestAnimationFrame(()=>r()))
    const pre=document.querySelector('pre')
    window.show=(name,text)=>{
      pre.textContent=text
      window.clearPreview=mountTable(pre,name,text)
    }
  })
  assert.equal(requested,1)
  assert.equal(await pane.count(),0)
  assert.equal(await pre.textContent(),'col,value\nOther,5')
  assert.ok(await pre.isVisible())
  const csv=['City,Amount,Notes','Café,10,"one, ""two""\n<em>literal</em>"','Cafe,2,Second','Cafè,,Blank',
    'Cafe,2,Fourth','Oslo,-1,Five',...Array.from({length:37},(_,i)=>'London,'+(i+11)+',Entry '+(i+6))].join('\r\n')
  await mount('Budget.csv',csv)
  assert.ok(await pane.evaluate(el=>el.nextElementSibling===document.querySelector('pre')))
  assert.equal(await button('Table').getAttribute('aria-pressed'),'true')
  assert.ok(await pre.isHidden())
  assert.equal(await rows.count(),20)
  assert.match(await status.innerText(),/1–20 of 42 rows/)
  assert.equal(await rows.first().locator('td').last().textContent(),'one, "two"\n<em>literal</em>')
  assert.equal(await pane.locator('td em').count(),0)
  assert.equal(await pane.locator('th[scope=col]').count(),3)
  await layout(1080,'light')
  const scroll=pane.locator('.tp-scroll')
  assert.equal(await scroll.getAttribute('tabindex'),'0')
  const pinned=await scroll.evaluate(box=>{
    const header=box.querySelector('th'),top=header.getBoundingClientRect().top
    box.scrollTop=80
    return box.scrollTop>0 && Math.abs(header.getBoundingClientRect().top-top)<2
  })
  assert.ok(pinned,'Column names stay visible when scrolling rows')
  const prev=button('Previous page'),next=button('Next page')
  assert.equal(await prev.getAttribute('aria-disabled'),'true')
  await next.press('Enter')
  assert.match(await status.innerText(),/21–40 of 42 rows/)
  await next.press('Space')
  assert.deepEqual(await indices(),[40,41])
  assert.equal(await next.getAttribute('aria-disabled'),'true')
  await next.press('Enter')
  assert.deepEqual(await indices(),[40,41])
  await prev.press('Enter')
  assert.equal((await indices())[0],20)

  const amount=button('Sort by Amount')
  await amount.press('Enter')
  assert.ok(await amount.evaluate(el=>document.activeElement===el))
  assert.equal(await pane.locator('th[aria-sort=ascending]').count(),1)
  assert.deepEqual((await indices()).slice(0,4),[4,1,3,0])
  // The summary includes matches beyond the current page.
  assert.match((await summary.innerText()).replace(/,/g,''),/1086/)
  await layout(320,'light')
  await search.fill('CAFE')
  assert.deepEqual(await indices(),[1,3,0,2])
  assert.ok(await next.isHidden())
  assert.match(await status.innerText(),/4.*42 total/)
  assert.match(await summary.innerText(),/1 blank ignored/)
  assert.deepEqual(await summary.locator('dt,dd').allTextContents(),['Count','3','Sum','14','Min','2','Max','10'])
  await layout(320,'dark')
  await button('Text').press('Enter')
  assert.equal(await button('Text').getAttribute('aria-pressed'),'true')
  assert.ok(await pre.isVisible() && await search.isHidden())
  assert.equal(await pre.textContent(),csv)
  await button('Table').press('Enter')
  assert.equal(await search.inputValue(),'CAFE')
  assert.deepEqual(await indices(),[1,3,0,2])
  await amount.press('Space')
  assert.equal(await pane.locator('th[aria-sort=descending]').count(),1)
  assert.deepEqual(await indices(),[0,1,3,2])
  await amount.press('Enter')
  assert.deepEqual(await indices(),[0,1,2,3])
  await search.fill('absent term')
  assert.match(await status.innerText(),/No matching rows/)
  assert.equal(await rows.count(),0)
  await button('Clear search').press('Enter')
  assert.equal(await search.inputValue(),'')
  assert.ok(await search.evaluate(el=>el===document.activeElement))
  assert.equal(await rows.count(),20)
  await search.fill('Caf')
  const exact=pane.getByRole('checkbox',{name:'Match whole cells'})
  await exact.press('Space')
  assert.equal(await rows.count(),0)
  await search.fill('CAFE')
  assert.equal(await rows.count(),4)
  await layout(320,'light')
  await search.press('Escape')
  assert.ok(await exact.isHidden())
  await search.fill('Entry 42')
  assert.equal(await exact.isChecked(),false)
  assert.deepEqual(await indices(),[41])
  await search.press('Escape')
  assert.ok(await pane.isVisible())
  assert.equal(await search.inputValue(),'')
  await cleanup(csv)

  const json=JSON.stringify([{Item:'<em>sample</em>',Ready:false},{Ready:true,Item:'Rain'}])
  await mount('Items.json',json)
  assert.equal(await search.inputValue(),'')
  assert.equal(await rows.count(),2)
  assert.deepEqual(await rows.first().locator('td').allTextContents(),['<em>sample</em>','false'])
  assert.equal(await pane.locator('td em').count(),0)
  await button('Sort by Item').press('Enter')
  assert.ok(await summary.isHidden())
  await layout(320,'light')
  await cleanup(json)
  for(const [name,source] of [['List.csv','a,b\n1,"unclosed'],['Bad.json','[{'],['Tree.json','[{"a":[1]}]'],['Notes.md','a,b\n1,2']]){
    await mount(name,source)
    assert.equal(await pane.count(),0)
    assert.ok(await pre.isVisible())
    await cleanup(source)
  }
  assert.deepEqual(errors,[])
  console.log('PASS Table preview · CSV, flat JSON, literal text, sort, page, filter, summary, keyboard, sticky headers, dark theme, 320px, accessibility and cleanup')
}finally{await browser.close()}

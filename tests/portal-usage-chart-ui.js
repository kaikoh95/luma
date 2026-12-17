// Offline, synthetic UTC readings. The browser can only request local UI assets.
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {portalFixture} from './portal-outbound-ui.js'
import {site} from '../hub/cloud.js'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({hasTouch:true,locale:'en-US',timezoneId:'America/Los_Angeles',
  viewport:{width:1180,height:850},reducedMotion:'reduce',serviceWorkers:'block'})
const errors=[],downloads=[]
page.on('download',file=>downloads.push(file))
page.on('console',m=>{if(m.type()==='error') errors.push(m.text())})
page.on('pageerror',e=>errors.push(e.message))
await page.route('**/*',route=>{
  const {origin,pathname}=new URL(route.request().url())
  if(origin==='https://portal.test'){
    if(pathname==='/workspace.js') return route.fulfill({body:'',contentType:'text/javascript'})
    if(pathname==='/workspace') return route.fulfill({path:'site/public/workspace.html'})
    if(['/workspace-view.js','/workspace-routes.js','/workspace.css','/usage-search.js','/phone-preview.js','/chat-remotes.js','/browser-review.js','/browser-surface.js','/browser-surface.css','/browser-review.css','/conductor.js','/conductor.css','/voice-session.js','/sidebar.js','/icons.js','/theme.js','/theme.css','/usage-report.js','/table-preview.css','/note-source.css','/note-source.js','/note-passages.js','/note-previews.js','/note-library.js','/note-library.css','/note-lines.js','/note-recorder.css','/note-editor.css','/note-recorder.js','/note-editor.js','/note-rich.js','/note-attachments.js','/agent-files.js','/agent-routing.css','/agent-routing.js','/session-view.js','/workspace-home.css','/workspace-clips.css','/chat-history.js','/desktop-button.js','/chat-rich.js','/chat-rich.css','/work-preview.css','/work-preview.js','/session-view.css','/workflows.css','/workflows.js','/workflow-plan.js','/diagram-export.js','/workflow-canvas.js','/workflow-canvas.css','/diagram.js','/constellation.css','/constellation.js','/host-move.css','/host-move.js','/host-plan.js','/schedule-time.js'].includes(pathname) || /^\/usage-chart\.(js|css)$/.test(pathname)){
      const dir=pathname.startsWith('/workspace') && !['/workspace-home.css','/workspace-clips.css'].includes(pathname)?'site/public':'web'
      return route.fulfill({path:fileURLToPath(new URL('../'+dir+pathname,import.meta.url))})
    }
    if(/^\/[\w.-]+\.(css|webp|png|woff2)$/.test(pathname)) return route.fulfill({path:'site/public'+pathname})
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
const render=(timeline,requests=10,models=[])=>page.evaluate(([data,q,rows])=>window.paint(data,q,rows),[timeline,requests,models])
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
const header='date_utc,coverage,requests,model_calls,failed_attempts,unavailable_attempts,external_attempts,input_tokens,output_tokens,cached_input_tokens,cache_write_tokens,token_status,measured_calls,missing_usage,known_usd,cost_status,unpriced_attempts,model_ms'
const reportName=period=>'Luma-usage-2024-02-'+(period===7?'24':'01')+'-to-2024-03-01.csv'
function checkReport({name,text},period){
  assert.equal(name,reportName(period))
  assert.doesNotMatch(text,/private|Résumé|Ember|design|@|[^\x00-\x7f]/i)
  const [fields,...rows]=text.split('\r\n')
  assert.equal(fields,header)
  assert.equal(rows.pop(),'','CSV ends with CRLF')
  assert.equal(rows.length,period)
  for(const [i,line] of rows.entries()){
    const date=new Date(Date.UTC(2024,2,1)-(period-1-i)*86400000).toISOString().slice(0,10)
    const cols=line.split(',')
    assert.equal(cols.length,18,'Fixed columns even for numbers over 1,000')
    assert.equal(cols[0],date,'Ascending UTC days across February 29')
    if(date<'2024-02-04') assert.deepEqual(cols.slice(1),['untracked',...Array(16).fill('')])
    else assert.equal(cols[1],'tracked')
    if(date==='2024-02-29') assert.equal(line,'2024-02-29,tracked,6,4,2,1,3,1850,301,360,80,partial,2,1,0.003245,partial,1,5614')
    if(date==='2024-02-28') assert.equal(line,'2024-02-28,tracked,1,1,0,0,1,,,,,unknown,0,1,,unknown,1,15')
    if(date==='2024-02-12') assert.equal(cols[7],'7888')
    if(date==='2024-03-01') assert.deepEqual(cols.slice(2,11),Array(9).fill('0'))
  }
}
async function exportsUI(){
  // Private account, model, session and message data coexist with aggregate
  // counters. Only the selected range of daily counters may leave this page.
  await page.evaluate(async()=>{
    const {view}=await import('/workspace-view.js')
    const session={id:'private-id',category:'Chat',here:true,calls:12345,input:77777,model:'Private model'}
    const timeline={today:'2024-03-01',since:'2024-02-04',days:[
      {date:'2024-02-12',input:7888,calls:1,measured:1},
      {date:'2024-02-28',requests:1,calls:1,external:1,missingUsage:1,unpriced:1,ms:15},
      {date:'2024-02-29',requests:6,calls:4,failed:2,unavailable:1,external:3,input:1850,output:301,cached:360,
        cacheWrite:80,measured:2,missingUsage:1,cost:0.003245,unpriced:1,ms:5614,model:'Private provider',text:'Private note'}
    ]}
    view.render({metrics:{timeline,total:session,sessions:[session]}},{name:'Private profile',chatId:session.id})
    view.sessions([session],[{id:session.id,title:'Private title'}],session.id,()=>{})
    view.chat([{role:'user',text:'Private message',target:'Private machine'}])
  })
  const button=chart.getByRole('button',{name:'Export CSV',exact:true})
  const status=chart.locator('.uc-export-status')
  assert.equal(await status.getAttribute('role'),'status')
  assert.equal(downloads.length,0,'Navigation, refresh, search and chart interactions never export')
  const reports=[]
  for(const period of [7,30]){
    await chart.locator('[data-period="'+period+'"]').press('Enter')
    await metric(period===7?'tokens':'calls').press('Enter')
    await plot.press('Home')
    assert.equal(await button.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby')).textContent),
      'All metrics · '+period+' days · UTC. Created on this device.')
    assert.equal(downloads.length,reports.length)
    const [file]=await Promise.all([page.waitForEvent('download'),button.press('Enter')])
    const report={name:file.suggestedFilename(),text:readFileSync(await file.path(),'utf8')}
    checkReport(report,period)
    reports.push(report)
    assert.equal(await status.textContent(),period+'-day download started.')
    assert.equal(await selection(),period===7?'2024-02-24':'2024-02-01')
    assert.ok(await button.evaluate(el=>el===document.activeElement))
    await checkLayout(period===7?1180:320)
  }
  assert.ok(!reports[0].text.includes('7888'))
  assert.ok(!reports[1].text.includes('77777'))

  // Emulate the Mac save sheet, including a pending reply. No real file
  // picker or machine access is involved, even when the bridge rejects.
  await page.evaluate(()=>{
    window.saves=[]
    window.webkit={messageHandlers:{lumaMedia:{postMessage:payload=>new Promise((resolve,reject)=>{
      window.saves.push(payload)
      window.finishSave=resolve
      window.failSave=()=>reject(Error('Private machine detail'))
    })}}}
  })
  await metric('cost').tap()
  assert.deepEqual(await page.evaluate(()=>window.saves),[])
  await button.press('Space')
  await status.getByText('Saving 30-day report…',{exact:true}).waitFor()
  assert.equal(await button.getAttribute('aria-disabled'),'true')
  await button.press('Enter')
  assert.deepEqual(await page.evaluate(()=>window.saves),[{op:'saveArtifact',...reports[1]}])
  await page.evaluate(()=>window.finishSave(true))
  await status.getByText('30-day report saved.',{exact:true}).waitFor()
  assert.ok(await button.evaluate(el=>el===document.activeElement))
  await chart.locator('[data-period="7"]').tap()
  await button.tap()
  await page.evaluate(()=>window.finishSave(false))
  await status.getByText('Export cancelled.',{exact:true}).waitFor()
  await button.press('Enter')
  await page.evaluate(()=>window.failSave())
  await status.getByText('Couldn’t save the report. Try again.',{exact:true}).waitFor()
  assert.equal(await button.isEnabled(),true)
  assert.deepEqual(await page.evaluate(()=>window.saves),[reports[1],reports[0],reports[0]].map(report=>({op:'saveArtifact',...report})))
  assert.equal(downloads.length,2,'Native saves, cancellation and failure never start an extra browser download')
  await checkLayout(320)
  // A completion belongs to the data the user chose. Suppress an old
  // completion when a different range or a new UTC day is on screen.
  await button.press('Enter')
  await chart.locator('[data-period="30"]').press('Enter')
  await page.evaluate(()=>window.finishSave(true))
  assert.equal(await status.textContent(),'')
  assert.ok(await button.isEnabled())
  await button.press('Enter')
  await render({today:'2024-03-02',since:'2024-03-02',days:[]})
  await page.evaluate(()=>window.failSave())
  assert.equal(await status.textContent(),'')
  assert.ok(await button.isEnabled())
  assert.deepEqual(await page.evaluate(()=>window.saves.slice(-2)),[reports[0],reports[1]].map(report=>({op:'saveArtifact',...report})))
}
async function chatIndex(){
  await page.evaluate(async()=>{
    const {view}=await import('/workspace-view.js')
    const threads=['Résumé <i>studio</i>','Work log','Saved thoughts','Inspections'].map((title,i)=>({id:'c'+i,title}))
    const turns=new Map([['c0',{state:'running',agent:{}}],['c1',{state:'waiting'}],['c2',{state:'stopped'}]])
    window.opened=[]
    window.updateIndex=()=>view.recent(threads,turns,id=>opened.push(id),
      new Set(['c2']),new Map([['c1',{label:'Review',chatId:'c1'}]]),entry=>opened.push('review '+entry.chatId))
    updateIndex()
  })
  const library=page.locator('#chat-library')
  const search=library.getByRole('searchbox',{name:'Search chats'})
  const rows=library.getByRole('listitem')
  const filter=async(name,count)=>{
    const tab=library.getByRole('group',{name:'Filter chats'}).getByRole('button',{name,exact:true})
    await tab.press('Enter')
    assert.equal(await tab.getAttribute('aria-pressed'),'true')
    assert.equal(await tab.locator('.cl-count').innerText(),String(count))
    assert.equal(await rows.count(),count)
    assert.equal(await library.getByRole('status').textContent(),count+' of 4')
  }
  await page.keyboard.press('Control+1')
  assert.equal(new URL(page.url()).pathname,'/workspace/chats')
  await filter('Running',1)
  assert.match(await rows.innerText(),/Résumé <i>studio<\/i>.*Agent.*Running/s)
  assert.equal(await rows.locator('i').count(),0)
  await filter('Needs you',1)
  await rows.getByRole('button').press('Enter')
  assert.deepEqual(await page.evaluate(()=>opened),['review c1'])
  await filter('Paused',1)
  assert.match(await rows.innerText(),/Saved thoughts/)
  await filter('All',4)
  assert.deepEqual(await library.locator('.cl-count').allTextContents(),['4','1','1','1','0'])
  await search.fill('studio RESUME')
  assert.deepEqual(await library.locator('.cl-count').allTextContents(),['1','1','0','0','0'])
  assert.equal(await rows.count(),1)
  await search.evaluate(el=>{el.setSelectionRange(1,4);window.updateIndex()})
  assert.deepEqual(await search.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,1,4])
  await search.fill('no title')
  assert.equal(await rows.count(),0)
  assert(await library.locator('.library-blank').isHidden())
  assert(await library.locator('.cl-empty').isVisible())
  await search.press('Escape')
  assert.equal(await rows.count(),4)
  await page.setViewportSize({width:320,height:720})
  assert(await library.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await rows.last().getByRole('button').press('Enter')
  assert.deepEqual(await page.evaluate(()=>opened),['review c1','c3'])
  await page.keyboard.press('Control+0')
  assert.equal(new URL(page.url()).pathname,'/workspace/usage')
  assert.equal(await library.locator('li').count(),0)
  await page.keyboard.press('Alt+Shift+1')
  assert.equal(await rows.count(),4)
  await page.keyboard.press('Control+Comma')
  assert.equal(new URL(page.url()).pathname,'/workspace/settings')
}
async function workUsageUI(){
  await page.setViewportSize({width:320,height:740})
  await page.evaluate(async()=>{
    const {view}=await import('/workspace-view.js')
    const common={calls:1,measured:1,input:100,output:10,external:1,cost:0,missingUsage:0,unpriced:1,updatedAt:'2026-03-03T10:15:00Z'}
    const main={...common,actor:'luma',target:'Studio',provider:'Claude Code'}
    const task={...common,actor:'delegated',target:'Office PC',provider:'Codex agent',host:'Studio',parentChatId:'lead',
      execution:{model:'demo-v3',effort:'high',permission:'read-only',reported:{model:true}}}
    const base={...common,category:'Chat',here:true}
    const rows=[{...base,id:'lead',work:[main]},{...base,id:'work',work:[task]},
      {...base,id:'other',here:false,work:[{...task,target:'Tablet'}]}]
    const actors=[main,{...task,calls:2,measured:2,input:200,output:20,external:2,unpriced:2}]
    const total={...common,calls:3,requests:3,measured:3,input:300,output:30,external:3,unpriced:3}
    view.render({metrics:{total,sessions:rows,actors}},{chatId:'lead'})
    window.visits=[]
    view.sessions(rows,[{id:'lead',title:'Review meeting'}],'lead',id=>window.visits.push(id))
  })
  const section=page.locator('.usage-actors'),box=page.locator('.usage-sessions')
  assert.match(await section.textContent(),/Luma110 tokens.*Delegated tasks220 tokens.*Your provider’s rates and limits still apply/)
  assert.match(await page.textContent('#conversation-receipt'),/Luma · Studio · Claude Code.*1 recent delegated task · 110 tokens · Cost unknown · Counted separately/)
  const search=box.getByRole('searchbox'),row=box.locator('details:not([hidden])')
  await search.fill('tablet')
  assert.equal(await row.locator('button').count(),0)
  await search.fill('meeting office high')
  assert.equal(await row.count(),1)
  assert.equal(await row.locator('.usage-work').count(),0)
  await row.locator('summary').press('Enter')
  const work=row.locator('.usage-work')
  await work.waitFor()
  assert.match(await work.textContent(),/Delegated task · Office PC.*Codex agent via Studio · Model demo-v3 · Effort high.*Permissions read-only.*From chat · Review meeting/)
  for(const part of [box,section]){
    assert(await part.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.deepEqual(await part.evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
  }
  await row.getByRole('button',{name:'Open parent chat'}).press('Enter')
  assert.deepEqual(await page.evaluate(()=>window.visits),['lead'])
  await search.fill('')
}
async function sessionSearchUI(){
  await page.evaluate(async()=>{
    const {view}=await import('/workspace-view.js')
    window.visits=[]
    const same={id:'private-id',category:'Chat',calls:2,measured:2,input:480,output:20}
    const remote={...same,model:'Another model',here:false}
    const check={...same,id:'check',category:'Provider check',model:'Other model',here:true}
    window.updateSessions=(tokens=1800,deleted=false)=>{
      const own={...same,here:true,input:tokens,model:'Local model',models:[{model:'Ember'},{model:'Local model'}],
        execution:{model:'orbit-v3',effort:'high',permission:'read-only',reported:{model:true}}}
      const rows=tokens===1800?[own,remote,check]:[remote,check,own]
      const titles=[{id:'check',title:'Private unrelated title'}]
      if(!deleted) titles.push({id:same.id,title:'Résumé <b>design</b>'})
      view.sessions(rows,titles,same.id,id=>window.visits.push(id))
    }
    window.updateSessions()
  })
  const box=page.locator('.usage-sessions')
  const search=box.getByRole('searchbox',{name:'Search sessions'})
  const shown=box.locator('details:not([hidden])')
  const open=box.getByRole('button',{name:'Open chat'})
  assert.equal(await search.getAttribute('placeholder'),'Search chats, machines or models')
  assert.equal(await box.locator('details button').count(),1)
  assert.equal(await box.locator('summary b').count(),0)
  assert.doesNotMatch(await box.textContent(),/Private unrelated title|private-id/)
  await search.fill('Ember resume')
  assert.equal(await shown.count(),1)
  assert.equal(await box.getByRole('status').textContent(),'1 of 3 sessions')
  await search.evaluate(el=>el.setSelectionRange(1,5))
  await page.evaluate(()=>window.updateSessions(2100))
  assert.deepEqual(await search.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]),[true,1,5])
  assert.equal(await metric('cost').getAttribute('aria-pressed'),'true')
  assert.equal(await selection(),'2024-02-29')
  await shown.locator('summary').press('Enter')
  await open.focus()
  await page.evaluate(()=>window.updateSessions(1800))
  assert(await open.evaluate(el=>el===document.activeElement))
  assert.equal(await shown.locator('summary').count(),1)
  assert.match(await shown.textContent(),/Résumé <b>design/)
  assert.match(await shown.textContent(),/Last model · orbit-v3 · Effort high \(configured\) · Permissions read-only/)
  assert(await box.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual(await box.evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
  await open.press('Enter')
  assert.deepEqual(await page.evaluate(()=>window.visits),['private-id'])
  await page.evaluate(()=>window.updateSessions(1800,true))
  assert.equal(await shown.count(),0)
  assert.doesNotMatch(await box.textContent(),/Résumé/)
  assert(await search.evaluate(el=>el===document.activeElement))
  assert(await box.getByText('No sessions match this search.').isVisible())
  await search.fill('private-id')
  assert.equal(await shown.count(),0)
  await search.fill('provider check')
  assert.equal(await shown.count(),1)
  await search.fill('another model')
  assert.equal(await shown.count(),1)
  assert.equal(await shown.locator('button').count(),0)
  await box.getByRole('button',{name:'Clear'}).tap()
  assert.equal(await search.inputValue(),'')
  assert.equal(await shown.count(),3)
  assert(await search.evaluate(el=>el===document.activeElement))
}
try{
  await page.goto('https://portal.test/workspace')
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core'))})
  if(!await page.locator('link[href="/usage-chart.css"]').count()) await page.addStyleTag({url:'/usage-chart.css'})
  await page.evaluate(async()=>{
    const {view}=await import('/workspace-view.js')
    const {wakeLuma}=await import('/conductor.js')
    wakeLuma()
    document.getElementById('connect').hidden=true
    document.getElementById('desk').hidden=false
    view.go('usage')
    const session={id:'current',here:true,calls:1,measured:1,input:82,output:18}
    window.paint=(timeline,requests,models)=>view.render({metrics:{timeline,total:{...session,requests,models},sessions:[session]}},{chatId:'current'})
  })
  await render()
  assert.equal(await chart.count(),0)
  const totals=await page.textContent('#usage .stats')
  await render(timeline)
  assert.equal(await page.textContent('#usage .stats'),totals)
  assert.match(await page.textContent('#usage .stats'),/100AI tokens/)
  const models=Array.from({length:17},(_,i)=>({provider:i===16?'openai':'codex',model:'Example-'+i+'x'.repeat(65),
    calls:i+1,measured:i+1,input:195,output:25,external:i+1,unpriced:i+1}))
  await render(timeline,10,models)
  await page.setViewportSize({width:320,height:700})
  const tree=page.locator('[data-key=usage-models]'),providers=tree.locator('details')
  assert.equal(await tree.evaluate(el=>el.open),false)
  await tree.locator(':scope > summary').press('Enter')
  assert.equal(await providers.count(),2)
  const codex=providers.filter({hasText:'Codex CLI'}),itsSummary=codex.locator('summary')
  await itsSummary.press('Enter')
  assert.equal(await codex.locator('li').count(),16)
  assert(await tree.locator('.usage-providers').evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollWidth<=el.clientWidth+1))
  await render(timeline,11,models)
  assert(await codex.evaluate(el=>el.open))
  assert(await itsSummary.evaluate(el=>el===document.activeElement))
  await providers.filter({hasText:'OpenAI'}).locator('summary').press('Enter')
  assert.equal(await codex.evaluate(el=>el.open),false)
  await render(timeline)
  await page.setViewportSize({width:1180,height:850})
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
  await sessionSearchUI()
  await exportsUI()
  await workUsageUI()
  await render({...leap,today:'2024-02-31'})
  assert.equal(await chart.count(),0)
  await render(leap)
  assert.equal(await metric('tokens').getAttribute('aria-pressed'),'true')
  await render()
  assert.equal(await chart.count(),0)
  await chatIndex()
  assert.deepEqual(errors,[])
  assert.equal(await page.evaluate(()=>window.saves.length),5)
  assert.equal(downloads.length,2)
  console.log('PASS Portal daily usage, UTC coverage, scoped CSV downloads, Mac save, cancel and failure, private session search, focus, keyboard, touch, accessibility and legacy fallback.')
}finally{await browser.close()}

// Include the real encrypted state diff and transcript, not just isolated views.
await portalFixture(async({page,hub,web,desk,chatId,turnId,other,open,settled,refresh,chats})=>{
  const latest={calls:1,measured:1,input:122,output:14,cached:40,external:1,cost:0.004,reportedCosts:1,reportedUSD:0.004}
  const current={...latest,calls:2,requests:2,measured:2,input:824,output:76,external:2,cost:0.015,
    sender:web.id,id:chatId,category:'Chat',model:'Claude Code'}
  const otherMachine={...current,sender:desk.id,id:other,input:80000}
  const otherCategory={...current,id:other,category:'Provider check',input:60000}
  hub.data.usage.owner={total:{...current,input:140824},sessions:[otherMachine,otherCategory,current]}
  const turn={chatId,turnId,state:'complete',target:'mac',updatedAt:new Date().toISOString(),usage:latest}
  const state=hub.state.bind(hub)
  hub.state=id=>({...state(id),chatSessions:[turn]})
  const first=crypto.randomUUID()
  await chats.append(chatId,{role:'user',turnId:first,text:'Organize a note',time:10})
  await chats.append(chatId,{role:'assistant',turnId:first,text:'Earlier answer',time:20})
  turn.previousExecutions=[{turnId:first,execution:{model:'before-v1',effort:'low',reported:{model:true}}}]
  await chats.append(chatId,{role:'assistant',turnId,text:'Saved a note'})
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const history=page.locator('#transcript .agent-history-receipt')
  assert.equal(await history.count(),1)
  assert.equal(await history.evaluate(el=>el.nextElementSibling.className),'body')
  assert.equal(await history.locator('summary strong').textContent(),'Agent activity')
  await history.locator('summary').press('Enter')
  assert.deepEqual(await history.locator('dd').allTextContents(),['before-v1','low (configured)','Not reported'])
  const card=page.locator('#conversation-usage')
  const summary=card.locator('summary'),content=card.locator('#conversation-receipt')
  assert.equal(await page.locator('#chat [data-nav=usage]').count(),0)
  await page.fill('#text','Draft')
  await page.keyboard.press('Control+0')
  await summary.press('Enter')
  await page.waitForSelector('#conversation-usage[open] summary:focus')
  assert.match(await summary.innerText(),/This conversation.*Organize a note.*900 tokens · ~\$0\.015/s)
  assert.match(await content.innerText(),/2 calls with provider-reported tokens/)
  assert.deepEqual(await content.locator('dl').first().locator('dd').allTextContents(),['824','76','2','~$0.015'])
  assert.deepEqual(await content.locator('dl').last().locator('dd').allTextContents(),['122','14','1','$0.004'])
  assert.match(await content.innerText(),/Includes \$0\.004 reported by the provider for 1 call.*Latest Chat turn/s)
  assert.doesNotMatch(await content.innerText(),/80,000|60,000|140,824/)
  for(const width of [1140,320]){
    await page.setViewportSize({width,height:700})
    assert(await card.evaluate(el=>[el,...el.querySelectorAll('*')].every(n=>!n.clientWidth || n.scrollWidth<=n.clientWidth+1)))
    assert.deepEqual(await card.evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
  }
  turn.agent={provider:'Model',usage:latest,steps:[],files:[],execution:{model:'sample-v3',effort:'medium',permission:'auto'}}
  Object.assign(current,{missingUsage:1,unpriced:1,measured:1,cost:0.004})
  await refresh()
  assert.match(await summary.innerText(),/900 \+ unknown tokens.*\$0\.004 \+ unknown/)
  assert.match(await content.innerText(),/Latest Agent run/)
  assert.match(await content.innerText(),/Model sample-v3 \(configured\) · Effort medium \(configured\) · Permissions auto/)
  assert.doesNotMatch(await content.innerText(),/Latest Chat turn|~\$0\.004/)
  await page.context().setOffline(true)
  await page.waitForSelector('#usage-sync:visible')
  await page.context().setOffline(false)
  await page.waitForSelector('#usage-sync',{state:'hidden'})
  await page.setViewportSize({width:1140,height:700})
  await open(other)
  assert.equal(await page.textContent('#usage-sum'),'Usage unavailable')
  assert.doesNotMatch(await card.textContent(),/Organize a note|Claude Code|80,000|60,000|\$0\.00/)
  await page.keyboard.press('Control+1')
  const chatsPage=page.locator('#chat-library')
  await chatsPage.getByRole('searchbox',{name:'Search chats'}).fill('Organize')
  assert.equal(await chatsPage.getByRole('listitem').count(),1)
  await chatsPage.getByRole('listitem').getByRole('button',{name:/^Organize a note/}).press('Enter')
  await page.waitForSelector('#text:visible')
  assert.equal(await page.inputValue('#text'),'Draft')
  await page.keyboard.press('Control+,')
  page.once('dialog',d=>d.accept())
  await page.click('#workspace-chat-profile')
  await page.click('#clear-chat')
  await page.locator('#workspace-preferences').waitFor({state:'hidden'})
  await page.waitForSelector('#transcript:empty',{state:'attached'})
  assert.equal(await page.textContent('#usage-sum'),'')
  assert.doesNotMatch(await card.textContent(),/Organize a note|900|Latest Agent/)
  assert(await card.isHidden())
})
console.log('PASS Portal conversation and turn receipts, sender scoping, reported prices, offline, deletion and responsive detail.')

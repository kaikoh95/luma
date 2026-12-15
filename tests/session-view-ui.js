// Offline synthetic snapshots only. No coordinator, tmux, clipboard or account.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='https://sessions.test',errors=[]
const snapshot={checkedAt:'2026-07-09T11:27:40Z',total:3,attached:1}
const sessions=[
  {name:'Café notes',windows:1,attached:true},
  {name:'<img src=x> & sample',windows:2,attached:false},
  {name:'long-session-'.repeat(8),windows:920,attached:false}
]
async function exercise(portal){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    locale:'en-US',timezoneId:'UTC',viewport:{width:1024,height:750}})
  page.setDefaultTimeout(3500)
  page.on('pageerror',e=>errors.push(e.message))
  const styles=portal?['workspace.css']:['app.css','panels.css','appearance.css']
  styles.push('session-view.css')
  await page.route('**/*',r=>{
    const url=new URL(r.request().url()),path=url.pathname.slice(1)
    if(url.origin===origin && r.request().method()==='GET'){
      if(!path) return r.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en"><meta charset="utf-8">
        <title>Sessions</title>${styles.map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')}
        <body><button>Inspect sessions</button></body></html>`})
      if([...styles,'session-view.js','inter.woff2'].includes(path)) return r.fulfill({
        path:fileURLToPath(new URL((path==='workspace.css'?'../site/public/':'../web/')+path,import.meta.url))})
    }
    errors.push('Unexpected network request')
    return r.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {sessionView}=await import('/session-view.js')
    const f=window.f={eligible:true,closed:0,requests:[],pending:[],keys:0}
    document.addEventListener('keydown',()=>f.keys++)
    document.querySelector('button').onclick=()=>{
      f.view=sessionView({
        host:document.body,machine:'Coordinator <script> '+('X'.repeat(29)),
        active:()=>f.eligible,close:()=>{f.closed++;f.view.dispose()},
        load:data=>{
          f.requests.push(data)
          const pending=Promise.withResolvers()
          f.pending.push(pending)
          return pending.promise
        }
      })
    }
  })
  const open=()=>page.getByRole('button',{name:'Inspect sessions'}).click()
  const calls=()=>page.evaluate(()=>f.requests)
  const deliver=data=>page.evaluate(data=>f.pending.shift().resolve(data),data)
  const closed=()=>page.evaluate(()=>f.closed)
  const dialog=page.getByRole('dialog',{name:'tmux sessions'})
  const button=name=>dialog.getByRole('button',{name,exact:true})
  const rows=dialog.getByRole('listitem'),search=dialog.getByRole('searchbox',{name:'Search sessions'})
  const message=()=>dialog.getByRole('status').textContent()
  async function checkLayout(width){
    await page.setViewportSize({width,height:740})
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,!portal && width===320?'dark':'light')
    const issues=await dialog.evaluate(async el=>(await axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}}))
      .violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
    assert.deepEqual(issues,[],(portal?'Portal':'Dashboard')+' · '+width+'px')
    const clipped=await dialog.evaluate(el=>[el,...el.querySelectorAll('*')].filter(node=>node.clientWidth &&
      (node.getBoundingClientRect().right>innerWidth+1 || node.scrollWidth>node.clientWidth+1))
      .map(node=>node.className||node.tagName))
    assert.deepEqual(clipped,[])
  }

  await open()
  assert(await button('Close').evaluate(el=>el===document.activeElement))
  await button('Refresh').evaluate(el=>el.click())
  assert.deepEqual(await calls(),[{countOnly:true}])
  await deliver({...snapshot,sessions}) // Ignore any unexpected names on a counts-only response.
  assert.deepEqual(await dialog.locator('dd').allTextContents(),['3','1','2'])
  assert.equal(await dialog.locator('time').getAttribute('datetime'),snapshot.checkedAt)
  assert.doesNotMatch(await dialog.textContent(),/Café/)
  await checkLayout(320)
  await button('Show names').press('Enter')
  assert.deepEqual(await calls(),[{countOnly:true},{countOnly:false}])
  await deliver({...snapshot,sessions})
  assert.equal(await rows.count(),3)
  assert.match(await rows.first().textContent(),/Café notes1 windowAttached/)
  assert.equal(await dialog.locator('img,script').count(),0)
  assert.match(await rows.nth(1).textContent(),/<img src=x> & sample2 windowsDetached/)
  await checkLayout(1000)
  await checkLayout(320)
  await page.keyboard.press('Tab')
  assert(await search.evaluate(el=>el===document.activeElement))
  await search.fill('CAFE')
  assert.equal(await rows.count(),1)
  await button('Detached').press('Space')
  assert.match(await message(),/No matching/)
  await search.press('Escape')
  assert.equal(await rows.count(),2)
  await button('Attached').click()
  assert.equal(await rows.count(),1)
  await button('All').click()
  assert.equal((await calls()).length,2,'Local controls do not fetch or transmit searches')
  await button('Refresh').click()
  assert.deepEqual((await calls()).at(-1),{countOnly:false})
  const many=Array.from({length:50},(_,i)=>({name:'Sample '+i,windows:i+1,attached:false}))
  await deliver({...snapshot,total:52,attached:0,sessions:many})
  assert.equal(await rows.count(),48)
  assert.match(await message(),/first 48/)
  await checkLayout(320)
  await search.fill('Sample 1')
  await button('Refresh').click()
  await deliver({...snapshot,total:4,partial:true,sessions:many.slice(0,2)})
  assert.equal(await search.inputValue(),'Sample 1')
  assert.match(await message(),/1 of 2 names.*could not be verified/)
  await button('Hide names').click()
  assert.equal(await dialog.locator('li').count(),0)
  assert.equal(await dialog.locator('input').inputValue(),'')
  assert.doesNotMatch(await dialog.textContent(),/Sample 1/)
  await button('Refresh').click()
  assert.deepEqual((await calls()).at(-1),{countOnly:true})
  await deliver(snapshot)
  await button('Show names').click()
  await button('Hide names').click()
  await deliver({...snapshot,sessions})
  assert.equal(await rows.count(),0,'Late reveal cannot restore hidden names')
  await button('Show names').click()
  await page.evaluate(()=>f.pending.shift().reject(Error('private diagnostic')))
  assert.doesNotMatch(await dialog.textContent(),/private diagnostic/)
  assert.match(await message(),/Couldn’t verify/)
  await button('Refresh').click()
  await deliver({...snapshot,total:0,attached:0})
  assert.match(await message(),/No sessions/)
  assert.equal(await button('Show names').count(),0)
  await page.keyboard.press('Escape')
  assert.equal(await closed(),1)
  assert(await page.evaluate(()=>document.activeElement===document.querySelector('button')))
  assert.equal(await page.evaluate(()=>f.keys),0,'Dialog keys must not trigger dashboard shortcuts')

  await open()
  await deliver(snapshot)
  await button('Show names').click()
  await deliver({...snapshot,sessions})
  await search.fill('Café')
  await button('Refresh').click()
  await page.evaluate(()=>{
    f.old=document.querySelector('dialog')
    Object.defineProperty(document,'hidden',{configurable:true,value:true})
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
  })
  await deliver({...snapshot,sessions})
  assert.equal(await closed(),2)
  assert.equal(await page.evaluate(()=>f.old.textContent),'')
  assert.equal(await dialog.count(),0)
  await open()
  await deliver(snapshot)
  await button('Show names').click()
  await page.evaluate(()=>f.eligible=false)
  await deliver({...snapshot,sessions})
  assert.equal(await dialog.count(),0)
  assert.equal(await closed(),3)
  await page.evaluate(()=>f.eligible=true)
  await open()
  await page.evaluate(()=>{f.view.dispose();f.view.dispose()})
  await deliver(snapshot)
  assert.equal(await closed(),3,'Caller disposal does not call back')
  await open()
  await button('Close').click()
  await deliver(snapshot)
  assert.equal(await closed(),4)
  await open()
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  await deliver(snapshot)
  assert.equal(await dialog.count(),0)
  assert.equal(await closed(),5)
  const prior=await calls()
  await page.evaluate(()=>f.eligible=false)
  await open()
  assert.equal(await dialog.count(),0)
  assert.equal(await closed(),6)
  assert.deepEqual(await calls(),prior,'Opening without owner access must not request a snapshot')
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0])
  assert(await page.evaluate(()=>f.requests.every(d=>Object.keys(d).join()==='countOnly')))
  await page.close()
}
try{
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors,[])
  console.log('PASS session view · counts, local filters, partial lists, accessibility, 320px, privacy and stale reads')
}finally{await browser.close()}

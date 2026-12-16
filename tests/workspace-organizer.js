// Owner-only organizer. Isolated temporary coordinator, in-memory store and local browser fixture.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {handleOrganizer} from '../hub/organizer.js'
import {Hub} from '../hub/core.js'

// Native Luma's notebook and timer buttons use Hub.edit(). A web form opened
// before a native removal or another client's edit must not restore that item.
const dir=mkdtempSync(join(tmpdir(),'luma-organizer-'))
try{
  const local=new Hub(dir)
  const member=local.manage({op:'create',name:'Fixture member'}).account
  const browserId=randomUUID(),memberId=randomUUID()
  for(const [id,accountId] of [[browserId,'owner'],[memberId,member.id]]){
    local.data.devices.push({id,accountId,name:'Browser',platform:'web',capabilities:[],
      expiresAt:new Date(Date.now()+3600000).toISOString()})
  }
  const organizer=data=>handleOrganizer(local,browserId,data)
  assert.throws(()=>handleOrganizer(local,memberId,{op:'list',accountId:'owner'}),e=>e.status===403)
  assert.throws(()=>handleOrganizer(local,randomUUID(),{op:'list'}),e=>e.status===401)
  // Built-in local note and timer operations only. No native adapter is provided.
  for(const [action,value] of [['note','Native note'],['timer','60']]){
    await local.runLocal({id:randomUUID(),action,value})
  }
  const entry=organizer({op:'list'})
  assert.equal(entry.notes[0].text,'Native note')
  assert.equal(entry.timers[0].seconds,60)
  for(const kind of ['notes','timers']){
    const {id,version}=entry[kind][0]
    local.edit({kind,id})
    for(const op of ['edit','remove']){
      assert.throws(()=>organizer({op,kind,id,version,text:'Stale text',seconds:300}),e=>e.status===404)
    }
    assert.equal(organizer({op:'list'})[kind].length,0)
  }
  const saved=organizer({op:'create',kind:'notes',text:'Unchanged'}).notes[0]
  local.data.notes[0].text='Updated on coordinator'
  local.save()
  for(const op of ['edit','remove']){
    assert.throws(()=>organizer({op,kind:'notes',id:saved.id,version:saved.version,text:'Obsolete'}),e=>e.status===409)
  }
  const current=organizer({op:'list'}).notes[0]
  organizer({op:'edit',kind:'notes',id:current.id,version:current.version,text:'After refresh'})
  const timer=organizer({op:'create',kind:'timers',seconds:90}).timers[0]
  const restart=organizer({op:'edit',kind:'timers',id:timer.id,version:timer.version,seconds:120}).timers[0]
  assert.throws(()=>organizer({op:'remove',kind:'timers',id:timer.id,version:timer.version}),e=>e.status===404)
  const restored=handleOrganizer(new Hub(dir),browserId,{op:'list'})
  assert.equal(restored.notes[0].text,'After refresh')
  assert.equal(restored.timers.length,1)
  assert.equal(restored.timers[0].id,restart.id)
  local.unpair(browserId)
  assert.throws(()=>organizer({op:'list'}),e=>e.status===401)
}finally{rmSync(dir,{recursive:true,force:true})}

let writes=0
const hub={data:{notes:[],timers:[],profile:{name:'Private profile'},jobs:[{id:'unrelated'}]},
  identity:self=>({id:self==='browser'?'owner':'member'}),save(){writes++}}
const request=data=>handleOrganizer(hub,'browser',data)
for(const op of ['list','create','edit','remove']){
  assert.throws(()=>handleOrganizer(hub,'member',{op,kind:'notes',text:'Member',accountId:'owner'}),e=>e.status===403)
}
for(const bad of [{op:'create',kind:'profile'},{op:'unknown',kind:'notes'},
  {op:'create',kind:'notes',text:' \n'},{op:'create',kind:'notes',text:'x'.repeat(5001)},
  {op:'list',notePage:-5},...[0,-2,86401,0.5,'3'].map(seconds=>({op:'create',kind:'timers',seconds}))]){
  assert.throws(()=>request(bad),e=>e.status===400)
}
assert.equal(writes,0)
const prior=request({op:'create',kind:'notes',text:'First'}).notes[0]
const change={op:'edit',kind:'notes',id:prior.id,version:prior.version,text:'Second'}
const updated=request(change).notes[0]
assert.notEqual(updated.version,prior.version)
assert.throws(()=>request(change),e=>e.status===409)
assert.throws(()=>request({...change,op:'remove'}),e=>e.status===409)
request({...change,op:'remove',version:updated.version})
for(let i=0;i<12;i++) request({op:'create',kind:'notes',text:'Test '+i})
hub.data.notes[0].other='filtered'
const page1=request({op:'list'})
assert.equal(page1.notes.length,10)
assert(!JSON.stringify(page1).includes('filtered'))
assert(!JSON.stringify(page1).includes('Private profile'))
assert.equal(request({op:'list',notePage:1}).notes.length,2)
hub.data.notes=[]

const html=`<!doctype html><html><head><link rel="stylesheet" href="/workspace.css">
<link rel="stylesheet" href="/workspace-organizer.css"><link rel="stylesheet" href="/note-editor.css"><link rel="stylesheet" href="/note-library.css"><link rel="stylesheet" href="/note-recorder.css"></head><body>
<main class="stage"><p id="status"></p><section class="page" id="organizer" hidden></section></main>
<script type="module">
import {organizer} from '/workspace-organizer.js'
const host=document.getElementById('organizer')
const ui=window.ui=organizer({task:(name,data)=>window.fixture(name,data),
  run:async action=>{try{await action()}catch(e){document.getElementById('status').textContent=e.message}},
  status:message=>document.getElementById('status').textContent=message})
ui.render({self:'browser',account:{id:'owner'}})
host.hidden=false
await ui.open()
</script></body></html>`
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({viewport:{width:320,height:595},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(3000)
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!=='https://fixture.test')return route.abort()
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html})
    if(['/sidebar.js','/icons.js','/workflows.js','/diagram.js'].includes(url.pathname) || /^\/note-(?:editor|rich|recorder|source|passages|library|lines)\.(?:js|css)$/.test(url.pathname))
      return route.fulfill({path:fileURLToPath(new URL('../web'+url.pathname,import.meta.url))})
    if(!['workspace.css','workspace-organizer.js','workspace-organizer.css','inter.woff2'].includes(url.pathname.slice(1)))return route.abort()
    return route.fulfill({path:fileURLToPath(new URL('../site/public'+url.pathname,import.meta.url))})
  })
  await page.exposeFunction('fixture',(name,data)=>{
    assert.equal(name,'organizer')
    return request(data)
  })
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const submit=async()=>{
    await page.click('dialog[open] button[type=submit],.note-page .ne-save')
    await page.waitForSelector('dialog[open],.note-page',{state:'detached'})
  }
  await page.goto('https://fixture.test')
  await page.click('#new-note')
  await page.fill('.note-page .ne-rich','<img src=x>\nSample text')
  await submit()
  assert.equal(await page.locator('.org-note').textContent(),'<img src=x>\nSample text')
  assert.equal(await page.locator('#organizer img').count(),0)
  await click('Edit')
  await page.fill('.note-page .ne-rich','Edited note')
  await submit()
  assert.equal(hub.data.notes[0].text,'Edited note')
  await click('Delete')
  await submit()
  assert.equal(hub.data.notes.length,0)
  await click('Timers · 0')
  await page.click('#new-timer')
  await click('5 min')
  await submit()
  const before=hub.data.timers[0]
  assert.equal(before.seconds,300)
  assert.match(await page.locator('.org-timer time').textContent(),/^00:0[45]:\d\d$/)
  await click('Restart')
  await click('15 min')
  assert(await page.evaluate(()=>[...document.querySelectorAll('#organizer, .org-dialog')].every(e=>e.scrollWidth<=e.clientWidth+1)))
  await submit()
  assert.equal(hub.data.timers.length,1)
  assert.notEqual(hub.data.timers[0].id,before.id)
  assert.equal(hub.data.timers[0].seconds,900)
  await click('Stop')
  await submit()
  assert.equal(hub.data.timers.length,0)
  await page.evaluate(()=>window.ui.render({self:'member',account:{id:'other'}}))
  assert(!await page.isVisible('#new-note'))
  assert.match(await page.textContent('#organizer'),/Only the Constellation owner/)
  await page.evaluate(()=>window.ui.reset())
  assert.equal(await page.textContent('#organizer'),'')
  assert.deepEqual(errors,[])
  console.log('Passed isolated organizer ownership, safe rendering, pagination, conflict detection, notes and timer updates.')
}finally{await browser.close()}

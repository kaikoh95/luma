// Offline coordinator only. No filesystem inputs, actions or clipboard access.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'

const origin='http://127.0.0.1:19387',errors=[]
const text='# Summary\n**Tea** & coffee · 東京\n<img src=/trap>\nhttps://example.invalid/'
const file={name:'Review.md',size:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex')}
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const tick=page=>page.clock.runFor(2100)
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:320,height:790}})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)||'index.html'
    if(url.origin!==origin || !/^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.clock.install({time:new Date('2026-01-04T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-01-04T10:00:01Z'))
  await page.addInitScript(({file,text})=>{
    const device={accountId:'owner',name:'Office & Studio',id:'mac',online:true,platform:'macos',shared:false,capabilities:['note']}
    const saved={kind:'file',state:'done',title:'Save text',saved:file.name,sha256:file.sha256}
    const action={kind:'action',state:'done',target:'mac',jobId:'r',title:'Saved a note',detail:'<img src=/trap> Keep this literal'}
    const receipt={provider:'Local',files:[file],steps:[saved,action,{...action,jobId:'f',state:'failed'},
      {...saved,saved:'Not saved.md'},{kind:'browser',title:'Checked page',state:'done',detail:'https://example.invalid/'}]}
    const turn={chatId:'c',turnId:'one',state:'complete',target:'mac',agent:receipt}
    const data={self:'mac',account:{id:'owner',role:'owner'},profile:{},devices:[device],managedDevices:[],accounts:[],
      jobs:[{id:'r',from:'mac',target:'mac',status:'done',action:'note',summary:'Saved a note',
        result:'Attached to History',createdAt:new Date().toISOString()}],
      timers:[],clips:[],goals:[],schedules:[],notes:[],addresses:[],shares:[],chatSessions:[turn],
      pool:{id:'pool',machines:[],offers:[],reserve:{}},agent:{enabled:true,name:'Local',canConfigure:true,tools:[]}}
    const before={turnId:'before',text:'First',reply:'Older version',phase:'complete',received:true,target:'mac',
      agent:{provider:'Local',steps:[saved],files:[file]}}
    localStorage.chats=JSON.stringify([{id:'c',title:'Output review',target:'mac',items:[before,
      {...before,turnId:'one',reply:'**Done** [Not an action](https://example.invalid/)',agent:receipt}]},
      {id:'other',title:'Other chat',items:[{text:'Hi',reply:'Saved an example.md file.'}]}])
    history.replaceState({chat:'c'},'',location.pathname)
    const f=window.fixture={data,turn,posts:[],copied:[]}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>f.copied.push(value)}})
    window.fetch=async(path,options)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'offline'})
      if(path==='/v1/state' && options.method==='GET'){
        if(f.offline) throw Error('Offline')
        return Response.json(data)
      }
      const body=JSON.parse(options.body)
      f.posts.push([path,body])
      if(path==='/v1/agent' && body.op==='read'){
        if(f.delay) await new Promise(resolve=>{f.resume=resolve})
        return Response.json({...file,text:f.bad?text.replace('Tea','Lie'):text})
      }
      throw Error('Unexpected action')
    }
  },{file,text})
  await withKey(page,'offline')
  await page.goto(origin)
  const outputs=page.locator('.chat-outputs'),card=outputs.locator('[data-kind=file]')
  const toggle=card.locator('.output-toggle')
  const saved=card.locator('.output-tag'),action=outputs.locator('[data-kind=action]'),browserCard=outputs.locator('[data-kind=browser]')
  await saved.waitFor()
  assert.equal(await outputs.count(),1)
  assert.equal(await outputs.locator('.chat-output').count(),3)
  assert.equal(await page.locator('.agent-file').count(),1)
  assert.equal(await outputs.locator('.output-tag[aria-expanded=false]').count(),3)
  assert.equal(await outputs.locator('.output-body:visible').count(),0)
  assert(await outputs.evaluate(el=>[...el.querySelectorAll('.output-tag')].every(b=>b.offsetHeight<=46 && b.scrollWidth<=b.clientWidth+1)))
  await action.locator('.output-tag').press('Space')
  assert.match(await action.innerText(),/Office & Studio.*<img src=\/trap>/s)
  await browserCard.locator('.output-tag').press('Enter')
  assert.match(await browserCard.innerText(),/https:\/\/example.invalid/)
  await saved.press('Enter')
  await toggle.waitFor()
  assert.equal(await page.locator('.chat-turn :is(a,img:not(.orb img),script)').count(),0)
  assert.equal(await page.evaluate(()=>fixture.posts.length),0)
  await page.fill('#input','Leave my draft')
  await page.evaluate(()=>document.getElementById('input').setSelectionRange(1,4))
  await toggle.press('Enter')
  await card.locator('.output-text strong').waitFor()
  assert.equal(await card.locator('.output-text strong').textContent(),'Tea')
  assert.equal(await card.locator('.output-text :is(img,a,script)').count(),0)
  assert.deepEqual(await page.evaluate(()=>fixture.posts),[['/v1/agent',{op:'read',chatId:'c',name:file.name}]])
  assert.equal(await page.evaluate(()=>localStorage.chats.includes('coffee')),false)
  assert.ok(await outputs.evaluate(host=>[host,...host.children].every(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1)))
  await page.evaluate(()=>fixture.turn.agent.usage={input:8,output:2,calls:1,measured:1})
  await tick(page)
  await page.locator('.agent-usage').waitFor({state:'attached'})
  assert.ok(await toggle.evaluate(el=>el===document.activeElement && el.ariaExpanded==='true'))
  assert.deepEqual(await page.locator('#input').evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),['Leave my draft',1,4])
  await card.locator('[data-do=agent-copy]').click()
  await page.waitForFunction(()=>fixture.copied.length===1)
  assert.deepEqual(await page.evaluate(()=>fixture.copied),[text])
  await toggle.press('Space')
  await page.evaluate(()=>fixture.bad=true)
  await toggle.press('Enter')
  await card.getByRole('button',{name:'Retry'}).waitFor()
  assert.equal(await card.locator('.output-text').count(),0)
  await page.evaluate(()=>{fixture.bad=false;fixture.delay=true})
  await toggle.press('Enter')
  await page.waitForFunction(()=>fixture.resume)
  await page.evaluate(()=>fixture.offline=true)
  await tick(page)
  assert.equal(await outputs.count(),0)
  await page.evaluate(()=>{fixture.resume();fixture.offline=false;fixture.delay=false})
  await tick(page)
  await saved.waitFor()
  assert(await toggle.isHidden())
  assert.equal(await card.locator('.output-text').count(),0)
  assert.equal(await page.evaluate(()=>fixture.posts.length),4)
  // A live browser result is a shortcut to the existing controls only.
  await page.evaluate(()=>{
    const {turn}=fixture
    turn.turnId='two'
    turn.state='running'
    turn.agent={provider:'Local',steps:turn.agent.steps.slice(-1),
      browserControl:{id:'acdfac45-61b2-4f32-bd0b-56f9ba36ac0d',tab:'b1'}}
  })
  await tick(page)
  const jump=page.getByRole('button',{name:'View tab controls'})
  await outputs.locator('[data-kind=browser]:has(.output-jump:not([hidden])) .output-tag').press('Enter')
  await jump.press('Enter')
  assert.ok(await page.locator('#session-takeover').evaluate(el=>document.activeElement===el))
  assert.equal(await page.evaluate(()=>fixture.posts.length),4)
  await page.evaluate(()=>delete fixture.turn.agent.browserControl)
  await tick(page)
  assert.equal(await jump.count(),0)
  await page.evaluate(()=>fixture.data.account.role='member')
  await tick(page)
  assert.equal(await page.locator('.chat-outputs,.agent-file').count(),0)
  await page.evaluate(()=>{fixture.data.account.role='owner';fixture.data.pool.id='second'})
  await tick(page)
  assert.equal(await outputs.count(),0)
  await page.reload()
  await action.locator('.output-tag').press('Enter')
  await action.getByRole('button',{name:'View in History'}).press('Enter')
  await page.locator('#activity-history [data-job=r]:focus').waitFor()
  assert.equal(await page.evaluate(()=>fixture.posts.length),0)
  assert.deepEqual(errors,[])
  console.log('PASS Desktop Agent results · typed receipts, on-demand verified file, no automatic reads, literal markup, keyboard, 320px, draft, stale and revoked access')
}finally{await browser.close()}

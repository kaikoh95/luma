// Synthetic coordinator receipts and encrypted history. No model, external
// page, device operation, clipboard or real file access.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,web,desk,cloud,chats,chatId,turnId,other,open,settled,refresh,history})=>{
  const file=(name,text)=>({name,size:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex')})
  const content='# Report\n**Only in the preview**\n<img src="https://example.invalid">\n[Open](https://example.invalid)'
  const report=file('Weekly summary.md',content),older=file('Earlier.txt','Older content')
  const {job}=hub.enqueue(web.id,hub.device(desk.id,web.id),'Fixture',{action:'note',summary:'Create a note',value:'Test'})
  await hub.resolve(desk.id,job.id,{status:'running'})
  await hub.resolve(desk.id,job.id,{status:'done',result:'Stored on the desk'})
  await chats.append(chatId,{role:'assistant',turnId,text:'The report is ready. File saved · Earlier.txt'})
  const revision=history().revision,reads=[]
  const saved={state:'done',kind:'file',title:'Save file',saved:report.name,sha256:report.sha256}
  const action={state:'done',kind:'action',title:'Created note',detail:job.result,jobId:job.id,target:job.target}
  const browser={state:'done',kind:'browser',title:'Read page',detail:'<button>Do not run</button>'}
  const steps=[saved,action,browser,{...saved,state:'running',saved:older.name,sha256:older.sha256},
    {...saved,saved:older.name,sha256:'f'.repeat(64)},{...action,target:'mac'}, {...browser,state:'failed'}]
  const turn={chatId,turnId,state:'complete',target:desk.id,updatedAt:new Date().toISOString(),
    agent:{provider:'Fixture model',steps,files:[report,older]}}
  let hold,changed=false,member=false
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  hub.state=id=>{
    const s=state(id)
    if(id===web.id){
      if(member) s.account={...s.account,role:'member'}
      s.agent={...s.agent,enabled:true,canConfigure:true}
      s.chatSessions=[turn]
    }
    return s
  }
  cloud.handle=async(self,request,signal)=>{
    if(request.op!=='agent') return handle(self,request,signal)
    assert.equal(self,web.id)
    reads.push(request.data)
    if(hold){hold.started.resolve();await hold.finish.promise}
    return {...report,text:changed?'Replacement text':content}
  }
  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  const panel=page.locator('#agent-log .chat-outputs')
  const fileCard=panel.locator('[data-kind=file]'),actionCard=panel.locator('[data-kind=action]')
  const button=name=>fileCard.getByRole('button',{name})
  const contents=fileCard.locator('.output-text')
  await fileCard.waitFor()
  assert.deepEqual(await panel.locator('.chat-output').evaluateAll(cards=>cards.map(card=>card.dataset.kind)),
    ['file','action','browser'])
  assert.equal(await panel.locator('.output-tag[aria-expanded=false]').count(),3)
  assert.equal(await panel.locator('.output-body:visible').count(),0)
  await fileCard.locator('.output-tag').press('Space')
  await actionCard.locator('.output-tag').press('Enter')
  await panel.locator('[data-kind=browser] .output-tag').press('Enter')
  assert.match(await fileCard.innerText(),/Weekly summary\.md/)
  assert.match(await actionCard.innerText(),/Desk PC.*Stored on the desk/s)
  assert.match(await panel.locator('[data-kind=browser]').innerText(),/<button>Do not run<\/button>/)
  assert.equal(await panel.locator('a,img,[data-kind=browser] .output-body button').count(),0)
  assert.equal(await page.locator('#agent-log .agent-files button:visible').count(),1)
  assert.equal(await page.locator('#agent-log .agent-files button:visible strong').innerText(),older.name)
  assert.deepEqual(reads,[],'Mounting a receipt never fetches its contents')
  await page.fill('#text','Keep my unsent draft')
  await button('Show contents').press('Enter')
  await contents.waitFor()
  assert.match(await contents.innerText(),/Only in the preview/)
  assert.equal(await contents.locator('a,img,script').count(),0)
  assert.deepEqual(reads,[{op:'read',chatId,name:report.name}])
  await page.evaluate(()=>document.querySelector('#refresh').click())
  await settled()
  assert(await button('Hide contents').evaluate(el=>el===document.activeElement))
  assert(await contents.isVisible())
  assert.equal(reads.length,1)
  for(const width of [1160,320]){
    await page.setViewportSize({width,height:700})
    assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
    assert(await panel.evaluate(el=>[...el.querySelectorAll('.output-tag')].every(b=>b.offsetHeight<=46 && b.scrollWidth<=b.clientWidth+1)))
    assert.deepEqual(await panel.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}
    })).violations.map(v=>v.id)),[])
  }
  await button('Hide contents').click()
  assert.equal(await contents.count(),0)
  await button('Open file').press('Enter')
  await page.waitForSelector('#agent-preview[open]')
  assert.equal(await page.textContent('#agent-text'),content)
  await page.keyboard.press('Escape')
  assert(await button('Open file').evaluate(el=>el===document.activeElement))
  changed=true
  await button('Show contents').click()
  await button('Retry').waitFor()
  assert.equal(await contents.count(),0)
  assert.doesNotMatch(await panel.innerText(),/Replacement text/)
  changed=false
  await page.setViewportSize({width:1160,height:820})
  await actionCard.getByRole('button',{name:'View in History'}).click()
  await page.locator('#jobs article:focus').waitFor()
  assert.equal(await page.locator('#jobs article:focus').getAttribute('data-job'),job.id)
  assert.equal(await panel.count(),0)
  await open(chatId)
  assert.equal(await page.inputValue('#text'),'Keep my unsent draft')
  hold={started:Promise.withResolvers(),finish:Promise.withResolvers()}
  try{
    await fileCard.locator('.output-tag').click()
    await button('Show contents').click()
    await hold.started.promise
    await open(other)
    assert.equal(await panel.count(),0)
  }finally{hold.finish.resolve();hold=null}
  await open(chatId)
  await refresh()
  assert.equal(await contents.count(),0,'A delayed preview cannot follow a chat switch')
  member=true
  await refresh()
  assert.equal(await panel.count(),0)
  member=false
  turn.self='different-sender'
  await refresh()
  assert.equal(await panel.count(),0)
  delete turn.self
  turn.turnId=randomUUID()
  await refresh()
  assert.equal(await panel.count(),0,'No result without its matching conversation receipt')
  turn.turnId=turnId
  await refresh()
  await fileCard.waitFor()
  saved.sha256='0'.repeat(64)
  await refresh()
  assert.equal(await fileCard.count(),0)
  assert.equal(await actionCard.count(),1)
  assert.equal(history().revision,revision)
  assert.equal(reads.length,4)
  assert(!await page.evaluate(()=>[localStorage,sessionStorage,history.state].some(x=>JSON.stringify(x).includes('Only in the preview'))))
})
console.log('Portal Agent outputs passed scoped receipts, explicit verified file reads, keyboard, 320px, History, stale scope and privacy checks.')

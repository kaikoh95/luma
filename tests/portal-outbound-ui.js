// All HTTP requests are intercepted. A temporary coordinator handles the
// encrypted messages. The pending action and PC receipt below are synthetic.
import assert from 'node:assert/strict'
import {createCipheriv,randomBytes,randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {fixture,reading} from './cloud-fixture.js'
import {createChats} from '../site/public/workspace-chat.js'

export async function portalFixture(test){
  const source=await fixture()
  const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  try{
    const {hub}=source,web=await source.pair('owner','web','Inbox'),desk=await source.pair()
    const key=randomBytes(32),iv=randomBytes(12),binding=randomBytes(32).toString('base64url')
    const pool=randomBytes(16).toString('hex'),cipher=createCipheriv('aes-256-gcm',key,iv)
    cipher.setAAD(Buffer.from('luma.workspace.pool.v1|'+site))
    const invite=JSON.stringify({...web.peer,id:web.id,title:'Home'})
    const box=Buffer.concat([iv,cipher.update(invite),cipher.final(),cipher.getAuthTag()]).toString('base64url')
    let history={revision:0,box:null}
    const chats=createChats({pool,key:await crypto.subtle.importKey('raw',key,'AES-GCM',false,['encrypt','decrypt']),
      load:async()=>history,save:async({revision,box})=>(history={revision:revision+1,box})})
    const chatId=randomUUID(),turnId=randomUUID(),other=randomUUID()
    await chats.append(other,{role:'user',text:'Different conversation'})
    await chats.append(chatId,{role:'user',turnId,text:'Organize a note'})
    const errors=[],fixture={drop:()=>false}
    const page=await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:1160,height:820}})
    page.setDefaultTimeout(6000)
    await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname
      const reply=json=>route.fulfill({json})
      if(url.origin===site){
        if(path==='/api/session') return reply({user:{name:'Alex',email:'alex@example.test'},binding,sync:true,
          ...(req.headers()['x-luma-pools']?{poolKey:key.toString('base64url')}:{})})
        if(path==='/api/tasks' && req.headers()['x-luma-binding']===binding){
          const p=req.postDataJSON()
          if(p.op==='pools') return reply({pools:[{id:pool,box,expires:Date.now()+600000}]})
          if(p.op==='transcript' && p.id===pool) return reply(history)
          if(p.op==='saveTranscript' && p.id===pool && history.revision===p.revision){
            history={revision:p.revision+1,box:p.box}
            return reply({revision:history.revision})
          }
          if(p.op==='send' && p.pin===web.peer.pin){
            const result=await source.send(p)
            if(fixture.drop()) return route.abort('connectionreset')
            return reply(result)
          }
        }
        if(['/assist.js','/usage-chart.js','/usage-chart.css','/usage-search.js','/agent-files.js','/agent-routing.js','/agent-routing.css','/session-view.js','/session-view.css','/schedule-time.js',
            '/run-stream.js','/usage-report.js','/table-data.js','/table-preview.js','/table-preview.css','/note-source.css','/note-source.js','/note-passages.js','/note-library.js','/note-library.css','/note-lines.js','/note-recorder.css','/note-editor.css','/note-recorder.js','/note-editor.js','/note-rich.js'].includes(path))
          return route.fulfill({path:'web'+path})
        if(/^\/[a-z0-9.-]+$/.test(path)) return route.fulfill({path:'site/public'+(path==='/workspace'?'/workspace.html':path)})
      }
      errors.push('Unexpected request')
      await route.abort()
    })
    const open=id=>page.locator('#recent-chats [data-chat="'+id+'"]').click()
    const settled=()=>page.waitForSelector('#refresh[aria-busy=false]:enabled')
    const refresh=async()=>{await settled();await page.click('#refresh');await settled()}
    await test({fixture,page,hub,web,desk,cloud:source.cloud,chatId,turnId,other,open,settled,refresh,chats,history:()=>history})
    assert.deepEqual(errors,[])
  }finally{
    await browser.close()
    source.close()
  }
}

if(import.meta.main) await portalFixture(async({fixture,page,hub,web,desk,chatId,turnId,other,open,settled,refresh,history})=>{
  const value='<img src=x alt="literal">\n'+('文'.repeat(850))+'\nLast line'
  const {job}=hub.enqueue(web.id,hub.device(desk.id,web.id),'Fixture',
    {action:'note',summary:'Save a note',value})
  const step={title:'Prepare a note',state:'running',jobId:job.id,target:desk.id}
  const turn={chatId,turnId,state:'running',target:'mac',updatedAt:new Date().toISOString(),
    agent:{provider:'Local',steps:[step],pending:job.id}}
  const state=hub.state.bind(hub),approve=hub.approveOwn.bind(hub)
  const approvals=[]
  let revision='alpha',drop=false
  hub.state=id=>{
    hub.pool.record(desk.id,{...reading,autoRun:true})
    const snapshot=state(id)
    if(id!==web.id) return snapshot
    return {...snapshot,agent:{...snapshot.agent,enabled:true,revision},chatSessions:[turn]}
  }
  hub.approveOwn=(self,id)=>{
    approvals.push([self,id])
    return approve(self,id)
  }
  fixture.drop=()=>{
    if(drop && approvals.length){drop=false;return true}
  }
  await page.goto(site+'/workspace')
  const button=(parent,name)=>parent.getByRole('button',{name,exact:true})
  const card=page.getByRole('group',{name:'Proposed Agent action'})
  const review=page.getByRole('dialog',{name:'Confirm this action'})
  const start=button(card,'Approve this action'),submit=button(review,'Approve & run on Desk PC')
  await settled()
  await open(chatId)
  await page.fill('#text','Draft stays here')
  await page.locator('#text').evaluate(el=>el.setSelectionRange(2,8,'backward'))
  await start.press('Enter')
  await review.locator('h2:focus').waitFor()
  for(const parent of [card,review]){
    assert.deepEqual(await parent.locator('dd').allTextContents(),['Desk PC','Note',value])
    assert.equal(await parent.locator('img').count(),0)
  }
  await page.keyboard.press('Tab')
  assert(await review.locator('pre:focus').count())
  await page.keyboard.press('Escape')
  await review.waitFor({state:'detached'})
  assert(await start.evaluate(el=>el===document.activeElement))
  await open(other)
  assert.equal(await card.count(),0)
  await page.click('#rail [data-nav=activity]')
  await button(page.locator('#jobs'),'Run on Desk PC').click()
  assert.equal(await review.locator('pre').textContent(),value)
  await button(review,'Cancel').click()
  await open(chatId)
  assert.equal(await page.inputValue('#text'),'Draft stays here')
  await page.setViewportSize({width:320,height:660})
  await start.click()
  for(const parent of [card,review])
    assert(await parent.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  assert.deepEqual(await review.evaluate(async el=>(await window.axe.run(el,{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id)),[])
  // Change the coordinator policy and then the destination between review
  // and confirmation. Neither stale approval may be delivered.
  revision='beta'
  await submit.click()
  await review.waitFor({state:'detached'})
  await settled()
  await start.click()
  step.target='mac'
  await submit.click()
  await review.waitFor({state:'detached'})
  await settled()
  assert.deepEqual(approvals,[])
  assert.equal(await card.count(),0)
  step.target=desk.id
  await refresh()
  await start.click()
  drop=true
  await submit.evaluate(el=>{el.click();el.click()})
  await card.getByText('Waiting for the machine’s receipt').waitFor()
  await refresh()
  assert.equal(await card.getByRole('button').count(),0)
  assert.equal(job.status,'pending')
  assert(job.approvedUntil>Date.now())
  await hub.resolve(desk.id,job.id,{status:'running'})
  await refresh()
  await card.getByText('Waiting for the machine’s receipt').waitFor()
  assert.deepEqual(approvals,[[web.id,job.id]])
  assert.equal(await page.inputValue('#text'),'Draft stays here')
  await hub.resolve(desk.id,job.id,{status:'done',result:'Saved on PC'})
  delete turn.agent.pending
  step.state='done'
  step.detail='Saved on PC'
  await refresh()
  assert.equal(await card.count(),0)
  await page.getByText(/Saved on PC/).first().waitFor({state:'attached'})
  assert.equal(history().revision,2,'Action data does not belong in the transcript')
  console.log('Portal sender review passed exact proposal, keyboard, phone, draft, isolation, stale state and one-shot approval checks.')
})

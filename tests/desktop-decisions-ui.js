// Offline desktop, literal synthetic proposals and synthetic receipts only.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'

const origin='http://127.0.0.1:19387',errors=[]
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const exact='\n<strong>Review & decide</strong>\r\n\t'+('🍐'.repeat(25))
const id='acdfac45-61b2-4f32-bd0b-56f9ba36ac0d'
const post=page=>page.evaluate(()=>fixture.posts)
const tick=page=>page.clock.runFor(2100)
async function open(local=false,luma=false){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:320,height:780}})
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)||'index.html'
    if(url.origin!==origin || !/^[a-z.-]+\.(?:html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.clock.install({time:new Date('2026-03-01T10:00:00Z')})
  await page.clock.pauseAt(new Date('2026-03-01T10:00:01Z'))
  await page.addInitScript(({local,id,exact,luma})=>{
    const device={accountId:'owner',name:'Studio',id:'mac',online:true,platform:'macos',shared:false,capabilities:['note','shortcut']}
    const pc={...device,name:'Lab & Office',id:'pc',platform:'windows'}
    const target=local?device:pc
    const job={id,from:'mac',target:target.id,action:'note',summary:'Save a project note',value:exact,
      status:'pending',createdAt:new Date().toISOString(),...(!local?{canReview:true}:{})}
    const turn={luma,chatId:'c',turnId:'one',state:'running',target:target.id,detail:'Review this step',
      agent:{provider:'Orchid',steps:[{title:'Save a note',state:'running',jobId:id,target:target.id}],pending:id,takeoverJob:id}}
    const agent={lumaAgent:luma,enabled:true,provider:'fixture',name:'Orchid',canConfigure:true,runRevision:'config-1',tools:[]}
    const data={self:'mac',account:{id:'owner',role:'owner'},profile:{},devices:[device,pc],managedDevices:[],accounts:[],
      jobs:[job],timers:[],clips:[],goals:[],schedules:[],notes:[],addresses:[],shares:[],agent,chatSessions:[turn],
      pool:{id:'pool',machines:[],offers:[],reserve:{}}}
    localStorage.chats=JSON.stringify([{id:'c',luma,title:'Review',target:target.id,agentMode:true,items:[
      {text:'Prepare a note',turnId:turn.turnId,phase:'running',target:target.id}]},
      {id:'other',title:'Other chat',items:[{text:'Hi',reply:'Hello'}]}])
    history.replaceState({chat:'c'},'',location.pathname)
    const f=window.fixture={data,agent,turn,target,job,posts:[]}
    window.fetch=async(path,options)=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'offline'})
      if(path==='/v1/state' && options.method==='GET'){
        if(f.hold) await new Promise(resolve=>{f.release=resolve})
        if(f.offline) throw Error('Offline')
        return Response.json(data)
      }
      const body=JSON.parse(options.body)
      if(path==='/v1/sessions' && body.op==='status'){
        const session=structuredClone(turn)
        if(session.agent.handoff) Object.assign(session.agent.handoff,{message:'Finish this note yourself',
          action:'Keep passwords off screen.',machineId:job.target,machine:target.name,canRequestScreen:false})
        return Response.json({session})
      }
      f.posts.push([path,body])
      if(f.drop) throw Error('Lost response')
      if(body.op==='takeover'){
        delete turn.agent.pending
        delete turn.agent.takeoverJob
        job.status='cancelled'
        turn.agent.handoff={id:'control',kind:'computer'}
        return Response.json({ok:true})
      }
      if(path.endsWith('/approve')) job.approvedUntil=Date.now()+60000
      else if(path.endsWith('/resolve')) job.status='running'
      return Response.json({job})
    }
  },{local,id,exact,luma})
  await withKey(page,'offline')
  await page.goto(origin)
  await page.locator('#decision-once').waitFor()
  return page
}
try{
  {
    const page=await open(false,true)
    await page.fill('#input','Keep the page draft')
    await page.click('.la-launch')
    const panel=page.locator('#la-panel'),decision=panel.locator('.agent-decision')
    await decision.waitFor()
    assert.equal(await decision.locator('pre').textContent(),exact)
    assert(await panel.locator('.la-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('[id]')].filter(el=>el.id && document.getElementById(el.id)!==el).map(el=>el.id)),[])
    await decision.getByRole('button',{name:'Approve once',exact:true}).click()
    await decision.waitFor({state:'hidden'})
    assert.deepEqual(await post(page),[['/v1/jobs/'+id+'/approve',{}]])
    assert.equal(await page.inputValue('#input'),'Keep the page draft')
    await page.close()
  }
  for(const local of [false,true]){
    const page=await open(local)
    const card=page.locator('#agent-decision'),once=card.getByRole('button',{name:'Approve once',exact:true})
    assert.equal(await card.getByRole('button',{name:'Approve for this chat'}).count(),0)
    await page.fill('#input','Unsent directions')
    await page.evaluate(()=>document.querySelector('#input').setSelectionRange(2,7,'backward'))
    assert.equal(await page.textContent('#decision-value'),exact)
    assert.equal(await page.locator('#decision-value *').count(),0)
    assert.match(await card.innerText(),local?/Orchid.*Studio/s:/Orchid.*Lab & Office/s)
    assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1 &&
      el.getBoundingClientRect().top>=document.getElementById('content').getBoundingClientRect().top-1))
    assert(!await page.evaluate(()=>localStorage.chats.includes('takeoverJob')))
    await card.getByRole('button',{name:'Steer'}).press('Enter')
    assert.deepEqual(await page.evaluate(()=>{
      const input=document.getElementById('input')
      return [document.activeElement===input,input.value,input.selectionStart,input.selectionEnd,input.selectionDirection]
    }),[true,'Unsent directions',2,7,'backward'])
    await card.getByRole('button',{name:'Review',exact:true}).press('Enter')
    assert.equal(await page.textContent('#outbound-value'),exact)
    await page.keyboard.press('Escape')
    assert(await page.locator('#decision-review').evaluate(el=>el===document.activeElement))
    await once.evaluate(el=>el.click())
    assert.deepEqual(await post(page),[])
    await once.press('Enter')
    await once.waitFor({state:'hidden'})
    await tick(page)
    assert.deepEqual(await post(page),local?[[ '/v1/jobs/'+id+'/resolve',{status:'running'}]]:[['/v1/jobs/'+id+'/approve',{}]])
    assert.equal(await page.inputValue('#input'),'Unsent directions')
    await page.close()
  }

  for(const local of [false,true]){
    const page=await open(local)
    const grant=page.locator('#decision-chat')
    await page.evaluate(()=>fixture.job.canApproveChat=true)
    await tick(page)
    assert.equal(await grant.count(),0,'Require a scope description from the coordinator')
    await page.evaluate(()=>fixture.job.approvalScope='Create notes on <Studio>')
    await tick(page)
    await grant.waitFor()
    assert.match(await page.innerText('#decision-scope'),/Create notes on <Studio>/)
    assert(await page.locator('#agent-decision').evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
    await grant.evaluate(el=>el.click())
    assert.deepEqual(await post(page),[])
    await page.evaluate(()=>fixture.job.approvalScope='Create notes on Studio')
    await grant.press('Enter')
    await tick(page)
    assert.deepEqual(await post(page),[],'Changing a grant requires fresh approval')
    if(local){
      await page.click('#decision-review')
      await page.locator('#outbound-chat').press('Space')
    }else await grant.press('Enter')
    await grant.waitFor({state:'hidden'})
    await tick(page)
    assert.deepEqual(await post(page),local?
      [['/v1/jobs/'+id+'/resolve',{status:'running',scope:'chat'}]]:[['/v1/jobs/'+id+'/approve',{scope:'chat'}]])
    await page.close()
  }

  const page=await open()
  for(const change of [
    ()=>fixture.target.online=false,
    ()=>fixture.job.canReview=false,
    ()=>fixture.job.canApprove=false,
    ()=>fixture.target.shared=true,
    ()=>fixture.data.account.role='member',
    ()=>fixture.turn.agent.provider='Other',
    ()=>fixture.turn.target='mac',
    ()=>fixture.job.approvedUntil=Date.now()+10000,
    ()=>fixture.job.status='running',
    ()=>fixture.turn.agent.pending='another',
    ()=>fixture.target.capabilities=[],
    ()=>fixture.turn.self='someone-else'
  ]){
    await page.evaluate(change)
    await page.click('#decision-once')
    await page.locator('#decision-once').waitFor({state:'hidden'})
    assert.deepEqual(await post(page),[])
    await page.reload()
    await page.locator('#decision-once').waitFor()
  }
  for(const mutate of [
    ()=>fixture.job.value='New note',
    ()=>fixture.data.pool.id='different',
    ()=>fixture.agent.runRevision='changed',
    ()=>fixture.target.name='Another desktop'
  ]){
    await page.evaluate(mutate)
    await page.click('#decision-once')
    await tick(page)
    assert.deepEqual(await post(page),[])
  }
  await page.evaluate(()=>fixture.turn.agent.takeoverJob='different')
  await page.click('#decision-takeover')
  await page.locator('#decision-takeover').waitFor({state:'hidden'})
  assert.deepEqual(await post(page),[])
  await page.evaluate(()=>fixture.hold=true)
  await page.click('#decision-once')
  await page.waitForFunction(()=>!!fixture.release)
  await page.evaluate(()=>{document.querySelector('aside [data-do=chats]').click();document.querySelector('.cl-list [data-chat=other]').click();fixture.hold=false;fixture.release()})
  await tick(page)
  assert.deepEqual(await post(page),[])
  await page.close()

  const review=await open(true)
  await review.click('#decision-review')
  await review.evaluate(()=>fixture.agent.runRevision='second')
  await review.click('#outbound-confirm')
  await review.locator('#outbound-confirm:disabled').waitFor()
  assert.deepEqual(await post(review),[])
  await review.keyboard.press('Escape')
  await review.click('#decision-review')
  await review.click('#outbound-confirm')
  await review.locator('#outbound-review').waitFor({state:'detached'})
  assert.deepEqual(await post(review),[['/v1/jobs/'+id+'/resolve',{status:'running'}]])
  await review.close()

  const lost=await open()
  await lost.evaluate(()=>fixture.drop=true)
  await lost.click('#decision-once')
  await lost.locator('#decision-once').waitFor({state:'hidden'})
  await tick(lost)
  assert.equal((await post(lost)).length,1)
  assert(await lost.isVisible('#decision-review'))
  assert(await lost.isHidden('#decision-takeover'))
  await lost.close()

  const manual=await open()
  await manual.clock.resume()
  assert.deepEqual(await manual.evaluate(async()=>(await axe.run('#agent-decision')).violations.map(v=>v.id)),[])
  await manual.locator('#decision-takeover').press('Enter')
  await manual.getByRole('region',{name:'Your turn on Lab & Office'}).waitFor()
  assert(await manual.isHidden('#agent-decision'))
  assert.deepEqual(await post(manual),[['/v1/sessions',{op:'takeover',jobId:id,chatId:'c',turnId:'one'}]])
  assert.deepEqual(errors,[])
  console.log('PASS Agent decisions · exact local and paired approvals, keyboard, narrow layout, steering, stale access, lost receipt and manual takeover')
}finally{await browser.close()}

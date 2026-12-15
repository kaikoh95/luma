// Disposable loopback coordinator and deterministic Agent. No live models, discovery or device actions.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'

const dir=mkdtempSync(join(tmpdir(),'luma-scheduled-ui-'))
let app,browser,mode='hold',override,wrongStatus=false
const requests=[],sessions=[],asks=[],errors=[]
const prompt='Summarize a sample report <b>plain text</b>'
const think=async(input,args,signal)=>{
  if(args[0]==='--check') return {available:true}
  if(args[0]!=='--agent') return {action:'chat',reply:'Ordinary reply'}
  if(mode==='hold' && !signal.aborted) await new Promise(done=>signal.addEventListener('abort',done,{once:true}))
  if(mode==='interrupt') return {tool:'math.calculate',input:'{"expression":"19+23"}'}
  return {tool:'finish',input:'{}',answer:'Verified result from the fixture'}
}
const unexpected=async()=>{errors.push('Unexpected service request');throw Error('Offline fixture')}
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,think,providerKey:null,
    providerFetch:unexpected,sample:()=>({cores:4}),agentOptions:{scanCLI:unexpected,scanApps:unexpected,scanWorkers:unexpected,
      cli:unexpected,worker:unexpected,fetcher:unexpected}})
  const {hub}=app
  hub.data.agentSettings={...hub.agent.settings(),tools:['math.calculate','machines.act']}
  const origin='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:1110,height:800},timezoneId:'Asia/Singapore',reducedMotion:'reduce'})
  page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin){errors.push('Unexpected browser request');return route.abort()}
    if(url.pathname==='/v1/state' && override){
      const customize=override,response=await route.fetch(),json=await response.json()
      customize(json)
      return route.fulfill({response,json})
    }
    if(url.pathname==='/v1/schedules') requests.push(req.postDataJSON())
    if(url.pathname==='/v1/ask') asks.push(req.postDataJSON())
    if(url.pathname==='/v1/sessions'){
      const data=req.postDataJSON()
      sessions.push(data)
      if(wrongStatus && data.op==='status'){
        const response=await route.fetch(),json=await response.json()
        json.session.self='another-sender'
        return route.fulfill({response,json})
      }
    }
    return route.continue()
  })
  const click=action=>page.locator('[data-do="'+action+'"]:visible').first().click()
  const closed=()=>page.locator('#dialog').waitFor({state:'hidden'})
  const stored=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('chats')||'[]'))
  const launch=page.locator('#schedule-agent-launch')
  const consent=page.locator('#schedule-agent-consent'),save=page.locator('#schedule-agent-save')
  const board=page.locator('#schedule-board')
  const fits=()=>page.evaluate(()=>['#dialog[open]','#content'].every(selector=>{
    const el=document.querySelector(selector)
    return !el || el.scrollWidth<=el.clientWidth+1
  }))
  override=s=>{delete s.agent.canSchedule}
  await page.goto(origin+'/schedules#token='+app.token)
  await board.waitFor({state:'attached'})
  assert.equal(await launch.count(),0,'Legacy coordinators cannot schedule an Agent')
  override=s=>{
    s.agent.external=true
    s.agent.tools.push('mcp.abc1234567')
    const d=s.devices[0]
    s.devices.push({...d,name:'Shared machine',id:'shared',shared:true},{...d,name:'Web',platform:'web',id:'browser'},
      {...d,id:'offline',name:'Offline',online:false},{...d,id:'second',name:'Second machine'})
  }
  await page.reload()
  await launch.focus()
  await launch.press('Enter')
  await page.locator('#schedule-task').waitFor()
  assert.deepEqual(await page.locator('#schedule-machine option').evaluateAll(items=>items.map(i=>i.value)),['mac','second'])
  assert.equal(await page.inputValue('#schedule-machine'),'mac')
  assert.match(await page.locator('#schedule-agent').innerText(),/Model-led/)
  assert.match(await page.locator('.schedule-grant').innerText(),/Local connector · abc12345/)
  assert.match(await page.locator('#schedule-disclosure').innerText(),/charges/)
  await page.fill('#schedule-task','Agent: ')
  await consent.check()
  assert(await save.isDisabled())
  await page.fill('#schedule-task',prompt)
  assert(!await consent.isChecked())
  await consent.check()
  assert(await save.isEnabled())
  hub.agent.revision='new-grant'
  await save.click()
  await page.locator('#modal-error').filter({hasText:'settings changed'}).waitFor()
  assert(await save.isDisabled() && !await consent.isChecked())
  assert.equal(requests.length,0)
  await page.keyboard.press('Escape')
  override=null
  await page.reload()
  await launch.click()
  await page.fill('#schedule-task','Agent: '+prompt)
  await page.fill('#schedule-name','Weekly digest')
  await page.selectOption('#schedule-zone','UTC')
  await page.selectOption('#repeat-type','weekly')
  const first=new Date(Date.now()+7*86400000).toISOString().slice(0,10)+'T10:20'
  await page.fill('#first-run',first)
  assert.equal(await page.locator('#schedule-preview tbody tr').count(),3)
  assert.equal(await page.locator('#schedule-preview th').count(),2)
  assert.match(await page.locator('.schedule-grant').innerText(),/Calculator/)
  assert.match(await page.locator('#schedule-disclosure').innerText(),/always require review/)
  assert(await save.isDisabled() && !await consent.isChecked())
  await page.setViewportSize({width:320,height:720})
  assert(await fits())
  await consent.focus()
  await consent.press('Space')
  await save.press('Enter')
  await closed()
  assert.deepEqual(requests,[{op:'createAgent',name:'Weekly digest',prompt,target:'mac',revision:'new-grant',consent:true,
    cadence:'weekly',minutes:0,timeZone:'UTC',firstAt:first+':00.000Z'}])
  const schedule=hub.data.schedules[0]
  assert(!schedule.autoRun && schedule.template.mode==='agent')
  assert.equal(await board.locator('b').count(),0)
  override=s=>Object.assign(s.schedules[0],{waitingForChat:true,nextAt:new Date(Date.now()-30000).toISOString()})
  await page.reload()
  await board.getByText('Due · Waiting for a chat slot').waitFor()
  assert.equal(await board.locator('[data-do=sched-run],[data-do=sched-chat]').count(),0)
  assert.equal(schedule.history.length,0)
  assert(await fits())
  override=null
  await page.reload()
  await click('sched-run')
  await board.locator('[data-do=sched-chat]:visible').waitFor()
  assert(await page.evaluate(()=>document.activeElement.dataset.do==='sched-chat'))
  assert(await fits())
  assert.equal(await board.locator('[data-do=sched-run]').count(),0)
  const original=schedule.history[0]
  assert.deepEqual(await stored(),[])
  assert.equal(sessions.length,0)
  await page.setViewportSize({width:1110,height:800})
  await click('activity')
  const row=page.locator('#work-panel .live-session').filter({hasText:'Weekly digest'})
  await row.waitFor()
  assert.deepEqual(await stored(),[])
  await row.press('Enter')
  await page.locator('#session-bar [data-do=stop-turn]').waitFor()
  assert.equal(await page.locator('.user.bubble').innerText(),prompt)
  assert.equal(await page.locator('.user.bubble b').count(),0)
  assert.equal((await stored())[0].id,original.chatId)
  assert.deepEqual(sessions.filter(r=>r.op==='status'),[{op:'status',turnId:original.id,chatId:original.chatId}])
  await click('stop-turn')
  await page.locator('#session-bar').waitFor({state:'hidden'})
  assert.equal(sessions.filter(r=>r.op==='stop').length,1)
  assert.equal(asks.length,0)

  mode='interrupt'
  await click('schedules')
  await click('sched-run')
  await board.locator('.run-state').filter({hasText:'Ready to continue'}).waitFor()
  const second=schedule.history[0]
  assert.match(await board.locator('.schedule-run').innerText(),/1 step · .*tokens/)
  assert.notEqual(second.chatId,original.chatId)
  assert.equal((await stored()).length,1)
  wrongStatus=true
  await click('sched-chat')
  await page.locator('#toast').filter({hasText:'no longer available'}).waitFor()
  assert.equal((await stored()).length,1)
  wrongStatus=false
  await click('sched-chat')
  await click('continue-agent')
  await page.fill('#resume-prompt','Finish the sample')
  assert.equal(asks.length,0)
  mode='finish'
  await page.click('#resume-send')
  await page.locator('.answer').filter({hasText:'Verified result from the fixture'}).waitFor()
  assert.equal(asks.length,1)
  assert.equal(asks[0].resumeTurnId,second.id)
  assert.equal(asks[0].chatId,second.chatId)
  await click('schedules')
  await click('sched-chat')
  assert.deepEqual(await page.locator('.user.bubble').allInnerTexts(),[prompt,'Finish the sample'])
  assert.equal(asks.length,1)
  await click('schedules')
  await click('sched-pause')
  await board.getByText('Paused',{exact:true}).first().waitFor()
  schedule.needsConsent=true
  await page.reload()
  await board.locator('.schedule-warning').waitFor()
  assert.equal(await board.locator('[data-do=sched-run],[data-do=sched-resume]').count(),0)
  await click('sched-edit')
  assert(await page.locator('#schedule-task').evaluate(el=>el.readOnly))
  assert.equal(await page.inputValue('#schedule-task'),prompt)
  assert(await page.isDisabled('#schedule-machine'))
  assert(!await consent.isChecked())
  await page.fill('#schedule-name','Renamed digest')
  await consent.check()
  await save.click()
  await closed()
  const change=requests.at(-1)
  assert(change.op==='edit' && change.id===schedule.id && change.consent && change.revision==='new-grant')
  assert(!('target' in change || 'prompt' in change || 'autoRun' in change))
  assert.equal(schedule.status,'paused')
  await click('sched-resume')
  await board.getByText('Active',{exact:true}).waitFor()
  assert.equal(schedule.history.length,2)
  override=s=>{s.agent.enabled=false}
  await page.reload()
  await board.locator('.schedule-warning').waitFor()
  assert.equal(await launch.count(),0)
  assert.equal(await board.locator('[data-do=sched-run]').count(),0)
  await board.locator('summary').click()
  await board.locator('#history-chat-'+original.id).click()
  assert.equal(await page.locator('.user.bubble').innerText(),prompt)
  override=s=>{s.account.id='another'}
  await page.goto(origin+'/schedules')
  await board.waitFor({state:'attached'})
  assert.equal(await launch.count(),0)
  assert.equal(await board.locator('article').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS Desktop Agent schedules · owner, fresh consent, compact layout, timing, isolated chat, Stop, Continue and history')
}finally{
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}

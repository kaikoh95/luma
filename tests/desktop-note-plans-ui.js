// Real desktop assets, entirely offline. The synthetic API rejects unplanned operations.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='http://127.0.0.1:19384',errors=[]
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    timezoneId:'UTC',viewport:{width:1080,height:760}})
  page.setDefaultTimeout(5000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const name=url.pathname==='/notes'?'index.html':url.pathname.slice(1)
    if(url.origin!==origin || route.request().method()!=='GET' || !/^[a-z.-]+\.(html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.addInitScript(()=>{
    sessionStorage.setItem('luma','synthetic')
    const note={id:'n1',version:'v1',createdAt:'2026-08-31T12:00:00Z',
      text:['Private minutes #work','[ ] First task','- [X] Complete','~~~','[ ] Sample','~~~','* [ ] Meet Robin','Internal detail'].join('\r\n')}
    const machine={name:'This Mac',id:'mac',platform:'macos',online:true,accountId:'owner',shared:false,capabilities:['note']}
    const state={self:'mac',account:{id:'owner',role:'owner',name:'Ada'},accounts:[],profile:{intelligence:true},
      canThink:true,devices:[machine,{...machine,id:'second',name:'Second machine'}],managedDevices:[],addresses:[],
      shares:[],clips:[],notes:[note],jobs:[],goals:[],schedules:[],chatSessions:[],timers:[],
      pool:{id:'original',coordinatorId:'mac',offers:[],reserve:{},machines:[{id:'mac',coordinator:true,status:'unknown'}]},
      agent:{name:'Test provider',enabled:true,external:true,tools:['math.calculate'],maxSteps:6,
        revision:'original-grant',canConfigure:true,canSchedule:false}}
    const f=window.fixture={state,checks:[],writes:[],unexpected:[]}
    const unexpected=key=>{f.unexpected.push(key);throw Error('Unexpected operation')}
    Object.defineProperty(navigator,'clipboard',{value:{readText:()=>unexpected('read'),writeText:()=>unexpected('write')}})
    window.fetch=async(path,{method,signal,body})=>{
      if(path==='/v1/state' && method==='GET') return f.offline?Response.json({error:'Offline'},{status:503}):Response.json(state)
      const data=JSON.parse(body||'{}')
      if(path==='/v1/organizer' && method==='POST'){
        if(data.op==='list') return Response.json({...data,libraryV1:true,notes:[note],pageSize:10,noteCount:1,
          totalNotes:1,pinnedCount:0,openTaskCount:2})
        if(data.op!=='draft') return unexpected(data.op)
        f.checks.push(data)
        const result={note:{id:note.id,version:note.version},openLine:data.checkLine}
        if(f.hold) return new Promise(resolve=>{f.pending={signal,release:()=>resolve(Response.json(result))}})
        if(f.status) return Response.json({error:'Validation failed'},{status:f.status})
        return Response.json(f.answer||result)
      }
      if(f.allow===path && method==='POST'){
        f.allow=null
        f.writes.push({path,data})
        return Response.json({goal:{id:'g1'}})
      }
      return unexpected(path)
    }
  })
  const tick=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const refresh=async()=>{await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await tick()}
  const navigate=async screen=>{await page.evaluate(screen=>window.lumaNavigate(screen),screen);await tick()}
  const calls=()=>page.evaluate(()=>({checks:fixture.checks,writes:fixture.writes,unexpected:fixture.unexpected}))
  const plan=page.getByRole('group',{name:'Plan a task'})
  const task=plan.getByRole('textbox',{name:'Task text'})
  const goal=plan.getByRole('button',{name:'Review goal'})
  const schedule=plan.getByRole('button',{name:'Schedule Agent task'})
  const open=async()=>{
    await page.getByRole('button',{name:'Plan a task'}).click()
    await plan.waitFor()
  }
  const modal=page.locator('#dialog')
  const check={op:'draft',id:'n1',version:'v1',checkLine:6}
  const edited='Note review <draft> & confirm'
  await page.goto(origin+'/notes')
  await open()
  assert.equal(await schedule.count(),0)
  const selector=plan.getByRole('combobox',{name:'Open task'})
  assert.deepEqual(await selector.locator('option').evaluateAll(rows=>rows.map(r=>r.value)),['1','6'])
  await selector.selectOption('6')
  assert.equal(await task.inputValue(),'Meet Robin')
  await task.fill(edited)
  assert.deepEqual(await calls(),{checks:[],writes:[],unexpected:[]})
  await goal.press('Enter')
  await page.locator('#brief').waitFor()
  assert.equal(await page.inputValue('#brief'),edited)
  assert.equal(await page.inputValue('#mode'),'routine')
  assert.equal(await page.inputValue('#goal-device'),'mac')
  assert.doesNotMatch(await modal.innerHTML(),/Private minutes|Internal detail|First task|Meet Robin/)
  assert.deepEqual(await calls(),{checks:[check],writes:[],unexpected:[]})
  await page.fill('#brief',edited+' today')
  await page.evaluate(()=>fixture.allow='/v1/goals')
  await modal.getByRole('button',{name:'Preview steps'}).click()
  await page.locator('main[data-page=goals]').waitFor()
  assert.deepEqual((await calls()).writes,[{path:'/v1/goals',data:{op:'create',mode:'routine',target:'mac',brief:edited+' today'}}])

  // A compact proof and an older full draft both require the exact source version and open line.
  await navigate('notes')
  await open()
  const assertRejected=async(answer,pattern)=>{
    await page.evaluate(answer=>Object.assign(fixture,answer),answer)
    await goal.click()
    await tick()
    assert(!await modal.isVisible())
    assert.match(await plan.innerText(),pattern)
    await page.evaluate(()=>{fixture.answer=null;fixture.status=0})
  }
  await assertRejected({status:409},/changed/)
  await assertRejected({answer:{note:{id:'n1',version:'old'},openLine:1}},/changed/)
  await assertRejected({answer:{note:{id:'n1',version:'v1'},openLine:2}},/changed/)
  await assertRejected({answer:{note:{id:'n1',version:'v1',text:'[x] First task'}}},/changed/)
  await assertRejected({status:403},/owner/)
  await page.evaluate(()=>fixture.answer={note:fixture.state.notes[0]})
  await goal.click()
  assert.equal(await page.inputValue('#brief'),'First task')
  await page.keyboard.press('Escape')
  await page.locator('#brief').waitFor({state:'detached'})
  assert(await page.getByRole('button',{name:'Plan a task'}).evaluate(node=>document.activeElement===node))
  await page.evaluate(()=>{fixture.answer=null;fixture.state.agent.canSchedule=true})
  await refresh()
  await open()
  await task.fill(edited)
  await schedule.click()
  await page.locator('#schedule-task').waitFor()
  assert.equal(await page.inputValue('#schedule-task'),edited)
  assert.equal(await page.inputValue('#schedule-machine'),'mac')
  assert.match(await modal.innerText(),/charges/)
  assert.doesNotMatch(await modal.innerHTML(),/Private minutes|Internal detail|First task|Meet Robin/)
  const consent=page.locator('#schedule-agent-consent'),save=page.locator('#schedule-agent-save')
  assert(!await consent.isChecked() && await save.isDisabled())
  await consent.check()
  assert(await save.isEnabled())
  await page.selectOption('#schedule-machine','second')
  assert(!await consent.isChecked() && await save.isDisabled())
  await consent.check()
  await page.evaluate(()=>fixture.state.agent.revision='changed-grant')
  await save.click()
  await modal.getByText(/Agent settings changed/).waitFor()
  assert(!await consent.isChecked() && await save.isDisabled())
  assert.equal((await calls()).writes.length,1)
  await page.keyboard.press('Escape')

  // Neither a cancelled handoff nor a revoked grant can open a form after a delayed check.
  const release=async()=>{
    assert(await page.evaluate(()=>fixture.pending.signal.aborted))
    await page.evaluate(()=>{fixture.pending.release();fixture.hold=false;delete fixture.pending})
    await tick()
    assert(!await modal.isVisible())
  }
  await open()
  await page.evaluate(()=>fixture.hold=true)
  await schedule.click()
  await page.evaluate(()=>fixture.state.agent.canSchedule=false)
  await refresh()
  await release()
  assert.equal(await schedule.count(),0)
  await page.evaluate(()=>fixture.hold=true)
  await goal.click()
  await plan.getByRole('button',{name:'Cancel'}).click()
  await release()
  await open()
  await page.evaluate(()=>fixture.hold=true)
  await goal.click()
  await page.evaluate(()=>fixture.state.pool.id='replacement')
  await refresh()
  await release()
  await open()
  await page.evaluate(()=>fixture.offline=true)
  await refresh()
  await assertRejected({},/Reconnect/)
  assert.deepEqual((await calls()).unexpected,[])
  assert.equal((await calls()).writes.length,1)
  // An explicit save goes through the original schedule form with a fresh grant.
  await page.evaluate(()=>{fixture.offline=false;fixture.state.agent.canSchedule=true})
  await refresh()
  await task.fill(edited)
  await schedule.click()
  await page.locator('#schedule-task').waitFor()
  const prompt=edited+' tomorrow'
  await page.fill('#schedule-task',prompt)
  await page.selectOption('#schedule-machine','second')
  const firstAt=new Date(await page.inputValue('#first-run')+'Z').toISOString()
  await consent.check()
  await page.evaluate(()=>fixture.allow='/v1/schedules')
  await save.click()
  await page.locator('main[data-page=schedules]').waitFor()
  const final=await calls()
  assert.equal(final.writes.length,2)
  assert.deepEqual(final.writes[1],{path:'/v1/schedules',data:{op:'createAgent',prompt,name:prompt,
    target:'second',firstAt,timeZone:'UTC',cadence:'once',minutes:0,revision:'changed-grant',consent:true}})
  assert.deepEqual(final.unexpected,[])
  assert(!await page.evaluate(()=>/Private minutes|Note review|Meet Robin/.test(JSON.stringify([localStorage,sessionStorage]))))
  assert.deepEqual(errors,[])
  console.log('Desktop checklist plans passed explicit review, version and line checks, consent, cancellation and scope isolation.')
}finally{await browser.close()}

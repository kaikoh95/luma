// Synthetic owner session and coordinator. The fixture intercepts every request.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {Problem} from '../hub/core.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,history,settled,refresh})=>{
  const privateText='Private context 3384',selected='Prepare the route',edited='Review <img src=x> at noon'
  const note={id:randomUUID(),createdAt:new Date().toISOString(),
    text:[privateText,'- [x] Completed','- [ ] First step','* [ ] '+selected,'~~~','- [ ] Code','~~~'].join('\r\n')}
  hub.data.notes.push(note)
  const original=structuredClone(note),revision=history().revision
  const settings={name:'Example provider',provider:'current',enabled:true,external:true,tools:['files.read'],
    canConfigure:true,canSchedule:true,revision:randomUUID(),autoSteps:true}
  hub.agent.state=()=>({...settings})
  const handle=cloud.handle.bind(cloud),requests=[],proofs=[]
  let mode='normal',started,release
  cloud.handle=async(self,request,signal)=>{
    const {op,data}=request
    if(op!=='state') requests.push({op,data:structuredClone(data)})
    if(op==='agent' && data.op==='goalProviders') return {providers:[{id:settings.provider,name:settings.name,external:true}],
      defaultProvider:settings.provider,revision:settings.revision}
    if(op!=='organizer' || data.op!=='draft') return handle(self,request,signal)
    if(mode==='deny') throw new Problem(403,'Only the owner can review a task.')
    if(mode==='legacy' || mode==='wrong-body'){
      const reply=await handle(self,{op,data:{op:'draft',id:data.id}},signal)
      if(mode==='wrong-body') reply.note.text='- [x] Changed'
      return reply
    }
    const result=await handle(self,request,signal)
    proofs.push(structuredClone(result))
    if(mode==='wrong-line') result.openLine=0
    if(mode==='wrong-id') result.note.id=randomUUID()
    if(mode==='hold'){
      started.resolve()
      await release.promise
    }
    return result
  }
  const host=page.locator('#organizer'),card=host.locator('.nl-card')
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const plan=button(card,'Plan a task')
  const panel=card.getByRole('group',{name:'Plan a task'})
  const pick=panel.getByLabel('Open task'),draft=panel.getByLabel('Task text')
  const goal=button(panel,'Review goal'),schedule=button(panel,'Schedule Agent task')
  const form=page.locator('dialog.auto-dialog[open]')
  const launch=async()=>{
    await plan.click()
    await pick.selectOption('3')
    assert.equal(await draft.inputValue(),selected)
    await draft.fill('  '+edited+'  ')
  }
  const noEffects=()=>{
    assert.deepEqual(hub.data.notes,[original])
    assert.equal(history().revision,revision)
    assert.deepEqual([hub.data.goals.length,hub.data.schedules.length,hub.data.jobs.length],[0,0,0])
    assert.ok(requests.every(({op,data})=>op==='organizer' && ['list','draft'].includes(data.op) ||
      op==='agent' && data.op==='goalProviders' && data.target==='mac' && Object.keys(data).length===2))
    for(const value of [privateText,selected,edited]) assert(!JSON.stringify(requests).includes(value))
  }
  await page.goto(site+'/workspace#organizer')
  await settled()
  await launch()
  assert.deepEqual(await pick.locator('option').evaluateAll(list=>list.map(item=>item.value)),['2','3'])
  assert(!requests.some(row=>row.data.op==='draft'))
  const identity={id:note.id,version:await card.getAttribute('data-version')}
  await goal.evaluate(button=>{button.click();button.click()})
  await form.locator('#goal-brief:focus').waitFor()
  assert.equal(await form.locator('#goal-brief').inputValue(),edited)
  assert.equal(await form.locator('#goal-mode').count(),0)
  await form.locator('#goal-provider:enabled').waitFor()
  assert.equal(await form.locator('#goal-provider').inputValue(),'')
  assert(await button(form,'Start goal').isEnabled())
  assert.equal(await form.locator('img').count(),0)
  assert.deepEqual(requests.filter(r=>r.data.op==='draft'),[{op:'organizer',data:{op:'draft',...identity,checkLine:3}}])
  assert.deepEqual(proofs,[{note:identity,openLine:3}])
  await form.locator('#goal-brief').fill('Edit the steps before reviewing')
  await page.keyboard.press('Escape')
  await form.waitFor({state:'hidden'})
  assert(await plan.evaluate(el=>el===document.activeElement))
  assert(await host.isVisible())
  noEffects()

  // Older coordinators return the full immutable snapshot for the same ID.
  mode='legacy'
  await page.setViewportSize({width:320,height:680})
  await launch()
  await schedule.press('Enter')
  await form.locator('#schedule-prompt:focus').waitFor()
  assert.equal(await form.locator('#schedule-prompt').inputValue(),edited)
  assert.equal(await form.locator('#schedule-name').inputValue(),'')
  assert.equal(await form.locator('#schedule-repeat').inputValue(),'once')
  assert.match(await form.innerText(),/Example provider[\s\S]*Charges/)
  assert(await form.evaluate(node=>node.scrollWidth<=node.clientWidth+1))
  assert.equal(await form.getByRole('checkbox').count(),0)
  assert(await button(form,'Create schedule').isEnabled())
  await form.locator('#schedule-prompt').fill('Change the task')
  await button(form,'Close').click()
  await form.waitFor({state:'hidden'})
  noEffects()
  assert(!await page.evaluate(value=>JSON.stringify([sessionStorage,localStorage]).includes(value),edited))

  // A changed scheduler policy must also affect a picker already on screen.
  await launch()
  settings.canSchedule=false
  await refresh()
  await schedule.waitFor({state:'hidden'})
  assert(await goal.isVisible())
  settings.canSchedule=true
  await refresh()
  await schedule.waitFor()
  for(const [reply,pattern] of [['wrong-line',/changed/],['wrong-id',/changed/],['wrong-body',/changed/],['deny',/Only the owner/]]){
    mode=reply
    await goal.click()
    await panel.getByRole('status').filter({hasText:pattern}).waitFor()
    assert.equal(await form.count(),0)
    assert.equal((await draft.inputValue()).trim(),edited)
  }
  mode='normal'
  note.text=note.text.replace('* [ ]','* [x]')
  await schedule.click()
  await panel.getByRole('status').filter({hasText:/note changed/i}).waitFor()
  assert.equal(await form.count(),0)
  note.text=original.text
  noEffects()

  // Cancellation, navigation or losing the workspace during a read cannot
  // produce a late dialog or send the draft anywhere.
  for(const action of ['cancel','leave','signout']){
    mode='hold'
    started=Promise.withResolvers()
    release=Promise.withResolvers()
    try{
      await goal.click()
      const timer=setTimeout(()=>started.reject(Error('Expected one note validation request.')),5000)
      try{await started.promise}finally{clearTimeout(timer)}
      if(action==='cancel') await button(panel,'Cancel').click()
      if(action==='leave') await page.evaluate(()=>{location.hash='activity'})
      if(action==='signout'){
        await page.route(site+'/',route=>route.fulfill({contentType:'text/html',body:'<main>Signed out</main>'}))
        await page.route('**/api/session',route=>route.fulfill({
          json:route.request().method()==='DELETE'?{ok:true}:{user:null}
        }))
        if(!await page.isVisible('#account-button')) await page.click('#sidebar-toggle')
        await page.click('#account-button')
        await page.click('#signout')
      }
      if(action==='cancel') await panel.waitFor({state:'hidden'})
      else await host.waitFor({state:'hidden'})
    }finally{release.resolve()}
    mode='normal'
    if(action!=='signout'){
      await settled()
      if(action==='leave'){
        await page.evaluate(()=>{location.hash='organizer'})
        await host.locator('.nl-results[aria-busy=false]').waitFor()
        assert.equal((await draft.inputValue()).trim(),edited)
      }else await launch()
    }else{
      await page.waitForURL(site+'/')
      await page.getByText('Signed out',{exact:true}).waitFor()
    }
    assert.equal(await form.count(),0)
    noEffects()
  }
})
console.log('PASS Portal note plans · exact open task, goal and schedule review, privacy, legacy, cancellation, access and 320px')

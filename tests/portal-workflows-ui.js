// Use the portal's encrypted task relay, real coordinator and session history.
// portalFixture intercepts all requests. The model finishes without any tools.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,web,chatId,open,settled,refresh,history,chats})=>{
  const calls=[]
  const none=async()=>[]
  Object.assign(hub.agent,{scanCLI:none,scanApps:none,scanWorkers:none,scanInstalled:none})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
  hub.ai.agentModel=()=>({provider:'ollama',name:'Fixture model',enabled:true,local:true})
  hub.ai.agentCompletion=async(_,input,signal,self)=>{
    calls.push({self,goal:JSON.parse(input.user).goal})
    return {text:JSON.stringify({tool:'finish',input:{},answer:'Review complete '+calls.length+'.'}),usage:{input:11,output:4}}
  }
  hub.data.agentSettings={...hub.agent.settings(),startInAgent:false}
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const nav=async route=>{await settled();await page.click('#rail [data-nav='+route+']')}
  const library=page.locator('#workflows'),card=library.locator('article')
  const editor=page.locator('dialog.wf-edit[open]'),dialog=page.locator('dialog.auto-dialog[open]')
  const goalCard=page.locator('#goals article.auto-card'),scheduleCard=page.locator('#schedules article.auto-card')
  const composer=page.locator('#text'),draft='Keep this unsent message.'
  const mobile=async scope=>{
    assert(await scope.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
    assert.deepEqual(await scope.evaluate(async el=>(await window.axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>v.id)),[])
  }
  async function save(name,prompt){
    await editor.getByLabel('Name (optional)').fill(name)
    await editor.getByLabel('Instructions').fill(prompt)
    await button(editor,'Save').evaluate(el=>{el.click();el.click()})
    await editor.waitFor({state:'detached'})
    await card.getByRole('heading',{name,exact:true}).waitFor()
    await settled()
    assert.equal(hub.data.workflows.length,1)
    const [saved]=hub.data.workflows
    assert.equal(saved.prompt,prompt)
    return saved
  }

  await page.goto(site+'/workspace')
  await settled()
  await open(chatId)
  await composer.fill(draft)
  await nav('workflows')
  await page.setViewportSize({width:320,height:680})
  await button(library,'New workflow').press('Enter')
  await page.getByRole('button',{name:'Instructions only',exact:true}).click()
  await editor.locator('textarea:focus').waitFor()
  await editor.getByLabel('Instructions').fill('Keep this draft')
  await page.keyboard.press('Escape')
  await editor.waitFor({state:'detached'})
  await button(library,'New workflow').press('Enter')
  assert.equal(await editor.getByLabel('Instructions').inputValue(),'Keep this draft')
  // Reopen in the same turn, before the old dialog dispatches close.
  await editor.evaluate(dialog=>{
    dialog.requestClose()
    document.querySelector('#workflows .wf-library button').click()
  })
  assert.equal(await editor.getByLabel('Instructions').inputValue(),'Keep this draft')
  await mobile(editor)
  const original=await save('First version','Check the weekly brief.')
  await button(card,'Edit').click()
  assert.equal(await editor.getByLabel('Instructions').inputValue(),original.prompt)
  await editor.getByLabel('Instructions').fill('Unsent changes')
  await page.keyboard.press('Escape')
  await editor.waitFor({state:'detached'})
  await web.call('goals',{op:'saveWorkflow',...original,prompt:'Changed on another computer.'})
  await refresh()
  await button(card,'Edit').click()
  assert.equal(await editor.getByLabel('Instructions').inputValue(),'Changed on another computer.')
  const workflow=await save('Weekly review','Review the <b>sample</b> brief.\nList open questions.')
  assert.equal(workflow.id,original.id)
  assert.notEqual(workflow.version,original.version)
  await card.locator('summary').click()
  assert.equal(await card.locator('details p').innerText(),workflow.prompt)
  assert.equal(await card.locator('details b').count(),0)
  await mobile(library)

  // The new goal gets its own editable copy. Merely opening it costs no calls.
  await button(card,'New goal').press('Enter')
  const brief=dialog.locator('#goal-brief')
  await dialog.locator('#goal-brief:focus').waitFor()
  assert.equal(await brief.inputValue(),workflow.prompt)
  assert.equal(await dialog.locator('#goal-device').inputValue(),'mac')
  // A weekday in an explicitly started goal must not turn it into a schedule draft.
  const goalText=workflow.prompt+'\n\nFocus on Monday.'
  await brief.fill(goalText)
  await mobile(dialog)
  assert.equal(history().revision,2)
  assert.deepEqual(calls,[])
  assert.deepEqual(hub.data.goals,[])
  await button(dialog,'Start goal').press('Enter')
  await goalCard.waitFor()
  await page.setViewportSize({width:1160,height:820})
  await refresh()
  await goalCard.getByText('Complete',{exact:true}).waitFor()
  const [goal]=hub.data.goals
  assert.equal(goal.owner,web.id)
  assert.notEqual(goal.chatId,chatId)
  assert.equal(goal.brief,goalText)
  assert.equal(goal.state,'complete')
  assert.deepEqual(calls,[{self:web.id,goal:goalText}])
  await button(goalCard,'View chat').click()
  await page.locator('#transcript .assistant .body').filter({hasText:'Review complete 1.'}).waitFor()
  await settled()
  await chats.refresh()
  assert.deepEqual(chats.messages(goal.chatId).map(m=>m.text),[goalText,'Review complete 1.'])
  await open(chatId)
  assert.equal(await composer.inputValue(),draft)

  await nav('workflows')
  await button(card,'Schedule').click()
  const prompt=dialog.locator('#schedule-prompt')
  assert.equal(await prompt.inputValue(),workflow.prompt)
  const picker=dialog.getByLabel('Add workflow')
  await prompt.fill('x'.repeat(2000))
  await picker.selectOption('0')
  assert.match(await dialog.locator('.wf-picker [role=status]').innerText(),/Shorten/)
  assert.equal(await prompt.inputValue(),'x'.repeat(2000))
  await prompt.fill('Focus on Friday.')
  await picker.selectOption('0')
  const scheduled=workflow.prompt+'\n\nFocus on Friday.'
  assert.equal(await prompt.inputValue(),scheduled)
  await dialog.locator('#schedule-name').fill('Friday review')
  const date=new Date(Date.now()+7*86400000).toISOString().slice(0,10)
  await dialog.locator('#schedule-date').fill(date)
  await dialog.locator('#schedule-time').fill('09:30')
  await dialog.locator('#schedule-zone').selectOption('UTC')
  await dialog.locator('#schedule-repeat').selectOption('weekly')
  assert.deepEqual(hub.data.schedules,[])
  await button(dialog,'Create schedule').click()
  await scheduleCard.waitFor()
  await settled()
  const [schedule]=hub.data.schedules
  assert.equal(schedule.owner,web.id)
  assert.equal(schedule.template.brief,scheduled)
  assert.equal(schedule.cadence,'weekly')
  assert.equal(schedule.nextAt,date+'T09:30:00.000Z')
  assert.deepEqual(schedule.history,[])

  // Editing and later deleting the source must leave both copies intact.
  await nav('workflows')
  await button(card,'Edit').click()
  const revised=await save('New review','Summarize the revised brief.')
  await button(card,'Use in chat').click()
  await composer.waitFor()
  assert.equal(await composer.inputValue(),revised.prompt)
  assert.equal(await page.locator('#agent-mode').count(),0)
  assert.equal(calls.length,1)
  const message=revised.prompt+' Include one question.'
  await composer.fill(message)
  await page.click('#send')
  await page.locator('#transcript .assistant .body').filter({hasText:'Review complete 2.'}).waitFor()
  await settled()
  assert.deepEqual(calls[1],{self:web.id,goal:message})
  await chats.refresh()
  assert.deepEqual(chats.messages(goal.chatId).map(m=>m.text),[goalText,'Review complete 1.'])
  await open(chatId)
  assert.equal(await composer.inputValue(),draft)
  await nav('workflows')
  await button(card,'Remove').click()
  assert(await button(editor,'Cancel').evaluate(el=>el===document.activeElement))
  await button(editor,'Remove').click()
  await library.locator('.wf-empty').waitFor()
  await settled()
  assert.deepEqual(hub.data.workflows,[])
  assert.equal(hub.data.goals[0].brief,goalText)
  assert.equal(hub.data.schedules[0].template.brief,scheduled)
  assert.equal(calls.length,2)

  // Confirm an actual triggered occurrence uses the saved snapshot.
  await nav('schedules')
  await button(scheduleCard,'Run now').click()
  await button(dialog,'Run now').click()
  await dialog.waitFor({state:'detached'})
  await settled()
  await refresh()
  assert.equal(schedule.history.length,1)
  assert(schedule.history[0].chatId && schedule.history[0].chatId!==goal.chatId)
  assert.deepEqual(calls.map(c=>c.goal),[goalText,message,scheduled])
  assert.deepEqual(hub.data.jobs,[])
  console.log('Portal workflows passed creation, editing, goal chat, schedule snapshots, chat drafts, deletion, keyboard and 320px accessibility checks.')
})

// A long note may be included only by explicit selection. A subsequent
// schedule must keep the exact copy from that goal, even after a note edit.
await portalFixture(async({page,hub,desk,settled,refresh})=>{
  const note={id:crypto.randomUUID(),createdAt:new Date().toISOString(),
    text:'Project Atlas\n'+'Example meeting record. '.repeat(170)+'<b data-sample>End of note.</b>'}
  hub.data.notes.push(note)
  const calls=[]
  const none=async()=>[]
  Object.assign(hub.agent,{scanCLI:none,scanApps:none,scanWorkers:none,scanInstalled:none})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
  hub.ai.agentModel=()=>({provider:'ollama',name:'Fixture model',enabled:true,local:true})
  hub.ai.agentCompletion=async()=>{throw Error('The paired goal must run on Desk PC')}
  hub.agent.machines={
    inventory:async target=>{
      assert.equal(target,desk.id)
      return {providers:[{id:'desk',name:'Desk model',external:false},{id:'other',name:'Desk writer',external:false}],
        defaultProvider:'desk',revision:'fixture-desk'}
    },
    run:async(selection,text,signal)=>{
      assert.equal(selection.id,'other')
      assert.equal(selection.target,desk.id)
      assert(!signal.aborted)
      calls.push(text)
      return {reply:'Summary ready.',usage:{}}
    }
  }
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const dialog=page.locator('dialog.auto-dialog[open]'),goal=page.locator('#goals article.auto-card')
  const brief=dialog.locator('#goal-brief'),machine=dialog.locator('#goal-device'),start=button(dialog,'Start goal')
  hub.seen.set(desk.id,Date.now())
  await page.goto(site+'/workspace')
  await settled()
  await page.click('#rail [data-nav=goals]')
  await button(page,'New goal').click()
  assert.equal(await brief.getAttribute('maxlength'),'2000')
  await brief.fill('Summarize @Note[Project Atlas]')
  assert(await start.isDisabled(),'Pasting a name alone must not include a note')
  const richBrief=dialog.locator('.lm-chips[contenteditable]')
  await richBrief.fill('')
  await brief.pressSequentially('@machine')
  await dialog.locator('[role=option]').filter({hasText:'Desk PC'}).click()
  assert.equal(await machine.inputValue(),desk.id)
  const provider=dialog.locator('#goal-provider')
  await provider.selectOption('other')
  await machine.selectOption('mac')
  assert(await start.isDisabled())
  assert.match(await dialog.locator('#goal-brief-reference-error').innerText(),/machine/i)
  await machine.selectOption(desk.id)
  await dialog.locator('#goal-provider:enabled').waitFor()
  assert.equal(await provider.inputValue(),'other')
  await richBrief.press('End')
  await richBrief.pressSequentially('Summarize @note Atlas')
  await dialog.locator('[role=option]').filter({hasText:'Project Atlas'}).click()
  assert(await start.isEnabled())
  assert.deepEqual(calls,[])
  await start.click()
  await goal.waitFor()
  await refresh()
  const expanded=hub.data.goals[0].brief
  assert(expanded.length>2000 && expanded.includes(note.text))
  assert.deepEqual(calls,[expanded])
  assert.equal(await goal.locator('[data-sample]').count(),0)
  assert(await goal.locator('.lm-mark').count()>0)
  await button(goal,'Use again').click()
  await dialog.locator('#goal-provider:enabled').waitFor()
  assert.equal(await provider.inputValue(),'other')
  assert.equal(await machine.inputValue(),desk.id)
  assert(await machine.isDisabled())
  assert.equal(await brief.inputValue(),expanded)
  assert.deepEqual(calls,[expanded])
  await button(dialog,'Close').click()

  note.text='Project Atlas\nReplacement content.'
  await refresh()
  await button(goal,'Schedule again').click()
  const task=dialog.locator('#schedule-prompt')
  assert.equal(await task.inputValue(),expanded)
  assert.equal(await task.getAttribute('maxlength'),String(48*1024))
  const fixed=dialog.locator('#schedule-target')
  assert(await fixed.isDisabled())
  assert.equal(await fixed.inputValue(),desk.id)
  assert.equal(await dialog.locator('.lm-chip').count(),0,'A saved snapshot has no live lookup')
  await dialog.locator('#schedule-name').fill('Atlas review')
  await button(dialog,'Create schedule').click()
  const card=page.locator('#schedules article.auto-card')
  await card.waitFor()
  await settled()
  const [schedule]=hub.data.schedules
  assert.equal(schedule.template.brief,expanded)
  assert.equal(schedule.template.target,desk.id)
  await button(card,'Edit').click()
  assert.equal(await dialog.locator('.lm-refs').count(),0)
  assert.equal(await dialog.locator('.auto-preview').first().locator('strong').first().textContent(),
    expanded.replaceAll('@Machine[Desk PC]','@Desk PC').replaceAll('@Note[Project Atlas]','@Project Atlas'))
  assert.equal(await dialog.locator('[data-sample]').count(),0)
  await dialog.locator('#schedule-name').fill('Renamed review')
  await button(dialog,'Save changes').click()
  await card.getByRole('heading',{name:'Renamed review'}).waitFor()
  assert.equal(hub.data.schedules[0].template.brief,expanded)
  assert.deepEqual(calls,[expanded])
  console.log('PASS Portal goal machine binding, explicit long note reference and literal schedule repeat and edit')
})

await portalFixture(async({page,hub,web,settled,refresh})=>{
  const calls=[],none=async()=>[]
  Object.assign(hub.agent,{scanCLI:none,scanApps:none,scanWorkers:none,scanInstalled:none})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]}),
    agentModel:()=>({provider:'ollama',name:'Studio',enabled:true,local:true}),
    agentCompletion:async(_,prompt,signal,self)=>{
      calls.push({self,...JSON.parse(prompt.user)})
      const answer=calls.length===1?'Report is ready.':'Fallback report is ready.'
      return {text:JSON.stringify({tool:'finish',input:'{}',answer}),usage:{input:3,output:2}}
    }})
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const library=page.locator('#workflows'),editor=page.locator('dialog.wf-builder[open]')
  const download=async(scope,format)=>{
    const [file]=await Promise.all([page.waitForEvent('download'),button(scope,'Export '+format).click()])
    assert(file.suggestedFilename().endsWith('.'+format.toLowerCase()))
    if(process.env.LUMA_SHOTS && format==='PNG') await file.saveAs(process.env.LUMA_SHOTS+'/flow-portal-export.png')
    return readFileSync(await file.path())
  }
  await page.goto(site+'/workspace/workflows')
  await settled()
  await button(library,'New workflow').click()
  await editor.locator('.wc-editor').waitFor()
  const sizes=await editor.locator('.wf-confirmation > button').evaluateAll(buttons=>
    buttons.map(button=>[button.offsetWidth,button.offsetHeight]))
  assert.deepEqual(sizes[0],sizes[1])
  await editor.getByLabel('Name',{exact:true}).fill('Review')
  await editor.locator('.wc-inspector select').selectOption('mac')
  await editor.getByLabel('Instructions',{exact:true}).fill('Include a short table.')
  await button(editor,'Phase 1').click()
  await page.keyboard.type('Summarize.')
  await page.mouse.click(2,2)
  await editor.waitFor({state:'detached'})
  await button(library,'New workflow').click()
  await button(editor,'Phase 1 · Summarize.').waitFor()
  await button(editor,'AI settings').click()
  const picker=page.locator('.ar-workflow-picker')
  await picker.waitFor()
  await page.keyboard.press('Escape')
  await picker.waitFor({state:'detached'})
  assert(await editor.isVisible())
  await button(editor,'AI settings').click()
  await picker.locator('select').first().selectOption('current')
  await button(picker,'Apply').click()
  await editor.locator('.wc-configured').waitFor()
  for(const width of [1160,320]){
    await page.setViewportSize({width,height:780})
    await page.waitForTimeout(120)
    if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/flow-portal-'+width+'.png'})
    assert(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  if(process.env.LUMA_SHOTS){
    await button(editor,'Export PNG').scrollIntoViewIfNeeded()
    await page.screenshot({path:process.env.LUMA_SHOTS+'/flow-portal-exports-320.png'})
  }
  await button(editor,'Save').click()
  await button(library,'Run workflow').waitFor()
  await settled()
  const [item]=hub.data.workflows
  assert.equal(item.graph.nodes.find(n=>n.kind==='phase').choice.id,'current')
  const exported=JSON.parse(await download(library,'JSON'))
  assert.equal(exported.kind,'workflow')
  assert.deepEqual(exported.nodes.map(n=>n.id),item.graph.nodes.map(n=>n.id))
  assert.deepEqual(exported.edges.map(e=>e.id),item.graph.edges.map(e=>e.id))
  assert(exported.nodes.some(n=>n.instructions==='Include a short table.'))
  assert(Array.isArray(exported.steps) && exported.steps.length===1)
  assert.equal(exported.steps[0].settings.provider,'current')
  assert.equal(exported.steps[0].machineInstructions,'Include a short table.')
  assert.deepEqual(calls,[])
  await button(library,'Edit').click()
  await editor.locator('.wc-configured').waitFor()
  await editor.getByLabel('Name',{exact:true}).fill('Unsaved review')
  const draft=JSON.parse(await download(editor,'JSON'))
  assert.equal(draft.name,'Unsaved review')
  assert.equal(item.name,'Review')
  await button(editor,'Cancel').click()
  await button(library,'Run workflow').click()
  const review=page.locator('dialog.wf-review[open]')
  await review.getByLabel('Input for this run (optional)').fill('Monthly totals')
  assert(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  const png=await download(review,'PNG')
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
  assert(png.readUInt32BE(16)>512 && png.readUInt32BE(20)>128)
  assert.deepEqual(calls,[])
  await button(review,'Run in chat').click()
  await page.locator('#transcript .assistant .body').filter({hasText:'Report is ready.'}).waitFor()
  await settled()
  const path='Workflow path: #1 human → #2 luma → #3 machine → [#4 phase] → #5 result\nComplete only the bracketed step. Luma handles the next handoff.\n\n'
  assert.deepEqual(calls.map(x=>[x.self,x.goal]),[[web.id,path+'Monthly totals\n\nInclude a short table.\n\nSummarize.']])
  assert.equal(hub.data.workflows[0].version,item.version)
  console.log('Portal visual workflow passed save, edit, provider selection, mobile review, encrypted relay and chat completion.')

  // A saved provider disappeared. Only a decision for this exact run can use
  // the same machine's default. Opening the request must have no side effects.
  const graph=structuredClone(item.graph)
  graph.nodes.find(n=>n.kind==='phase').choice={id:'retired-provider'}
  const {workflows:[stale]}=await web.call('goals',{op:'saveWorkflow',name:'Retired provider',prompt:'',graph})
  await page.setViewportSize({width:1160,height:820})
  await page.click('#rail [data-nav=workflows]')
  await refresh()
  const entry=library.locator('article').filter({hasText:stale.name})
  await button(entry,'Run workflow').click()
  await review.getByLabel('Input for this run (optional)').fill('Weekly totals')
  await button(review,'Run in chat').click()
  const handoff=page.locator('#agent-handoff'),approve=button(handoff,'Approve once')
  await approve.waitFor()
  assert.match(await handoff.locator('#handoff-message').innerText(),/Step 1.*Use the default on .* for this step only/)
  assert.match(await handoff.locator('#handoff-facts').innerText(),/Use Studio/)
  const waiting=hub.sessions.rows.find(row=>row.self===web.id && row.luma && hub.sessions.handoffs.has(row))
  assert(waiting)
  assert.deepEqual(hub.sessions.children(waiting),[])
  assert.equal(calls.length,1)
  await settled()
  await page.click('#rail [data-nav=workflows]')
  await entry.waitFor()
  await refresh()
  const banner=page.locator('#waiting-input')
  assert(await handoff.isHidden())
  const more=page.locator('[data-notification-control] .banner-toggle[aria-expanded=false]')
  if(await more.isVisible()) await more.click()
  await banner.waitFor()
  assert.match(await banner.innerText(),/Agent needs approval/)
  await banner.click()
  await approve.waitFor()
  assert.equal(calls.length,1)
  await approve.click()
  await page.locator('#transcript .assistant .body').filter({hasText:'Fallback report is ready.'}).waitFor()
  await refresh()
  await banner.waitFor({state:'hidden'})
  assert.equal(calls.length,2)
  assert.deepEqual([calls[1].self,calls[1].selectedMachine,calls[1].goal],[web.id,'mac',path+'Weekly totals\n\nInclude a short table.\n\nSummarize.'])
  assert.deepEqual(hub.sessions.children(waiting).map(row=>[row.chatSelection.id,row.chatSelection.host,row.state]),
    [['current','mac','complete']])
  const saved=hub.data.workflows.find(w=>w.id===stale.id)
  assert.equal(saved.graph.nodes.find(n=>n.kind==='phase').choice.id,'retired-provider')
  assert.equal(saved.version,stale.version)
  console.log('Portal workflow kept its original AI choice and requested one approved fallback across pages.')
})

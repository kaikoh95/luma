// Both clients exercise the same in-memory owner coordinator. The portal
// goes through the encrypted test relay. No live AI or device actions.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

const name='Weekly briefing',marker='@Workflow['+name+']'
const prompt='Review the <b data-lm-test>sample</b> brief and list decisions.'
const button=(page,name)=>page.getByRole('button',{name,exact:true})
const phone={width:320,height:700},wide={width:1180,height:820}

export async function mentions({page,hub,owner,visit,ready,record,portal=false,desk}){
  const requests=[],turns=[],previews=[],lookups=[]
  const sample={id:randomUUID(),createdAt:new Date().toISOString(),text:'Atlas planning\nKeep this note private.'}
  if(portal) hub.data.notes.push({...sample})
  const model={provider:'ollama',name:'Fixture writer',enabled:true,local:true}
  hub.ai.info=()=>model
  const none=async()=>[]
  Object.assign(hub.agent,{scanCLI:none,scanApps:none,scanWorkers:none,scanInstalled:none})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
  hub.ai.agentModel=id=>id==='current'?model:undefined
  hub.data.agentSettings={...hub.agent.settings(),enabled:true,provider:'current',name:model.name,startInAgent:true}
  hub.data.workflows=[{name,prompt,id:randomUUID(),version:randomUUID()}]
  hub.ai.agentCompletion=async(id,input,signal,self)=>{
    turns.push({self,goal:JSON.parse(input.user).goal})
    return {text:JSON.stringify({tool:'finish',input:{},answer:'Fixture reply '+turns.length+'.'}),usage:{input:11,output:4}}
  }
  hub.agent.metrics.install(async(input,args)=>{
    previews.push({input,args})
    return {reply:'Reviewed note.',usage:{input:20,output:4}}
  })
  record((op,data)=>{
    if(op==='organizer' && data.op==='list') lookups.push(data.noteQuery)
    if(op==='ask' || (['goals','schedules'].includes(op) && data.op==='createAgent') ||
       (op==='organizer' && data.op==='previewStart')) requests.push({op,data})
  })
  const nav=async route=>{
    await ready()
    await page.setViewportSize(wide)
    await page.click(portal?(route==='new'?'#new-chat':'#rail [data-nav='+route+']'):'nav [data-do='+route+']')
  }
  const once=(actual,prefix)=>{
    assert.equal(actual,prefix+' '+marker+'\n\nLuma references\n'+marker+' →\n'+prompt)
  }
  const fits=async locator=>{
    assert(await locator.evaluate(el=>{
      const {left,right}=el.getBoundingClientRect()
      return left>=-1 && right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1
    }),'Reference controls fit the viewport')
  }
  const pick=async(field,prefix,keyboard)=>{
    const before=[requests.length,turns.length,previews.length]
    await field.fill(prefix+' ')
    await field.pressSequentially('@Weekly')
    const item=page.getByRole('option',{name:/Weekly briefing/}).filter({hasText:prompt})
    await item.waitFor()
    await fits(item)
    if(keyboard){
      await field.press('ArrowDown')
      await field.press('ArrowUp')
      assert.equal(await item.getAttribute('aria-selected'),'true')
      await field.press('Enter')
    }else await item.click()
    await item.waitFor({state:'hidden'})
    assert.equal((await field.inputValue()).trim(),prefix+' '+marker)
    const chip=page.locator('.lm-refs:visible .lm-chip:visible').filter({hasText:name})
    await chip.waitFor()
    await fits(chip)
    assert(await chip.evaluate(el=>[el,...el.querySelectorAll('*')].some(n=>parseInt(getComputedStyle(n).fontWeight)>=600)))
    await chip.click()
    await page.locator('.lm-preview:visible').getByText(prompt,{exact:true}).waitFor()
    assert.equal(await page.locator('[data-lm-test]').count(),0)
    assert.equal((await field.inputValue()).trim(),prefix+' '+marker)
    assert.deepEqual([requests.length,turns.length,previews.length],before,'Selecting or inspecting is never a submission')
  }

  await visit()
  const composer=page.locator(portal?'#text':'#input')
  const activeComposer=()=>composer.filter({visible:true}).or(page.locator('.lm-chips[contenteditable]:visible'))
  assert.equal(await page.locator(portal?'#agent-mode':'#agent-toggle').count(),0)
  if(portal){
    // A target picker change and a local reference preview are not tasks.
    const target=page.locator('#target')
    await target.selectOption('mac')
    await composer.pressSequentially('@machine')
    await page.locator('[role=option]').filter({hasText:'Desk PC'}).click()
    assert.equal(await target.inputValue(),desk.id)
    assert.deepEqual(lookups,[],'Opening machine suggestions must not load Notes')
    await activeComposer().fill('')
    await target.selectOption('mac')
    await composer.pressSequentially('@note Atlas')
    await page.locator('[role=option]').filter({hasText:'Atlas planning'}).click()
    assert(lookups.some(query=>/Atlas/i.test(query)))
    await page.locator('.lm-refs .lm-chip:visible').filter({hasText:'Atlas'}).click()
    await page.getByText(/Keep this note private\./).first().waitFor()
    assert.deepEqual(requests,[])
    assert.deepEqual(turns,[])
    await activeComposer().fill('')
  }
  await activeComposer().fill('')
  await composer.pressSequentially('@tool files.read')
  await page.getByRole('option',{name:/Read text/}).click()
  assert.match(await composer.inputValue(),/^@Tool\[Read text\]/)
  await activeComposer().press('Backspace')
  assert.equal(await composer.inputValue(),'')
  assert.equal(await page.locator('.lm-chip:visible').count(),0)
  const chat='First draft.'
  await pick(composer,chat,true)
  await page.click('#send')
  await page.getByText('Fixture reply 1.',{exact:true}).first().waitFor()
  assert.equal(requests.length,1)
  const references=page.locator('.user .lm-receipt').last()
  await references.locator('summary').waitFor()
  assert.equal(await references.locator('div').isVisible(),false)
  await references.locator('summary').click()
  assert((await references.locator('div').innerText()).endsWith(prompt))
  assert.equal(await references.locator('[data-lm-test]').count(),0)
  assert.equal(requests[0].op,'ask')
  assert.equal(requests[0].data.agent,true)
  assert.equal(requests[0].data.target,'mac')
  assert(!requests[0].data.text.includes('Keep this note private.'))
  once(requests[0].data.text,chat)
  assert.deepEqual(turns,[{self:owner,goal:requests[0].data.text}])

  await nav('goals')
  await button(page,'New goal').click()
  await page.setViewportSize(phone)
  const goal='Second draft.'
  await pick(page.locator(portal?'#goal-brief':'#brief'),goal,false)
  assert.equal(hub.data.goals.length,0)
  await button(page,'Start goal').click()
  await page.locator(portal?'#goals article.auto-card':'article.goal').first().waitFor()
  await ready()
  assert.equal(requests.length,2)
  assert.equal(requests[1].op,'goals')
  once(requests[1].data.brief,goal)
  assert.equal(hub.data.goals[0].brief,requests[1].data.brief)
  assert.equal(turns.length,2)
  assert.deepEqual(turns[1],{self:owner,goal:requests[1].data.brief})

  await nav('schedules')
  await button(page,'New schedule').click()
  const schedule='Third draft.'
  await pick(page.locator(portal?'#schedule-prompt':'#schedule-task'),schedule,true)
  assert.equal(hub.data.schedules.length,0)
  await button(page,'Create schedule').click()
  await page.locator(portal?'#schedules article.auto-card':'#schedule-board [data-do=sched-run]').first().waitFor()
  await ready()
  assert.equal(requests.length,3)
  assert.equal(requests[2].op,'schedules')
  once(requests[2].data.prompt,schedule)
  assert.equal(hub.data.schedules[0].template.brief,requests[2].data.prompt)
  assert.deepEqual(hub.data.schedules[0].history,[])
  assert.equal(turns.length,2,'Scheduling must not run the task early')

  // Saved prompts may themselves include references. Preview the snapshot
  // as literal text without expanding nested markers or launching another run.
  await nav('new')
  await page.setViewportSize(phone)
  for(const [query,title,kind] of [['@goal Second',goal,'Goal'],['@schedule Third',schedule,'Schedule']]){
    await activeComposer().fill('')
    await composer.pressSequentially(query)
    await page.getByRole('option').filter({hasText:title}).click()
    const chip=page.locator('.lm-refs:visible .lm-chip:visible').filter({hasText:title})
    assert((await composer.inputValue()).startsWith('@'+kind+'['))
    await fits(chip)
    await chip.click()
    const snapshot=await page.locator('.lm-preview:visible p').textContent()
    assert(snapshot.endsWith(title+' '+marker+'\n\nLuma references\n'+marker+' →\n'+prompt))
    assert.equal(await page.locator('[data-lm-test]').count(),0)
  }
  await activeComposer().fill('')
  assert.equal(requests.length,3)
  assert.equal(turns.length,2)

  await nav(portal?'organizer':'notes')
  await page.locator(portal?'#new-note':'[data-do=edit-note]:visible').first().click()
  const note='The group agreed on a draft.'
  await page.fill('.ne-rich',note)
  await page.click('.ne-write summary')
  await page.check('.ne-choices input[value=custom]')
  assert.equal(await page.inputValue('.ne-provider'),'current')
  await page.setViewportSize(phone)
  const instructions='Only use this note.'
  await pick(page.locator('.ne-instructions'),instructions,false)
  assert(await page.isEnabled('.ne-generate'))
  assert.deepEqual(previews,[])
  await page.click('.ne-generate')
  await page.locator('.ne-result textarea').waitFor()
  assert.equal(requests.length,4)
  const {op,data}=requests[3]
  assert.equal(op,'organizer')
  assert.equal(data.mode,'custom')
  assert.equal(data.text,note)
  assert.equal(data.consent,true)
  once(data.instructions,instructions)
  assert.equal(previews.length,1)
  assert.deepEqual(previews[0].args,['--write'])
  assert(previews[0].input.text.includes(JSON.stringify(data.instructions)))
  assert.equal(previews[0].input.text.split(prompt).length-1,1)
  assert.equal(await page.inputValue('.ne-draft'),note)
  assert.equal(await page.locator('[data-lm-test]').count(),0)
  assert(hub.data.notes.some(n=>n.text===note && n.draft))
  assert.deepEqual(hub.data.notes.filter(n=>!n.draft),portal?[sample]:[])
  assert.deepEqual(hub.data.jobs,[])
  assert.equal(turns.length,2)
}

if(import.meta.main) await portalFixture(async({page,hub,web,cloud,settled,desk})=>{
  await mentions({page,hub,owner:web.id,portal:true,ready:settled,desk,
    visit:async()=>{await page.goto(site+'/workspace#chat');await settled()},
    record:log=>{
      const handle=cloud.handle.bind(cloud)
      cloud.handle=(self,request,signal)=>{
        log(request.op,request.data)
        return handle(self,request,signal)
      }
    }
  })
  console.log('PASS Portal @ references · encrypted owner chat, goal, schedule and Notes with keyboard and phone layout')
})

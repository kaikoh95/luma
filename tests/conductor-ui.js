import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'

const dir=mkdtempSync(join(tmpdir(),'luma-conductor-'))
const app=await start({dir,port:0,lanPort:0,hosts:()=>[],providerKey:null,execute:null,
  think:async()=>({available:false}),catalog:{apps:[],browsers:[]}})
const {hub}=app
const scripts=[],requests=[]
const decide=(tool,input={},answer='')=>({text:JSON.stringify({tool,input:JSON.stringify(input),answer}),usage:{input:12,output:7}})
hub.ai.agentModel=()=>({name:'Test assistant',provider:'ollama',enabled:true,local:true})
hub.agent.browser.detect=()=>false
hub.ai.agentCompletion=async(id,prompt)=>{
  requests.push(JSON.parse(prompt.user))
  const answer=scripts.shift()
  assert(answer,'Unexpected request')
  return answer
}
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'reduce'})
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
page.setDefaultTimeout(7000)
try{
  // Use deterministic speech events. No real speech service, microphone or task.
  await page.addInitScript(()=>{
    window.calls=0
    window.events=[]
    window.webkit={messageHandlers:{
      lumaAppTask:{postMessage:request=>window.events.push(request)},
      lumaFloat:{postMessage:op=>window.dispatchEvent(new CustomEvent('lumaFloat',{detail:{pinned:op==='pin'}}))}
    }}
    window.SpeechRecognition=class {
      start(){window.listening=this;window.calls++;this.onstart()}
      abort(){window.listening=null}
    }
    window.say=(text,isFinal=true)=>{
      const item=[{transcript:text}]
      item.isFinal=isFinal
      window.listening.onresult({results:[item]})
    }
    Object.defineProperty(window,'speechSynthesis',{value:{
      speak(item){window.spoken=item.text;window.utterance=item},
      cancel(){window.utterance=null}
    }})
    window.SpeechSynthesisUtterance=class{constructor(text){this.text=text}}
  })
  const url='http://127.0.0.1:'+app.port
  await page.goto(url+'/#token='+app.token)
  await page.fill('#input','Preserve my draft')
  const launch=page.locator('.la-launch')
  const headerFits=async()=>{
    assert(await launch.evaluate(button=>{
      const rect=el=>el.getBoundingClientRect()
      const bounds=rect(button),icon=rect(button.querySelector('.run-luma'))
      const header=rect(button.closest('header')),account=rect(document.getElementById('account-button'))
      const hangup=rect(document.querySelector('.la-hangup'))
      return icon.width>=(innerWidth>800?52:44) && bounds.top>=header.top && bounds.bottom<=header.bottom &&
        account.right<=innerWidth && bounds.left>=rect(document.getElementById('preview-open')).right &&
        (hangup.width?bounds.right<=hangup.left && hangup.right<=account.left:bounds.right<=account.left)
    }),'The larger Luma mascot fits between the preview, call and account controls')
  }
  await launch.waitFor()
  await headerFits()
  assert(await launch.locator('.la-laptop').isHidden())
  await page.click('.la-voice')
  assert.equal(await page.evaluate(()=>window.calls),0)
  await page.click('.la-start')
  await page.waitForSelector('#la-panel[data-phase=listening]')
  await page.evaluate(()=>window.say('Create a note',false))
  assert.equal(requests.length,0)
  scripts.push(decide('notes.create',{text:'Meeting on Tuesday'}))
  await page.evaluate(()=>window.say('Create a note about the Tuesday meeting'))
  await page.waitForSelector('#la-panel[data-phase=speaking]')
  await page.waitForFunction(()=>location.pathname==='/notes' && location.hash.startsWith('#note/'))
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.notes[0].text,'Meeting on Tuesday')
  assert.match(await page.evaluate(()=>window.spoken),/note/i)
  assert.equal(await page.evaluate(()=>window.listening),null)
  await page.click('.la-skip')
  await page.waitForSelector('#la-panel[data-phase=listening]')
  scripts.push(decide('workflows.create',{name:'Prepare',prompt:'Review meeting agenda'}))
  await page.evaluate(()=>window.say('Save a workflow for it'))
  await page.waitForSelector('#la-panel[data-phase=speaking]')
  await page.waitForSelector('.wf-list details[open]')
  assert.equal(hub.data.workflows.length,1)
  assert.match(requests[1].previousMessages,/Tuesday/)
  await page.evaluate(()=>window.utterance.onend())
  await page.waitForSelector('#la-panel[data-phase=listening]')
  await page.click('.la-mic')
  await page.waitForSelector('#la-panel[data-phase=paused]')
  assert.equal(await page.evaluate(()=>window.listening),null)
  await page.click('.la-collapse')
  await page.setViewportSize({width:320,height:670})
  await page.waitForSelector('.la-hangup')
  await headerFits()
  await page.click('.la-hangup')
  await page.click('.la-launch')
  await page.waitForSelector('.la-start')
  const before=await launch.boundingBox(),held=Promise.withResolvers()
  scripts.push(held.promise)
  try{
    await page.fill('#la-panel textarea','Show my usage')
    await page.press('#la-panel textarea','Enter')
    await page.getByRole('button',{name:'Luma · Working'}).waitFor()
    await launch.locator('.la-laptop').waitFor()
    await page.locator('#la-panel .la-laptop').waitFor()
    assert.deepEqual(await launch.boundingBox(),before)
    assert.equal(await launch.evaluate(button=>button.getAnimations({subtree:true}).length),0,'Reduced motion leaves a static working pose')
  }finally{
    held.resolve(decide('luma.navigate',{page:'usage'}))
  }
  await page.waitForFunction(()=>location.pathname==='/usage')
  await launch.locator('.la-laptop').waitFor({state:'hidden'})
  assert.equal(requests.length,3)
  for(const width of [320,390,900,1240]){
    await page.setViewportSize({width,height:700})
    await headerFits()
    assert(await page.evaluate(()=>['#la-panel','.la-launch','#account-button','.la-view'].every(s=>{
      const r=document.querySelector(s).getBoundingClientRect()
      return r.width && r.right<=innerWidth+1 && r.x>=-1 && r.bottom<=innerHeight+1
    })), 'Controls fit width '+width)
  }
  await page.click('.la-view')
  await page.waitForSelector('main[data-page=chat]')
  assert.equal(await page.locator('#la-panel').isVisible(),false)
  await page.evaluate(()=>window.lumaNavigate('home'))
  await page.waitForFunction(()=>document.getElementById('input').value==='Preserve my draft')
  await page.click('.la-launch')
  await page.click('.la-new')
  // Opening an older thread leaves the floating draft untouched. A task
  // started from the full composer can be followed without sending a turn.
  const popup=page.locator('#la-panel'),recent=popup.locator('#la-list')
  await popup.locator('textarea').fill('Hold this floating draft')
  await popup.locator('.la-chats').press('ArrowDown')
  await recent.getByRole('button',{name:/Tuesday meeting/}).press('Enter')
  await popup.locator('.la-preview').getByText(/Show my usage/).waitFor()
  assert(await popup.locator('form').isHidden())
  await popup.getByRole('button',{name:'Back to draft'}).click()
  assert.equal(await popup.locator('textarea').inputValue(),'Hold this floating draft')
  await popup.locator('textarea').fill('')
  await popup.locator('.la-collapse').click()
  assert.equal(requests.length,3)
  const working=Promise.withResolvers()
  scripts.push(working.promise)
  try{
    await page.fill('#input','Plan my afternoon')
    await page.click('#send')
    await page.waitForSelector('main[data-page=chat] #luma-agent[data-phase=working]')
    await launch.click()
    await popup.locator('.la-preview').getByText('Plan my afternoon').waitFor()
    await popup.locator('.la-orb[data-mood=working] .la-laptop').waitFor()
    assert.equal(await popup.locator('.la-orb').evaluate(el=>el.getAnimations({subtree:true}).length),0)
    await popup.locator('.la-chats').press('Enter')
    await recent.getByText('Current chat').waitFor()
    await recent.getByText('Recent').waitFor()
    await page.keyboard.press('End')
    assert(await recent.locator('button').last().evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Escape')
    assert(await popup.locator('.la-chats').evaluate(el=>el===document.activeElement))
    await popup.locator('.la-new').click()
    assert(await popup.locator('textarea').isVisible())
    await popup.locator('.la-orb[data-mood=working] .la-laptop').waitFor()
    assert.equal(requests.length,4)
  }finally{working.resolve(decide('finish',{},'Afternoon planned.'))}
  await page.waitForSelector('#luma-agent[data-phase=idle]')
  await popup.locator('.la-chats').click()
  await recent.getByRole('button',{name:/Plan my afternoon/}).click()
  await popup.locator('.la-preview').getByText('Afternoon planned.').waitFor()
  await popup.locator('.la-new').click()
  scripts.push(decide('agents.delegate',{tasks:[{machine:'mac',prompt:'Summarize 42'}]}),decide('finish',{},'42 is the answer.'))
  await page.fill('#la-panel textarea','Give my computer a task')
  await page.press('#la-panel textarea','Enter')
  await page.waitForSelector('.la-children button')
  await page.waitForSelector('.la-reply')
  await page.click('.la-children button')
  await page.waitForFunction(()=>document.querySelector('main[data-page=chat] #content')?.innerText.includes('42 is the answer.'))
  await page.evaluate(()=>window.dispatchEvent(new Event('lumaConductor')))
  await page.click('.la-pin')
  await page.waitForSelector('#la-panel.la-floating')
  await page.click('.la-context')
  await page.click('.la-start')
  await page.waitForSelector('#la-panel[data-phase=listening]')
  await page.evaluate(()=>window.say('Switch to week view'))
  assert.equal(await page.inputValue('#la-goal'),'Switch to week view')
  assert.equal(await page.evaluate(()=>window.events.length),0)
  await page.click('[data-luma-app-task]')
  const [goal]=await page.evaluate(()=>window.events)
  assert.equal(goal.op,'goal')
  assert.equal(goal.text,'Switch to week view')
  assert.equal(goal.providerRevision,hub.agent.state('mac').runRevision)
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('lumaAppTask',{detail:{chatId:'stale',stage:'complete'}})))
  await page.click('.la-cancel')
  assert.deepEqual(await page.evaluate(()=>window.events[1]),{op:'stopGoal',chatId:goal.chatId})
  await page.evaluate(chatId=>window.dispatchEvent(new CustomEvent('lumaAppTask',{detail:{chatId,stage:'stopped'}})),goal.chatId)
  await page.waitForSelector('[data-luma-app-task]')
  await page.press('#la-goal','Escape')
  assert.equal(await page.locator('#la-panel').isVisible(),false)
  assert.equal(await page.locator('#la-panel.la-floating').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS Luma · actual coordinator, continuous synthetic voice, interruption, typed follow-up, notes, workflows, machine chat, preserved draft and 320px layout')
}catch(e){
  console.error('Fixture only',await page.evaluate(()=>[location.pathname,document.querySelector('#la-panel')?.innerText]),errors)
  throw e
}finally{
  await browser.close()
  await app.close()
  rmSync(dir,{recursive:true,force:true})
}

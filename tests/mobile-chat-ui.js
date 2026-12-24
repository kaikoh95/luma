// The real desktop and encrypted workspace composers share one disposable
// coordinator. Native inference, JPEG frames and phone responses are synthetic.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

await portalFixture(async({hub,page,web,local,pair,settled})=>{
  const desktop=await page.context().browser().newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  const errors=[]
  desktop.setDefaultTimeout(7000)
  desktop.on('pageerror',e=>errors.push(e.message))
  await desktop.route('**/*',r=>new URL(r.request().url()).origin===local.origin?r.continue():r.abort())
  await withKey(desktop,local.token)
  hub.data.agentSettings={enabled:false,provider:'current',name:'No coordinator model'}
  let phone
  const wait=async condition=>{
    for(let i=0;i<230;i++){
      const item=condition()
      if(item) return item
      await delay(25)
    }
    assert.fail('Missing phone action.')
  }
  const start=async job=>{
    const result=await phone.call('jobs/'+job.id+'/resolve',{status:'running',approval:job.approvedUntil})
    assert.equal(result.job.previewAllowed,true)
  }
  const answer=(job,result)=>phone.call('jobs/'+job.id+'/resolve',{status:'done',result})
  const reads=[]
  const handle=hub.sessions.handle.bind(hub.sessions)
  hub.sessions.handle=(self,data,options)=>{
    if(data.op==='phonePreview') reads.push({self,...data})
    return handle(self,data,options)
  }
  for(const [view,sender] of [[desktop,'mac'],[page,web.id]]){
    const portal=view===page
    phone=await pair('owner',portal?'ios':'android',portal?'Travel iPhone':'Travel phone',{
      capabilities:['ask_ai','timer'],mobileAI:portal?{apple:true}:{gemini:true},phoneScreen:true})
    const model=portal?'Apple Intelligence':'Gemini Nano'
    if(portal){
      await view.goto(site+'/workspace')
      await settled()
      await view.locator('aside .new').click()
      await view.selectOption('#target',phone.id)
    }else{
      await view.goto(local.origin+'/')
      await view.click('#target')
      await view.click('#target-menu [data-id="'+phone.id+'"]')
    }
    const form=view.locator(portal?'#ask':'#composer')
    const input=form.getByRole('textbox',{name:'Message Luma',exact:true})
    const transcript=view.locator(portal?'#transcript':'#content')
    await form.locator('.la-more').click()
    await form.locator('.la-options',{hasText:model}).click()
    const dialog=view.getByRole('dialog',{name:'Chat settings'})
    const provider=dialog.getByRole('combobox',{name:/Provider/})
    await provider.waitFor()
    assert.deepEqual(await provider.locator('option').allTextContents(),[model+' · Local · Default'])
    assert.match(await dialog.innerText(),/Keep Luma open on the phone/)
    await dialog.getByRole('button',{name:'Apply'}).click()
    await input.fill('What can I do in five minutes?')
    await input.press('Enter')
    const pending=action=>hub.data.jobs.find(j=>j.from===sender && j.status==='pending' && j.action===action)
    const first=await wait(()=>pending('ask_ai'))
    assert.equal(first.target,phone.id)
    const card=view.locator('#chat-remotes .phone-task')
    const pixels=card.locator('canvas'),toggle=card.locator('.pt-toggle')
    await start(first)
    await card.getByText('Ask on-device AI').waitFor()
    await card.getByText(/Share task previews/).waitFor()
    assert(await pixels.isHidden())
    const image=await view.evaluate(()=>{
      const canvas=document.createElement('canvas')
      canvas.width=290
      canvas.height=142
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='#1c3838'
      ctx.fillRect(0,0,290,142)
      ctx.fillStyle='#91ebd7'
      ctx.font='bold 16px sans-serif'
      ctx.fillText('Travel phone',18,35)
      ctx.fillStyle='white'
      ctx.fillText('On-device AI',18,89)
      return canvas.toDataURL('image/jpeg').split(',')[1]
    })
    await phone.call('sessions',{op:'phoneFrame',jobId:first.id,image})
    await pixels.waitFor()
    assert.deepEqual(await pixels.evaluate(c=>[c.width,c.height]),[290,142])
    assert.match(await card.innerText(),/Live · Luma app/)
    const firstReads=()=>reads.filter(r=>r.jobId===first.id)
    assert(firstReads().length && firstReads().every(r=>r.self===sender))
    const size=view.viewportSize()
    await view.setViewportSize({width:320,height:720})
    assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
    assert(await input.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1))
    await view.setViewportSize(size)
    assert(!await view.evaluate(image=>JSON.stringify([localStorage,sessionStorage,document.documentElement.outerHTML]).includes(image),image))
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'),'false')
    assert(await pixels.isHidden())
    const count=firstReads().length
    await delay(1150)
    assert.equal(firstReads().length,count)
    await toggle.click()
    await pixels.waitFor()
    await answer(first,'Try a short walk.')
    await transcript.getByText('Try a short walk.',{exact:true}).filter({visible:true}).first().waitFor()
    await card.getByText('Completed').waitFor()
    await card.getByText(/Last frame/).waitFor()
    await card.getByRole('button',{name:'Dismiss phone preview'}).click()
    assert.equal(await card.count(),0)
    if(portal) await settled()
    await input.fill('Give me five minutes for tea')
    await view.locator('#send').click()
    const second=await wait(()=>pending('ask_ai'))
    await start(second)
    await answer(second,JSON.stringify({command:'Set a 5 minute timer'}))
    const timer=await wait(()=>pending('timer'))
    assert.equal(timer.approvedUntil,undefined)
    await card.getByText('Needs approval').waitFor()
    assert.match(await card.innerText(),/Start a timer/)
    assert(await pixels.isHidden())
    assert(!reads.some(item=>item.jobId===timer.id))
    await view.getByRole('button',{name:'Approve once',exact:true}).click()
    await wait(()=>timer.approvedUntil)
    await start(timer)
    await card.getByText('Running').waitFor()
    assert(await pixels.isHidden())
    await phone.call('sessions',{op:'phoneFrame',jobId:timer.id,image})
    await pixels.waitFor()
    await answer(timer,'Timer started on phone')
    await transcript.getByText('Timer started on phone',{exact:true}).filter({visible:true}).first().waitFor()
    assert.equal(hub.agent.state(sender).enabled,false)
    assert.equal(hub.agent.state(sender).canImport,false)
    const request=card.getByRole('button',{name:'Request screen',exact:true})
    const screen=()=>hub.sessions.phonePreviews.status(phone.id)
    assert(!screen())
    await request.click()
    const initial=await wait(screen)
    await card.getByText(/Waiting for approval on/).waitFor()
    assert(await pixels.isHidden())
    if(portal){
      await phone.call('sessions',{op:'phoneScreen',id:initial.id,action:'stop'})
      await card.getByText(/declined or expired/).waitFor()
    }else await card.getByRole('button',{name:'Cancel request'}).click()
    await request.waitFor()
    assert(!screen())
    await request.click()
    const approved=await wait(screen)
    assert.notEqual(approved.id,initial.id)
    assert.equal(approved.state,'requested')
    const tall=await view.evaluate(()=>{
      const panel=document.createElement('canvas')
      panel.width=300
      panel.height=620
      const ctx=panel.getContext('2d')
      ctx.fillStyle='#1c3838'
      ctx.fillRect(0,0,300,620)
      ctx.fillStyle='white'
      ctx.font='bold 16px sans-serif'
      ctx.fillText('Phone screen',18,44)
      return panel.toDataURL('image/jpeg').split(',')[1]
    })
    await phone.call('sessions',{op:'phoneScreen',id:approved.id,action:'frame',scope:portal?'app':'screen',image:tall})
    await card.getByRole('button',{name:'Larger view'}).waitFor()
    assert.match(await card.innerText(),portal?/Luma app only/:/Live · Phone screen/)
    assert.deepEqual(await pixels.evaluate(c=>[c.width,c.height]),[300,620])
    await view.setViewportSize({width:320,height:720})
    await card.getByRole('button',{name:'Larger view'}).click()
    const viewer=view.locator('dialog.pt-viewer')
    await viewer.locator('canvas').waitFor()
    assert(await viewer.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().bottom<=innerHeight+1))
    await view.keyboard.press('Escape')
    await viewer.waitFor({state:'detached'})
    await view.setViewportSize(size)
    if(portal) await settled()
    await input.fill('Suggest a name for my tea timer')
    await input.press('Enter')
    const third=await wait(()=>pending('ask_ai'))
    assert.equal(screen().id,approved.id)
    await start(third)
    await answer(third,'Tea break')
    await transcript.getByText('Tea break',{exact:true}).filter({visible:true}).first().waitFor()
    await card.getByRole('button',{name:'Stop sharing'}).waitFor()
    assert.equal(screen().id,approved.id)
    await toggle.click()
    await wait(()=>reads.some(r=>r.self===sender && r.jobId===timer.id && r.heartbeat))
    assert(await pixels.isHidden())
    await card.getByRole('button',{name:'Stop sharing'}).click()
    await wait(()=>!screen())
    await view.keyboard.press('Control+1')
    await view.locator('#chat-library').waitFor()
    assert.equal(await card.count(),0)
    console.log('PASS',portal?'portal':'app','on-device chat, live phone task, approval, receipt, screen request and cleanup')
  }
  await desktop.close()
  assert.deepEqual(errors,[])
})

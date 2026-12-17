// The real desktop and encrypted workspace composers share one disposable
// coordinator. Only the native on-device inference and receipts are synthetic.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({hub,page,web,local,pair,settled})=>{
  const desktop=await page.context().browser().newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  const errors=[]
  desktop.setDefaultTimeout(7000)
  desktop.on('pageerror',e=>errors.push(e.message))
  await desktop.route('**/*',r=>new URL(r.request().url()).origin===local.origin?r.continue():r.abort())
  hub.data.agentSettings={enabled:false,provider:'current',name:'No coordinator model'}
  const phone=await pair('owner','android','Travel phone',{capabilities:['ask_ai','timer'],mobileAI:{gemini:true}})
  const wait=async condition=>{
    for(let i=0;i<230;i++){
      const item=condition()
      if(item) return item
      await delay(25)
    }
    assert.fail('Missing phone action.')
  }
  const answer=async(job,result)=>{
    const path='jobs/'+job.id+'/resolve'
    await phone.call(path,{status:'running',approval:job.approvedUntil})
    await phone.call(path,{status:'done',result})
  }
  for(const [view,sender] of [[desktop,'mac'],[page,web.id]]){
    const portal=view===page
    if(portal){
      await view.goto(site+'/workspace')
      await settled()
      await view.locator('aside .new').click()
      await view.selectOption('#target',phone.id)
    }else{
      await view.goto(local.origin+'/#token='+local.token)
      await view.click('#target')
      await view.click('#target-menu [data-id="'+phone.id+'"]')
    }
    const form=view.locator(portal?'#ask':'#composer')
    const input=form.getByRole('textbox',{name:'Message Luma',exact:true})
    const transcript=view.locator(portal?'#transcript':'#content')
    await form.locator('.la-more').click()
    await form.locator('.la-options',{hasText:'Gemini Nano'}).click()
    const dialog=view.getByRole('dialog',{name:'Chat settings'})
    const provider=dialog.getByRole('combobox',{name:/Provider/})
    await provider.waitFor()
    assert.deepEqual(await provider.locator('option').allTextContents(),['Gemini Nano · Local · Default'])
    assert.match(await dialog.innerText(),/Keep Luma open on the phone/)
    await dialog.getByRole('button',{name:'Apply'}).click()
    await input.fill('What can I do in five minutes?')
    await input.press('Enter')
    const pending=action=>hub.data.jobs.find(j=>j.from===sender && j.status==='pending' && j.action===action)
    const first=await wait(()=>pending('ask_ai'))
    assert.equal(first.target,phone.id)
    await answer(first,'Try a short walk.')
    await transcript.getByText('Try a short walk.',{exact:true}).filter({visible:true}).first().waitFor()
    if(portal) await settled()
    await input.fill('Give me five minutes for tea')
    await view.locator('#send').click()
    const second=await wait(()=>pending('ask_ai'))
    await answer(second,JSON.stringify({command:'Set a 5 minute timer'}))
    const timer=await wait(()=>pending('timer'))
    assert.equal(timer.approvedUntil,undefined)
    await view.getByRole('button',{name:'Approve once',exact:true}).click()
    await wait(()=>timer.approvedUntil)
    await answer(timer,'Timer started on phone')
    await transcript.getByText('Timer started on phone',{exact:true}).filter({visible:true}).first().waitFor()
    assert.equal(hub.agent.state(sender).enabled,false)
    assert.equal(hub.agent.state(sender).canImport,false)
    console.log('PASS',portal?'portal':'app','on-device chat, receipt and reviewed phone action without a coordinator model')
  }
  await desktop.close()
  assert.deepEqual(errors,[])
})

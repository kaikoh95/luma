// Synthetic owner transport and clipboard. No external operation is performed.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,desk,settled,refresh,history})=>{
  const revision=history().revision
  const state=hub.state.bind(hub),handle=cloud.handle.bind(cloud)
  let owner=true,shared=false,imports=0
  const ops=[]
  cloud.handle=(id,req,signal)=>{
    ops.push(req.op)
    return handle(id,req,signal)
  }
  hub.state=id=>{
    const s=state(id)
    if(!owner) s.account={...s.account,role:'member'}
    const coordinator=s.devices.find(d=>d.id==='mac')
    coordinator.name='Current Studio'
    const device=s.devices.find(d=>d.id===desk.id)
    Object.assign(device,{shared,name:'Design PC'})
    s.devices.push({...device,id:'not-listed',name:'Unlisted device'})
    return s
  }
  const pending=Promise.withResolvers(),release=Promise.withResolvers()
  await page.route('**/host-move.js',async route=>{
    imports++
    pending.resolve()
    await release.promise
    await route.fallback()
  })
  await page.addInitScript(()=>{
    window.copies=[]
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copies.push(text)}})
  })
  await page.goto(site+'/workspace#machines')
  await settled()
  assert.equal(imports,0)
  const guide=page.getByRole('dialog',{name:'Move Luma'})
  const choose=page.locator('#move-coordinator'),portal=page.locator('#move-portal')
  const selected=guide.locator('[role=tab][aria-selected=true]')
  const noGuide=async()=>{
    await guide.waitFor({state:'hidden'})
    assert.equal(await page.locator('#move-panel').textContent(),'')
  }
  await choose.press('Enter')
  await pending.promise
  owner=false
  await refresh()
  assert(await choose.isHidden())
  assert.equal(await portal.getAttribute('hidden'),'')
  await choose.evaluate(el=>el.click())
  const loaded=page.waitForResponse('**/host-plan.js')
  release.resolve()
  await loaded
  await noGuide()
  owner=true
  await refresh()
  await choose.click()
  assert.equal(await selected.innerText(),'Change coordinator')
  assert(await selected.evaluate(el=>document.activeElement===el))
  assert.equal(await guide.locator('.hm-readiness:visible').count(),0)
  assert.deepEqual(await guide.locator('option').allTextContents(),['Design PC','Another computer'])
  await guide.getByRole('combobox').selectOption({label:'Design PC'})
  await guide.getByRole('button',{name:'Copy all prompts'}).press('Enter')
  const copied=await page.evaluate(()=>copies[0])
  assert.match(copied,/Current Studio/)
  assert.match(copied,/Design PC/)
  await page.keyboard.press('Escape')
  await noGuide()
  assert(await choose.evaluate(el=>el===document.activeElement))
  await page.locator('#account-button').press('Enter')
  await page.locator('#account-panel [data-nav=settings]').press('Enter')
  await page.locator('#workspace-connection>summary').click()
  await portal.click()
  assert.equal(await selected.innerText(),'Move portal')
  assert.equal(await guide.locator('.hm-source bdi').innerText(),site)
  assert.match(await guide.locator('.hm-guide').getAttribute('href'),/self-hosting\.md#move-hosts/)
  assert((await guide.locator('details pre').first().textContent()).includes(site))
  await page.setViewportSize({width:320,height:650})
  assert(await guide.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  const fields=guide.locator('.hm-custom')
  await fields.fill('Temporary name')
  await page.locator('#refresh').evaluate(el=>el.click())
  await settled()
  assert.equal(await fields.inputValue(),'Temporary name')
  shared=true
  await page.locator('#refresh').evaluate(el=>el.click())
  await noGuide()
  await settled()
  assert(!await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('Temporary name')))
  await portal.click()
  await guide.waitFor()
  assert.deepEqual(await guide.locator('option').allTextContents(),['Another computer'])
  await guide.getByRole('button',{name:'Done'}).press('Enter')
  await noGuide()
  await portal.click()
  await guide.waitFor()
  owner=false
  await page.locator('#refresh').evaluate(el=>el.click())
  await noGuide()
  await settled()
  assert(await portal.isHidden())
  owner=true
  await refresh()
  await portal.click()
  await fields.fill('Do not retain')
  await page.route('**/api/session',route=>route.fulfill({json:{user:null}}))
  await page.evaluate(()=>{
    const channel=new BroadcastChannel('luma.workspace.sessions')
    channel.postMessage({signedOut:true})
    channel.close()
  })
  await noGuide()
  assert(await portal.isHidden())
  assert(await page.locator('#desk').isHidden())
  assert.equal(imports,1)
  assert.equal(history().revision,revision)
  assert.equal(await page.evaluate(()=>copies.length),1)
  assert.deepEqual([...new Set(ops)],['state'])
})
console.log('PASS Portal move guide · owner-only, lazy import, target scope, portal address, narrow layout, revocation and sign out')

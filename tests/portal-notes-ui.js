// Exercise the real coordinator and encrypted owner transport entirely in memory.
// No microphone, external provider, browser clipboard or live workspace is used.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,hub,cloud,settled,history})=>{
  const raw='Map review #Atlas\nMira will send the final map on Tuesday.'
  const task='Mira to send the final map on Tuesday'
  const proposals=[]
  hub.ai.info=()=>({name:'Local writer',enabled:true,local:true,provider:'apple'})
  cloud.services.metrics.install(async input=>{
    proposals.push(input)
    return {reply:'- [ ] '+task,usage:{input:60,output:10}}
  })
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:undefined}))
  const host=page.locator('#organizer')
  const button=name=>page.getByRole('button',{name,exact:true})
  const search=host.getByRole('searchbox',{name:'Search notes'})
  const updated=()=>host.locator('.nl-results[aria-busy=false]').waitFor()
  const card=host.locator('article.note')
  const revision=history().revision
  await page.goto(site+'/workspace#organizer')
  await settled()
  await search.waitFor()
  await page.click('#new-note')
  await page.fill('.note-page .ne-rich',raw)
  await page.click('.ne-write summary')
  await page.getByLabel('Action items').check()
  assert.equal(proposals.length,0)
  await page.check('.ne-consent input')
  await button('Generate preview').click()
  await button('Append to note').click()
  assert.equal(proposals.length,1)
  assert.equal(hub.data.notes.length,0)
  const draft=await page.inputValue('.note-page .ne-draft')
  assert(draft.startsWith(raw) && draft.endsWith('- [ ] '+task))
  await button('Save note').click()
  await card.waitFor()
  assert.equal(hub.data.notes[0].text,draft)
  await button('Pin note').click()
  await button('Unpin note').waitFor()
  assert.equal(hub.data.notes[0].pinned,true)
  await button('Copy').click()
  const source=page.getByLabel('Original note')
  assert.equal(await source.inputValue(),draft)
  assert.deepEqual(await source.evaluate(el=>[el.selectionStart,el.selectionEnd]),[0,draft.length])
  await button('Done').click()
  await search.fill('does not match')
  await host.getByText('No matching notes').waitFor()
  await search.fill('MAP')
  await card.waitFor()
  await button('#Atlas').click()
  await updated()
  assert.equal(await search.inputValue(),'#Atlas')
  await host.getByRole('button',{name:'Open tasks 1',exact:true}).click()
  await updated()
  await page.setViewportSize({width:320,height:710})
  assert(await host.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  const box=host.getByRole('checkbox',{name:task})
  await box.click()
  await updated()
  assert.equal(await card.count(),0)
  assert.equal(hub.data.notes[0].text,draft.replace('[ ]','[x]'))
  await host.getByRole('button',{name:'Pinned 1',exact:true}).click()
  await updated()
  assert(await box.isChecked())
  await button('Edit').click()
  await page.fill('.note-page .ne-rich',raw+'\nReviewed')
  await button('Save note').click()
  await card.getByText(/Reviewed/).waitFor()
  assert.equal(await search.inputValue(),'#Atlas')
  assert.equal(hub.data.notes[0].text,raw+'\nReviewed')
  assert.equal(history().revision,revision)
  assert.equal(proposals.length,1)
  assert.equal(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]).includes('Atlas')),false)

  // Use a passage larger than the note limit without transmitting the note,
  // unrelated text or the entire transcript. Verify both sides of the relay.
  const privateLine='Boardroom caption not selected.'
  const part='Mira agreed to send the map on Tuesday.'
  const incoming=[]
  const handle=cloud.handle.bind(cloud)
  cloud.handle=(id,req,signal)=>{
    if(req.op==='organizer') incoming.push(structuredClone(req.data))
    return handle(id,req,signal)
  }
  await page.click('#new-note')
  await page.fill('.ne-rich','Keep my draft private.')
  await page.click('.ne-source summary')
  const original=page.locator('.ne-source textarea').first()
  await original.fill((privateLine+'\n').repeat(3500)+part+'\n'+privateLine)
  await original.evaluate((node,part)=>{
    const begin=node.value.indexOf(part)
    node.setSelectionRange(begin,begin+part.length)
    node.dispatchEvent(new Event('select',{bubbles:true}))
  },part)
  await button('Review in Writing tools').click()
  assert.equal(await page.getByLabel('Selected transcript passage').inputValue(),part)
  assert(await page.getByLabel('Selected transcript passage').evaluate(node=>
    document.activeElement===node && getComputedStyle(node).outlineStyle==='none'))
  assert.equal(incoming.some(i=>i.op==='insights'),false)
  await page.check('.ne-consent input')
  await button('Generate preview').click()
  await button('Append to note').waitFor()
  assert.equal(proposals.length,2)
  const requests=incoming.filter(i=>i.op==='insights')
  assert.equal(requests.length,1)
  assert.equal(requests[0].text,part)
  assert(proposals[1].text.includes(part))
  for(const item of [privateLine,'Keep my draft private.'])
    assert(!JSON.stringify([incoming,proposals[1],hub.data]).includes(item))
  await button('Cancel').click()
  await button('Discard and close').click()
  assert.equal(hub.data.notes.length,1)
  assert.equal(history().revision,revision)
  assert(!await page.evaluate(phrase=>JSON.stringify([localStorage,sessionStorage]).includes(phrase),privateLine))
})
console.log('Passed encrypted Notes workflow with an AI preview, manual copy, pinning, tasks and mobile editing.')

// Real dashboard, temporary local coordinator and synthetic model. No mic access.
import {chromium} from 'playwright'
import {mkdtempSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {start} from './apple-fixture.js'
import {handleOrganizer} from '../hub/organizer.js'
import {withKey} from './dashboard-key.js'

const dir=mkdtempSync(join(tmpdir(),'luma-notes-'))
const calls=[]
let pauseWriting
const app=await start({dir,catalog:{apps:[],browsers:[]},port:0,lanPort:0,hosts:()=>[],execute:null,
  token:randomUUID(),sample:null,providerKey:null,
  hostPlatform:'macos',think:async(payload,args)=>{
    if(args[0]==='--check') return {available:true}
    assert.equal(args[0],'--write')
    calls.push(payload)
    if(pauseWriting) await pauseWriting.promise
    return {reply:'Decision\nReview the first draft on Tuesday.\n\nAction items\nMira will prepare the map.',usage:{input:78,output:20}}
  }})
let browser
try{
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:1220,height:870},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5000)
  const origin='http://127.0.0.1:'+app.port,requests=[]
  let hold,loseReceipt=false,failHistory=false
  function delay(op){
    const started=Promise.withResolvers(),resume=Promise.withResolvers(),done=Promise.withResolvers()
    hold={op,started,resume,done}
    const guard=setTimeout(()=>{
      started.reject(Error('Timed out waiting for organizer '+op))
      resume.resolve()
    },8000).unref()
    done.promise.then(()=>clearTimeout(guard))
    return {ready:started.promise,release:()=>{resume.resolve();return done.promise}}
  }
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.origin!==origin) return route.abort()
    if(url.pathname==='/v1/organizer'){
      const data=request.postDataJSON()
      requests.push(data)
      if(loseReceipt && data.op==='previewStart'){
        loseReceipt=false
        await route.fetch()
        return route.abort()
      }
      if(failHistory && data.op==='previewHistory'){
        failHistory=false
        return route.abort()
      }
      if(data.op===hold?.op){
        const gate=hold
        hold=null
        const response=await route.fetch()
        gate.started.resolve()
        await gate.resume.promise
        try{await route.fulfill({response})}
        finally{gate.done.resolve()}
        return
      }
    }
    return route.continue()
  })
  const owner=data=>handleOrganizer(app.hub,'mac',data)
  const poll=async()=>{
    const response=page.waitForResponse(origin+'/v1/state')
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
    await (await response).finished()
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  }
  const root=page.locator('main[data-page=notes] .note-editor')
  const click=selector=>page.locator(selector).first().click()
  const drafts=root.locator('.ne-rich'),source=root.locator('.ne-draft')
  await withKey(page,app.token)
  await page.goto(origin+'/')
  await page.waitForSelector('#target svg')
  await click('[data-do=notes]:visible')
  await click('[data-do=edit-note]:visible')
  await drafts.waitFor()
  assert(await drafts.evaluate(e=>document.activeElement===e && e.hasAttribute('data-quiet-focus')))
  // Moving the caret keeps pointer focus quiet. Tabbing to the next
  // control and back restores the keyboard focus indicator.
  await drafts.press('ArrowLeft')
  assert(await drafts.evaluate(e=>e.hasAttribute('data-quiet-focus')))
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  assert(await drafts.evaluate(e=>document.activeElement===e && !e.hasAttribute('data-quiet-focus')))
  await drafts.fill('Field guide review\nWe agreed to review the draft on Tuesday. Mira will prepare the map.')
  await click('.ne-write summary')
  assert.equal(calls.length,0)
  if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,'note-editor.png')})
  assert.equal(await page.locator('.ne-provider').inputValue(),'')
  await page.selectOption('.ne-provider','apple')
  await click('.ne-pin')
  await root.locator('.ne-model-state').filter({hasText:/Default for Notes/}).waitFor()
  assert.equal(await root.locator('.ne-save').innerText(),'Publish')
  await click('.ne-generate')
  await root.locator('.ne-result textarea').waitFor()
  assert.equal(app.hub.data.notes.length,1)
  assert.equal(app.hub.data.notes[0].draft,true)
  assert.equal(calls.length,1)
  assert.equal(app.hub.data.chatRuns.length,0)
  await click('.ne-append')
  const saved=await source.inputValue()
  assert.match(saved,/Action items/)
  await click('.ne-save')
  await page.waitForSelector('main .nl-card')
  assert.equal(app.hub.data.notes[0].text,saved)
  assert.equal(app.hub.data.notes[0].draft,undefined)
  assert.equal(await page.locator('main .nl-card .nl-state').textContent(),'Published')
  await poll()
  await page.locator('.nl-results[aria-busy="false"]').waitFor()
  const loads=()=>requests.filter(r=>r.op==='list').length
  const baseline=loads()
  await poll()
  await poll()
  assert.equal(loads(),baseline,'small unchanged notes should not reload with the dashboard')
  const preview=page.getByRole('dialog',{name:'View note'})
  const reads=requests.length
  await click('main .nl-card .nl-body')
  await preview.locator('.ne-line').first().waitFor()
  assert.equal(await preview.locator('[contenteditable],textarea').count(),0)
  assert.equal(requests.length,reads)
  await page.mouse.click(4,4)
  await preview.waitFor({state:'detached'})
  await page.getByRole('button',{name:'View note'}).press('Enter')
  await preview.getByRole('button',{name:'Edit note'}).click()
  assert.equal(await source.inputValue(),saved)
  await page.setViewportSize({width:320,height:650})
  assert(await root.evaluate(n=>n.scrollWidth<=n.clientWidth+1))
  if(process.env.LUMA_SHOTS) await page.screenshot({path:join(process.env.LUMA_SHOTS,'note-phone.png')})
  await drafts.fill('An unsaved correction')
  app.hub.data.notes[0].text='Updated from the other device'
  app.hub.save()
  await click('.ne-save')
  await root.getByText(/changed on another device/).waitFor()
  assert.equal(await source.inputValue(),'An unsaved correction')
  assert.equal(app.hub.data.notes[0].text,'Updated from the other device')
  await page.keyboard.press('Escape')
  await click('.ne-accept')
  await root.waitFor({state:'detached'})
  await page.setViewportSize({width:1120,height:820})
  const rows=Array.from({length:13},(_,i)=>({id:randomUUID(),text:'Session '+i+' #Oríon\n[ ] Follow up',
    createdAt:new Date().toISOString()}))
  app.hub.data.notes.push(...rows)
  app.hub.save()
  await poll()
  const card=i=>page.locator('article[data-note="'+rows[i].id+'"]')
  const search=page.getByRole('searchbox',{name:'Search notes'})
  const listReady=()=>page.locator('.nl-results[aria-busy="false"]').waitFor()
  const query='#orion'
  await card(0).waitFor()
  const waiting=delay('list')
  await search.fill(query)
  await search.press('Enter')
  await waiting.ready
  // A remote change must survive the slower, already-computed search answer.
  rows[0].text='Revised session 0 #Oríon\n[ ] Follow up'
  app.hub.save()
  await poll()
  await waiting.release()
  await card(0).getByText(/Revised session/).waitFor()
  await listReady()
  assert(await search.evaluate(e=>document.activeElement===e))
  assert.equal(await search.inputValue(),query)
  await page.getByRole('button',{name:/^Open tasks [0-9,]+$/}).click()
  await listReady()
  await page.getByRole('button',{name:'Next',exact:true}).click()
  await card(10).waitFor()
  await listReady()
  const assertFiltered=async n=>{
    assert.equal(await search.inputValue(),query)
    assert.match(await page.locator('.nl-filter[aria-pressed=true]').textContent(),/^Open tasks [0-9,]+$/)
    assert.equal(await page.locator('.nl-position').textContent(),'Page '+n+' of '+n)
  }
  const pencil=i=>card(i).getByRole('button',{name:'Edit',exact:true})
  await pencil(10).press('Enter')
  assert.equal(await source.inputValue(),rows[10].text)
  const edited='Reviewed #orion\n[ ] One more call'
  await drafts.fill(edited)
  await click('.ne-save')
  await root.waitFor({state:'detached'})
  await card(10).getByText(/Reviewed/).waitFor()
  await listReady()
  await assertFiltered(2)
  const savedRequest=requests.findLast(r=>r.op==='edit')
  assert.deepEqual([savedRequest.id,savedRequest.notePage,savedRequest.noteFilter,savedRequest.noteQuery],
    [rows[10].id,1,'tasks',query])
  assert(await pencil(10).evaluate(e=>document.activeElement===e))

  // A note removed elsewhere cannot be resurrected by saving an open draft.
  await pencil(10).click()
  assert.equal(await source.inputValue(),edited)
  await drafts.fill('My private correction')
  app.hub.edit({kind:'notes',id:rows[10].id})
  await click('.ne-save')
  await root.getByText(/no longer exists.*draft is still here/).waitFor()
  assert.equal(await source.inputValue(),'My private correction')
  await page.keyboard.press('Escape')
  await click('.ne-accept')
  await root.waitFor({state:'detached'})
  await card(10).waitFor({state:'detached'})
  await listReady()
  await assertFiltered(2)

  // A confirmation authorizes one exact version, even while the list updates.
  const remove=i=>card(i).getByRole('button',{name:'Delete',exact:true}).click()
  const confirm=page.locator('#dialog [data-do=erase-note]')
  await remove(11)
  const {id,version}=owner({op:'draft',id:rows[11].id}).note
  owner({op:'edit',kind:'notes',id,version,text:'Second edit #orion\n[ ] Refresh'})
  await confirm.click()
  await page.locator('#modal-error').getByText(/changed on another device/).waitFor()
  assert.equal(await confirm.count(),0)
  await page.keyboard.press('Escape')
  await card(11).getByText(/Second edit/).waitFor()
  await listReady()
  await assertFiltered(2)
  const pendingDelete=delay('remove')
  await remove(11)
  await confirm.click()
  await pendingDelete.ready
  await page.keyboard.press('Escape')
  await remove(12)
  await pendingDelete.release()
  await poll()
  await card(11).waitFor({state:'detached'})
  assert.equal(await confirm.getAttribute('data-id'),rows[12].id)
  await confirm.click()
  await page.locator('#dialog').waitFor({state:'hidden'})
  await card(12).waitFor({state:'detached'})
  await listReady()
  await assertFiltered(1)
  assert.equal(await page.locator('.nl-card').count(),10)
  assert.equal(requests.filter(r=>r.op==='remove').length,3)

  // A pending draft cannot reappear after navigation or leak the search.
  const opening=delay('draft')
  await pencil(0).click()
  await opening.ready
  await page.evaluate(()=>window.lumaNavigate('activity'))
  await page.locator('#note-library').waitFor({state:'detached'})
  await opening.release()
  await page.evaluate(()=>window.lumaNavigate('notes'))
  await search.waitFor()
  await listReady()
  assert.equal(await search.inputValue(),'')
  assert.equal(await root.count(),0)
  assert.match(await page.locator('.nl-filter[aria-pressed=true]').textContent(),/^All [0-9,]+$/)
  await click('[data-do=edit-note]:visible')
  await root.waitFor()
  assert.equal(page.url(),origin+'/notes/new')
  await page.goBack()
  await root.waitFor({state:'detached'})
  assert.equal(page.url(),origin+'/notes')
  assert.equal(await page.locator('.note-recorder').count(),0)
  assert.equal(await page.evaluate(()=>/Mira will prepare|private correction|#orion/i.test(JSON.stringify([localStorage,sessionStorage]))),false)
  // The writer is a real page. Autosave runs without a preview and returns
  // an ID even if this note would be outside the current library filter.
  await click('[data-do=edit-note]:visible')
  await drafts.fill('Map for Mira')
  assert.equal(await page.locator('dialog[open]').count(),0)
  const checkpoint=delay('create')
  await checkpoint.ready
  await drafts.fill('Map for Mira and Ren')
  await checkpoint.release()
  await root.locator('.ne-sync').filter({hasText:/^Draft saved$/}).waitFor()
  const created=app.hub.data.notes.filter(n=>n.text.startsWith('Map for Mira'))
  assert.equal(created.length,1)
  assert.equal(created[0].text,'Map for Mira and Ren')
  const editorURL=origin+'/notes/'+created[0].id
  assert.equal(page.url(),editorURL)
  await page.reload()
  await drafts.waitFor()
  assert.equal(await source.inputValue(),created[0].text)
  await drafts.evaluate(node=>{
    const text=node.querySelector('*')?.firstChild||node.firstChild
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
    const leaf=walker.nextNode()
    const range=new Range()
    range.setStart(leaf,8)
    range.setEnd(leaf,12)
    const sel=getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
  })
  await root.locator('.ne-highlight:enabled').click()
  assert.equal(await page.getByLabel('Selected note text').inputValue(),'Mira')
  await root.getByLabel('Custom',{exact:true}).check()
  await root.locator('.ne-instructions').fill('Summarize this word.')
  await click('.ne-generate')
  await root.locator('.ne-replace:enabled').click()
  assert((await source.inputValue()).includes('Map for Decision'))
  const request=requests.findLast(item=>item.op==='previewStart')
  assert.equal(request.text,'Mira')
  assert.equal(request.provider,'apple')
  assert.equal(request.instructions,'Summarize this word.')
  assert(!JSON.stringify(request).includes('and Ren'))
  await click('.ne-undo')
  assert.equal(await source.inputValue(),created[0].text)
  await click('.ne-reset')
  await click('.ne-save')
  await root.waitFor({state:'detached'})
  assert.equal(page.url(),origin+'/notes')
  await page.goto(origin+'/notes#note/'+created[0].id)
  await drafts.waitFor()
  assert.equal(page.url(),editorURL)
  assert.equal(await source.inputValue(),created[0].text)
  await page.goto(origin+'/notes/new')
  await drafts.waitFor()
  assert.equal(await source.inputValue(),'')
  await page.goto(origin+'/notes#note/new')
  await drafts.waitFor()
  assert.equal(page.url(),origin+'/notes/new')
  assert.equal(await source.inputValue(),'')
  await page.goto(origin+'/notes/'+randomUUID())
  await page.waitForURL(origin+'/notes')
  assert.equal(await root.count(),0)

  // Leaving immediately flushes text to a private draft before navigating.
  await click('[data-do=edit-note]:visible')
  const pending='Check the map and write the summary for Tuesday.'
  await drafts.fill(pending)
  await click('[data-do=goals]:visible')
  await page.waitForURL(origin+'/goals')
  const opened=app.hub.data.notes.find(n=>n.text===pending)
  assert.equal(opened?.draft,true)
  await click('[data-do=notes]:visible')
  await page.getByRole('button',{name:/^Drafts [1-9]/}).click()
  await listReady()
  const current=page.locator('article[data-note="'+opened.id+'"]')
  await current.locator('.nl-edit').click()
  assert.equal(await source.inputValue(),pending)
  const revised=pending+' Wednesday too.'
  await drafts.fill(revised)
  await page.goBack()
  await root.waitFor({state:'detached'})
  await page.waitForURL(origin+'/notes')
  await current.getByText(/Wednesday too/).waitFor()
  await current.locator('.nl-edit').click()
  assert.equal(await source.inputValue(),revised)
  loseReceipt=true
  pauseWriting=Promise.withResolvers()
  await click('.ne-write summary')
  await click('.ne-generate')
  await root.locator('.ne-history-list [data-preview-id]').first().waitFor()
  assert.equal(app.hub.data.notePreviews[0].state,'running')
  const count=calls.length
  await click('[data-do=goals]:visible')
  await page.waitForURL(origin+'/goals')
  pauseWriting.resolve()
  assert.equal(loseReceipt,false)
  failHistory=true
  await click('[data-do=notes]:visible')
  await current.locator('.nl-edit').click()
  await root.locator('.ne-history-list [data-preview-id]:enabled').first().waitFor({state:'attached'})
  assert.equal(failHistory,false)
  await click('.ne-write summary')
  const previous=root.locator('.ne-history')
  if(!await previous.evaluate(el=>el.open)) await previous.locator('summary').click()
  await previous.locator('[data-preview-id]:enabled').first().click()
  await root.locator('.ne-result textarea').waitFor()
  assert.equal(await source.inputValue(),revised)
  assert.equal(calls.length,count,'Opening a finished preview never generates a new model call')
  assert.equal(app.hub.data.notePreviews[0].state,'complete')
  const shares=[]
  const slug='abcdefghijklmnopqrstuvwx'
  app.hub.publicNotes={signedIn:true,publicNote:async(self,op,id,text)=>{
    assert.equal(self,'mac')
    assert.equal(id,opened.id)
    shares.push({op,text})
    return {slug:op==='sharePublicNote'?slug:null}
  }}
  await page.reload()
  await root.getByRole('button',{name:'Share note',exact:true}).click()
  const share=page.getByRole('dialog',{name:'Share note',exact:true})
  await share.getByRole('button',{name:'Create public link'}).click()
  await share.getByLabel('Public link').waitFor()
  assert.match(await share.getByLabel('Public link').inputValue(),new RegExp('/workspace/public/notes/'+slug+'$'))
  assert.deepEqual(shares.at(-1),{op:'sharePublicNote',text:revised})
  await share.getByRole('button',{name:'Stop sharing'}).click()
  await share.getByText('Sharing stopped.').waitFor()
  await share.getByRole('button',{name:'Close',exact:true}).click()
  const linked={id:randomUUID(),text:'@Universe[system;System;Coordinator%20%C2%B7%2084870f4b]',createdAt:new Date().toISOString()}
  app.hub.data.notes.unshift(linked)
  app.hub.save()
  await page.goto(origin+'/notes')
  const referenceCard=page.locator('article[data-note="'+linked.id+'"]')
  await referenceCard.locator('.nl-view').click()
  const documents=[]
  page.on('request',request=>{if(request.isNavigationRequest()) documents.push(request.resourceType())})
  await page.locator('.nl-preview .ne-reference').click()
  await page.getByRole('dialog',{name:'System',exact:true}).waitFor()
  assert.equal(page.url(),origin+'/universes/system?space=84870f4b')
  assert.deepEqual(documents,[])
  await page.goBack()
  await referenceCard.waitFor()
  assert.deepEqual(errors,[])
  console.log('Desktop Notes passed private drafts, publication, background previews, search, pagination, conflicts, navigation and 320px checks.')
}finally{
  pauseWriting?.resolve()
  await browser?.close()
  app.close()
  rmSync(dir,{recursive:true,force:true})
}

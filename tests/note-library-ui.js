// Simulated Notes inventory and real projection logic, with no server, disk
// store, clipboard or network. Exercise the two different dashboard shells.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {handleOrganizer} from '../hub/organizer.js'

const origin='https://library.test',errors=[]
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
async function exercise(portal){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',locale:'en-US',viewport:{width:1024,height:800},
    reducedMotion:'reduce',hasTouch:true})
  page.setDefaultTimeout(4500)
  page.on('pageerror',e=>errors.push(e.message))
  const styles=portal?['workspace.css','workspace-organizer.css']:['app.css','panels.css','appearance.css']
  styles.push('theme.css','workflows.css','note-editor.css','note-library.css')
  const body=portal?'<main class="stage"><section class="page" id="organizer"><div id="host"></div></section></main>':
    '<div id="app"><main data-view="list"><section id="content"><div id="host"></div></section></main></div>'
  await page.route('**/*',r=>{
    const url=new URL(r.request().url()),name=url.pathname.slice(1)
    if(url.origin===origin && r.request().method()==='GET'){
      if(!name) return r.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en"><meta charset="utf-8">
        <title>Notes</title>${styles.map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')}
        <script src="/theme.js"></script><body>${body}</body></html>`})
      if([...styles,'theme.js','workflows.js','note-lines.js','note-library.js','note-rich.js','note-attachments.js','diagram.js','diagram-export.js','workflow-plan.js','inter.woff2'].includes(name))
        return r.fulfill({path:fileURLToPath(new URL((name.startsWith('workspace')?'../site/public/':'../web/')+name,import.meta.url))})
    }
    errors.push('Unexpected network request')
    return r.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  const brief='Field guide\r\n- [ ] Pack camera\r\n* [X] Check the weather\n~~~\n[ ] Code sample\n~~~\n#Café'
  const literal='<img src=x>\nSample text #workshop'
  const data={timers:[],notes:[literal,brief,'Weekend plans\nMeet at the garden after lunch. #work',
    'A large note\n'+'x'.repeat(680)+' #'+('t'.repeat(116)),
    '# Plan\n**Next**\n| One | Two |\n| --- | --- |\n| Now | Later |\n```luma-diagram\ncanvas 960 600\nA box 22 24 120 60 "Start"\n```',
    ...Array.from({length:7},(_,i)=>'Draft '+(i+1))].map((text,id)=>({
      id:String(id),text,createdAt:'2026-06-05T17:03:00Z',...(id===2?{pinned:true}:{})}))}
  const slug='a'.repeat(24)
  let publicLink=null,failStatus=true
  const hub={data,identity:()=>({id:'owner'}),save(){},publicNotes:{signedIn:true,async publicNote(_self,op,id,text){
    assert.equal(id,'0')
    if(op==='publicNoteStatus' && failStatus){failStatus=false;throw Error('Public linking is temporarily unavailable.')}
    if(op==='sharePublicNote'){assert.equal(text,literal);publicLink=slug}
    if(op==='revokePublicNote') publicLink=null
    return {slug:publicLink}
  }}}
  const list=options=>handleOrganizer(hub,'browser',{op:'list',...options})
  const requests=[]
  let hold
  function stall(){
    const entered=Promise.withResolvers(),ready=Promise.withResolvers()
    hold={entered,ready}
    return {entered:entered.promise,release:ready.resolve}
  }
  await page.exposeFunction('project',async payload=>{
    requests.push(payload)
    const result=list(payload)
    if(hold){
      const {entered,ready}=hold
      hold=null
      entered.resolve()
      await ready.promise
    }
    return result
  })
  await page.goto(origin)
  await page.evaluate(async seed=>{
    const {noteLibrary}=await import('/note-library.js')
    const f=window.f={noteLibrary,actions:[],bubbled:0,feedback:[]}
    const notify=name=>(note,event)=>{
      f.actions.push([name,note.id,event.currentTarget.tagName])
      if(name==='copy') f.copied=note.text
    }
    document.addEventListener('click',e=>{if(e.target.closest('[data-do]')) f.bubbled++})
    const library=f.library=noteLibrary(document.querySelector('#host'),{
      load:project,edit:notify('edit'),remove:notify('delete'),copy:notify('copy'),status:text=>f.feedback.push(text)
    })
    if(seed) library.update(seed)
    else await library.reload()
  },portal?list():null)
  const field=page.getByRole('searchbox',{name:'Search notes'})
  const cards=page.locator('article.note'),note=id=>page.locator('article[data-note="'+id+'"]')
  const btn=(name,scope=page)=>scope.getByRole('button',{name,exact:true})
  const settled=()=>page.locator('.nl-results[aria-busy=false]').waitFor({state:'attached'})
  const select=async name=>{await btn(name).click();await settled()}
  const check=page.getByRole('checkbox',{name:'Pack camera'})
  const params=()=>page.evaluate(()=>[f.library.page,f.library.query,f.library.filter])
  const layout=async(width,theme)=>{
    await page.setViewportSize({width,height:725})
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme)
    const issues=await page.evaluate(async()=>(await axe.run('#host',{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
    assert.deepEqual(issues,[],theme+' mode at '+width+'px')
    const clipped=await page.locator('#host, #host *').evaluateAll(nodes=>nodes.filter(n=>n.clientWidth &&
      (n.scrollWidth>n.clientWidth+1 || n.getBoundingClientRect().right>innerWidth+1)).map(node=>node.className))
    assert.deepEqual(clipped,[])
  }
  assert.equal(await cards.count(),10)
  assert.equal(await cards.first().getAttribute('data-note'),'2')
  assert.equal(await note(0).locator('.org-note').innerText(),literal)
  assert.equal(await note(0).locator('.org-note .nl-tag').textContent(),'#workshop')
  await btn('Share note',note(0)).click()
  const share=page.getByRole('dialog',{name:'Share note'})
  await share.getByText('Public linking is temporarily unavailable.').waitFor()
  assert(await btn('Create public link',share).isDisabled())
  await btn('Retry',share).click()
  await btn('Create public link',share).click()
  await share.getByLabel('Public link').waitFor()
  assert.equal(await share.getByLabel('Public link').inputValue(),'https://luma.kaikoh.io/workspace/public/notes/'+slug)
  await btn('Stop sharing',share).click()
  await share.getByText('Sharing stopped.').waitFor()
  await btn('Close',share).click()
  await share.waitFor({state:'detached'})
  const rich=note(4).locator('.nl-body')
  await rich.getByRole('img',{name:/Diagram.*Start/}).waitFor()
  assert.doesNotMatch(await rich.innerText(),/canvas 960|luma-diagram|\*\*Next|# Plan/)
  assert.equal(await rich.locator('strong').innerText(),'Next')
  assert.equal(await rich.getByRole('cell').last().innerText(),'Later')
  if(process.env.LUMA_SHOTS) await note(4).screenshot({path:process.env.LUMA_SHOTS+'/note-row-'+(portal?'portal':'app')+'.png'})
  assert.equal(await note(1).locator('pre code').innerText(),'[ ] Code sample')
  assert.equal(await page.locator('#host img').count(),0)
  assert.equal(await page.getByRole('checkbox').count(),2,'Code examples stay literal')
  assert.equal(await btn('Plan a task').count(),0,'Planning requires an explicit integration')
  assert.equal(await field.getAttribute('maxlength'),'120')
  assert.equal(await note(0).locator('[data-do=edit-note]').getAttribute('data-id'),'0')
  assert.equal(await btn('Copy').count(),0,'Copy is only in the preview')
  const preview=page.getByRole('dialog',{name:'View note'})
  const view=id=>btn('View note',note(id))
  const focusRing=button=>btn(button,preview).evaluate(el=>[document.activeElement===el,getComputedStyle(el).outlineStyle])
  const baseline=requests.length
  await btn('Edit',note(0)).click()
  await note(0).locator('.nl-body').click({position:{x:12,y:9}})
  await preview.locator('.ne-line').first().waitFor()
  assert.deepEqual(await focusRing('Close preview'),[true,'none'],'Click retains focus without a ring')
  await page.keyboard.press('Escape')
  await preview.waitFor({state:'detached'})
  assert.deepEqual(await view(0).evaluate(el=>[document.activeElement===el,getComputedStyle(el).outlineStyle]),
    [true,'none'],'Escape after a pointer-opened preview restores quiet focus')
  await view(0).click()
  await preview.locator('.ne-line').first().waitFor()
  for(const key of ['Meta','Control','Alt','Control+c']){
    await page.keyboard.press(key)
    assert.deepEqual(await focusRing('Close preview'),[true,'none'],key+' did not move focus')
  }
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  await page.keyboard.press('Escape')
  await preview.waitFor({state:'detached'})
  assert.deepEqual(await view(0).evaluate(el=>[document.activeElement===el,getComputedStyle(el).outlineStyle]),
    [true,'none'],'A shortcut or an app switch should not turn on the focus ring')
  await page.keyboard.press('Tab')
  assert.ok(await page.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle!=='none'),'Tab restores keyboard focus')
  await view(0).click()
  await preview.locator('.ne-line').first().waitFor()
  await page.keyboard.press('Shift+Tab')
  assert.deepEqual(await focusRing('Edit note'),[true,'solid'],'Keyboard navigation restores the ring')
  await page.keyboard.press('Tab')
  assert.deepEqual(await focusRing('Close preview'),[true,'solid'])
  assert.equal(await preview.locator('img,textarea,input,[contenteditable]').count(),0)
  assert.equal(await preview.locator('.ne-line').first().textContent(),'<img src=x>')
  await btn('Copy',preview).click()
  await btn('Delete',note(0)).click()
  assert.deepEqual(await page.evaluate(()=>[f.actions,f.bubbled]),[[['edit','0','BUTTON'],['copy','0','BUTTON'],['delete','0','BUTTON']],0])
  await view(1).press('Enter')
  assert.deepEqual(await focusRing('Close preview'),[true,'solid'],'Keyboard-opened preview retains its ring')
  const checkInPreview=preview.getByRole('checkbox',{name:'Pack camera'})
  assert(await checkInPreview.isDisabled())
  assert.equal(await preview.getByRole('checkbox').count(),2)
  await page.keyboard.press('Escape')
  await preview.waitFor({state:'detached'})
  assert(await view(1).evaluate(el=>el===document.activeElement && getComputedStyle(el).outlineStyle!=='none'),
    'Escape after keyboard use keeps the visible return target')
  await view(4).tap()
  assert.deepEqual(await focusRing('Close preview'),[true,'none'],'A tap behaves like a click')
  await preview.getByRole('img',{name:/Diagram.*Start/}).waitFor()
  assert.equal(await preview.getByRole('heading',{level:1}).innerText(),'Plan')
  assert.equal(await preview.locator('strong').innerText(),'Next')
  assert.equal(await preview.getByRole('cell').last().innerText(),'Later')
  assert.equal(await preview.getByRole('table').getAttribute('aria-description'),null)
  await layout(940,'light')
  if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/preview-'+(portal?'portal':'app')+'.png'})
  await layout(320,portal?'light':'dark')
  await btn('Expand diagram',preview).click()
  const viewer=page.getByRole('dialog',{name:'Diagram preview'})
  await btn('Zoom in',viewer).click()
  assert(await viewer.locator('.dg-viewport').evaluate(el=>el.scrollWidth>=el.clientWidth*1.9))
  await btn('Fit canvas',viewer).click()
  assert(await viewer.locator('.dg-viewport').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.keyboard.press('Escape')
  await viewer.waitFor({state:'detached'})
  await preview.getByRole('img',{name:/Diagram.*Start/}).waitFor()
  const bar=await preview.locator('.luma-modal-head').boundingBox()
  const titleBox=await preview.locator('.luma-modal-title').boundingBox()
  assert(titleBox.y>=bar.y+8 && titleBox.y+titleBox.height<=bar.y+bar.height-8)
  if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/preview-'+(portal?'portal':'app')+'-mobile.png'})
  await btn('Edit note',preview).click()
  assert.deepEqual(await page.evaluate(()=>f.actions.at(-1)),['edit','4','BUTTON'])
  assert.equal(requests.length,baseline,'Reading a note needs no draft or write request')
  await view(3).click()
  await preview.getByText(/x{680}/).waitFor()
  await btn('Close preview',preview).click()
  await note(0).locator('.nl-body').evaluate(el=>{
    window.getSelection().selectAllChildren(el)
    el.click()
    window.getSelection().removeAllRanges()
  })
  assert.equal(await preview.count(),0,'Selecting text leaves the note closed')
  // Some hosts paint a ring on dialog autofocus even after a click. Make
  // that behavior deterministic without changing native focus or tab order.
  const hostRing=await page.addStyleTag({content:'.nl-preview button[autofocus]:focus{outline:2px solid Highlight}'})
  await view(1).click()
  assert.deepEqual(await focusRing('Close preview'),[true,'none'])
  await page.emulateMedia({forcedColors:'active'})
  assert.deepEqual(await focusRing('Close preview'),[true,'solid'],'Forced colors keep the host focus indicator')
  await page.keyboard.press('Escape')
  await page.emulateMedia({forcedColors:'none'})
  await hostRing.evaluate(el=>el.remove())
  await layout(940,'light')
  await layout(320,portal?'light':'dark')
  await btn('Show full note',note(3)).click()
  await page.evaluate(()=>f.library.reload())
  assert(await btn('Show less').isVisible())
  await select('Next')
  assert.equal(await cards.count(),2)
  assert.deepEqual(await params(),[1,'','all'])
  assert(await cards.first().evaluate(el=>el===document.activeElement))
  await select('Previous')

  // A delayed coordinator read must not replace a later query or reset the caret.
  const held=stall()
  await field.fill('Weekend')
  await field.press('Enter')
  await held.entered
  await field.fill('draft')
  await field.fill('  CAFE  ')
  await field.evaluate(el=>el.setSelectionRange(3,5,'backward'))
  await page.waitForTimeout(300)
  held.release()
  await settled()
  assert.equal(await cards.count(),1)
  assert.deepEqual(await params(),[0,'CAFE','all'])
  assert.deepEqual(await field.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    [true,'  CAFE  ',3,5,'backward'])
  assert.deepEqual(requests.slice(-2).map(x=>x.noteQuery),['Weekend','CAFE'])
  await page.evaluate(stale=>f.library.update(stale),list({noteQuery:'Weekend'}))
  assert.equal(await cards.first().getAttribute('data-note'),'1')
  await field.press('Escape')
  await settled()
  await select('#work')
  assert.equal(await cards.count(),1,'Exact tag search excludes longer tags')
  await select('Clear search')

  const pin=btn('Pin note',note(1))
  await pin.focus()
  await page.keyboard.press('Enter')
  await settled()
  assert.equal(await cards.first().getAttribute('data-note'),'1')
  assert(await btn('Unpin note',note(1)).evaluate(el=>el===document.activeElement))
  assert.equal(requests.at(-1).pinned,true)
  await select(/^Pinned [0-9,]+$/)
  assert.equal(await cards.count(),2)
  const before=list().notes[0]
  const saving=stall()
  await check.focus()
  await page.keyboard.press('Space')
  await saving.entered
  await page.keyboard.press('Space')
  assert(!await check.isChecked(),'Wait for the confirmed mutation')
  saving.release()
  await settled()
  assert.deepEqual(requests.filter(p=>p.op==='toggle'),[
    {op:'toggle',kind:'notes',noteFilter:'pinned',notePage:0,noteQuery:'',line:1,checked:true,id:'1',version:before.version}
  ])
  assert(await check.isChecked())
  assert(await check.evaluate(el=>el===document.activeElement))
  await check.click()
  await settled()
  await select(/^Open tasks [0-9,]+$/)
  assert.equal(await cards.count(),1)
  await check.click()
  await settled()
  assert.match(await page.locator('.nl-empty').innerText(),/No open tasks/)
  await select('Show all notes')

  // Stale writes require an explicit refresh. Never auto-retry a mutation.
  data.notes[1].text='Other browser edit'
  await btn('Unpin note',note(1)).click()
  await page.getByRole('alert').waitFor()
  assert.equal(requests.at(-1).op,'pin')
  assert.equal(data.notes[1].pinned,true)
  await select('Refresh notes')
  assert.equal(await note(1).locator('.nl-body').textContent(),'Other browser edit')
  await select('Next')
  data.notes.length=3
  await page.evaluate(snapshot=>f.library.update(snapshot),list({notePage:1}))
  assert.deepEqual(await params(),[0,'','all'])
  assert.equal(await cards.count(),3)
  // Coalesce external updates into one fresh request behind the in-flight read.
  await view(0).click()
  await preview.waitFor()
  const sync=stall(),count=requests.length
  await page.evaluate(()=>{void f.library.reload()})
  await sync.entered
  data.notes[0].text='Incoming update'
  await page.evaluate(()=>{void f.library.reload();void f.library.reload()})
  sync.release()
  await settled()
  assert.equal(await preview.count(),0,'The old preview is removed on a version change')
  assert.equal(await note(0).locator('.nl-body').textContent(),'Incoming update')
  assert.equal(requests.length,count+2)
  // A rolling update can return unchanged note versions with a new capability.
  await page.evaluate(snapshot=>f.library.update(snapshot),{...list(),publishV1:false})
  assert.equal(await cards.locator('.nl-state').count(),0)
  assert.equal(await btn('Drafts 0').count(),0)
  await page.evaluate(snapshot=>f.library.update(snapshot),list())
  assert.equal(await cards.getByText('Published',{exact:true}).count(),3)
  await select('Drafts 0')
  assert.match(await page.locator('.nl-empty').innerText(),/No drafts/)
  const bytes=Buffer.from('Prior text')
  const file={id:'receipt',name:'Receipt.txt',mime:'text/plain',size:bytes.length,
    fingerprint:createHash('sha256').update(bytes).digest('hex')}
  data.cloud={expires:Date.now()+120000}
  data.devices=[{id:'browser',accountId:'owner',platform:'web',cloudPin:true,expiresAt:new Date(data.cloud.expires).toISOString()}]
  hub.noteFiles={handle:(_hub,_self,row)=>{
    assert.equal(row.text,'Incoming update')
    return {id:file.id,offset:0,bytes:bytes.toString('base64url')}
  }}
  data.notes[0].attachments=[file]
  const prior=list().notes.find(n=>n.id==='0')
  list({op:'edit',kind:'notes',draft:true,checkpoint:true,id:prior.id,version:prior.version,text:'Private edit'})
  delete data.notes[0].attachments
  await page.evaluate(()=>f.library.reload())
  assert.equal(await cards.count(),1)
  assert.equal(await cards.locator('.nl-state').textContent(),'Draft')
  assert.equal(await btn('Drafts 1').getAttribute('aria-pressed'),'true')
  await layout(320,portal?'light':'dark')
  await view(0).click()
  assert.equal(await preview.locator('.nl-read').innerText(),'Private edit')
  await btn('View published',preview).press('Enter')
  await btn('Load file',preview).waitFor()
  assert.deepEqual(requests.at(-1),{op:'published',kind:'notes',id:'0'})
  assert.equal(await preview.locator('.nl-state').textContent(),'Published')
  assert.equal(await preview.locator('.ne-line').first().innerText(),'Incoming update')
  await btn('Load file',preview).click()
  await preview.getByRole('link',{name:'Download'}).waitFor()
  assert.deepEqual(requests.at(-1),{op:'attachment',action:'read',id:'0',fileId:'receipt',offset:0,published:true})
  await layout(320,portal?'light':'dark')
  if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/published-'+(portal?'portal':'app')+'.png'})
  await btn('View draft',preview).click()
  assert.equal(await preview.locator('.nl-read').innerText(),'Private edit')
  assert.equal(await preview.locator('.nf-row').count(),0)
  await btn('View published',preview).click()
  await btn('View draft',preview).waitFor()
  await btn('Copy',preview).click()
  assert.equal(await page.evaluate(()=>f.copied),'Incoming update')
  assert.equal(await note(0).locator('.nl-body').textContent(),'Private edit')
  await select('All 3')
  delete hub.noteFiles
  delete data.cloud
  delete data.devices
  const gone=stall()
  await field.fill('Other')
  await field.press('Enter')
  await gone.entered
  await page.evaluate(()=>f.library.dispose())
  gone.release()
  await page.evaluate(()=>f.library.update({libraryV1:true,notes:[]}))
  assert.equal(await page.locator('#host').textContent(),'')

  // Planning is an editable handoff. No task is checked, no note is saved,
  // and a canceled or superseded permission check cannot open another screen.
  data.notes[0].text=brief+'\r\n  * [ ] Send the photos\n[x] Back up files'
  data.notes[1].text='- [x] Complete'
  data.notes[2].text='- [ ] '+('y'.repeat(1510))
  const source=list(),original=source.notes.find(n=>n.id==='0'),writes=requests.length
  await page.evaluate(snapshot=>{
    f.plans=[]
    f.allowed=false
    f.library=f.noteLibrary(document.querySelector('#host'),{
      load:project,canSchedule:()=>f.allowed,status:text=>f.feedback.push(text),
      plan(value,signal){
        f.pending=Promise.withResolvers()
        f.plans.push({value,signal})
        return f.pending.promise
      }
    })
    f.library.update(snapshot)
  },source)
  const review=page.getByRole('group',{name:'Plan a task'})
  const open=btn('Plan a task',note(0)),pick=review.getByRole('combobox',{name:'Open task'})
  const draft=review.getByRole('textbox',{name:'Task text'}),goal=btn('Review goal',review)
  const schedule=btn('Schedule Agent task',review),cancel=btn('Cancel',review)
  const plans=()=>page.evaluate(()=>f.plans.map(p=>p.value))
  const aborted=()=>page.evaluate(()=>f.plans.at(-1).signal.aborted)
  const permission=allow=>page.evaluate(value=>{f.allowed=value;f.library.syncPlan()},allow)
  assert.equal(await btn('Plan a task',note(1)).count(),0)
  await btn('Plan a task',note(2)).click()
  assert.equal((await draft.inputValue()).length,1510,'Never silently truncate a long checklist line')
  assert(await goal.isDisabled())
  await draft.fill(' ')
  assert(await goal.isDisabled())
  await draft.fill('Short task')
  assert(await goal.isEnabled())
  await draft.press('End')
  await page.keyboard.insertText('A'.repeat(1501))
  assert.equal(await draft.inputValue(),'Short task')
  assert.match(await review.getByRole('status').textContent(),/1,500/)
  await cancel.click()
  await open.press('Enter')
  assert(await pick.evaluate(el=>document.activeElement===el))
  assert.deepEqual(await pick.locator('option').evaluateAll(a=>a.map(o=>o.value)),['1','7'])
  assert.equal(await draft.inputValue(),'Pack camera')
  assert.equal(await draft.getAttribute('maxlength'),'1500')
  assert.equal(await schedule.count(),0)
  await draft.fill('Pack a spare camera')
  await pick.selectOption('7')
  assert.equal(await draft.inputValue(),'Send the photos')
  await draft.fill('Share the photos on Friday')
  await pick.selectOption('1')
  assert.equal(await draft.inputValue(),'Pack a spare camera')
  await pick.selectOption('7')
  assert.equal(await draft.inputValue(),'Share the photos on Friday')
  await permission(true)
  await layout(940,'light')
  await layout(320,portal?'light':'dark')
  await draft.focus()
  await draft.evaluate(el=>el.setSelectionRange(2,9,'backward'))
  await page.evaluate(seed=>f.library.update(seed),source)
  assert.deepEqual(await draft.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd,el.selectionDirection]),
    [true,2,9,'backward'])
  assert.deepEqual(await plans(),[])
  await schedule.press('Enter')
  await goal.evaluate(el=>el.click())
  assert.deepEqual(await plans(),[{note:original,line:7,text:'Share the photos on Friday',kind:'schedule'}])
  assert(await goal.isDisabled() && await schedule.isDisabled())
  await permission(false)
  assert(await aborted())
  assert.equal(await schedule.count(),0)
  await page.evaluate(()=>f.pending.resolve(true))
  assert.equal(await draft.inputValue(),'Share the photos on Friday')
  await permission(true)
  await page.evaluate(()=>f.allowed=false) // revoked after paint, before click
  await schedule.click()
  assert.equal((await plans()).length,1)
  assert.match(await review.getByRole('status').textContent(),/no longer available/)
  await goal.click()
  await page.evaluate(()=>f.pending.reject(Error('The note changed. <img src=x>')))
  assert.match(await review.getByRole('status').textContent(),/note changed.*<img/)
  assert.equal(await review.locator('img').count(),0)
  assert.equal(await draft.inputValue(),'Share the photos on Friday')
  await goal.click()
  await cancel.press('Escape')
  assert.equal(await review.count(),0)
  assert(await open.evaluate(el=>document.activeElement===el))
  assert(await aborted())
  await open.click()
  await page.evaluate(()=>f.pending.reject(Error('Late check')))
  assert.equal(await review.getByRole('status').textContent(),'')
  assert.equal(await draft.inputValue(),'Pack camera')
  await goal.click()
  await page.evaluate(()=>{
    const dialog=document.createElement('dialog')
    dialog.append(document.createElement('button'))
    document.body.append(dialog)
    dialog.showModal()
    f.pending.resolve(true)
  })
  assert.equal(await review.count(),0)
  assert(await page.evaluate(()=>!!document.activeElement.closest('dialog')))
  await page.evaluate(()=>document.querySelector('dialog').remove())
  assert.deepEqual((await plans()).at(-1),{note:original,line:1,text:'Pack camera',kind:'goal'})
  assert.equal(requests.length,writes)
  assert.equal(data.notes[0].text,original.text)
  assert.equal(await check.isChecked(),false)
  await open.click()
  await goal.click()
  data.notes[0].text='[ ] Replaced task'
  await page.evaluate(seed=>f.library.update(seed),list())
  assert(await aborted())
  assert.equal(await review.count(),0)
  await page.evaluate(()=>f.pending.resolve(true))
  await open.click()
  assert.equal(await draft.inputValue(),'Replaced task')
  await goal.click()
  await field.fill('Replaced')
  assert(await aborted())
  await page.evaluate(()=>f.pending.reject(Error('Late search response')))
  await field.press('Enter')
  await settled()
  await open.click()
  await goal.click()
  await page.evaluate(()=>{f.library.dispose();f.pending.reject(Error('Late account response'))})
  assert(await aborted())
  assert.equal(await page.locator('#host').textContent(),'')
  assert.deepEqual(await page.evaluate(()=>[sessionStorage.length,localStorage.length]),[0,0])
  await page.close()
}
try{
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors,[])
  console.log('PASS Notes library · desktop, portal, 320px, accessibility, queries, tags, pinning, tasks, review and stale responses')
}finally{await browser.close()}

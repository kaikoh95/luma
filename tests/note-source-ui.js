// Generated text and in-memory files. No real transcripts or external services.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {passages} from '../web/note-passages.js'

const origin='https://source.test',errors=[]
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
async function exercise(portal){
  const page=await browser.newPage({locale:'en-US',offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    viewport:{width:1024,height:800}})
  page.setDefaultTimeout(4000)
  page.on('pageerror',e=>errors.push(e.message))
  const styles=portal?['workspace.css','workspace-organizer.css']:['app.css','panels.css','appearance.css']
  styles.push('note-editor.css','note-source.css')
  await page.route('**/*',r=>{
    const url=new URL(r.request().url()),name=url.pathname.slice(1)
    if(url.origin===origin && r.request().method()==='GET'){
      if(!name) return r.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en"><meta charset="utf-8">
        <title>Notes</title>${styles.map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')}
        <body><dialog aria-label="Note editor" class="${portal?'org-dialog':''}"><div class="note-editor">
        <div class="ne-source"></div></div></dialog></body></html>`})
      if([...styles,'note-passages.js','note-source.js','inter.woff2'].includes(name)) return r.fulfill({
        path:fileURLToPath(new URL((name.startsWith('workspace')?'../site/public/':'../web/')+name,import.meta.url))})
    }
    errors.push('Unexpected request')
    return r.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {noteSource}=await import('/note-source.js')
    const f=window.f={notes:[],staged:[],changes:0,blocked:false,accept:true}
    const host=document.querySelector('.ne-source')
    f.mount=canReview=>{
      f.pane=noteSource(host,{
        canReview,blocked:()=>f.blocked,invalidate:()=>f.changes++,
        insert:text=>{f.notes.push(text);return f.accept},
        review:part=>{f.staged.push(part);return f.accept}
      })
    }
    document.querySelector('dialog').showModal()
    f.mount(true)
  })
  const dialog=page.getByRole('dialog'),toggle=page.locator('summary')
  const field=page.getByRole('textbox',{name:'Transcript',exact:true})
  const button=name=>page.getByRole('button',{name,exact:true})
  const preview=page.getByRole('region',{name:'Excerpt preview'})
  const choose=page.getByRole('combobox',{name:'Choose a passage'})
  const status=page.getByRole('status')
  const add=button('Insert into note'),stage=button('Review in Writing tools')
  const calls=()=>page.evaluate(()=>[f.notes.length,f.staged.length,f.changes,f.pane.dirty])
  const select=(start,end)=>field.evaluate((el,[start,end])=>{
    el.focus()
    el.setSelectionRange(start,end,'backward')
    el.dispatchEvent(new Event('select',{bubbles:true}))
  },[start,end])
  const layout=async width=>{
    await page.setViewportSize({width,height:720})
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,!portal && width===320?'dark':'light')
    const issues=await dialog.evaluate(async el=>(await axe.run(el,{runOnly:{
      type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
    assert.deepEqual(issues,[],(portal?'Portal':'Desktop')+' '+width)
    assert(await dialog.evaluate(el=>[el,...el.querySelectorAll('summary,textarea,button,select,pre,.ns-choice')].every(node=>
      !node.clientWidth || node.scrollWidth<=node.clientWidth+1 && node.getBoundingClientRect().right<=el.getBoundingClientRect().right)))
  }
  assert.equal(await field.count(),0)
  assert.deepEqual(await calls(),[0,0,0,false])
  await toggle.press('Space')
  await page.keyboard.press('Tab')
  assert(await button('Import transcript').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Tab')
  assert(await field.evaluate(el=>el===document.activeElement))
  const input='[00:12] Mira: Next point.\n\n'.repeat(400)+'<img src=x> 🪴\n'
  const parts=passages(input)
  const part=i=>input.slice(parts[i].start,parts[i].end)
  await field.fill(input)
  assert.equal(await preview.textContent(),part(0))
  assert.equal(await choose.locator('option:checked').textContent(),'Passage 1 of '+parts.length)
  await layout(1000)
  await button('Next passage').press('Enter')
  assert.equal(await preview.textContent(),part(1))
  await stage.click()
  assert.deepEqual(await page.evaluate(()=>f.staged),[{text:part(1),label:'Passage 2 of '+parts.length}])
  await button('Previous passage').click()
  await choose.selectOption(String(parts.length-1))
  assert.equal(await preview.textContent(),part(parts.length-1))
  assert.equal(await page.locator('img').count(),0)
  await layout(320)
  const start=parts[0].end-10,end=parts[0].end+6
  await select(start,end)
  assert.equal(await preview.textContent(),input.slice(start,end))
  assert.match(await page.locator('.ns-range').textContent(),/Selection.*16 characters/)
  await stage.click()
  await add.click()
  assert.equal(await page.evaluate(()=>f.notes[0]),input.slice(start,end))
  assert.deepEqual(await page.evaluate(()=>f.staged.at(-1)),{text:input.slice(start,end),label:'Selection'})
  assert.deepEqual(await calls(),[1,2,1,true])
  const emoji=input.indexOf('🪴')
  await select(emoji,emoji+1)
  assert(await stage.isDisabled() && await add.isDisabled())
  await select(0,4501)
  assert(await stage.isDisabled() && await add.isDisabled())
  assert.match(await status.textContent(),/4,500/)
  assert.equal(await preview.count(),0)
  await select(0,4500)
  assert.equal((await preview.textContent()).length,4500)
  await page.evaluate(()=>f.pane.setBusy(true))
  assert(await stage.isDisabled())
  assert(await add.isEnabled())
  await page.evaluate(()=>{f.pane.setBusy(false);f.blocked=true})
  await stage.click()
  await add.click()
  assert.deepEqual(await calls(),[1,2,1,true])
  await page.evaluate(()=>{f.blocked=false;f.accept=false})
  await stage.click()
  await add.click()
  assert.deepEqual(await calls(),[2,3,1,true])
  assert.equal(await field.inputValue(),input)
  await page.evaluate(()=>f.accept=true)
  await field.fill('🪴'.repeat(80000))
  assert.equal((await field.inputValue()).length,160000)
  assert.equal((await preview.textContent()).length<=4500,true)
  await select(0,2)
  const paste=value=>field.evaluate((el,text)=>{
    const data=new DataTransfer()
    data.setData('text/plain',text)
    return el.dispatchEvent(new ClipboardEvent('paste',{cancelable:true,clipboardData:data}))
  },value)
  assert.equal(await paste('abc'),false)
  assert.match(await status.textContent(),/160,000/)
  assert.equal(await paste('ab'),true,'Replacing two UTF-16 units at the cap is allowed')
  assert.deepEqual(await field.evaluate(el=>[el.value.length,el.selectionStart,el.selectionEnd]),[160000,0,2])
  // If a keyboard bypasses beforeinput, reject the edit as a whole.
  await field.evaluate(el=>{el.value='A'.repeat(160001);el.dispatchEvent(new Event('input'))})
  assert.equal(await field.inputValue(),'🪴'.repeat(80000))
  assert.deepEqual(await calls(),[2,3,2,true])
  await button('Clear transcript').click()
  assert(await button('Keep transcript').evaluate(el=>el===document.activeElement))
  await layout(320)
  await page.keyboard.press('Escape')
  assert(await dialog.isVisible())
  assert.equal((await field.inputValue()).length,160000)
  await button('Clear transcript').click()
  await button('Clear permanently').press('Enter')
  assert.equal(await field.inputValue(),'')
  assert(await field.evaluate(el=>el===document.activeElement))
  assert.equal(await page.locator('pre').textContent(),'')
  assert.deepEqual(await calls(),[2,3,3,false])
  // These generated inputs never access the system clipboard. A long
  // multiline commit is one reversible edit even inside a backward selection.
  const raw='Sample caption from discussion.\n'.repeat(3500)
  const state=()=>field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection])
  await field.fill('A selected term Z')
  await select(2,15)
  const prior=await state()
  const startTime=performance.now()
  await page.keyboard.insertText(raw)
  const elapsed=Math.round(performance.now()-startTime)
  assert.equal(await field.inputValue(),'A '+raw+' Z')
  assert.equal(await field.evaluate(el=>el.selectionStart),raw.length+2)
  const undo=button('Undo paste'),redo=button('Redo paste')
  assert(await undo.isVisible())
  await layout(320)
  await field.press('Control+z')
  assert.deepEqual(await state(),prior)
  await field.press('Meta+Shift+z')
  assert.equal(await field.inputValue(),'A '+raw+' Z')
  await undo.click()
  assert.deepEqual(await state(),prior)
  await redo.click()
  assert.equal(await field.inputValue(),'A '+raw+' Z')
  await undo.click()
  assert.equal(await paste(raw.replaceAll('\n','\r\n')),false)
  assert.equal(await field.inputValue(),'A '+raw+' Z')
  await undo.click()
  assert.deepEqual(await state(),prior)
  await field.fill(raw)
  assert.equal(await field.inputValue(),raw)
  await button('Clear transcript').click()
  await button('Clear permanently').click()
  assert.equal(await undo.count()+await redo.count(),0)
  // Normal short edits still use the browser's input and undo behavior.
  const native=await field.evaluate(el=>{
    const test=isComposing=>el.dispatchEvent(new InputEvent('beforeinput',{
      data:isComposing?'x\n'.repeat(3500):'short\ntext',inputType:'insertText',isComposing,cancelable:true}))
    return [test(false),test(true)]
  })
  assert.deepEqual(native,[true,true])
  await page.keyboard.insertText('ordinary')
  assert.equal(await field.inputValue(),'ordinary')
  assert.equal(await undo.count(),0)
  await field.press('ControlOrMeta+z')
  assert.equal(await field.inputValue(),'')
  const edits=await page.evaluate(()=>f.changes)
  console.log((portal?'Portal':'Desktop')+' 3,500-line keyboard insertion in '+elapsed+' ms')
  await field.fill('Temporary')
  await toggle.click()
  assert.deepEqual(await calls(),[2,3,edits+1,true])
  await page.evaluate(()=>{f.old=document.querySelector('textarea');f.stale=document.querySelector('.ns-add');f.mount(false)})
  assert.equal(await page.evaluate(()=>f.old.value),'')
  await toggle.click()
  await field.fill('New scope')
  assert.equal(await stage.count(),0)
  await add.click()
  assert.equal(await page.evaluate(()=>f.notes.at(-1)),'New scope')
  await page.evaluate(()=>{f.stale.click();f.pane.dispose();f.pane.dispose()})
  assert.deepEqual(await calls(),[3,3,edits+2,false])
  assert.equal(await page.locator('.ne-source').textContent(),'')
  await page.evaluate(()=>f.mount(true))
  await toggle.press('Enter')
  const pick=async(name,raw)=>{
    const chosen=page.waitForEvent('filechooser')
    await page.locator('.ns-pick').press('Enter')
    const picker=await chosen
    assert.equal(picker.isMultiple(),false)
    await picker.setFiles({name,mimeType:'text/plain',buffer:Buffer.from(raw)})
  }
  await layout(320)
  const vtt='WEBVTT\r\n\r\n00:01.500 --> 00:03.210\r\n<v Mira>Plan &amp; review <img src=x></v>'
  const cleaned='[00:01.500 – 00:03.210] Mira: Plan & review <img src=x>'
  await pick('private-file.VTT',vtt)
  await button('Undo import').waitFor()
  assert.equal(await field.inputValue(),cleaned)
  assert.equal(await preview.textContent(),cleaned)
  assert.equal(await dialog.locator('img').count(),0)
  assert.equal(await dialog.locator('input[type=file]').inputValue(),'')
  assert.doesNotMatch(await dialog.innerText(),/private-file/)
  assert.deepEqual(await calls(),[3,3,edits+3,true])
  await layout(320)
  await select(1,5)
  const priorImport=await state()
  await pick('more.json',JSON.stringify({segments:[{speaker:'Alex',start:72.25,text:'Next.'}]}))
  const joined=cleaned+'\n[00:01:12.250] Alex: Next.'
  await button('Append file').waitFor()
  assert.equal(await field.inputValue(),joined)
  await button('Undo import').click()
  assert.deepEqual(await state(),priorImport)
  await button('Redo import').click()
  assert.equal(await field.inputValue(),joined)
  await pick('invalid.json','{"private"')
  await button('Append file').waitFor()
  assert.match(await status.textContent(),/segments/)
  assert.doesNotMatch(await status.textContent(),/private/)
  assert.equal(await field.inputValue(),joined)
  await pick('long.txt','x'.repeat(160000))
  await button('Append file').waitFor()
  assert.match(await status.textContent(),/160,000/)
  assert.equal(await field.inputValue(),joined)
  assert.deepEqual((await calls()).slice(0,2),[3,3])
  await field.fill(joined+' Edited.')
  await add.click()
  assert.equal(await page.evaluate(()=>f.notes.at(-1)),joined+' Edited.')
  await select(0,cleaned.length)
  await stage.click()
  assert.deepEqual(await page.evaluate(()=>f.staged.at(-1)),{text:cleaned,label:'Selection'})
  // A late local read must neither overwrite an edit nor cross note scopes.
  await page.evaluate(()=>{
    const original=File.prototype.arrayBuffer
    File.prototype.arrayBuffer=async function(){
      const gate=Promise.withResolvers()
      f.release=gate.resolve
      await gate.promise
      return original.call(this)
    }
  })
  await pick('pending.txt','Later')
  await button('Reading file…').waitFor()
  await field.fill('Keep my edits.')
  await page.evaluate(()=>f.release())
  await button('Append file').waitFor()
  assert.equal(await field.inputValue(),'Keep my edits.')
  await pick('pending.txt','Old scope')
  await button('Reading file…').waitFor()
  await page.evaluate(()=>{f.mount(false);f.release()})
  await toggle.click()
  assert.equal(await field.inputValue(),'')
  assert.deepEqual((await calls()).slice(0,2),[4,4])
  await page.evaluate(()=>f.pane.dispose())
  assert.deepEqual(await page.evaluate(()=>[sessionStorage.length,localStorage.length]),[0,0])
  await page.close()
}
try{
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors,[])
  console.log('PASS transcript pane · local file import, append, undo, stale reads, passages, selections, limits, privacy, keyboard, axe and 320px')
}finally{await browser.close()}

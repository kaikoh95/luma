// Only staged assets, generated text and an in-memory MediaRecorder fixture.
// No provider, microphone, system clipboard, account or remote service.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const origin='https://notes.test'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
async function exercise(portal){
  const page=await browser.newPage({locale:'en-US',offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    viewport:portal?{width:320,height:660}:{width:1000,height:820}})
  page.setDefaultTimeout(4000)
  page.on('pageerror',e=>errors.push(e.message))
  const styles=portal?['workspace.css','workspace-organizer.css']:['app.css','panels.css','appearance.css']
  await page.route('**/*',r=>{
    const url=new URL(r.request().url()),name=url.pathname.slice(1)
    if(url.origin===origin && r.request().method()==='GET'){
      if(!name) return r.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en">
        <meta charset="utf-8"><title>Notes</title>
        ${[...styles,'note-recorder.css','note-editor.css'].map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')}
        <main><dialog aria-label="Note editor" class="${portal?'org-dialog':''}"><div></div></dialog></main></html>`})
      if([...styles,'note-editor.js','note-editor.css','note-recorder.js','note-recorder.css','inter.woff2'].includes(name))
        return r.fulfill({path:fileURLToPath(new URL((name.startsWith('workspace')?'../site/public/':'../web/')+name,import.meta.url))})
    }
    errors.push('Unexpected network access')
    return r.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.addInitScript(()=>{
    const f=window.f={saves:[],calls:[],copies:[],requests:0,closed:0}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>f.copies.push(text)}})
    Object.defineProperty(navigator,'mediaDevices',{value:{async getUserMedia(){
      f.requests++
      f.track={stop(){this.stopped=true}}
      return {getTracks:()=>[f.track],getAudioTracks:()=>[f.track]}
    }}})
    window.SpeechRecognition=window.webkitSpeechRecognition=undefined
    window.MediaRecorder=class{
      start(){this.state='recording'}
      stop(){
        this.state='inactive'
        this.ondataavailable?.({data:new Blob(['example'],{type:'audio/webm'})})
        queueMicrotask(()=>this.onstop?.())
      }
    }
  })
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {noteEditor}=await import('/note-editor.js')
    const dialog=document.querySelector('dialog')
    dialog.oncancel=e=>{e.preventDefault();f.editor.requestClose()}
    f.mount=(text='',writing)=>{
      f.editor?.dispose()
      if(!dialog.open) dialog.showModal()
      f.editor=noteEditor(dialog.firstElementChild,{text,writing,
        close(){dialog.close();f.closed++},
        generate(request){f.calls.push(request);f.ai=Promise.withResolvers();return f.ai.promise},
        save(text){f.saves.push(text);f.pending=Promise.withResolvers();return f.pending.promise}
      })
    }
  })
  const writing={enabled:true,name:'Example <model>',external:true,revision:'v1'}
  const mount=(text,config)=>page.evaluate(([text,config])=>f.mount(text,config),[text,config])
  const dialog=page.locator('dialog'),draft=page.getByRole('textbox',{name:'Note',exact:true})
  const preview=page.getByRole('textbox',{name:'Writing preview'})
  const button=name=>page.getByRole('button',{name,exact:true})
  const consent=page.locator('.ne-consent input'),generate=button('Generate preview'),status=page.locator('.ne-status')
  const save=button('Save note'),keep=button('Keep editing')
  const layout=async()=>{
    const issues=await dialog.evaluate(async node=>(await axe.run(node,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}}))
      .violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
    assert.deepEqual(issues,[])
    assert(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1 && node.getBoundingClientRect().right<=innerWidth &&
      [...node.querySelectorAll('button,label,fieldset,textarea,.ne-write,.ne-buttons')].every(el=>!el.clientWidth ||
        el.getBoundingClientRect().right<=node.getBoundingClientRect().right+1)))
  }
  await mount('')
  assert.equal(await draft.evaluate(el=>el===document.activeElement),true)
  assert(await save.isDisabled())
  assert.equal(await page.locator('.ne-write').isVisible(),false)
  await layout()
  await page.keyboard.press('Escape')
  assert.equal(await dialog.isVisible(),false)

  await mount('Team sync',writing)
  const tools=page.locator('.ne-write summary')
  await tools.focus()
  await page.keyboard.press('Enter')
  assert.match(await page.locator('.ne-consent').textContent(),/Example <model>.*external.*Charges/)
  assert.equal(await page.locator('model').count(),0)
  assert(await generate.isDisabled())
  await consent.check()
  await page.getByLabel('Action items').check()
  assert(!await consent.isChecked())
  await consent.check()
  await draft.fill('Team sync on Tuesday')
  assert(!await consent.isChecked())
  assert.deepEqual(await page.evaluate(()=>[f.calls,f.saves,f.requests]),[[],[],0])
  await layout()
  await consent.check()
  await generate.click()
  await draft.fill('Keep these edits')
  await draft.evaluate(el=>el.setSelectionRange(4,10,'backward'))
  await page.evaluate(()=>f.ai.resolve({text:'<p>Untrusted</p> all',model:'Example <img>'}))
  await preview.waitFor()
  assert.deepEqual(await page.evaluate(()=>f.calls),[{mode:'actions',text:'Team sync on Tuesday',revision:'v1',consent:true}])
  assert.deepEqual(await draft.evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd]),
    [true,'Keep these edits',4,10])
  assert.equal(await preview.inputValue(),'<p>Untrusted</p> all')
  assert(await page.locator('.ne-changed').isVisible())
  assert.equal(await page.locator('.ne-result img').count(),0)
  await layout()
  await preview.fill('New wording')
  await preview.evaluate(el=>el.setSelectionRange(0,3))
  await button('Copy selection').click()
  assert.deepEqual(await page.evaluate(()=>f.copies),['New'])
  await button('Insert selection').click()
  assert.equal(await draft.inputValue(),'Keep these New edits')
  await button('Undo insertion').click()
  assert.equal(await draft.inputValue(),'Keep these edits')
  await draft.fill('x'.repeat(4999))
  await button('Append selection').click()
  assert.match(await status.textContent(),/won’t fit/)
  assert.equal((await draft.inputValue()).length,4999)
  await draft.fill('Original')
  await preview.evaluate(el=>el.setSelectionRange(0,0))
  await button('Append to note').click()
  assert.equal(await draft.inputValue(),'Original\n\nNew wording')
  await draft.fill('Later edits')
  assert(!await button('Undo insertion').isVisible())
  await save.click()
  assert.equal(await page.evaluate(()=>f.saves.length),0)
  await keep.click()
  await button('Discard preview').click()
  assert(!await consent.isChecked())
  await page.keyboard.press('Escape')
  assert.equal(await keep.evaluate(el=>el===document.activeElement),true)
  await page.keyboard.press('Escape')
  assert.equal(await draft.inputValue(),'Later edits')

  // Stop only on explicit confirmation. Even a rejected save keeps the take.
  await button('Record audio').click()
  await page.locator('[data-nr=consent]').check()
  await button('Start recording').click()
  await button('Insert timestamp').click()
  assert.match(await draft.inputValue(),/Later edits \[00:\d+\]/)
  assert(await page.evaluate(()=>f.editor.busy))
  await save.click()
  assert(!await page.evaluate(()=>f.track.stopped))
  await layout()
  await keep.click()
  await page.keyboard.press('Escape')
  assert.match(await page.locator('.ne-confirm').textContent(),/audio/)
  await keep.click()
  await save.click()
  await button('Save and discard audio').click()
  assert(await page.evaluate(()=>f.track.stopped))
  await page.evaluate(()=>f.pending.reject(Error('Check the updated note first.')))
  await button('Download audio').waitFor()
  assert.match(await status.textContent(),/updated note/)
  const value=await draft.inputValue()
  await save.click()
  await button('Save and discard audio').click()
  assert.deepEqual(await page.evaluate(()=>f.saves),[value,value])
  await page.evaluate(()=>f.pending.resolve())
  await dialog.waitFor({state:'hidden'})
  assert.equal(await page.locator('.note-editor').count(),0)

  if(!portal) await page.evaluate(()=>document.documentElement.dataset.theme='dark')
  await page.setViewportSize({width:320,height:660})
  await mount('Private text',{...writing,external:false})
  await tools.click()
  assert.match(await page.locator('.ne-consent').textContent(),/local processing/)
  await layout()
  await consent.check()
  await generate.click()
  assert.equal(await page.evaluate(()=>f.calls.at(-1).mode),'brief')
  await page.evaluate(()=>f.ai.reject(Error('Try another provider.')))
  assert.equal(await draft.inputValue(),'Private text')
  assert.match(await status.textContent(),/another provider/)
  assert(!await consent.isChecked())
  await page.getByLabel('Decisions',{exact:true}).check()
  await consent.check()
  await generate.click()
  assert.equal(await page.evaluate(()=>f.calls.at(-1).mode),'decisions')
  await page.evaluate(()=>f.ai.resolve({text:'Final decision',model:'Local'}))
  await button('Discard preview').click()
  await page.getByLabel('Tidy up').check()
  await consent.check()
  await generate.click()
  assert.equal(await page.evaluate(()=>f.calls.at(-1).mode),'tidy')
  await page.evaluate(()=>{
    f.old=f.editor
    f.mount('Other account')
    f.ai.resolve({text:'Stale draft',model:'stale'})
  })
  assert(!await page.evaluate(()=>f.old.busy))
  assert.equal(await draft.inputValue(),'Other account')
  assert.doesNotMatch(await dialog.textContent(),/Stale draft|Private text/)
  await save.click()
  await page.evaluate(()=>{f.mount('Other chat');f.pending.resolve()})
  assert.equal(await draft.inputValue(),'Other chat')
  assert.equal(await page.evaluate(()=>f.closed),2)
  await draft.fill('Discard this draft')
  await page.keyboard.press('Escape')
  await button('Discard and close').click()
  assert(!await dialog.isVisible())
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0])
  await page.close()
}
try{
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors,[])
  console.log('PASS Shared note editor · consent, selection, preview, limits, recording safety, save errors, disposal, keyboard and 320px')
}finally{await browser.close()}

// Exercise the actual diagram editor in both dashboard styles. All note
// persistence is in memory and all assets come from this checkout.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const origin='https://notes.test'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const tick='\x60'.repeat(3)
const drawing=[tick+'luma-diagram','canvas 960 600','A box 60 40 180 80 "Start"',
  'B oval 450 100 160 100 "End"','C arrow A -> B "Next"',tick].join('\n')
const errors=[]
async function verify(portal){
  const width=portal?320:1080
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    viewport:{width,height:portal?660:820}})
  page.setDefaultTimeout(4500)
  page.on('pageerror',error=>errors.push(error.message))
  const styles=[...(portal?['workspace.css','workspace-organizer.css']:['app.css','panels.css','appearance.css']),
    'note-recorder.css','note-editor.css','note-source.css','workflows.css']
  const assets=[...styles,'workflows.js','note-editor.js','note-rich.js','note-lines.js','note-source.js',
    'note-passages.js','note-recorder.js','inter.woff2','diagram.js']
  let loads=0
  await page.route('**/*',request=>{
    const url=new URL(request.request().url()),file=url.pathname.slice(1)
    if(url.origin===origin && request.request().method()==='GET'){
      if(!file) return request.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en">'+
        '<meta charset="utf-8"><title>Notes</title>'+styles.map(name=>'<link rel="stylesheet" href="/'+name+'">').join('')+
        '<main><dialog aria-label="Note editor"><div></div></dialog></main></html>'})
      if(file==='diagram.js') loads++
      if(assets.includes(file)) return request.fulfill({path:fileURLToPath(new URL(
        (file.startsWith('workspace')?'../site/public/':'../web/')+file,import.meta.url))})
    }
    errors.push('Unexpected asset '+file)
    return request.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {noteEditor}=await import('/note-editor.js')
    const dialog=document.querySelector('dialog')
    dialog.showModal()
    const f=window.fixture={saves:[]}
    f.mount=(text='',autosave=false)=>{
      f.editor?.dispose()
      f.editor=noteEditor(dialog.firstElementChild,{text,autosave,recordingKey:'A'.repeat(43),
        close(){dialog.close()},save:async value=>{f.saves.push(value)}})
    }
  })
  const mount=(text,autosave)=>page.evaluate(a=>fixture.mount(...a),[text,autosave])
  const rich=page.locator('.ne-rich'),draft=page.locator('.ne-draft')
  const preview=rich.getByRole('button',{name:'Edit diagram'}),editor=page.locator('.dg-editor[open]')
  const value=()=>draft.inputValue()
  const key=code=>page.keyboard.press(code)
  const source=()=>page.click('[data-format=source]')
  const close=()=>page.waitForSelector('.dg-editor',{state:'detached'})
  const draw=async()=>{
    await page.keyboard.type('/diagram')
    await page.locator('.ne-commands [aria-selected=true]').filter({hasText:'Diagram'}).waitFor()
    await key('Enter')
    await editor.waitFor()
  }
  await mount('Intro\n',true)
  assert.equal(loads,0)
  await draw()
  assert.equal(loads,1)
  assert.equal(await value(),'Intro\n/diagram')
  await editor.getByRole('button',{name:'Rectangle'}).click()
  await key('Enter')
  await editor.getByLabel('Label',{exact:true}).fill('Start')
  await editor.getByRole('button',{name:'Insert diagram'}).click()
  await close()
  await preview.waitFor()
  const inserted=await value()
  assert(inserted.startsWith('Intro\n'+tick+'luma-diagram\n') && inserted.endsWith(tick+'\n'))
  assert(!inserted.includes('svg'))
  await page.waitForFunction(t=>fixture.saves.at(-1)===t,inserted)
  assert.deepEqual(await page.evaluate(()=>fixture.saves),[inserted])
  assert(await rich.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1))
  const issues=await rich.evaluate(async el=>(await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}}))
    .violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
  assert.deepEqual(issues,[])
  await key('Control+z')
  assert.equal(await value(),'Intro\n/diagram')
  await key('Control+Shift+z')
  assert.equal(await value(),inserted)
  await page.keyboard.type('After')
  assert.equal(await value(),inserted+'After')
  await mount('Before\n'+drawing+'\nAfter')
  if(process.env.LUMA_SHOTS) await rich.screenshot({path:process.env.LUMA_SHOTS+'/diagram-preview-'+width+'.png'})
  await preview.press('Enter')
  if(process.env.LUMA_SHOTS) await editor.screenshot({path:process.env.LUMA_SHOTS+'/diagram-canvas-'+width+'.png'})
  await editor.getByLabel('Label',{exact:true}).fill('New <b>Name</b>')
  await editor.getByRole('button',{name:'Update diagram'}).click()
  await close()
  const edited='Before\n'+drawing.replace('Start','New <b>Name</b>')+'\nAfter'
  assert.equal(await value(),edited)
  assert.equal(await preview.locator('b').count(),0)
  await key('Control+z')
  assert.equal(await value(),'Before\n'+drawing+'\nAfter')
  await key('Control+Shift+z')
  assert.equal(await value(),edited)
  await source()
  assert.equal(await value(),edited)
  await draft.evaluate(el=>el.setSelectionRange(el.value.indexOf('canvas'),el.value.indexOf('canvas')))
  await source()
  await key('Backspace')
  assert.equal(await value(),'Before\nAfter')
  await key('Control+z')
  assert.equal(await value(),edited)
  await preview.press('Delete')
  assert.equal(await value(),'Before\nAfter')
  await key('Control+z')
  await key('Control+a')
  const transfer=await rich.evaluate(el=>{
    const clipboardData=new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('cut',{bubbles:true,cancelable:true,clipboardData}))
    return clipboardData.getData('text/plain')
  })
  assert.equal(transfer,edited)
  assert.equal(await value(),'')
  await key('Control+z')
  assert.equal(await value(),edited)
  await mount(drawing+'\n'+drawing+'\n')
  await preview.nth(1).waitFor()
  assert.equal(await preview.count(),2)
  await key('Backspace')
  assert.equal(await value(),drawing+'\n')
  await key('Control+z')
  assert.equal(await preview.count(),2)
  await mount(tick+'markdown\n'+drawing+'\n'+tick)
  assert.equal(await preview.count(),0)
  await mount(drawing.slice(0,-3))
  assert.equal(await preview.count(),0)
  await mount(drawing.replace('C arrow A -> B','C arrow A -> Q'))
  assert.equal(await preview.count(),0)
  await mount('Working ')
  await source()
  await draw()
  await editor.getByRole('button',{name:'Cancel'}).click()
  await close()
  assert.equal(await value(),'Working /diagram')
  await mount(drawing)
  await preview.click()
  await editor.getByLabel('Label',{exact:true}).fill('Too late')
  await draft.evaluate(el=>{el.value='Changed elsewhere';el.dispatchEvent(new Event('input',{bubbles:true}))})
  await editor.getByRole('button',{name:'Update diagram'}).click()
  await close()
  assert.equal(await value(),'Changed elsewhere')
  await mount('x'.repeat(4970)+'\n')
  await draw()
  await editor.getByRole('button',{name:'Rectangle'}).click()
  await key('Enter')
  assert(await editor.getByRole('button',{name:'Insert diagram'}).isDisabled())
  await mount('Following note')
  await close()
  assert.equal(await value(),'Following note')
  assert.deepEqual(errors,[])
  await page.close()
}
try{
  await verify(false)
  await verify(true)
  console.log('PASS Notes diagrams, real canvas, lazy load, source, history, autosave, mobile, keyboard, cancellation and cleanup')
}finally{await browser.close()}

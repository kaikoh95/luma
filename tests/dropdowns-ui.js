// Intercept every request. No real devices, picker choices or form submissions.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  for(const portal of [false,true]){
    const page=await browser.newPage({offline:true,viewport:{width:420,height:370},
      colorScheme:portal?'dark':'light',reducedMotion:'reduce'})
    page.setDefaultTimeout(2500)
    await page.route('**/*',r=>r.abort())
    await page.setContent(`<main class="${portal?'advanced-picker':'advanced-tools'}">
      <label for="advanced-machine">Machine</label>
      <select id="advanced-machine">
        <option value="local">Studio · Coordinator</option>
        <option disabled>Offline</option>
        <option value="remote">Work &lt;example&gt;</option>
        <option value="archive">Archive</option>
      </select>
      <button>Next</button>
      <dialog><label for="choice">Repeat</label>
        <select id="choice"><option>Today</option><option>Tomorrow</option></select></dialog>
    </main>`)
    const styles=portal?['site/public/workspace.css']:['web/app.css','web/panels.css','web/appearance.css']
    for(const path of [...styles,'web/theme.css']) await page.addStyleTag({path})
    await page.addScriptTag({path:'web/theme.js'})
    await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
    const machine=page.getByRole('combobox',{name:'Machine'}),list=page.getByRole('listbox',{name:'Machine'})
    await machine.evaluate(el=>{
      window.values=[]
      el.onchange=()=>values.push(el.value)
    })
    await page.locator('label[for=advanced-machine]').click()
    assert(await list.isHidden())
    assert(await machine.evaluate(el=>el===document.activeElement))
    await machine.click()
    assert(await list.isVisible())
    assert.deepEqual(await machine.evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
    assert(await list.getByRole('option',{name:'Offline'}).isDisabled())
    assert(await list.evaluate(el=>el.getBoundingClientRect().right<=innerWidth && el.scrollWidth===el.clientWidth))
    assert.deepEqual(await list.evaluate(async el=>(await axe.run(el)).violations.map(v=>v.id)),[])
    await page.keyboard.press('ArrowDown')
    assert.equal(await list.locator('.current').textContent(),'Work <example>')
    await page.keyboard.press('Escape')
    assert(await machine.evaluate(el=>el===document.activeElement))
    assert.deepEqual(await page.evaluate(()=>values),[])
    await machine.press('Space')
    await page.keyboard.press('a')
    await page.keyboard.press('Enter')
    assert.equal(await machine.inputValue(),'archive')
    await machine.click()
    await list.getByRole('option',{name:'Work <example>'}).click()
    assert.deepEqual(await page.evaluate(()=>values),['archive','remote'])
    await machine.selectOption('local')
    assert.equal(await machine.inputValue(),'local')
    await machine.click()
    await machine.evaluate(el=>el.replaceChildren(new Option('Replacement')))
    await list.waitFor({state:'detached'})
    await machine.click()
    await page.mouse.click(12,340)
    assert(await list.isHidden())
    await page.locator('dialog').evaluate(el=>el.showModal())
    await page.locator('#choice').click()
    await page.getByRole('listbox',{name:'Repeat'}).waitFor()
    await page.keyboard.press('Escape')
    assert(await page.locator('dialog').isVisible())
    assert(await page.locator('#choice').evaluate(el=>el===document.activeElement))
    // Compact triggers keep their own dimensions, but share the desktop list.
    // The account switcher must stay inside its popover when the list receives focus.
    for(const path of ['web/peer.css','web/session-view.css','web/workflows.css','web/note-editor.css'])
      if(!portal || path!=='web/peer.css') await page.addStyleTag({path})
    const compact=portal?[
      '<div id="account-panel" popover="manual"><div class="pool-choice"><div class="picker"><select id="pool-picker"></select></div></div></div>',
      '<form id="ask"><label class="picker machine"><select id="target"></select></label></form>',
      '<div id="live-assist"><div class="live-tools"><select id="live-key"></select></div></div>'
    ]:[
      '<form id="composer"><select id="target"></select></form>',
      '<div class="session-view"><select class="sv-layout"></select></div>',
      '<dialog><div class="dg-editor"><div class="dg-inspector"><select></select></div></div></dialog>',
      '<dialog><div class="note-editor"><select data-nr="speed"></select></div></dialog>'
    ]
    for(const html of compact){
      await page.setViewportSize({width:720,height:640})
      await page.evaluate(markup=>{
        document.body.innerHTML=markup
        const field=document.querySelector('select')
        for(let i=0;i<36;i++) field.add(new Option('Choice '+i))
        field.style.cssText='position:fixed;bottom:12px;right:12px;width:40vw;max-width:300px'
        document.querySelector('dialog')?.showModal()
        document.querySelector('[popover]')?.showPopover()
      },html)
      const field=page.locator('select'),menu=page.getByRole('listbox')
      await field.press('Space')
      await menu.waitFor()
      assert(await menu.evaluate(el=>el.parentElement.contains(document.querySelector('select')) &&
        (!document.querySelector('#account-panel') || !!el.closest('#account-panel:popover-open'))))
      await page.keyboard.press('End')
      await page.setViewportSize({width:320,height:300})
      await page.waitForFunction(()=>{
        const el=document.querySelector('[role=listbox]'),box=el.getBoundingClientRect()
        const current=el.querySelector('.current').getBoundingClientRect()
        return Math.abs(box.bottom+6-document.querySelector('select').getBoundingClientRect().top)<2 &&
          box.left>=0 && box.top>=0 && box.right<=innerWidth && box.bottom<=innerHeight &&
          current.bottom<=box.bottom && current.top>=box.top && el.scrollWidth===el.clientWidth
      })
      await page.keyboard.press('Enter')
      assert.equal(await field.inputValue(),'Choice 35')
      assert(await field.evaluate(el=>el===document.activeElement))
    }
    await page.close()
  }
  const phone=await browser.newPage({offline:true,hasTouch:true,isMobile:true,viewport:{width:320,height:640}})
  await phone.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><dialog class="ar-chat-picker"><div class="ar-chat-fields"><label>Permissions<select><option>Provider default</option><option>Read only</option><option>Workspace write</option></select></label></div></dialog>')
  for(const path of ['site/public/workspace.css','web/agent-routing.css','web/theme.css']) await phone.addStyleTag({path})
  await phone.addScriptTag({path:'web/theme.js'})
  await phone.locator('dialog').evaluate(el=>el.showModal())
  const select=phone.locator('select'),menu=phone.getByRole('listbox')
  await phone.locator('label').tap({position:{x:4,y:6}})
  assert(await menu.isHidden())
  await select.tap()
  await menu.waitFor()
  const positions=await menu.getByRole('option').evaluateAll(rows=>rows.map(row=>row.getBoundingClientRect().top))
  assert(positions.every((y,i)=>!i || y>positions[i-1]))
  await menu.getByRole('option',{name:'Workspace write'}).tap()
  assert.equal(await select.inputValue(),'Workspace write')
  // The chat machine picker keeps its compact list on touch screens.
  await phone.evaluate(()=>{
    const viewport=document.createElement('meta')
    viewport.name='viewport'
    viewport.content='width=device-width, initial-scale=1'
    document.head.append(viewport)
    document.body.innerHTML='<div id="la-panel"><select class="la-target" aria-label="Run on"><option>Studio</option><option>Work</option></select></div>'
  })
  await phone.locator('.la-target').tap()
  const machineList=phone.getByRole('listbox',{name:'Run on'})
  await machineList.getByRole('option',{name:'Work'}).tap()
  assert.equal(await phone.locator('.la-target').inputValue(),'Work')
  assert(await machineList.isHidden())
  console.log('PASS Themed selects · app, portal, disabled options, keyboard, stale list, label focus, modal and touch')
}finally{await browser.close()}

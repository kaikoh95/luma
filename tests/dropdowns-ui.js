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
    await page.close()
  }
  const phone=await browser.newPage({offline:true,hasTouch:true,isMobile:true,viewport:{width:320,height:640}})
  await phone.setContent('<select id="advanced-machine"><option>Studio</option><option>Work</option></select>')
  await phone.addStyleTag({path:'web/theme.css'})
  await phone.addScriptTag({path:'web/theme.js'})
  const picker=phone.locator('#advanced-machine')
  await picker.press('Enter')
  assert.equal(await phone.locator('.luma-dropdown').count(),0)
  await picker.selectOption('Work')
  assert.equal(await picker.inputValue(),'Work')
  // Only the chat machine picker opts into the compact list on touch screens.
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
  console.log('PASS Themed selects · app, portal, disabled options, keyboard, stale list, modal and touch fallback')
}finally{await browser.close()}

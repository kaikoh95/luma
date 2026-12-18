// Test the shared head script and both control sizes with entirely local assets.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const origin='https://theme.invalid'
const html=`<!doctype html><html lang="en"><head>
  <meta charset="utf-8"><title>Appearance fixture</title>
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#fbfcfa">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#111c1a">
  <style>body{margin:0;font-family:system-ui}aside{width:180px}</style>
  <link rel="stylesheet" href="/theme.css">
  <script src="/theme.js"></script>
  <script>window.initialTheme=document.documentElement.dataset.theme</script>
</head><body><main>
  <form><luma-appearance></luma-appearance></form>
  <aside><luma-appearance></luma-appearance></aside>
</main></body></html>`
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
async function fixture(options={}){
  const context=await browser.newContext({serviceWorkers:'block',colorScheme:'light',reducedMotion:'reduce',...options})
  context.setDefaultTimeout(3500)
  context.on('weberror',e=>errors.push(e.error().message))
  await context.route('**/*',route=>{
    const {origin:host,pathname}=new URL(route.request().url())
    if(host===origin && route.request().method()==='GET'){
      if(pathname==='/') return route.fulfill({contentType:'text/html',body:html})
      if(['/theme.css','/theme.js'].includes(pathname))
        return route.fulfill({path:fileURLToPath(new URL('../web'+pathname,import.meta.url))})
    }
    errors.push('Unexpected request '+pathname)
    return route.abort()
  })
  return context
}

const groups=page=>page.getByRole('group',{name:'Appearance',exact:true})
const choice=(page,label,index=0)=>groups(page).nth(index).getByRole('button',{name:label,exact:true})
async function expectTheme(page,selected,resolved){
  await page.waitForFunction(([selected,resolved])=>document.documentElement.dataset.theme===resolved &&
    document.querySelectorAll('[data-theme-choice="'+selected+'"][aria-pressed="true"]').length===2,[selected,resolved])
  assert.equal(await groups(page).count(),2)
  assert.equal(await groups(page).getByRole('button',{pressed:true}).count(),2)
  for(const label of ['Light','Dark','System']){
    const pressed=label.toLowerCase()===selected
    assert.equal(await groups(page).getByRole('button',{name:label,exact:true,pressed}).count(),2)
  }
  assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme),resolved)
  const colors=await page.locator('meta[name="theme-color"]').evaluateAll(tags=>
    tags.filter(tag=>matchMedia(tag.media).matches).map(tag=>tag.content))
  assert.deepEqual(colors,[resolved==='light'?'#fbfcfa':'#111c1a'])
}

async function layout(page){
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll('luma-appearance, .luma-palette, button')].every(el=>{
      const box=el.getBoundingClientRect()
      return box.left>=0 && box.right<=innerWidth && el.scrollWidth<=el.clientWidth+1
    })),'The compact theme controls must fit without horizontal scrolling')
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('axe-core'))})
  const issues=await page.evaluate(async()=>(await axe.run(document.querySelector('main'),{
    runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
  })).violations.map(v=>v.id))
  assert.deepEqual(issues,[])
}

try{
  const context=await fixture()
  const page=await context.newPage()
  await page.goto(origin)
  await page.evaluate(()=>{
    const panel=document.createElement('dialog')
    panel.innerHTML='<header><h2>Review</h2><form method="dialog"><button value="done">Close</button></form></header>'
    document.body.append(panel)
    panel.showModal()
  })
  await page.locator('dialog .luma-modal-head .luma-dismiss').click()
  assert.equal(await page.locator('dialog').evaluate(panel=>{
    const result=panel.returnValue
    panel.remove()
    return result
  }),'done')
  assert.equal(await page.evaluate(()=>window.initialTheme),'light')
  await expectTheme(page,'system','light')
  assert.equal(await page.evaluate(()=>localStorage.length),0)
  assert(await choice(page,'Light').locator('span').isVisible())
  assert(await choice(page,'Light',1).locator('span').isHidden())
  await layout(page)
  await page.emulateMedia({colorScheme:'dark'})
  await expectTheme(page,'system','dark')

  // The first palette sits inside a form. A keyboard choice must keep focus
  // and the form must stay on the same document.
  await page.keyboard.press('Tab')
  assert(await choice(page,'Light').evaluate(b=>b.matches(':focus-visible') && getComputedStyle(b).outlineStyle!=='none'))
  await page.keyboard.press('Enter')
  await expectTheme(page,'light','light')
  assert(await choice(page,'Light').evaluate(b=>b===document.activeElement && b.type==='button'))
  assert.equal(await page.evaluate(()=>localStorage.appearance),'light')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  await expectTheme(page,'dark','dark')
  await page.emulateMedia({colorScheme:'light'})
  await expectTheme(page,'dark','dark')

  // A second tab reads the override before the body exists. Both tabs
  // receive preference changes, but each follows its own emulated system.
  const other=await context.newPage()
  await other.goto(origin)
  assert.equal(await other.evaluate(()=>window.initialTheme),'dark')
  await expectTheme(other,'dark','dark')
  await page.emulateMedia({colorScheme:'dark'})
  await choice(other,'System',1).click()
  await expectTheme(page,'system','dark')
  await expectTheme(other,'system','light')
  await choice(page,'Light',1).click()
  await expectTheme(other,'light','light')
  await expectTheme(page,'light','light')
  await other.evaluate(()=>localStorage.clear())
  await expectTheme(page,'system','dark')
  await other.evaluate(()=>localStorage.setItem('appearance','invalid'))
  await page.reload()
  await expectTheme(page,'system','dark')
  await page.evaluate(()=>{
    localStorage.setItem('appearance','light')
    window.dispatchEvent(new Event('lumaTheme'))
  })
  await expectTheme(page,'light','light')
  await context.close()

  const blocked=await fixture({viewport:{width:180,height:560},hasTouch:true,colorScheme:'dark'})
  await blocked.addInitScript(()=>Object.defineProperty(window,'localStorage',{
    get(){throw new DOMException('Storage blocked','SecurityError')}
  }))
  const narrow=await blocked.newPage()
  await narrow.goto(origin)
  await expectTheme(narrow,'system','dark')
  await layout(narrow)
  assert(await groups(narrow).getByRole('button').evaluateAll(buttons=>
    buttons.every(button=>button.getBoundingClientRect().height>=44 && getComputedStyle(button).transitionDuration==='0s')))
  await choice(narrow,'Light',1).tap()
  await expectTheme(narrow,'light','light')
  await narrow.reload()
  await expectTheme(narrow,'system','dark')
  await blocked.close()
  assert.deepEqual(errors,[])
  console.log('PASS Appearance · initial theme, system changes, two controls, keyboard, storage sync, 180px touch and blocked storage')
}finally{
  await browser.close()
}

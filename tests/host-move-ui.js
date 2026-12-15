// Shared panel only. No live host, account, OS clipboard or network access.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='https://host-move.test'
const errors=[]
const plan=String.raw`
export function movePlan(options){
  const {kind,current,target,portalOrigin}=options
  const label=kind==='coordinator'?'coordinator':'portal'
  const steps=['Old host','New host','Verify & finish'].map((title,i)=>({
    title,label:[current,target,'Verify'][i],body:'Use '+label+' step '+(i+1)+' on '+target+'.',
    prompt:[kind,current,target,portalOrigin,'<img src=x>','step '+(i+1)].join('\n')
  }))
  const result={steps,intro:'Prepare your '+label+' move.',warning:'Keep the old copy until verified.',
    guide:window.badLink?'javascript:alert(1)':'https://github.com/example/test/blob/main/docs/move.md'}
  window.plan={options,...result}
  return result
}
`
async function exercise(local){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:920,height:760}})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5000)
  const css=local?['app.css','panels.css','appearance.css']:['workspace.css']
  css.push('host-move.css')
  const markup=local?
    '<dialog id="dialog" aria-label="Move computers"><div id="modal"><div class="modal-head"><h2>Move computers</h2></div><div class="modal-body" id="mount"></div></div></dialog>':
    '<dialog id="screen-dialog" aria-label="Move computers"><h2>Move computers</h2><div id="screen-dialog-content"><div id="mount"></div></div></dialog>'
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)
    if(url.origin===origin && route.request().method()==='GET'){
      if(!name) return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><meta charset="utf-8"><title>Move</title>'+
        css.map(file=>'<link rel="stylesheet" href="/'+file+'">').join('')+'<body>'+markup+'</body></html>'})
      if(name==='host-plan.js') return route.fulfill({contentType:'text/javascript',body:plan})
      if([...css,'host-move.js','inter.woff2'].includes(name))
        return route.fulfill({path:fileURLToPath(new URL((name==='workspace.css'?'../site/public/':'../web/')+name,import.meta.url))})
    }
    errors.push(url.pathname)
    return route.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async local=>{
    const {hostMove}=await import('/host-move.js')
    const f=window.f={copies:[],calls:0,closed:0}
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
      f.copies.push(text)
      if(f.failCopy) throw Error('Private diagnostic')
      if(f.wait) await new Promise(ok=>{f.finish=ok})
    }}})
    const status=async()=>{
      f.calls++
      if(f.failStatus) throw Error('Private diagnostic')
      if(f.wait) await new Promise(ok=>{f.finishStatus=ok})
      return {ready:false,checks:[{ok:true,label:'Saved <b>copy</b>'},{ok:false,label:'Check local setup'}]}
    }
    f.open=(custom={})=>{
      f.view?.dispose()
      f.view=hostMove(document.getElementById('mount'),{current:'Studio',local,status,
        machines:[{id:'opaque-id',name:'Office & laptop'}],close:()=>f.closed++,portalOrigin:'https://move.example.test',...custom})
    }
    f.open()
    document.querySelector('dialog').showModal()
  },local)
  const root=page.locator('.host-move')
  const button=name=>root.getByRole('button',{name,exact:true})
  const tabs=root.getByRole('tab'),coord=tabs.first(),portal=tabs.last()
  const custom=root.getByRole('textbox',{name:'Computer name (optional)'})
  assert.equal(await custom.getAttribute('maxlength'),'48')
  const machine=root.getByRole('combobox')
  const steps=root.locator('.hm-steps>li'),copy=button('Copy prompt'),all=button('Copy all prompts')
  const check=button('Check readiness'),readout=root.locator('.hm-readout')
  const last=()=>page.evaluate(()=>f.copies.at(-1))
  const prompts=()=>page.evaluate(()=>plan.steps.map(s=>s.prompt))
  async function layout(width,theme){
    await page.setViewportSize({width,height:710})
    await page.evaluate(v=>document.documentElement.dataset.theme=v,theme)
    const audit=await root.evaluate(async el=>{
      const issues=(await axe.run(el,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
      const overflow=[el.closest('dialog'),el,...el.querySelectorAll('*:not(select,input,option)')].filter(n=>
        n.clientWidth && (n.getBoundingClientRect().right>innerWidth+1 || n.scrollWidth>n.clientWidth+1))
      return [issues.violations.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary])]),overflow.map(n=>n.className||n.tagName)]
    })
    assert.deepEqual(audit,[[],[]],(local?'Desktop':'Portal')+' '+width+' '+theme)
  }
  assert.equal(await coord.innerText(),'Change coordinator')
  assert.equal(await portal.innerText(),'Move portal')
  assert.equal(await coord.getAttribute('aria-selected'),'true')
  assert.equal(await steps.count(),3)
  assert.equal(await copy.count(),3)
  assert.equal(await check.count(),local?1:0)
  assert.deepEqual(await page.evaluate(()=>[f.calls,f.copies]),[0,[]])
  assert.deepEqual(await page.evaluate(()=>plan.options),{kind:'coordinator',current:'Studio',target:'Another computer',
    portalOrigin:'https://move.example.test'})
  assert.equal(await root.locator('.hm-guide').getAttribute('target'),'_blank')
  assert.match(await root.locator('.hm-guide').getAttribute('rel'),/noreferrer/)
  if(local){
    await check.press('Enter')
    assert.match(await readout.textContent(),/ReadySaved <b>copy<\/b>ReviewCheck local setup/)
    assert.equal(await readout.locator('b b').count(),0)
    await page.evaluate(()=>{f.failStatus=true})
    await check.click()
    assert.match(await readout.innerText(),/Couldn’t check/)
    await page.evaluate(()=>{f.failStatus=false;f.wait=true})
    await check.click()
    await check.evaluate(el=>el.click())
    assert.equal(await page.evaluate(()=>f.calls),3)
  }
  await coord.press('ArrowRight')
  assert.equal(await portal.getAttribute('aria-selected'),'true')
  assert(await portal.evaluate(el=>el===document.activeElement))
  assert.equal(await check.count(),0)
  if(local) await page.evaluate(()=>{f.wait=false;f.finishStatus()})
  assert.equal(await readout.innerText(),'')
  assert.equal(await root.locator('.hm-source bdi').innerText(),'https://move.example.test')
  await machine.selectOption({label:'Office & laptop'})
  assert(await custom.isHidden())
  await copy.nth(1).press('Enter')
  assert.equal(await last(),(await prompts())[1])
  assert.match(await last(),/portal\nStudio\nOffice & laptop/)
  assert(!String(await last()).includes('opaque-id'))
  assert.match(await steps.nth(1).innerText(),/copied/)
  await all.press('Enter')
  assert.equal(await last(),(await prompts()).join('\n\n'))
  await portal.press('Home')
  assert.equal(await coord.getAttribute('aria-selected'),'true')
  await machine.selectOption({label:'Another computer'})
  await custom.fill('Mira <img src=x> '+'x'.repeat(56))
  assert(await custom.evaluate(el=>document.activeElement===el))
  await steps.nth(1).locator('summary').press('Enter')
  assert.equal(await steps.nth(1).locator('pre').textContent(),(await prompts())[1])
  assert.equal(await root.locator('img,script,b b').count(),0)
  await layout(920,'light')
  await layout(320,'dark')
  await page.evaluate(()=>{f.failCopy=true})
  await copy.first().click()
  assert(await steps.first().locator('pre').isVisible())
  assert.match(await steps.first().innerText(),/copy it manually/)
  await all.click()
  assert.equal(await root.locator('.hm-panel>.hm-prompt').textContent(),(await prompts()).join('\n\n'))
  assert.doesNotMatch(await root.innerText(),/Private diagnostic/)
  await layout(320,'light')
  await page.evaluate(()=>{f.failCopy=false;f.wait=true})
  await all.click()
  await copy.last().evaluate(b=>b.click())
  assert.equal(await page.evaluate(()=>f.copies.length),5)
  await coord.press('End')
  await page.evaluate(()=>{f.finish();f.wait=false})
  assert.doesNotMatch(await root.innerText(),/copied|copy it manually/)
  await layout(850,'dark')
  await portal.press('ArrowLeft')
  await button('Done').press('Enter')
  assert.equal(await page.evaluate(()=>f.closed),1)
  await page.evaluate(()=>{window.badLink=true;f.open({machines:[],status:undefined,kind:'portal'})})
  assert.equal(await portal.getAttribute('aria-selected'),'true')
  assert.equal(await root.getByRole('link').count(),0)
  assert.equal(await machine.locator('option').count(),1)
  await portal.press('ArrowRight')
  assert.equal(await check.count(),0)
  await page.evaluate(()=>{f.wait=true;f.stale=document.querySelector('.hm-copy')})
  await copy.first().press('Enter')
  await page.evaluate(()=>{f.view.dispose();f.view.dispose();f.stale.click();f.finish()})
  assert.equal(await root.count(),0)
  assert.deepEqual(await page.evaluate(()=>[f.closed,f.copies.length,localStorage.length,sessionStorage.length]),[1,6,0,0])
  await page.close()
}
try{
  await exercise(true)
  await exercise(false)
  assert.deepEqual(errors,[])
  console.log('PASS Move guides · desktop and portal, readiness, prompts, clipboard fallback, stale actions, keyboard, 320px and accessibility')
}finally{await browser.close()}

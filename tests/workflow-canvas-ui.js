// Exercise the shared map with local assets and two synthetic machines.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {workflowPlan} from '../web/workflow-plan.js'

const origin='https://fixture.test'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
async function exercise(portal){
  const width=portal?320:1140
  const page=await browser.newPage({viewport:{width,height:810},hasTouch:portal,
    offline:true,reducedMotion:'reduce',serviceWorkers:'block'})
  page.setDefaultTimeout(3500)
  page.on('pageerror',error=>errors.push(error.message))
  const styles=[...(portal?['workspace.css']:['app.css','panels.css','appearance.css']),'theme.css',
    'session-view.css','workflows.css','workflow-canvas.css']
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)
    if(url.origin===origin && route.request().method()==='GET'){
      if(!name) return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en" data-theme="'+(portal?'light':'dark')+'">'+
        '<meta charset="utf-8"><title>Workflows</title>'+styles.map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')+
        '<body><dialog aria-label="Workflow" class="wf-edit" style="width:min(1024px,95vw)"><form><div id="map"></div></form></dialog>'})
      if([...styles,'workflow-canvas.js','workflow-plan.js','constellation.js','icons.js','inter.woff2','orb.png','orb.webp'].includes(name)){
        const folder=name.startsWith('workspace') || name==='orb.webp'?'../site/public/':'../web/'
        return route.fulfill({path:fileURLToPath(new URL(folder+name,import.meta.url))})
      }
    }
    errors.push('Unexpected request '+url.pathname)
    return route.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {workflowCanvas}=await import('/workflow-canvas.js')
    const devices=[{id:'one',name:'Desk',platform:'macos',online:true},{id:'two',name:'Field',platform:'windows',online:false}]
    window.mount=graph=>{
      window.editor?.dispose()
      window.editor=workflowCanvas(document.getElementById('map'),{devices,graph,
        configure:async(graph,id)=>({choice:graph.nodes.find(n=>n.id===id).choice?null:{id:'current',effort:'high'}})})
    }
    window.mount()
    document.querySelector('dialog').showModal()
  })
  const root=page.locator('.wc-editor')
  const control=name=>root.getByRole('button',{name,exact:true})
  const act=async name=>portal?control(name).tap():control(name).click()
  const field=root.locator('.wc-field textarea')
  const machine=root.getByRole('combobox',{name:'Machine',exact:true})
  const label=root.getByLabel('Arrow label',{exact:true})
  const focused=async locator=>assert(await locator.evaluate(el=>el===document.activeElement))
  const graph=()=>page.evaluate(()=>editor.read())
  const nodes=kind=>root.locator('[data-kind="'+kind+'"]')
  const resize=async width=>{
    await page.setViewportSize({width,height:810})
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  }
  const add=async name=>{await act('Add node');await act(name)}
  const layout=async()=>{
    assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.closest('dialog').scrollWidth<=el.closest('dialog').clientWidth+1))
    assert.deepEqual(await root.evaluate(async el=>(await axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>[v.id,v.nodes.map(n=>[n.html,n.failureSummary])])),[])
  }
  await layout()
  assert.equal((await graph()).nodes[2].machineId,'')
  await act('Luma intelligence')
  await focused(root.getByLabel('Luma instructions'))
  await act('Human')
  await focused(root.getByLabel('Human prompt'))
  await act('Choose machine')
  await focused(machine)
  if(!portal){
    const wide=await graph()
    await resize(320)
    await page.evaluate(graph=>window.mount(graph),wide)
    const mobile=await graph()
    assert(mobile.nodes[4].x<wide.nodes[4].x)
    assert(mobile.nodes[4].y>wide.nodes[4].y)
    await resize(width)
    assert.deepEqual(await graph(),wide)
  }
  await machine.selectOption('two')
  await focused(machine)
  assert.equal(await nodes('machine').locator('.wc-sub').textContent(),'Offline')
  await act('AI settings')
  assert.equal(await root.locator('.wc-summary').innerText(),'Current provider · high')
  assert.equal((await graph()).nodes[2].choice.effort,'high')
  await machine.selectOption('one')
  assert.equal((await graph()).nodes[2].choice,undefined)
  await nodes('phase').first().press('Enter')
  await focused(field)
  await page.keyboard.type('Check weekly agenda')
  await act('AI settings')
  assert.equal(workflowPlan(await graph()).steps[0].choice.effort,'high')
  await act('AI settings')
  await add('Phase')
  await focused(field)
  await field.fill('Write summary')
  await act('Undo')
  await act('Redo')
  assert.deepEqual(workflowPlan(await graph()).steps.map(s=>[s.machine,s.text,s.choice]),[
    ['one','Check weekly agenda',undefined],['one','Write summary',undefined]])
  await layout()
  const link='Arrow from Phase 1 to Phase 2'
  await act(link)
  await focused(label)
  await page.keyboard.press('Delete')
  await act('Undo')
  await act(link)
  await act('Remove arrow')
  const disconnected=await graph()
  assert.throws(()=>workflowPlan(disconnected),/Human/)
  await act('Arrow')
  await nodes('phase').first().click()
  assert(!await root.locator('.wc-field :focus').count())
  await nodes('phase').last().locator('.wc-orbit').hover()
  assert.equal(await root.locator('.wc-preview[d]').count(),1)
  assert.equal(await root.locator('.wc-destination[data-kind=phase]').count(),1)
  await nodes('phase').last().click()
  assert.equal(await root.locator('.wc-preview[d]').count(),0)
  await focused(label)
  await page.keyboard.type('Pass notes!')
  await page.keyboard.press('Backspace')
  await act(link+' · Pass notes')
  await page.keyboard.press('Delete')
  assert.deepEqual(await graph(),disconnected)
  await act('Undo')
  await act(link+' · Pass notes')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Backspace')
  assert.equal(await label.inputValue(),'Pass note')
  await page.keyboard.type('s')
  assert.deepEqual(workflowPlan(await graph()).steps[1].labels,['Pass notes'])
  await nodes('phase').last().click()
  await add('Field · Offline')
  await add('Phase')
  await field.fill('Review on the second computer')
  assert.deepEqual(workflowPlan(await graph()).steps.map(s=>s.machine),['one','one','two'])
  assert.equal(await control('Arrange nodes').count(),0)
  await add('Circle')
  await page.keyboard.press('Backspace')
  assert.equal(await nodes('circle').count(),0)
  for(const name of ['Text box','Rectangle','Diamond','Ellipse','Circle']){
    await add(name)
    await focused(field)
    await field.fill('This is an annotation <script>')
  }
  await nodes('circle').click()
  await field.click()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Backspace')
  assert.equal((await graph()).nodes.at(-1).text,'This is an annotation <script')
  await nodes('circle').click()
  await page.keyboard.press('Backspace')
  assert.equal(await nodes('circle').count(),0)
  await act('Undo')
  await root.locator('[data-grip=size]').press('ArrowRight')
  assert.equal((await graph()).nodes.at(-1).w,104)
  assert.equal((await graph()).nodes.at(-1).h,104)
  assert.equal(workflowPlan(await graph()).steps.length,3)
  assert(await root.locator('.wc-label').evaluateAll(rows=>rows.every(b=>{
    const {width,height}=b.getBoundingClientRect()
    return width>=24 && height>=24
  })))
  assert.equal(await root.locator('script').count(),0)
  const before=(await graph()).nodes[0]
  await nodes('human').first().press('ArrowDown')
  assert.equal((await graph()).nodes[0].y,before.y+8)
  await act('Zoom in')
  await act('Fit workflow')
  if(!portal){
    const box=await nodes('human').locator('.wc-orbit').boundingBox()
    const x=box.x+box.width/2,y=box.y+box.height/2
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+36,y+24,{steps:5})
    await page.mouse.up()
    assert((await graph()).nodes[0].x>before.x)
    assert(!await root.locator('.wc-field :focus').count())
  }
  const saved=await graph()
  await resize(portal?1140:320)
  await page.evaluate(graph=>window.mount(graph),saved)
  assert.deepEqual(await graph(),saved)
  await resize(width)
  // Keep the connection endpoints well apart even on a phone.
  const drawing={nodes:['rectangle','ellipse','circle'].map((kind,i)=>({
    id:'shape'+i,kind,text:'',x:i===1?210:0,y:i===2?168:0
  })),edges:[]}
  await page.evaluate(graph=>window.mount(graph),drawing)
  const center=async target=>{
    const {x,y,width,height}=await target.boundingBox()
    return [x+width/2,y+height/2]
  }
  const dragTo=async(source,target)=>{
    const [x,y]=await center(source)
    const [left,top]=Array.isArray(target)?[x+target[0],y+target[1]]:await center(target)
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(left,top,{steps:8})
    await page.mouse.up()
  }
  await nodes('rectangle').click()
  await act('Line')
  await nodes('circle').hover()
  assert.equal(await root.locator('.wc-preview[d]').count(),1)
  await page.keyboard.press('Escape')
  assert.equal(await root.locator('.wc-preview[d]').count(),0)
  await act('Line')
  await nodes('ellipse').click()
  await focused(root.getByLabel('Line label'))
  await page.keyboard.type('For readers')
  const connection=control('Line from Rectangle to Ellipse · For readers')
  await dragTo(connection,[28,86])
  assert((await graph()).edges[0].bend.y>20)
  await act('Straighten line')
  assert.equal((await graph()).edges[0].bend,undefined)
  await act('Undo')
  await dragTo(root.locator('[data-grip=to]'),nodes('circle'))
  assert.equal((await graph()).edges[0].to,'shape2')
  await act('Move start')
  await nodes('ellipse').click()
  const moved=(await graph()).edges[0]
  assert.equal(moved.from,'shape1')
  assert.equal(moved.kind,'line')
  assert.equal(moved.label,'For readers')
  assert(moved.bend)
  await nodes('rectangle').click()
  await dragTo(root.locator('[data-grip=size]'),[20,26])
  const {w,h}=(await graph()).nodes[0]
  assert(w>134 && h>70)
  await act('Zoom out')
  await act('Fit workflow')
  const edited=await graph()
  await page.evaluate(graph=>window.mount(graph),edited)
  assert.deepEqual(await graph(),edited)
  await layout()
  await page.close()
}
try{
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors,[])
  console.log('Workflow map passed. Routing, annotations, device settings, layout, touch and keyboard.')
}finally{await browser.close()}

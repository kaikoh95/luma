// No tabs, frames or remote machines. Exercise the shared handoff card with an
// inert surface stub and a delayed import, including a superseded handoff.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {tabHost} from '../web/browser-review.js'
import {randomUUID} from 'node:crypto'
const machine={id:randomUUID(),accountId:'owner',platform:'macos',online:true}
const state={devices:[machine],account:{id:'owner'}}
const row={target:machine.id},control={id:randomUUID(),tab:'b1',machineId:machine.id}
assert.equal(tabHost(state,row,control),machine)
assert.equal(tabHost(state,{...row,requestedTarget:randomUUID()},control),undefined)
assert.equal(tabHost(state,row,{...control,machineId:undefined}),undefined)
for(const change of [{online:false},{platform:'web'},{accountId:'someone'},{shared:true}]){
  assert.equal(tabHost({...state,devices:[{...machine,...change}]},row,control),undefined)
}
const site='https://review.invalid'
const browser=await chromium.launch()
const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:320,height:780}})
page.setDefaultTimeout(5000)
const errors=[],started=Promise.withResolvers(),release=Promise.withResolvers()
page.on('pageerror',error=>errors.push(error.message))
let imports=0
try{
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin===site){
      if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html>
        <link rel="stylesheet" href="/browser-review.css">
        <style>*{box-sizing:border-box}#agent-handoff{padding:16px;overflow-wrap:anywhere}</style>
        <main id="agent-handoff"><dl id="facts"></dl><button id="confirm" aria-describedby="facts"></button>
        <button id="takeover">Take over tab</button></main>`})
      if(['/browser-review.js','/browser-review.css'].includes(url.pathname))
        return route.fulfill({path:fileURLToPath(new URL('../web'+url.pathname,import.meta.url))})
      if(url.pathname==='/browser-surface.js'){
        imports++
        started.resolve()
        await release.promise
        return route.fulfill({contentType:'text/javascript',body:`
          export function browserSurface({host,ref,details,read,valid}){
            if(read!==test.read || valid!==test.valid || ref!==test.ref || details!==test.details)
              throw Error('Wrong handoff')
            const button=document.createElement('button')
            button.disabled=true
            button.textContent='Surface control'
            host.append(button)
            test.events.push('mounted')
            return {block:value=>test.events.push(value),dispose:()=>test.events.push('disposed')}
          }`})
      }
    }
    errors.push('Unexpected request')
    await route.abort()
  })
  await page.goto(site)
  const fields=await page.evaluate(async()=>{
    const {browserReview,browserFields,describeTakeover}=await import('/browser-review.js')
    const anchor=document.querySelector('#facts'),confirm=document.querySelector('#confirm'),takeover=document.querySelector('#takeover')
    window.test={
      ref:{chatId:'synthetic',turnId:'turn',handoffId:'current'},events:[],
      read:()=>{throw Error('No page reads expected')},valid:()=>test.current,
      show(kind,partial){
        test.handle?.dispose()
        test.current=true
        test.details={browserMode:'background',canControl:true,liveTab:'b3',
          origin:'https://'+('x'.repeat(56))+'.example',machine:'Studio <fixture>',action:'Review changes',...partial}
        anchor.replaceChildren()
        for(const [name,key] of [['Machine','machine'],['Origin','origin'],['Action','action']]){
          const term=document.createElement('dt'),value=document.createElement('dd')
          term.textContent=name
          value.textContent=test.details[key]
          anchor.append(term,value)
        }
        takeover.hidden=kind!=='approval'
        test.handle=browserReview({dock:test.dock,anchor,confirm,takeover,kind,ref:test.ref,details:test.details,
          read:test.read,valid:test.valid,reply:()=>{throw Error('No reply expected')}})
      }
    }
    describeTakeover(takeover,'background',true)
    return [takeover.textContent,browserFields({browserMode:'visible',canControl:true,impact:3,alternative:' '}),
      browserFields({browserMode:'background',canControl:true,impact:'Review',alternative:'a'.repeat(181)})]
  })
  assert.deepEqual(fields,['Take over tab',{browserMode:'visible',canPreview:false},
    {browserMode:'background',canPreview:false,canControl:true,impact:'Review'}])
  const card=page.getByRole('region',{name:'Browser session'})
  const show=(kind,fields={})=>page.evaluate(([kind,fields])=>test.show(kind,fields),[kind,fields])
  await show('approval',{impact:'<img src=x> changes',alternative:'Check '+('x'.repeat(173))})
  assert.equal(await card.locator('img,a,script').count(),0)
  assert.equal(await card.locator('.br-origin').count(),1)
  assert.equal(await card.getByText('Proposed action',{exact:true}).count(),1)
  assert.deepEqual(await card.locator('.br-advice b').allTextContents(),['What could change','Safer option'])
  assert.equal(await card.locator('.br-advice p').first().textContent(),'<img src=x> changes')
  assert.equal(await page.locator('#takeover').textContent(),'Take over tab')
  assert.match(await page.locator('#confirm').getAttribute('aria-describedby'),/^facts browser-review-\d+$/)
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth))
  await show('approval',{canControl:false,impact:'x'.repeat(181)})
  assert.equal(await page.locator('#takeover').textContent(),'Finish on my device')
  assert.equal(await card.locator('.br-advice').count(),0)
  assert.equal(await page.locator('#confirm').getAttribute('aria-describedby'),'facts')
  await show('approval',{liveTab:null,canControl:false})
  assert.equal(await page.locator('#confirm').textContent(),'Open in Luma')
  assert.equal(await card.locator('.br-actions button').count(),0)
  for(const details of [{canControl:'yes'},{canControl:false},{liveTab:null},{website:'https://example.com'},{browserMode:'visible'}]){
    await show('browser',details)
    assert.equal(await card.locator('.br-surface').count(),0)
  }
  assert.equal(imports,0)
  const pending=page.waitForRequest(site+'/browser-surface.js')
  await show('browser')
  await pending
  await started.promise
  await page.evaluate(()=>test.handle.dispose())
  release.resolve()
  await page.evaluate(()=>import('/browser-surface.js'))
  assert.deepEqual(await page.evaluate(()=>test.events),[])
  await show('browser')
  await card.getByRole('button',{name:'Surface control'}).waitFor()
  assert.equal(await card.locator('.br-state').textContent(),'You control this tab')
  await page.evaluate(()=>{test.handle.block(true);test.handle.block(false)})
  assert(await card.getByRole('button',{name:'Surface control'}).isDisabled())
  await page.evaluate(()=>{test.handle.dispose();test.handle.dispose()})
  assert.deepEqual(await page.evaluate(()=>test.events),['mounted',true,false,'disposed'])
  assert.equal(await card.count(),0)
  assert.equal(await page.locator('#agent-handoff > #facts').count(),1)
  // Only a verified, current public approval should read this exact tab.
  await page.evaluate(()=>{
    test.reads=[]
    test.read=(body,signal)=>new Promise(resolve=>test.reads.push({body,signal,resolve}))
    test.response={handoffId:test.ref.handoffId,liveTab:'b3',preview:{text:'Public text',controls:[]}}
  })
  for(const details of [{canPreview:'yes'},{canPreview:true,liveTab:null},{canPreview:true,website:site},
    {canPreview:true,browserMode:'visible'}]) await show('approval',details)
  assert.equal(await page.evaluate(()=>test.reads.length),0)
  await show('approval',{canPreview:true})
  assert.deepEqual(await page.evaluate(()=>test.reads.map(r=>r.body)),
    [{op:'browserPreview',chatId:'synthetic',turnId:'turn',handoffId:'current'}])
  await page.evaluate(()=>{
    test.handle.block(true)
    test.reads[0].resolve(test.response)
    test.handle.block(false)
    test.handle.block(false)
  })
  assert(await page.evaluate(()=>test.reads[0].signal.aborted && test.reads.length===2))
  await page.evaluate(()=>test.reads[1].resolve({...test.response,liveTab:'b4'}))
  await card.getByText(/page may have changed/).waitFor()
  assert.equal(await card.locator('.br-copy').count(),0)
  await card.getByRole('button',{name:'Refresh preview'}).click()
  await page.evaluate(()=>test.reads[2].resolve({...test.response,preview:{
    text:'Public suggestion\n'.repeat(24),controls:[{role:'button',target:true,label:'Google Search'}]
  }}))
  await card.locator('.br-transcript summary').waitFor()
  assert(await card.locator('.br-copy').isHidden())
  await card.locator('.br-transcript summary').click()
  await card.getByText('Google Search',{exact:true}).waitFor()
  const text=await card.locator('.br-copy').boundingBox()
  const target=await card.locator('.br-list .br-target').boundingBox()
  assert(target.y>=text.y+text.height+8,'proposed action is separate from the long fallback transcript')
  await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
  assert.equal(await card.locator('.br-copy').count(),0)
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')))
  assert.equal(await page.evaluate(()=>test.reads.length),4)
  await page.evaluate(()=>{test.handle.dispose();test.reads[3].resolve(test.response)})
  assert.equal(await card.count(),0)
  // The main chat only retains the request. A hidden viewer may neither
  // inspect the page nor retain references from its last visible preview.
  await page.evaluate(()=>{
    const dialog=document.createElement('dialog')
    dialog.style.width='95vw'
    test.dock=document.createElement('div')
    dialog.append(test.dock)
    document.body.append(dialog)
    test.decisions=[]
    const confirm=document.getElementById('confirm')
    confirm.textContent='Approve once'
    confirm.onclick=()=>test.decisions.push('approved')
    test.open=()=>dialog.showModal()
  })
  await show('approval',{canPreview:true})
  assert.equal(await page.evaluate(()=>test.reads.length),4)
  await page.evaluate(()=>test.open())
  assert.equal(await page.evaluate(()=>test.reads.length),5)
  await page.keyboard.press('Escape')
  assert(await page.evaluate(()=>test.reads[4].signal.aborted))
  await page.evaluate(()=>{test.reads[4].resolve(test.response);test.open()})
  assert.equal(await page.evaluate(()=>test.reads.length),6)
  await page.evaluate(()=>test.reads[5].resolve(test.response))
  const viewer=page.locator('dialog')
  await viewer.locator('.br-transcript summary').waitFor()
  const approve=viewer.getByRole('button',{name:'Approve once'})
  await page.evaluate(()=>document.getElementById('confirm').disabled=true)
  assert(await approve.isDisabled())
  await page.evaluate(()=>document.getElementById('confirm').disabled=false)
  await approve.click()
  assert(await viewer.isHidden())
  assert.deepEqual(await page.evaluate(()=>test.decisions),['approved'])
  assert.equal(await viewer.locator('.br-copy').count(),0)
  await page.evaluate(()=>test.handle.dispose())
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0])
  assert.deepEqual(errors,[])
  console.log('PASS Browser review · 320px, inert advice, exact public preview, current tab, stale reads and cleanup')
}finally{
  release.resolve()
  await browser.close()
}

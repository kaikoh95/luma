// Measure panel scheduling with synthetic JPEGs and an intercepted origin.
// Never contact a coordinator, capture a real screen, or inject OS input.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block'})
  const errors=[],origin='https://synthetic.invalid'
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(14000)
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===origin+'/') return route.fulfill({contentType:'text/html',body:'<main><header></header></main>'})
    if(url===origin+'/assist.js') return route.fulfill({path:fileURLToPath(new URL('../web/assist.js',import.meta.url))})
    errors.push('Unexpected request')
    return route.abort()
  })
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {assistancePanel}=await import('/assist.js')
    const s={id:'synthetic',sender:'test',active:true,agent:false,until:Date.now()+120000}
    const state={self:'test',account:{id:'owner'},assistance:{available:true,canRequest:true,session:s}}
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')
    const colors=['#136d52','#8391af','#695379','#533536']
    const frames=colors.map(color=>{
      ctx.fillStyle=color
      ctx.fillRect(0,0,canvas.width,canvas.height)
      return {image:canvas.toDataURL('image/jpeg'),frameTag:crypto.randomUUID()}
    })
    const f=window.fixture={state,times:[],inputs:[],pulses:[],inFlight:0,peak:0}
    const api=async(path,data,guard)=>{
      const now=performance.now()
      f.peak=Math.max(f.peak,++f.inFlight)
      try{
        if(data.op==='heartbeat'){
          if(!guard?.()) throw Error('Viewer changed')
          f.pulses.push(data)
          return {ok:true}
        }
        if(data.op==='input'){
          if(f.switchUser) state.account.id='switched'
          if(!guard?.()) throw Error('Input cancelled')
          f.inputs.push({now,id:data.id,op:data.input.op})
          return {ok:true}
        }
        if(data.op!=='frame') throw Error('Unexpected operation')
        const count=f.times.push(now)
        // Four moving frames then a stationary desktop. Hold the tenth
        // and later reads to model a click landing mid-capture.
        if(count<10) await new Promise(resolve=>setTimeout(resolve,20))
        else await new Promise(resolve=>{f.release=mode=>{f.release=null;resolve();f.mode=mode}})
        if(f.mode==='fail') throw Error('Fixture unavailable')
        const frame=frames[f.mode==='change'?0:Math.min(count,4)-1]
        return data.frameTag===frame.frameTag?{unchanged:true,frameTag:frame.frameTag}:frame
      }finally{f.inFlight--}
    }
    f.panel=assistancePanel({relay:true,state:()=>state,api,$:selector=>document.querySelector(selector),
      icon:()=>'',button:()=>'',esc:String,chatId:()=>'fixture',refresh:()=>{}})
    f.panel.status()
  })
  const waiting=()=>page.waitForFunction(()=>typeof fixture.release==='function')
  const click=()=>page.evaluate(()=>document.querySelector('#live-frame').click())
  const release=mode=>page.evaluate(mode=>fixture.release(mode),mode)
  await waiting()
  await click()
  await page.waitForTimeout(220)
  assert.equal(await page.evaluate(()=>fixture.inputs.length),0)
  await release('same')
  await waiting()
  const {times,inputs}=await page.evaluate(()=>({times:fixture.times,inputs:fixture.inputs}))
  assert.deepEqual(inputs.map(i=>[i.id,i.op]),[['synthetic','click']])
  const active=(times[3]-times[0])/3,idle=times[9]-times[8],postInput=times[10]-inputs[0].now
  assert.ok(active>=150 && active<390,'Active cadence should be faster than the old 400 ms floor')
  assert.ok(idle>=1500,'Idle frames should back off')
  assert.ok(postInput>=0 && postInput<390,'User input should bypass idle backoff')
  for(let i=4;i<times.length;i++)
    assert.ok(times[i]-times[0]>=(i-3)*900-10,'Bound relay frames and leave room for state and input '+JSON.stringify(times))

  // A changed picture, transport failure, hidden document or account
  // change invalidates a pending gesture. No replay on the new screen.
  await click()
  await release('change')
  await page.waitForFunction(()=>document.querySelector('#live-feedback').textContent.includes('Screen changed'))
  await waiting()
  await click()
  await release('fail')
  await page.waitForFunction(()=>!document.querySelector('#live-frame').hasAttribute('src'))
  await click()
  await waiting()
  await release('same')
  await waiting()
  await click()
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true,configurable:true})
    document.dispatchEvent(new Event('visibilitychange'))
    fixture.release('same')
  })
  await page.waitForTimeout(350)
  assert.equal(await page.evaluate(()=>document.querySelector('#live-frame').hasAttribute('src')),false)
  assert.equal(await page.evaluate(()=>fixture.inFlight),0)
  await page.evaluate(()=>{
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await waiting()
  await release('same')
  await waiting()
  await click()
  await page.evaluate(()=>{
    fixture.state.account.id='another'
    fixture.release('same')
  })
  assert.equal(await page.evaluate(()=>fixture.inputs.length),1)
  assert.equal(await page.evaluate(()=>document.querySelector('#live-frame').hasAttribute('src')),false)
  await page.evaluate(()=>{fixture.panel.status()})
  await waiting()
  await release('same')
  await waiting()
  await page.evaluate(()=>{fixture.switchUser=true})
  await click()
  await release('same')
  assert.equal(await page.evaluate(()=>fixture.inputs.length),1)
  assert.equal(await page.evaluate(()=>fixture.state.account.id),'switched')
  assert.equal(await page.evaluate(()=>fixture.peak),1)
  // A route transition in this same signed-in tab only renews the
  // connection. Returning re-reads from scratch. Changing the viewer
  // invalidates even the heartbeat guard before the next roster poll.
  await page.evaluate(()=>{
    document.querySelector('main').hidden=true
    fixture.panel.status()
  })
  await page.waitForFunction(()=>fixture.pulses.length===1)
  assert.deepEqual(await page.evaluate(()=>fixture.pulses),[{op:'heartbeat',id:'synthetic',target:'mac'}])
  assert.equal(await page.locator('#live-frame[src]').count(),0)
  const reads=await page.evaluate(()=>fixture.times.length)
  await page.waitForTimeout(450)
  assert.equal(await page.evaluate(()=>fixture.times.length),reads)
  await page.evaluate(()=>{
    document.querySelector('main').hidden=false
    fixture.panel.status()
  })
  await waiting()
  await release('same')
  await page.waitForFunction(()=>document.querySelector('#live-frame')?.naturalWidth)
  await page.evaluate(()=>{
    document.querySelector('main').hidden=true
    fixture.state.self='different-tab'
    fixture.panel.status()
  })
  await page.waitForTimeout(300)
  assert.equal(await page.evaluate(()=>fixture.pulses.length),1)
  assert.equal(await page.locator('#live-frame').count(),0)
  await page.evaluate(()=>{fixture.state.assistance=null;fixture.panel.status()})
  assert.equal(await page.locator('#live-frame').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS Synthetic desktop · active mean %d ms, idle %d ms, input acknowledgement to next capture %d ms, no overlap or stale input',
    Math.round(active),Math.round(idle),Math.round(postInput))
}finally{await browser.close()}

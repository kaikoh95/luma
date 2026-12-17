// Measure panel scheduling with synthetic JPEGs and an intercepted origin.
// Never contact a coordinator, capture a real screen, or inject OS input.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
try{
  const page=await browser.newPage({offline:true,serviceWorkers:'block',hasTouch:true})
  const errors=[],origin='https://synthetic.invalid'
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(14000)
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===origin+'/') return route.fulfill({contentType:'text/html',body:'<main><header></header></main>'})
    if(url===origin+'/assist.js') return route.fulfill({path:fileURLToPath(new URL('../web/assist.js',import.meta.url))})
    if(url===origin+'/inter.woff2') return route.fulfill({path:'web/inter.woff2'})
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
          if(f.interactive) await new Promise(resolve=>setTimeout(resolve,55))
          if(!guard?.()) throw Error('Input cancelled')
          f.inputs.push({now,id:data.id,...data.input})
          return {ok:true}
        }
        if(data.op==='plan' && f.interactive){
          f.plans=(f.plans||0)+1
          return {plan:'one',steps:['Press Tab']}
        }
        if(data.op!=='frame') throw Error('Unexpected operation')
        const count=f.times.push(now)
        if(f.throttle){
          f.throttle=false
          f.nextFrame=new Promise(resolve=>{f.resumeFrame=resolve})
          throw Object.assign(Error('Frame throttled'),{status:429})
        }
        // Four moving frames then a stationary desktop. Hold the tenth
        // and later reads to model a click landing mid-capture.
        if(f.interactive){
          if(f.nextFrame) await f.nextFrame
          return {...frames[0],frameTag:crypto.randomUUID()}
        }
        if(count<10) await new Promise(resolve=>setTimeout(resolve,20))
        else await new Promise(resolve=>{f.release=mode=>{f.release=null;resolve();f.mode=mode}})
        if(f.mode==='fail') throw Error('Fixture unavailable')
        const frame=frames[f.mode==='change'?0:Math.min(count,4)-1]
        if(f.mode==='retag') return {...frame,frameTag:crypto.randomUUID()}
        return data.frameTag===frame.frameTag?{unchanged:true,frameTag:frame.frameTag}:frame
      }finally{f.inFlight--}
    }
    f.panel=assistancePanel({relay:true,state:()=>state,api,$:selector=>document.querySelector(selector),
      icon:()=>'',button:action=>action==='assist-run'?'<button data-do="assist-run">Run</button>':'',
      esc:String,chatId:()=>'fixture',refresh:()=>{}})
    f.panel.status()
  })
  const waiting=()=>page.waitForFunction(()=>typeof fixture.release==='function')
  const click=()=>page.evaluate(()=>document.querySelector('#live-frame').click())
  const release=mode=>page.evaluate(mode=>fixture.release(mode),mode)
  await waiting()
  await click()
  await page.waitForTimeout(220)
  assert.equal(await page.evaluate(()=>fixture.inputs.length),0)
  await release('retag')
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

  // A busy transport preserves physical input order. A tag rotation with
  // identical pixels should not invalidate a tap. No real keyboard or OS.
  for(const path of ['web/app.css','web/panels.css','web/theme.css']) await page.addStyleTag({path})
  await page.evaluate(()=>{
    const main=document.querySelector('main')
    main.hidden=false
    main.style.height='100dvh'
    fixture.inputs=[]
    fixture.interactive=true
    fixture.switchUser=false
    fixture.state.assistance={available:true,canRequest:true,session:{
      id:'interactive',sender:fixture.state.self,active:true,agent:true,until:Date.now()+30000}}
    fixture.panel.status()
    document.querySelector('#live-assist').classList.add('expanded')
  })
  const image=page.locator('#live-frame[src]'),deck=page.locator('#live-keyboard')
  const key=name=>deck.locator('[data-key="'+name+'"]')
  const sent=()=>page.evaluate(()=>fixture.inputs.map(i=>i.text||i.key||i.op).join(''))
  // A quick return for a new review keeps the previous frame rate limit.
  // Hold the review until a fresh frame arrives, even if the first read is throttled.
  await image.waitFor()
  await page.evaluate(()=>{
    const main=document.querySelector('main')
    main.hidden=true
    fixture.panel.status()
    main.hidden=false
    fixture.throttle=true
    fixture.panel.status()
    fixture.review=fixture.panel.chat('Agent: press Tab')
  })
  await page.waitForFunction(()=>document.querySelector('#live-feedback').textContent==='Frame throttled')
  assert(await page.evaluate(()=>fixture.times.at(-1)-fixture.times.at(-2)>=165))
  const run=page.locator('[data-do=assist-run]')
  assert.equal(await run.count(),0)
  assert.equal(await page.evaluate(()=>fixture.plans||0),0)
  await page.evaluate(()=>{
    fixture.resumeFrame()
    return fixture.review
  })
  assert.equal(await page.evaluate(()=>fixture.plans),1)
  await page.waitForFunction(()=>document.querySelector('[data-do=assist-run]')?.getAttribute('aria-disabled')==='false')
  assert.equal(await sent(),'')
  await image.click()
  assert(await image.evaluate(el=>el===document.activeElement))
  await page.keyboard.type('Fast')
  for(const name of ['ArrowLeft','Backspace','Enter','Escape','Tab']) await page.keyboard.press(name)
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.key==='return')
  assert.equal(await sent(),'clickFastleftbackspacereturn')
  await page.locator('#live-key').click()
  assert.equal(await deck.locator('button[tabindex="0"]').count(),1)
  await key('escape').press('ArrowRight')
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.key),'\x60')
  for(const name of ['shift','q','w','shift','2','tab','escape']) await key(name).click()
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.key==='escape')
  assert.equal(await sent(),'clickFastleftbackspacereturnQw@tabescape')
  await page.setViewportSize({width:320,height:690})
  await key('mode').tap()
  await key('1').tap()
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.text==='1')
  assert(await deck.evaluate(el=>el.clientWidth>=el.scrollWidth && el.getBoundingClientRect().bottom<=innerHeight))
  assert(await image.evaluate(el=>el.getBoundingClientRect().top>=0))
  await image.evaluate(el=>{
    const {left,top,width,height}=el.getBoundingClientRect()
    for(const deltaY of [3,9,22]) el.dispatchEvent(new WheelEvent('wheel',{clientX:left+width/4,clientY:top+height/2,deltaY}))
  })
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.op==='scroll')
  const scroll=await page.evaluate(()=>fixture.inputs.at(-1))
  assert.ok(Math.abs(scroll.x-.25)<.01 && Math.abs(scroll.y-.5)<.01)
  assert.equal(scroll.dy,34)
  const bounds=await image.boundingBox()
  await image.tap({position:{x:bounds.width*.75,y:bounds.height*.25}})
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.op==='click')
  const tap=await page.evaluate(()=>fixture.inputs.at(-1))
  assert.ok(Math.abs(tap.x-.75)<.02 && Math.abs(tap.y-.25)<.02)
  await image.evaluate(el=>{
    const {left,top,width,height}=el.getBoundingClientRect()
    const pointer=(type,x,y)=>el.dispatchEvent(new PointerEvent(type,{pointerType:'touch',
      isPrimary:true,pointerId:2,clientX:left+width/2+x,clientY:top+height/2+y}))
    for(const [dx,dy] of [[24,0],[0,-28]]){
      pointer('pointerdown',0,0)
      pointer('pointerup',dx,dy)
      el.click()
    }
  })
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.dy===28)
  // Closing the viewer during an input burst cancels unsent keys.
  await page.evaluate(()=>{
    const image=document.querySelector('#live-frame')
    image.focus()
    for(const key of ['x','ArrowUp']) image.dispatchEvent(new KeyboardEvent('keydown',{key}))
    document.querySelector('main').hidden=true
    fixture.panel.status()
  })
  await page.waitForTimeout(150)
  assert.equal(await sent(),'clickFastleftbackspacereturnQw@tabescape1scrollclickscroll')
  assert.equal(await page.evaluate(()=>fixture.peak),1)
  await page.evaluate(()=>{
    document.querySelector('main').hidden=false
    fixture.panel.status()
  })
  await image.waitFor()
  await image.click({button:'right'})
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.op==='rightClick')
  await image.dblclick()
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.op==='doubleClick')
  const frame=await image.boundingBox()
  await page.mouse.move(frame.x+frame.width*.2,frame.y+frame.height*.25)
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.op==='move')
  await page.mouse.down()
  await page.mouse.move(frame.x+frame.width*.7,frame.y+frame.height*.6,{steps:5})
  await page.mouse.up()
  await page.waitForFunction(()=>fixture.inputs.at(-1)?.op==='drag')
  const drag=await page.evaluate(()=>fixture.inputs.at(-1))
  assert.ok(Math.abs(drag.x-.2)<.02 && Math.abs(drag.y-.25)<.02)
  assert.ok(Math.abs(drag.endX-.7)<.02 && Math.abs(drag.endY-.6)<.02)
  assert.deepEqual(errors,[])
  console.log('PASS Synthetic desktop · active mean %d ms, idle %d ms, input acknowledgement to next capture %d ms, no overlap or stale input',
    Math.round(active),Math.round(idle),Math.round(postInput))
}finally{await browser.close()}

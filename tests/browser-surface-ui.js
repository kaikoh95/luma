// Intercepted public controls. No website, agent or machine receives input.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
const browser=await chromium.launch()
const errors=[]
try{
  for(const width of [320,1050]){
    const page=await browser.newPage({viewport:{width,height:780},reducedMotion:width===320?'reduce':'no-preference',
      colorScheme:width===320?'dark':'light',hasTouch:width===320,offline:true,serviceWorkers:'block'})
    page.setDefaultTimeout(4000)
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',route=>{
      const {pathname}=new URL(route.request().url())
      if(pathname==='/') return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en"><meta charset="utf-8">
        <link rel="stylesheet" href="/browser-review.css">
        <style>*{box-sizing:border-box}body{margin:0;padding:12px;color:var(--ink);background:var(--surface);font:15px system-ui;
        --teal:#156b53;--ink:#152f27;--paper:#f5fcf9;--surface:white;--mint:#dcf8ed;--dim:#425953;--line:#c4d8d0}
        @media(prefers-color-scheme:dark){body{--teal:#82e4c8;--ink:#f1f5f4;--paper:#121818;--surface:#1c2529;--mint:#203d38;--dim:#b4c6c4;--line:#344441;--accent-ink:#112222}}</style>
        <main id="agent-handoff"><dl id="facts"></dl><button id="confirm">Hand back to agent</button>
        <button id="takeover" hidden>Take over tab</button></main></html>`})
      if(/^\/browser-(review|surface)\.(css|js)$/.test(pathname)) return route.fulfill({path:fileURLToPath(new URL('../web'+pathname,import.meta.url))})
      return route.abort()
    })
    await page.goto('https://surface.invalid/')
    await page.evaluate(async()=>{
      const {browserReview}=await import('/browser-review.js')
      const ref={chatId:crypto.randomUUID(),turnId:crypto.randomUUID(),handoffId:crypto.randomUUID()}
      const details={browserMode:'background',canControl:true,liveTab:'b2'}
      const control=(label,role,op,x,y,extra)=>({ref:crypto.randomUUID(),label,role,op,x,y,width:.14,height:.1,...extra})
      window.commands=[]
      window.panel=browserReview({anchor:document.querySelector('#facts'),ref,details,kind:'browser',valid:()=>true,
        busy:reading=>document.querySelector('#confirm').disabled=reading,
        confirm:document.querySelector('#confirm'),takeover:document.querySelector('#takeover'),read:async request=>{
          const {input}=request
          if(request.op!=='browserSurface'||ref.handoffId!==request.handoffId||ref.turnId!==request.turnId) throw Error()
          commands.push(input)
          if(window.fail){window.fail=false; throw Error()}
          const view={text:'Botanical gardens\nExplore the spring collection.',controls:[
            control('Spring flowers','button','click',.1,.2),
            control('Find a plant','searchbox','fill',.6,.15),
            control('Collection','combobox','select',.3,.65,{options:['All','Orchids']}),
            control('<img src=x>','link','click',.65,.8)
          ]}
          if(window.invalid) view.controls[0].op='other'
          if(window.direct){
            view.controls[1].search=true
            view.controls[3].navigate=true
          }
          if(window.denied) Object.assign(view,{private:true,browserStatus:403})
          if(window.emptyPage) view.controls=[]
          if(window.frameData) view.frame=window.frameData
          if(window.pause) await new Promise(resolve=>window.finish=resolve)
          return {handoffId:ref.handoffId,liveTab:'b2',viewId:crypto.randomUUID(),view}
        }})
    })
    const button=name=>page.getByRole('button',{name,exact:true})
    const entries=page.locator('.bs-options button')
    const calls=()=>page.evaluate(()=>commands)
    const ready=async()=>{
      await page.locator('.bs-controls summary').waitFor()
      assert(await entries.first().isHidden())
      assert.equal(await page.locator('.bs-layout,.bs-num').count(),0)
      await page.locator('.bs-controls summary').click()
      await entries.first().waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
      assert.equal(await page.locator('img').count(),0)
    }
    await ready()
    assert.match(await page.locator('.bs-status').innerText(),/image unavailable/)
    await page.waitForFunction(()=>document.querySelector('#browser-surface-css')?.sheet)
    if(process.env.LUMA_CAPTURE_TEST) await page.screenshot({path:'tmp/surface-'+width+'.png',fullPage:true})
    await entries.nth(1).focus()
    await page.keyboard.press('Enter')
    const field=page.getByRole('textbox')
    await field.fill('Tulip')
    assert.equal((await calls()).length,1)
    await button('Enter text').click()
    await ready()
    assert.equal((await calls()).at(-1).value,'Tulip')
    await entries.nth(2).click()
    await page.getByRole('combobox').selectOption({label:'Orchids'})
    await button('Select option').click()
    await ready()
    assert.equal((await calls()).at(-1).value,'Orchids')
    await button('Scroll down').click()
    await ready()
    assert.equal((await calls()).at(-1).direction,'down')
    await entries.first().click()
    await button('Cancel').click()
    assert.equal((await calls()).length,4)
    await entries.first().click()
    await page.evaluate(()=>window.fail=true)
    await button('Click once').click()
    await page.getByText(/Action unconfirmed/).waitFor()
    assert.equal((await calls()).length,5)
    assert.equal(await entries.count(),0)
    await button('Refresh browser controls').click()
    await ready()
    assert.deepEqual((await calls()).at(-1),{op:'inspect'})
    await page.evaluate(()=>window.invalid=true)
    await button('Refresh browser controls').click()
    await page.getByText(/Couldn’t read/).waitFor()
    assert.equal(await entries.count(),0)
    await page.evaluate(()=>{window.invalid=false;window.pause=true})
    await button('Refresh browser controls').click()
    await page.waitForFunction(()=>window.finish)
    assert.equal(await button('Hand back to agent').isDisabled(),true)
    assert.equal(await page.locator('.bs-placeholder').count(),1)
    await page.evaluate(()=>{panel.block(true);window.finish()})
    assert.equal(await entries.count(),0)
    await page.evaluate(()=>{window.pause=false;panel.block(false)})
    await ready()
    assert.equal(await button('Hand back to agent').isDisabled(),false)
    await page.evaluate(()=>{
      const canvas=document.createElement('canvas')
      canvas.width=1280
      canvas.height=800
      const scene=canvas.getContext('2d')
      scene.fillStyle='white'
      scene.fillRect(0,0,1280,800)
      scene.fillStyle='green'
      scene.fillRect(128,160,179,80)
      scene.font='28px system-ui'
      scene.fillStyle='white'
      scene.fillText('Flowers',160,210)
      scene.fillStyle='#123a32'
      scene.font='42px system-ui'
      scene.fillText('Botanical gardens',128,100)
      scene.font='22px system-ui'
      scene.fillText('Explore the spring collection.',128,293)
      scene.fillText('See more',832,690)
      window.frameData=canvas.toDataURL('image/jpeg',.65).split(',')[1]
      window.direct=true
    })
    await button('Refresh browser controls').click()
    const image=page.locator('.bs-photo img')
    await image.waitFor()
    await image.evaluate(el=>el.decode())
    const area=page.locator('.bs-page')
    const beforeRefresh=await area.boundingBox()
    await page.evaluate(()=>{window.finish=null;window.pause=true})
    await button('Refresh browser controls').click()
    await page.waitForFunction(()=>window.finish)
    assert.deepEqual(await area.boundingBox(),beforeRefresh)
    await page.evaluate(()=>{window.pause=false;window.finish()})
    await image.waitFor()
    assert.deepEqual(await area.boundingBox(),beforeRefresh)
    const photo=await image.boundingBox(),hotspot=page.locator('.bs-photo button').first()
    const bounds=await hotspot.boundingBox()
    assert(Math.abs(bounds.x-photo.x-photo.width*.1)<1)
    assert(Math.abs(bounds.y-photo.y-photo.height*.2)<1)
    assert.equal(await image.locator('..').getByRole('button').count(),4)
    assert(await entries.first().isHidden())
    assert(await page.locator('.bs-text').isHidden())
    assert.equal(await page.locator('.bs-viewport summary:visible').count(),0)
    if(process.env.LUMA_CAPTURE_TEST) await page.screenshot({path:'tmp/surface-photo-'+width+'.png',fullPage:true})
    await button('Text view').press('Enter')
    assert(await image.isHidden())
    assert(await page.locator('.bs-text').isVisible())
    await page.locator('.bs-controls summary').press('Enter')
    assert(await entries.first().isVisible())
    await button('Text view').press('Enter')
    assert(await image.isVisible())
    await button('Collection').click()
    assert(await page.getByRole('combobox').evaluate(el=>!!el.closest('.bs-scroll')))
    await button('Cancel').click()
    await button('Search this site').click()
    await field.fill('Draft')
    await field.press('Escape')
    assert(await field.isHidden())
    assert.equal((await calls()).at(-1).op,'inspect')
    await hotspot.focus()
    await page.keyboard.press('Tab')
    assert(await button('Find a plant').evaluate(el=>document.activeElement===el))
    await page.keyboard.press('Enter')
    assert(await field.evaluate(el=>!!el.closest('.bs-scroll .bs-search')))
    await field.fill('Sunflowers')
    await field.press('Enter')
    await image.waitFor()
    const search=(await calls()).at(-1)
    assert.deepEqual(search,{op:'fill',value:'Sunflowers',submit:true,ref:search.ref,viewId:search.viewId})
    const follow=button('<img src=x>')
    if(width===320) await follow.tap()
    else await follow.click()
    await image.waitFor()
    const link=(await calls()).at(-1)
    assert.deepEqual(link,{op:'click',ref:link.ref,viewId:link.viewId})
    assert.notEqual(link.viewId,search.viewId)
    const viewport=page.locator('.bs-scroll')
    await viewport.focus()
    await viewport.evaluate(el=>el.scrollTop=el.scrollHeight)
    await page.keyboard.press('PageDown')
    assert.equal((await calls()).at(-1).direction,'down')
    assert(await viewport.evaluate(el=>el===document.activeElement))
    await viewport.evaluate(el=>el.scrollTop=0)
    await image.hover({position:{x:20,y:20}})
    await page.mouse.wheel(0,-120)
    await page.waitForFunction(()=>window.commands.at(-1).direction==='up')
    const scroll=(await calls()).at(-1)
    assert.deepEqual(scroll,{op:'scroll',direction:'up',viewId:scroll.viewId})
    if(width===320){
      const cdp=await page.context().newCDPSession(page)
      const box=await image.boundingBox(),x=box.x+box.width/2,y=box.y+box.height*.7
      const touch=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints})
      await touch('touchStart',[{x,y}])
      await touch('touchMove',[{x,y:y-54}])
      await touch('touchEnd',[])
      await page.waitForFunction(()=>window.commands.at(-1).direction==='down')
      await cdp.detach()
    }
    const expanded=page.locator('dialog.br-expanded')
    const count=(await calls()).length
    for(const escape of [false,true]){
      await button('Expand browser').click()
      await expanded.locator('.bs-photo img').waitFor()
      assert.equal(await expanded.evaluate(d=>d.scrollWidth>d.clientWidth),false)
      if(escape) await page.keyboard.press('Escape')
      else await button('Back to chat').click()
      await expanded.waitFor({state:'detached'})
      await page.locator('#agent-handoff .bs-photo img').waitFor()
      assert.equal((await calls()).length,count)
    }
    await button('Zoom in').click()
    assert.equal((await image.boundingBox()).width,1280)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
    await button('Fit to width').click()
    const before=(await calls()).length
    await hotspot.click()
    assert.equal((await calls()).length,before)
    await button('Click once').click()
    await image.waitFor()
    assert.equal((await calls()).at(-1).op,'click')
    await page.clock.install()
    await button('Refresh browser controls').click()
    await image.waitFor()
    const previous=(await calls()).length
    await page.clock.fastForward(20500)
    await page.waitForFunction(n=>commands.length===n+1 && !document.querySelector('.br-surface[aria-busy]'),previous)
    assert.deepEqual((await calls()).at(-1),{op:'inspect'})
    await button('Search this site').click()
    await field.fill('Unsent')
    await page.clock.fastForward(20500)
    assert.equal(await field.inputValue(),'Unsent')
    assert.equal((await calls()).length,previous+1)
    await page.locator('#agent-handoff').evaluate(el=>el.hidden=true)
    assert.equal(await image.count(),0)
    await page.clock.fastForward(35000)
    assert.equal((await calls()).length,previous+1)
    await page.locator('#agent-handoff').evaluate(el=>el.hidden=false)
    await image.waitFor()
    assert.deepEqual((await calls()).at(-1),{op:'inspect'})
    assert(await field.isHidden())
    await hotspot.focus()
    await page.clock.fastForward(31000)
    await page.getByText(/Showing the last view/).waitFor()
    assert(await image.isVisible())
    assert(await hotspot.isDisabled())
    assert.equal(await button('Scroll down').isVisible(),false)
    await page.evaluate(()=>{window.emptyPage=true;window.photo=window.frameData})
    await button('Refresh browser controls').click()
    await image.evaluate(el=>el.decode())
    assert.equal(await entries.count(),0,'A page image does not require interactive controls')
    await page.evaluate(()=>window.denied=true)
    await button('Refresh browser controls').click()
    await page.getByText(/denied access.*403/).waitFor()
    assert.equal(await image.count(),0)
    await page.evaluate(()=>{window.denied=false;panel.block(true);panel.block(false)})
    await image.waitFor()
    await page.evaluate(()=>window.frameData='/9j/AAAA')
    await button('Refresh browser controls').click()
    await page.getByText(/image unavailable/).waitFor()
    assert.equal(await image.count(),0,'Unreadable images keep a text alternative')
    assert(await page.locator('.bs-text').isHidden())
    await page.locator('.bs-transcript summary').click()
    assert(await page.locator('.bs-text').isVisible())
    await page.evaluate(()=>window.frameData='https://surface.invalid/untrusted.jpg')
    await button('Refresh browser controls').click()
    await page.getByText(/Couldn’t read/).waitFor()
    assert.equal(await image.count(),0)
    await page.evaluate(()=>panel.dispose())
    assert.equal(await page.locator('.br-panel').count(),0)
    // Open a different chat from the popup. Never rely on details from a
    // summary or send a surface command for a mismatched or private handoff.
    await page.evaluate(async()=>{
      const {popupBrowser}=await import('/browser-review.js')
      const open=document.createElement('button')
      open.textContent='Open browser'
      document.body.append(open)
      const handoff={kind:'browser',id:crypto.randomUUID()}
      const row={luma:true,chatId:crypto.randomUUID(),turnId:crypto.randomUUID(),state:'running',target:'mac',agent:{handoff}}
      window.reads=[]
      window.syncTab=popupBrowser(open,async data=>{
        reads.push(data.op)
        if(data.op==='status') return {session:{...row,agent:{handoff:{...handoff,origin:'https://example.org',
          browserMode:'background',canControl:true,liveTab:'b2',...window.details}}}}
        return {handoffId:handoff.id,liveTab:'b2',viewId:crypto.randomUUID(),
          view:{frame:window.photo,controls:[],text:'A document with no buttons'}}
      })
      syncTab(row)
    })
    const show=button('Open browser')
    for(const details of [{id:'stale'},{website:'https://example.org/private'},{canControl:false}]){
      await page.evaluate(data=>window.details=data,details)
      await show.click()
      await expanded.getByText(/in chat/).waitFor()
      assert.equal(await image.count(),0)
      await button('Back to chat').click()
    }
    assert.deepEqual(await page.evaluate(()=>reads),['status','status','status'])
    await page.evaluate(()=>window.details={})
    await show.click()
    await expanded.locator('.bs-photo img').evaluate(el=>el.decode())
    assert.equal(await expanded.locator('.bs-text').textContent(),'A document with no buttons')
    assert.equal(await expanded.evaluate(el=>el.scrollWidth>el.clientWidth),false)
    await page.evaluate(()=>syncTab())
    assert(await expanded.isHidden())
    assert(await show.isHidden())
    assert.equal(await image.count(),0)
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('PASS browser surface on desktop and phone, typed actions, pause, lost reply, malformed view and disposal')
}finally{await browser.close()}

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
          if(window.pause) await new Promise(resolve=>window.finish=resolve)
          return {handoffId:ref.handoffId,liveTab:'b2',viewId:crypto.randomUUID(),view}
        }})
    })
    const button=name=>page.getByRole('button',{name,exact:true})
    const entries=page.locator('.bs-options button')
    const calls=()=>page.evaluate(()=>commands)
    const ready=async()=>{
      await entries.first().waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
      assert.equal(await page.locator('img').count(),0)
    }
    await ready()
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
    await page.evaluate(()=>{panel.block(true);window.finish()})
    assert.equal(await entries.count(),0)
    await page.evaluate(()=>{window.pause=false;panel.block(false)})
    await ready()
    await page.evaluate(()=>panel.dispose())
    assert.equal(await page.locator('.br-panel').count(),0)
    await page.close()
  }
  assert.deepEqual(errors,[])
  console.log('PASS browser surface on desktop and phone, typed actions, pause, lost reply, malformed view and disposal')
}finally{await browser.close()}

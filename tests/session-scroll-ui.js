// Intercepted fixtures only. Exercise the shared session renderer without
// connecting to a real account, shell, terminal, keyboard or clipboard.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='https://tmux-scroll.test',errors=[]
async function testView(portal,mobile){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',hasTouch:mobile,isMobile:mobile,
    viewport:{width:mobile?390:1160,height:780},reducedMotion:'reduce'})
  page.setDefaultTimeout(4000)
  page.on('pageerror',e=>errors.push(e.message))
  const styles=portal?['workspace.css']:['app.css','panels.css','appearance.css']
  styles.push('session-view.css')
  await page.route('**/*',route=>{
    const {origin:source,pathname}=new URL(route.request().url()),name=pathname.slice(1)
    if(source===origin && !name) return route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en">
      <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Fixture</title>${styles.map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')}
      <body><div ${portal?'class="stage"':'id="content"'} data-scroll style="height:100dvh;overflow:auto;width:100%;padding:12px">
        <div style="min-height:900px;flex:none"></div><div id="advanced-sessions"></div><div style="min-height:900px;flex:none"></div>
      </div></body></html>`})
    if(source===origin && [...styles,'session-view.js','inter.woff2'].includes(name)){
      const base=name==='workspace.css'?'../site/public/':'../web/'
      return route.fulfill({path:fileURLToPath(new URL(base+name,import.meta.url))})
    }
    errors.push('Unexpected request '+pathname)
    return route.abort()
  })
  await page.goto(origin)
  await page.evaluate(async remote=>{
    const {sessionView}=await import('/session-view.js')
    const host=document.querySelector('#advanced-sessions')
    const ref='a'.repeat(32),input=[],state={ref:null,rows:48},outer=document.querySelector('[data-scroll]')
    const terminal={remote,attached:()=>state.ref,
      attach:id=>{state.ref=id},detach:()=>{state.ref=null},
      input:(id,p)=>{input.push(p);if(p.key==='Enter') state.rows++},
      frame:()=>{
        const lines=Array.from({length:state.rows},(_,i)=>String(i).padStart(3,'0')+' '+'.'.repeat(186))
        lines[lines.length-1]='Input '+input.length
        return {pane:'%3',cols:194,rows:state.rows,x:lines.at(-1).length,y:state.rows-1,clipped:false,lines}
      }}
    const load=()=>({checkedAt:new Date().toISOString(),total:1,attached:+!!state.ref,
      sessions:[{name:'Example',windows:1,attached:!!state.ref,ref}]})
    const view=sessionView({host,machine:'Fixture',platform:remote?'linux':'macos',active:()=>true,load,terminal})
    const pre=host.querySelector('pre')
    Object.defineProperty(navigator,'clipboard',{value:{readText:async()=>state.paste||'fixture paste'}})
    window.f={outer,pre,view,input,host,state}
    await document.fonts.ready
  },portal)
  const label=(portal?'Portal':'App')+' / '+(mobile?'phone':'desktop')
  // Locator.click and tap scroll the target into view first. Hit the actual
  // screen coordinates so neither the test runner nor an untrusted DOM click
  // can hide a browser focus jump.
  const press=async selector=>{
    const {x,y}=await page.locator(selector).evaluate(el=>{
      const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2
      if(!el.contains(document.elementFromPoint(x,y))) throw Error('Control outside viewport: '+el.className)
      return {x,y}
    })
    if(mobile) await page.touchscreen.tap(x,y)
    else await page.mouse.click(x,y)
  }
  // Read on the next frames so browser scroll anchoring has already run.
  const read=()=>page.evaluate(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
    const {pre,outer}=f
    return {outer:outer.scrollTop,page:scrollY,strip:f.host.querySelector('.sv-tools').getBoundingClientRect().top,
      top:pre.scrollTop,left:pre.scrollLeft,
      gap:pre.scrollHeight-pre.clientHeight-pre.scrollTop}
  })
  const place=()=>page.evaluate(()=>{
    const {outer,pre}=f
    outer.scrollTop+=pre.getBoundingClientRect().top+72
    pre.scrollLeft=147
    pre.scrollTop=pre.scrollHeight
  })
  const attach=async()=>{
    const before=await page.evaluate(()=>{
      const button=f.host.querySelector('.sv-attach')
      f.outer.scrollTop+=button.getBoundingClientRect().top-520
      return f.outer.scrollTop
    })
    await press('.sv-attach')
    await page.locator('.sv-terminal pre:focus').waitFor()
    const mounted=await read()
    assert.equal(mounted.outer,before,label+' attachment should not scroll the outer page')
    assert.equal(mounted.left,0)
    assert.ok(Math.abs(mounted.gap)<=1,label+' starts at latest output')
  }
  await attach()
  await page.evaluate(()=>{
    f.outer.scrollTop+=f.host.querySelector('.sv-expand').getBoundingClientRect().top-80
    f.pre.scrollLeft=121
    f.pre.scrollTop=13
  })
  const foldedAt=await read()
  await press('.sv-expand')
  await page.locator('.sv-terminal').waitFor({state:'hidden'})
  assert.equal(await page.evaluate(()=>f.outer.scrollTop),foldedAt.outer,label+' folding preserves the header position')
  await press('.sv-expand')
  await page.locator('.sv-terminal pre:focus').waitFor()
  assert.deepEqual(await read(),foldedAt,label+' reopening restores horizontal and vertical scrollback')
  await place()
  const live=await read()
  assert.ok(live.outer>0 && live.left>0 && live.top>0,label+" "+JSON.stringify(live))
  await page.keyboard.type('abc')
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>f.pre.textContent.endsWith('Input 4'))
  const typed=await read()
  assert.deepEqual({...typed,top:0},{...live,top:0},label+' typing follows only the inner output')
  assert.ok(typed.top>live.top)

  // Even one line above the end is a deliberate scrollback position.
  await page.evaluate(()=>{f.pre.scrollTop-=13})
  const back=await read()
  await page.keyboard.type('read')
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>f.pre.textContent.endsWith('Input 9'))
  await page.evaluate(()=>{f.view.sync();f.host.querySelector('.sv-refresh').click()})
  const kept=await read()
  assert.deepEqual({...kept,gap:0},{...back,gap:0},label+' preserves scrollback, including across refresh')
  assert.ok(kept.gap>back.gap)

  await place()
  const closed=await read()
  await press('.sv-keyboard-toggle')
  const open=await read()
  assert.deepEqual(open,closed,label+' opening the keyboard must not shift the controls or output')
  await press('[data-mod=Shift]')
  await press('[data-char="q"]')
  await page.waitForFunction(()=>f.pre.textContent.endsWith('Input 10'))
  assert.equal(await page.evaluate(()=>f.input.at(-1).text),'Q')
  assert.deepEqual(await read(),open,label+' on-screen key does not shift the page')
  assert(await page.evaluate(()=>document.activeElement===f.pre),label+' keep hardware typing on the terminal')
  await press('.sv-keyboard-toggle')
  await place()
  const device=await read()
  await press('.sv-native')
  await page.locator('.sv-type:focus').waitFor({state:'attached'})
  await page.keyboard.insertText('a')
  await page.keyboard.insertText('b')
  await page.waitForFunction(()=>f.pre.textContent.endsWith('Input 12'))
  assert.deepEqual(await read(),device,label+' device keyboard preserves both scroll positions')
  await press('.sv-paste')
  await page.waitForFunction(()=>f.input.at(-1).text==='fixture paste')
  assert.deepEqual(await read(),device,label+' controller paste preserves both scroll positions')
  await press('[data-key=ArrowLeft]')
  assert(await page.evaluate(()=>document.activeElement.matches('.sv-type')),label+' keep device input active')
  assert.deepEqual(await read(),device,label+' shortcut key does not move the page')
  // A short capture, e.g. clipped output around a moving cursor, should
  // only affect the scroll range inside the terminal.
  await page.evaluate(()=>{f.state.rows=4})
  await press('[data-key=ArrowRight]')
  await page.waitForFunction(()=>f.pre.textContent.endsWith('Input 15'))
  const short=await read()
  for(const key of ['outer','page','strip']) assert.equal(short[key],device[key],label+' stable '+key+' on short frames')
  await page.evaluate(()=>{f.state.rows=48})
  await page.evaluate(()=>f.host.querySelector('li .sv-detach').click())
  await page.locator('.sv-attach').waitFor()
  await attach()
  // In Advanced the terminal is also the end of the page. A collapse
  // there would normally clamp the scroll offset by the keyboard's height.
  await page.evaluate(()=>{f.host.nextElementSibling.remove();f.outer.scrollTop=f.outer.scrollHeight})
  const normal=await page.evaluate(()=>f.outer.scrollHeight)
  await press('.sv-keyboard-toggle')
  await page.evaluate(()=>{f.outer.scrollTop=f.outer.scrollHeight})
  await press('[data-page=symbols]')
  await page.evaluate(()=>{f.outer.scrollTop=f.outer.scrollHeight})
  const bottom=await read()
  await press('[data-page=abc]')
  assert.deepEqual(await read(),bottom,label+' changing key groups at the end of the page')
  await press('.sv-keyboard-toggle')
  assert.deepEqual(await read(),bottom,label+' closing keyboard at the end of the page')
  await page.evaluate(()=>{f.outer.scrollTop=0})
  await page.waitForFunction(height=>f.outer.scrollHeight===height,normal)
  await page.evaluate(()=>{f.state.paste='multi\nline';f.outer.scrollTop=f.outer.scrollHeight})
  await press('.sv-paste')
  await page.locator('.sv-paste-review').waitFor()
  await page.evaluate(()=>{f.outer.scrollTop=f.outer.scrollHeight})
  const preview=await read()
  await press('.sv-paste-cancel')
  await page.locator('.sv-paste-review').waitFor({state:'hidden'})
  assert.deepEqual(await read(),preview,label+' cancelling a paste at the end of the page')
  // Reproduce a phone scrolled down to just the on-screen keys. No tap
  // may pull the hidden device input or terminal output back into view.
  if(mobile){
    await page.evaluate(()=>{
      const space=document.createElement('div')
      space.style.cssText='min-height:800px;flex:none'
      f.host.after(space)
      f.outer.scrollTop+=f.host.querySelector('.sv-tools').getBoundingClientRect().top-90
    })
    await press('.sv-keyboard-toggle')
    await page.evaluate(()=>{
      f.outer.scrollTop+=f.host.querySelector('.sv-controls').getBoundingClientRect().top-6
    })
    const offscreen=await read()
    assert(await page.evaluate(()=>f.pre.getBoundingClientRect().bottom<0 &&
      f.host.querySelector('.sv-type').getBoundingClientRect().bottom<0))
    const text='keyboardtest'
    for(const c of text){
      await press('[data-char='+c+']')
      assert.deepEqual(await read(),offscreen,label+' virtual typing never reveals the offscreen input')
    }
    assert.equal(await page.evaluate(n=>f.input.slice(-n).map(p=>p.text).join(''),text.length),text)
  }
  await page.evaluate(()=>f.view.dispose())
  await page.close()
}
try{
  for(const portal of [false,true]) for(const mobile of [false,true]) await testView(portal,mobile)
  assert.deepEqual(errors,[])
  console.log('PASS tmux scroll · app and portal, desktop and phone, attach, live output, scrollback, refresh, physical, device and on-screen keyboards')
}finally{await browser.close()}

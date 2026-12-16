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
    window.f={outer,pre,view,input,host}
    await document.fonts.ready
  },portal)
  const label=(portal?'Portal':'App')+' / '+(mobile?'phone':'desktop')
  // Read on the next frames so browser scroll anchoring has already run.
  const read=()=>page.evaluate(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
    const {pre,outer}=f
    return {outer:outer.scrollTop,page:scrollY,top:pre.scrollTop,left:pre.scrollLeft,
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
      const top=f.outer.scrollTop
      button.click()
      return top
    })
    await page.locator('.sv-terminal pre:focus').waitFor()
    const mounted=await read()
    assert.equal(mounted.outer,before,label+' attachment should not scroll the outer page')
    assert.equal(mounted.left,0)
    assert.ok(Math.abs(mounted.gap)<=1,label+' starts at latest output')
  }
  await attach()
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
  await read()
  await page.evaluate(()=>f.host.querySelector('.sv-keyboard-toggle').click())
  const open=await read()
  assert.ok(Math.abs(open.gap)<=1,label+' keyboard resize keeps the last line in view')
  await page.evaluate(()=>f.host.querySelector('[data-char="q"]').click())
  await page.waitForFunction(()=>f.pre.textContent.endsWith('Input 10'))
  assert.deepEqual(await read(),open,label+' on-screen key does not shift the page')
  await page.evaluate(()=>f.host.querySelector('.sv-keyboard-toggle').click())
  await place()
  const device=await read()
  await page.evaluate(()=>f.host.querySelector('.sv-native').click())
  await page.locator('.sv-type:focus').waitFor({state:'attached'})
  await page.keyboard.insertText('a')
  await page.keyboard.insertText('b')
  await page.waitForFunction(()=>f.pre.textContent.endsWith('Input 12'))
  assert.deepEqual(await read(),device,label+' device keyboard preserves both scroll positions')
  await page.evaluate(()=>f.host.querySelector('li .sv-detach').click())
  await page.locator('.sv-attach').waitFor()
  await attach()
  await page.evaluate(()=>f.view.dispose())
  await page.close()
}
try{
  for(const portal of [false,true]) for(const mobile of [false,true]) await testView(portal,mobile)
  assert.deepEqual(errors,[])
  console.log('PASS tmux scroll · app and portal, desktop and phone, attach, live output, scrollback, refresh, physical, device and on-screen keyboards')
}finally{await browser.close()}

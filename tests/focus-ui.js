// Real presentation and navigation, synthetic sign-in and coordinator state.
// No requests leave this intercepted browser context.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'
import {withKey} from './dashboard-key.js'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[],origin='https://focus.test'
const state={
  self:'mac',account:{id:'owner',name:'Fixture',role:'owner'},profile:{intelligence:false},
  jobs:[],clips:[],timers:[],goals:[],schedules:[],notes:[],accounts:[],managedDevices:[],shares:[],addresses:[],
  devices:[{id:'mac',name:'Fixture',platform:'macos',online:true,capabilities:['note','timer']}],
  pool:{machines:[{id:'mac',status:'ready',series:[]}],offers:[],reserve:{cpu:15,memory:15,disk:15}},
  chatSessions:[],agent:{enabled:false},appCatalog:{apps:[]},unattended:['note','timer'],metrics:{sessions:[]}
}
const pools=`
  export const accountKey=()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  export const openPools=()=>[{id:'mac',pool:'a'.repeat(32),expires:Date.now()+600000}]
  export const invitation=()=>{},legacyAccess=()=>{},removeLegacy=()=>{},linkPool=()=>{}
  export function exchange(peer,op){
    if(op!=='state') throw Error('Unexpected task')
    return {data:${JSON.stringify(state)}}
  }`
async function open(surface,touch=false,fixture=state){
  const page=await browser.newPage({hasTouch:touch,viewport:{width:touch?390:1180,height:800},serviceWorkers:'block',reducedMotion:'reduce'})
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>{
    const request=r.request(),url=new URL(request.url()),path=url.pathname
    const script=body=>r.fulfill({contentType:'text/javascript',body})
    if(url.origin===origin){
      if(path==='/v1/state') return r.fulfill({json:fixture})
      if(path==='/api/session'){
        const signedIn=surface==='workspace' || request.method()==='POST'
        return r.fulfill({json:{nonce:'fixture',supabase:{email:true},binding:'fixture',sync:true,
          user:signedIn?{name:'Sam',email:'sam@example.test'}:null}})
      }
      if(path==='/api/tasks'){
        const {op}=request.postDataJSON()
        if(op==='pools') return r.fulfill({json:{pools:[]}})
        if(op==='transcript') return r.fulfill({json:{revision:0,box:null}})
      }
      if(path==='/workspace-pools.js') return script(pools)
      if(path==='/auth-client.js') return script('export const createAuth=()=>({callback:()=>null,emailSignIn:()=>({accessToken:"fixture"})})')
      const file=path==='/workspace'?'workspace.html':path.slice(1)||'index.html'
      if(/^[a-z0-9.-]+\.(html|js|css|woff2|webp|png|ico|webmanifest)$/.test(file)){
        const root=surface!=='desktop' && existsSync('site/public/'+file)?'site/public/':'web/'
        return r.fulfill({path:root+file})
      }
    }
    errors.push('Unexpected request '+path)
    return r.abort()
  })
  if(surface==='desktop') await withKey(page,'fixture')
  await page.goto(origin+({desktop:'/',workspace:'/workspace#chat',login:'/#signin'})[surface])
  return page
}
async function ring(locator,visible){
  const outline=await locator.evaluate(el=>{
    const s=getComputedStyle(el)
    return s.outlineStyle!=='none' && parseFloat(s.outlineWidth)>=2
  })
  assert.equal(outline,visible,locator+' visible focus ring')
}
const focused=el=>el===document.activeElement
async function composer(surface,touch=false){
  const page=await open(surface,touch),local=surface==='desktop'
  const field=page.locator(local?'#input':'#text'),box=page.locator(local?'#composer':'#ask')
  await page.waitForSelector('#target:not(:empty)')
  if(!touch){
    await page.waitForSelector(local?'#input:focus':'#text:focus')
    await ring(box,false)
  }
  if(touch) await field.tap()
  else await field.click()
  assert.ok(await field.evaluate(focused))
  await page.keyboard.type('draft')
  await ring(box,false)
  await ring(field,false)
  assert.notEqual(await field.evaluate(el=>getComputedStyle(el).caretColor),'transparent')
  await page.keyboard.press('Tab')
  assert.ok(await page.locator('#target').evaluate(focused))
  await ring(page.locator(local?'#target':'.machine.picker'),true)
  await page.keyboard.press('Shift+Tab')
  await ring(box,true)
  await ring(field,false)
  if(touch) await field.tap()
  else await field.click()
  await ring(box,false)
  // Modifiers, text selection and returning to the app do not navigate.
  for(const key of ['Meta','Alt','Control+a','Control+ArrowLeft']){
    await page.keyboard.press(key)
    await ring(box,false)
  }
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  await ring(box,false)
  // The composer stays active even when the former palette shortcut is pressed.
  await field.evaluate(el=>el.setSelectionRange(1,3,'backward'))
  await page.keyboard.press('Control+/')
  assert.equal(await page.locator('[data-do=actions],#quick,#palette,#command-palette,#quick-actions').count(),0)
  assert.ok(await field.evaluate(focused))
  assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),['draft',1,3,'backward'])
  if(local){
    await page.evaluate(()=>document.documentElement.dataset.theme='dark')
    await field.click()
    await ring(box,false)
    await page.evaluate(()=>window.dispatchEvent(new Event('lumaFocus')))
    await ring(box,true)
  }
  // A direct click must never make subsequent assistive focus invisible.
  await field.click()
  await field.evaluate(el=>{el.blur();el.focus()})
  await ring(box,true)
  assert.equal(await field.inputValue(),'draft')
  if(!touch){
    await page.keyboard.press('Control+0')
    const wrap=page.locator(local?'.usage-find':'.usage-search')
    const search=wrap.locator('input')
    await search.click()
    await ring(wrap,false)
    await search.press('Shift+Tab')
    await page.keyboard.press('Tab')
    assert.ok(await search.evaluate(focused))
    await ring(wrap,true)
    await ring(search,false)
    await page.keyboard.press('Control+k')
    await field.waitFor()
    await ring(box,true)
  }
  await page.emulateMedia({forcedColors:'active'})
  await field.click()
  await ring(box,true)
  await page.close()
}
async function backspace(surface){
  const page=await open(surface)
  await page.waitForSelector('#target:not(:empty)')
  const field=page.locator(surface==='desktop'?'#input':'#text')
  await page.evaluate(()=>{
    window.presses=[]
    document.addEventListener('keydown',e=>{
      if(e.key==='Backspace') presses.push(e.defaultPrevented)
    },true)
  })
  await field.fill('draft!')
  await field.press('Backspace')
  assert.equal(await field.inputValue(),'draft')
  await page.evaluate(()=>{
    const editor=document.createElement('div')
    editor.contentEditable='true'
    editor.id='inline-editor'
    document.body.append(editor)
    editor.focus()
  })
  await page.keyboard.type('word')
  await page.keyboard.press('Backspace')
  assert.equal(await page.textContent('#inline-editor'),'wor')
  const url=page.url()
  await page.locator('#target').press('Backspace')
  await page.locator('#target').press('Alt+Backspace')
  assert.deepEqual(await page.evaluate(()=>presses),[false,false,true,false])
  assert.equal(page.url(),url)
  await page.close()
}
async function withoutScript(){
  const page=await browser.newPage({javaScriptEnabled:false})
  await page.route('**/*',r=>{
    const {pathname,origin:source}=new URL(r.request().url())
    if(source!==origin) return r.abort()
    if(pathname==='/app.css') return r.fulfill({path:'web/app.css'})
    if(pathname==='/') return r.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="/app.css"><div id="composer"><textarea id="input"></textarea></div>'})
    return r.abort()
  })
  await page.goto(origin)
  await page.keyboard.press('Tab')
  await ring(page.locator('#composer'),true)
  await page.close()
}
try{
  await backspace('desktop')
  await backspace('workspace')
  await composer('desktop')
  await composer('workspace')
  await composer('workspace',true)
  await withoutScript()
  const page=await open('login'),email=page.locator('#auth-email')
  await email.waitFor()
  await email.click()
  await ring(email,false)
  await email.fill('sam@example.test')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await ring(email,true)
  await page.fill('#auth-password','synthetic fixture')
  await page.keyboard.press('Enter')
  await page.waitForSelector('#member-title:focus')
  await ring(page.locator('#member-title'),false)
  await page.keyboard.press('Tab')
  await ring(page.locator(':focus'),true)
  assert.deepEqual(errors,[])
  console.log('PASS Adaptive focus · desktop, workspace, sign-in, touch, keyboard, draft selection, restored focus, caret and forced colors')
}finally{await browser.close()}

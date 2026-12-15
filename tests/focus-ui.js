// Real presentation and navigation, synthetic sign-in and coordinator state.
// No requests leave this intercepted browser context.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {chromium} from 'playwright'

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
      if(/^[a-z0-9.-]+\.(html|js|css|woff2|png|ico|webmanifest)$/.test(file)){
        const root=surface!=='desktop' && existsSync('site/public/'+file)?'site/public/':'web/'
        return r.fulfill({path:root+file})
      }
    }
    errors.push('Unexpected request '+path)
    return r.abort()
  })
  await page.goto(origin+({desktop:'/#token=fixture',workspace:'/workspace',login:'/#signin'})[surface])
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
  await page.keyboard.press('Control+/')
  const command=page.locator(local?'#palette':'.qa-search')
  await command.waitFor()
  await ring(command,true)
  const prompt=page.locator(local?'#palette':'#action-search')
  await prompt.click()
  await ring(command,false)
  await prompt.press('ArrowDown')
  await ring(command,true)
  await page.keyboard.press('Escape')
  await command.waitFor({state:'hidden'})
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
    await page.click(local?'aside [data-do=usage]':'#rail [data-nav=usage]')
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
async function tmuxShortcut(){
  const fixture=structuredClone(state),host=fixture.devices[0]
  host.accountId='owner'
  fixture.pool.coordinatorId=host.id
  fixture.devices.push({...host,id:'peer',name:'Peer Mac'})
  const page=await open('desktop',false,fixture),field=page.locator('#input'),box=page.locator('#palette')
  const entry=page.getByRole('option',{name:/List tmux sessions/})
  async function search(visible){
    await page.waitForSelector('#target:not(:empty)',{state:'attached'})
    await page.keyboard.press('Control+/')
    await box.fill('tmux')
    assert.equal(await entry.count(),visible?1:0)
    if(!visible) await box.press('Escape')
  }
  await search(true)
  await box.press('Enter')
  assert.equal(await field.inputValue(),'List tmux sessions')
  assert.ok(await field.evaluate(focused))
  await field.fill('my draft')
  await field.evaluate(el=>el.setSelectionRange(1,3,'backward'))
  await search(true)
  await entry.click()
  assert.deepEqual(await field.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection]),['my draft',1,3,'backward'])
  await page.click('aside [data-do=usage]')
  await search(true)
  await box.press('Enter')
  assert.equal(new URL(page.url()).pathname,'/usage')
  await page.goBack()
  await field.waitFor()
  assert.equal(await field.inputValue(),'my draft')
  await page.click('#target')
  await page.click('#target-menu [data-id=peer]')
  await search(false)
  for(const [platform,owner] of [['linux',true],['windows',true],['macos',false]]){
    host.platform=platform
    if(!owner) fixture.account={id:'member',role:'member',name:'Visitor'}
    await page.reload()
    await search(platform==='linux')
    if(platform==='linux'){
      await entry.click()
      assert.equal(await field.inputValue(),'List tmux sessions')
    }
  }
  // The intercepted fixture rejects any ask or other mutation.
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
  await composer('desktop')
  await composer('workspace')
  await composer('workspace',true)
  await tmuxShortcut()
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
  console.log('PASS Adaptive focus · desktop, workspace, sign-in, touch, keyboard, command dialogs, restored focus, caret and forced colors')
}finally{await browser.close()}

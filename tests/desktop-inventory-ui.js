// Offline desktop fixture. Local assets and intercepted JSON only, no host or tmux.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='http://127.0.0.1:19384',errors=[]
const stateFor=(patch={})=>{
  const device={accountId:'owner',accountName:'Ada',shared:false,online:true,capabilities:['note']}
  return {self:patch.self||'mac',profile:{},account:{id:'owner',name:'Ada',role:'owner',...patch.account},
    accounts:[],jobs:[],timers:[],goals:[],schedules:[],notes:[],managedDevices:[],addresses:[],clips:[],chatSessions:[],
    pool:{id:patch.pool||'first',coordinatorId:patch.coordinator||'mac',offers:[],reserve:{},
      machines:[{id:'mac',status:patch.status||'ready',coordinator:true},{id:'peer',status:'ready'}]},
    devices:[{...device,id:'mac',platform:'macos',name:'Studio & Desk',...patch.device},
      {...device,id:'peer',platform:'linux',name:'Linux peer'}]}
}
async function open(mode){
  const desktop=mode==='desktop',linked=mode==='linked'
  const page=await browser.newPage({offline:true,serviceWorkers:'block',reducedMotion:'reduce',viewport:{width:1120,height:820}})
  page.setDefaultTimeout(4500)
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    const name=['/linked/pool','/pool'].includes(url.pathname)?desktop?'index.html':'peer.html':url.pathname.slice(1)
    if(url.origin!==origin || route.request().method()!=='GET' || !/^[a-z.-]+\.(html|css|js|woff2|png)$/.test(name)){
      errors.push('Unexpected request')
      return route.abort()
    }
    return route.fulfill({path:fileURLToPath(new URL('../web/'+name,import.meta.url))})
  })
  await page.addInitScript(({state,linked})=>{
    sessionStorage.setItem('luma','synthetic')
    const f=window.fixture={state,calls:[],unexpected:[],hidden:false}
    Object.defineProperty(document,'hidden',{get:()=>f.hidden})
    f.visibility=hidden=>{f.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'))}
    window.fetch=async(path,{method,body,signal})=>{
      if(path===(linked?'/v1/linked/state':'/v1/state') && method==='GET')
        return f.disconnect?Response.json({error:'Disconnected'},{status:401}):Response.json(f.state)
      if(path!=='/v1/inventory' || method!=='POST'){
        f.unexpected.push(path)
        throw Error('Unexpected request')
      }
      const data=JSON.parse(body)
      f.calls.push(data)
      if(f.denied) return Response.json({error:'Access changed'},{status:403})
      const summary={total:1,attached:1,checkedAt:'2026-09-01T08:00:00Z'}
      if(!data.countOnly) summary.sessions=[{name:'synthetic-label',windows:2,attached:true}]
      if(f.hold && !data.countOnly) return new Promise(resolve=>{
        f.pending={signal,release:()=>resolve(Response.json(summary))}
      })
      return Response.json(summary)
    }
  },{state:stateFor(),linked})
  await page.goto(origin+(linked?'/linked/pool':'/pool'))
  await page.locator('.machine-card').first().waitFor()
  return page
}

try{
  const page=await open('desktop')
  const trigger=page.getByRole('button',{name:'tmux sessions',exact:true})
  const dialog=page.getByRole('dialog',{name:'tmux sessions'})
  const button=name=>dialog.getByRole('button',{name,exact:true})
  const calls=()=>page.evaluate(()=>fixture.calls)
  const set=patch=>page.evaluate(async({state,disconnect})=>{
    Object.assign(fixture,{state,disconnect})
    window.dispatchEvent(new Event('focus'))
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
  },{state:stateFor(patch),disconnect:patch?.disconnect})
  const closed=async()=>{
    await page.locator('dialog.session-view').waitFor({state:'detached'})
    assert(!await page.evaluate(()=>[document.body.textContent,JSON.stringify([localStorage,sessionStorage])]
      .some(value=>value.includes('synthetic-label'))))
  }
  const counts={target:'mac',countOnly:true},names={target:'mac',countOnly:false}
  assert.equal(await trigger.count(),1)
  assert.equal(await trigger.getAttribute('aria-haspopup'),'dialog')
  assert.equal(await page.locator('.machine-card').first().getByRole('button',{name:'tmux sessions'}).count(),1)
  for(const patch of [
    {account:{id:'other'}},{account:{role:'member'}},{self:'peer'},{coordinator:'peer'},{status:'offline'},
    {device:{platform:'windows'}},{device:{online:false}},{device:{shared:true}},{device:{accountId:'other'}}
  ]){
    await set(patch)
    assert.equal(await trigger.count(),0,JSON.stringify(patch))
  }
  await set()
  assert.deepEqual(await calls(),[])
  // Navigation while the lazy module loads must cancel the initial read.
  const release=Promise.withResolvers()
  await page.route('**/session-view.js',async route=>{await release.promise;await route.fallback()},{times:1})
  await Promise.all([page.waitForRequest('**/session-view.js'),trigger.click()])
  await page.evaluate(()=>{window.lumaNavigate('activity');window.lumaNavigate('pool')})
  const loaded=page.waitForEvent('requestfinished',request=>request.url().endsWith('/session-view.js'))
  release.resolve()
  await loaded
  await set()
  await closed()
  assert.deepEqual(await calls(),[])
  await trigger.press('Enter')
  await button('Show names').waitFor()
  assert.deepEqual(await calls(),[counts])
  await button('Show names').click()
  await dialog.getByText('synthetic-label').waitFor()
  assert.match(await dialog.textContent(),/Studio & Desk/)
  await set({status:'limited'}) // Normal resource polls may replace the originating button.
  assert.deepEqual(await calls(),[counts,names])
  await page.keyboard.press('Escape')
  await closed()
  assert(await trigger.evaluate(node=>document.activeElement===node))

  // Neither an old owner scope nor a delayed response may repopulate a later view.
  await trigger.click()
  await page.evaluate(()=>fixture.hold=true)
  await button('Show names').click()
  await set({pool:'replacement'})
  await closed()
  assert(await page.evaluate(()=>fixture.pending.signal.aborted))
  await trigger.click()
  await button('Show names').waitFor()
  await page.evaluate(()=>{fixture.hold=false;fixture.pending.release()})
  await set({pool:'replacement'})
  assert.equal(await dialog.getByText('synthetic-label').count(),0)
  await set({account:{role:'member'}})
  await closed()
  await set({device:{platform:'linux'}})
  await page.setViewportSize({width:320,height:720})
  assert(await trigger.evaluate(el=>el.closest('article').scrollWidth<=el.closest('article').clientWidth+1))
  await trigger.click()
  await button('Show names').click()
  await dialog.getByText('synthetic-label').waitFor()
  assert.deepEqual((await calls()).slice(-2),[counts,names])
  await page.evaluate(()=>fixture.visibility(true))
  await closed()
  await page.evaluate(()=>fixture.visibility(false))
  await trigger.click()
  await button('Show names').waitFor()
  await set({disconnect:true})
  await closed()
  assert.equal(await trigger.count(),0)
  await set()
  await trigger.click()
  await button('Show names').click()
  await dialog.getByText('synthetic-label').waitFor()
  await page.evaluate(()=>fixture.denied=true)
  await button('Refresh').click()
  await closed()
  await page.evaluate(()=>fixture.denied=false)
  await trigger.click()
  await button('Show names').waitFor()
  await page.evaluate(()=>window.lumaNavigate('activity'))
  await closed()
  assert.deepEqual(await page.evaluate(()=>fixture.unexpected),[])
  await page.close()
  for(const mode of ['linked','direct']){
    const peer=await open(mode)
    assert.equal(await peer.locator('[data-do=pool-inventory]').count(),0)
    assert.deepEqual(await peer.evaluate(()=>[fixture.calls,fixture.unexpected]),[[],[]])
    await peer.close()
  }
  assert.deepEqual(errors,[])
  console.log('Desktop inventory passed owner-only access, explicit counts and names, focus, stale reads, visibility, disconnection and navigation.')
}finally{await browser.close()}

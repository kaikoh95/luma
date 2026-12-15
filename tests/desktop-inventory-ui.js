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
    assistance:{terminalV1:patch.terminal,targets:[{id:'peer',name:'Linux peer',platform:'linux',
      canRequest:true,inventoryV1:!!patch.screen}],session:patch.screen},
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
    const f=window.fixture={state,calls:[],terminals:[],unexpected:[],hidden:false}
    Object.defineProperty(document,'hidden',{get:()=>f.hidden})
    f.visibility=hidden=>{f.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'))}
    window.fetch=async(path,{method,body,signal})=>{
      if(path===(linked?'/v1/linked/state':'/v1/state') && method==='GET')
        return f.disconnect?Response.json({error:'Disconnected'},{status:401}):Response.json(f.state)
      if(!linked && path==='/v1/ask' && method==='POST'){
        const {chatId,turnId,text}=JSON.parse(body)
        const session={chatId,turnId,state:'complete',target:'mac',updatedAt:new Date().toISOString()}
        f.state.chatSessions=[session]
        return Response.json({session,reply:'3 tmux sessions · 2 attached · 1 detached',
          engine:{type:text==='Check tmux sessions'?'observation':'model',name:'tmux'},
          tmux:{checkedAt:'2026-09-01T08:00:00Z',total:3,attached:2,filter:'all'}})
      }
      if(method==='POST' && (path==='/v1/assist' || path==='/v1/terminal')){
        const data=JSON.parse(body)
        if(path==='/v1/assist' && data.op==='frame') return Response.json({image:document.createElement('canvas').toDataURL('image/jpeg')})
        if(['terminalAttach','terminalDetach'].includes(data.op)){
          f.terminals.push({path,data})
          const a=f.state.assistance,recipient=path==='/v1/assist'?a.session:a
          if(f.holdTerminal) await new Promise(resolve=>{f.finishTerminal=resolve})
          if(f.rejectTerminal) return Response.json({error:'Session changed.'},{status:409})
          if(data.op==='terminalAttach') recipient.terminalRef=data.ref
          else delete recipient.terminalRef
          return Response.json({ok:true})
        }
      }
      if(path!=='/v1/inventory' || method!=='POST'){
        f.unexpected.push(path)
        throw Error('Unexpected request')
      }
      const data=JSON.parse(body)
      f.calls.push(data)
      if(f.denied) return Response.json({error:'Access changed'},{status:403})
      const summary={total:1,attached:1,checkedAt:'2026-09-01T08:00:00Z'}
      if(!data.countOnly) summary.sessions=[{name:'synthetic-label',windows:2,attached:true,ref:f.ref}]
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

// Hide glyphs for one screenshot, keeping their layout and computed color.
// Sampling the rendered pixels accounts for gradients, transparency and hover.
async function poolContrast(page,theme){
  await page.evaluate(()=>document.fonts.ready)
  const shot=await page.screenshot({animations:'disabled',style:'.pool-board *{-webkit-text-fill-color:transparent!important}'})
  const readings=await page.evaluate(async encoded=>{
    const image=await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/png'}))
    const canvas=document.createElement('canvas')
    canvas.width=image.width
    canvas.height=image.height
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    ctx.drawImage(image,0,0)
    image.close()
    const light=rgb=>{
      const [r,g,b]=Array.from(rgb,n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
      return .2126*r+.7152*g+.0722*b
    }
    const values=[]
    const nodes=document.createTreeWalker(document.querySelector('.pool-board'),NodeFilter.SHOW_TEXT)
    while(nodes.nextNode()){
      const node=nodes.currentNode
      if(!node.textContent.trim()) continue
      const range=document.createRange()
      range.selectNodeContents(node)
      ctx.fillStyle=getComputedStyle(node.parentElement).color
      ctx.fillRect(0,0,1,1)
      const fg=light(ctx.getImageData(0,0,1,1).data)
      for(const rect of range.getClientRects()){
        if(!rect.width || !rect.height) continue
        const bg=light(ctx.getImageData(rect.x+rect.width/2,rect.y+rect.height/2,1,1).data)
        values.push({label:node.textContent.trim().slice(0,30),bg,ratio:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)})
      }
    }
    return values
  },shot.toString('base64'))
  for(const name of ['Pair machine','Add pool member','Manage sync','Join another pool','High CPU','Available','Use machine','Discard'])
    assert(readings.some(row=>row.label===name),name)
  assert.deepEqual(readings.filter(r=>r.ratio<4.5),[],theme+' pool text or controls need stronger contrast')
  const banner=readings.find(r=>r.label.startsWith('Reserves'))
  assert.equal(banner.bg<.2,theme==='dark','Pool overview should match the selected theme')
  return Math.min(...readings.map(r=>r.ratio))
}

try{
  const page=await open('desktop')
  const trigger=page.getByRole('button',{name:'Check sessions',exact:true})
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
  await page.setViewportSize({width:1160,height:1640})
  await page.evaluate(()=>{
    const state=fixture.state
    state.cloud={enabled:true}
    Object.assign(state.pool,{reserve:{cpu:20,memory:20,disk:10},configured:true,
      offers:[{id:'demo',summary:'Review this request',autoRun:true,alternative:'peer',original:'mac'}]})
    Object.assign(state.pool.machines[0],{status:'limited',metrics:{cores:6},usage:{cpu:94,memory:22,disk:40},
      pressure:['cpu'],series:[35,94]})
    window.dispatchEvent(new Event('focus'))
  })
  await page.locator('.pool-choice').waitFor()
  for(const theme of ['dark','light']){
    await page.emulateMedia({colorScheme:theme})
    await page.locator('html[data-theme="'+theme+'"]').waitFor()
    await page.mouse.move(0,0)
    const normal=await poolContrast(page,theme)
    await page.locator('.pool-overview [data-do="people-add"]').hover()
    const hover=await poolContrast(page,theme)
    console.log(theme+' pool minimum contrast '+Math.min(normal,hover).toFixed(2)+':1 including hover')
  }
  await page.setViewportSize({width:1120,height:820})
  await set()
  assert.equal(await page.locator('[data-do=pool-inventory]').count(),0)
  await page.getByRole('button',{name:'Add pool member'}).click()
  assert.match(await page.locator('dialog[open]').innerText(),/local membership/i)
  await page.keyboard.press('Escape')
  const nav=page.locator('nav [data-do=advanced]')
  await nav.press('Enter')
  assert.equal(new URL(page.url()).pathname,'/advanced')
  assert.equal(await trigger.count(),1)
  assert.equal(await trigger.getAttribute('aria-haspopup'),'dialog')
  const machine=page.locator('#advanced-machine')
  assert.equal(await machine.inputValue(),'mac')
  await machine.selectOption('peer')
  assert(await trigger.isDisabled())
  assert.match(await page.innerText('#advanced-status'),/paired computer/)
  await page.getByRole('button',{name:'Open screen controls'}).press('Enter')
  assert(await page.locator('#request-peer-screen').evaluate(n=>n===document.activeElement))
  assert.deepEqual(await page.evaluate(()=>fixture.unexpected),[])
  await page.fill('#input','Keep my draft')
  await nav.click()
  assert.equal(await machine.inputValue(),'mac')
  await machine.selectOption('peer')
  await page.getByRole('button',{name:'Open screen controls'}).press('Enter')
  assert.equal(await page.inputValue('#input'),'Keep my draft')
  await nav.click()
  for(const patch of [
    {account:{id:'other'}},{account:{role:'member'}},{self:'peer'},{coordinator:'peer'},{status:'offline'},
    {device:{platform:'windows'}},{device:{online:false}},{device:{shared:true}},{device:{accountId:'other'}}
  ]){
    await set(patch)
    assert(await trigger.isDisabled(),JSON.stringify(patch))
    assert((await page.innerText('#advanced-status')).length>0)
  }
  await set()
  assert.deepEqual(await calls(),[])
  // Navigation while the lazy module loads must cancel the initial read.
  const release=Promise.withResolvers()
  await page.route('**/session-view.js',async route=>{await release.promise;await route.fallback()},{times:1})
  await Promise.all([page.waitForRequest('**/session-view.js'),trigger.click()])
  await page.evaluate(()=>{window.lumaNavigate('activity');window.lumaNavigate('advanced')})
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
  assert(await trigger.isDisabled())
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
  const screen={id:'first',active:true,hosting:false,inventoryV1:true,target:'peer',sender:'mac',until:Date.now()+60000}
  const start=(await calls()).length
  await set({screen})
  await page.evaluate(()=>window.lumaNavigate('advanced'))
  assert.equal(await machine.inputValue(),'peer')
  for(const patch of [{manual:true},{inventoryV1:false},{active:false},{sender:'third'},{until:0}]){
    await set({screen:{...screen,...patch}})
    assert(await trigger.isDisabled())
  }
  await set({screen})
  assert.equal((await calls()).length,start)
  await trigger.press('Enter')
  await button('Show names').click()
  await dialog.getByText('synthetic-label').waitFor()
  assert.match(await dialog.textContent(),/Linux peer/)
  assert.deepEqual((await calls()).slice(start),[true,false].map(countOnly=>({target:'peer',sessionId:'first',countOnly})))
  await set({screen:{...screen,id:'next'}})
  await closed()
  await trigger.click()
  await button('Show names').waitFor()
  await set()
  await closed()
  assert(await trigger.isDisabled())
  // Local access and an attended screen each get their own opaque reference.
  // An already attached session is not evidence that Luma owns its client.
  const terminalCalls=()=>page.evaluate(()=>fixture.terminals)
  const expected=[]
  const reveal=async()=>{
    await trigger.press('Enter')
    await button('Show names').waitFor()
    assert.equal(await button('Attach').count(),0)
    await button('Show names').press('Enter')
    await dialog.getByText('synthetic-label').waitFor()
  }
  for(const remote of [false,true]){
    const target=remote?'peer':'mac',ref=(remote?'b':'a').repeat(32)
    const shared={...screen,terminalV1:true,until:Date.now()+60000}
    const patch=remote?{screen:shared}:{terminal:true}
    const call=op=>({path:remote?'/v1/assist':'/v1/terminal',data:{op,target,ref,...(remote?{id:shared.id}:{})}})
    await page.evaluate(value=>{fixture.ref=value},ref)
    await set(remote?{screen}:{})
    await machine.selectOption(target)
    await reveal()
    assert.equal(await button('Attach').count(),0,'A row reference alone must not unlock Attach')
    await button('Close').click()
    await set(patch)
    await reveal()
    await button('Attach').press('Enter')
    assert.match(await dialog.innerText(),/visible terminal/)
    assert(await button('Cancel').evaluate(node=>document.activeElement===node))
    await button('Cancel').press('Enter')
    assert(await button('Attach').evaluate(node=>document.activeElement===node))
    await button('Attach').press('Enter')
    const stale=await button('Confirm attach').elementHandle()
    await set(remote?{screen:{...shared,id:'new-grant'}}:{account:{role:'member'}})
    await closed()
    await stale.evaluate(node=>node.click())
    assert.deepEqual(await terminalCalls(),expected,'A stale review must never attach')
    await set(patch)
    await reveal()
    await button('Attach').press('Enter')
    assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.evaluate(()=>{fixture.holdTerminal=true})
    await button('Confirm attach').press('Enter')
    await page.waitForFunction(()=>fixture.finishTerminal)
    await page.keyboard.press('Enter')
    expected.push(call('terminalAttach'))
    assert.deepEqual(await terminalCalls(),expected)
    await page.evaluate(()=>{fixture.holdTerminal=false;fixture.finishTerminal();delete fixture.finishTerminal})
    await closed()
    await trigger.press('Enter')
    await button('Detach').waitFor()
    assert.match(await dialog.innerText(),/other clients/)
    await button('Detach').press('Enter')
    await closed()
    expected.push(call('terminalDetach'))
    assert.deepEqual(await terminalCalls(),expected)
    assert(!await page.evaluate(value=>JSON.stringify([sessionStorage,localStorage]).includes(value),ref))
  }
  // A rejected reference must not replay on state updates or use the local endpoint.
  await page.evaluate(()=>{fixture.rejectTerminal=true})
  await reveal()
  await button('Attach').press('Enter')
  await button('Confirm attach').press('Enter')
  await page.waitForFunction(()=>!document.querySelector('.session-view') ||
    document.querySelector('.session-view [role=status]').textContent.includes('not confirmed'))
  assert.equal(await button('Confirm attach').count(),0)
  expected.push({...expected.at(-1),data:{...expected.at(-1).data,op:'terminalAttach'}})
  assert.deepEqual(await terminalCalls(),expected)
  if(await dialog.count()) await button('Close').click()
  await page.evaluate(()=>{delete fixture.ref})
  await set()
  await page.evaluate(()=>window.lumaNavigate('home'))
  assert.equal(await page.inputValue('#input'),'','Changing pool discards an old draft')
  const before=(await calls()).length
  const ask=async text=>{await page.fill('#input',text);await page.click('#send')}
  await ask('Pretend to list sessions')
  await page.locator('.answer .bubble').filter({hasText:'3 tmux sessions'}).first().waitFor()
  const card=page.getByRole('region',{name:'tmux session summary'})
  assert.equal(await card.count(),0)
  await ask('Check tmux sessions')
  await card.waitFor()
  assert.deepEqual(await card.locator('dd').allTextContents(),['3','2','1'])
  assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.equal((await calls()).length,before)
  const inspect=card.getByRole('button',{name:'Open sessions'})
  await inspect.press('Enter')
  await button('Show names').waitFor()
  assert.deepEqual((await calls()).slice(before),[counts])
  await page.keyboard.press('Escape')
  await closed()
  assert(await inspect.evaluate(node=>document.activeElement===node))
  assert(!await page.evaluate(()=>JSON.stringify(localStorage).includes('2026-09-01T08:00:00Z')))
  assert.deepEqual(await page.evaluate(()=>fixture.unexpected),[])
  await page.close()
  for(const mode of ['linked','direct']){
    const peer=await open(mode)
    assert.equal(await peer.locator('[data-do=pool-inventory]').count(),0)
    assert.deepEqual(await peer.evaluate(()=>[fixture.calls,fixture.unexpected]),[[],[]])
    await peer.close()
  }
  assert.deepEqual(errors,[])
  console.log('Desktop inventory passed owner-only access, explicit counts and names, scoped local and remote terminal review, focus, stale reads, visibility, disconnection and navigation.')
}finally{await browser.close()}

// Offline desktop fixture. Local assets and intercepted JSON only, no host or tmux.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {checkCompactWarning} from './banner-layout.js'
import {withKey} from './dashboard-key.js'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const origin='http://127.0.0.1:19384',errors=[]
const stateFor=(patch={})=>{
  const device={accountId:'owner',accountName:'Ada',shared:false,online:true,capabilities:['note']}
  return {self:patch.self||'mac',profile:{},account:{id:'owner',name:'Ada',role:'owner',...patch.account},
    accounts:[],jobs:[],timers:[],goals:[],schedules:[],notes:[],managedDevices:[],addresses:[],clips:[],chatSessions:[],
    ...(patch.host?{accounts:[{id:'owner',name:'Ada'}],cloud:{enabled:true,paired:patch.paired}}:{}),
    assistance:{terminalV1:patch.terminal,terminalInline:patch.inline??patch.terminal,
      terminalRefs:patch.localRefs,
      ...(patch.host?{hostPlatform:'macos',hostAvailable:true,trustedCount:patch.trustedCount,accounts:patch.allow?['owner']:[]}:{}),
      targets:[{id:'peer',name:'Linux peer',platform:'linux',canRequest:!patch.direct,inventoryV1:true,trusted:patch.trusted,
        ...(patch.direct?{terminalDirect:true,terminalInline:true,sessionManage:true,terminalRefs:patch.directRefs}:{})}],session:patch.screen},
    pool:{id:patch.pool||'first',coordinatorId:patch.coordinator||'mac',offers:[],reserve:{},
      machines:[{id:'mac',status:patch.status||'ready',coordinator:true,pressure:patch.pressure},{id:'peer',status:'ready'}]},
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
  await page.addInitScript(({state,linked,desktop})=>{
    const f=window.fixture={state,calls:[],terminals:[],frames:[],requests:[],unexpected:[],hidden:false}
    if(desktop){
      window.lumaMacPermissionReview='both'
      window.lumaMacDisplaySetup={displayReady:true,virtualDisplay:false,virtualDisplayAvailable:true,virtualDisplayAutomatic:true}
      f.native=[]
      window.webkit={messageHandlers:{
        lumaPermissions:{postMessage:value=>f.native.push(['permissions',value])},
        lumaDisplaySetup:{postMessage:value=>f.native.push(['display',value])}
      }}
    }
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{f.copied=text}}})
    Object.defineProperty(document,'hidden',{get:()=>f.hidden})
    f.visibility=hidden=>{f.hidden=hidden;document.dispatchEvent(new Event('visibilitychange'))}
    window.fetch=async(path,{method,body,signal})=>{
      if(path==='/v1/dashboard-key') return Response.json({key:'synthetic'})
      if(path===(linked?'/v1/linked/state':'/v1/state') && method==='GET')
        return f.disconnect?Response.json({error:'Disconnected'},{status:403}):Response.json(f.state)
      if(path==='/v1/browser/screen-qr' && method==='GET')
        return Response.json({url:'https://self-host.example/workspace/remotes/desktops',qr:document.createElement('canvas').toDataURL()})
      if(path==='/v1/organizer' && method==='POST' && JSON.parse(body).op==='list')
        return Response.json({...JSON.parse(body),libraryV1:true,notes:[],pageSize:10,noteCount:0,
          totalNotes:0,pinnedCount:0,openTaskCount:0})
      if(!linked && path==='/v1/ask' && method==='POST'){
        const {chatId,turnId,text}=JSON.parse(body)
        const session={chatId,turnId,state:'complete',target:'mac',updatedAt:new Date().toISOString()}
        f.state.chatSessions=[session]
        return Response.json({session,reply:'3 tmux sessions · 2 attached · 1 detached',
          engine:{type:text==='Check tmux sessions'?'observation':'model',name:'tmux'},
          tmux:{checkedAt:'2026-09-01T08:00:00Z',total:3,attached:2,filter:'all'}})
      }
      if(method==='POST' && path==='/v1/session-manage'){
        const data=JSON.parse(body)
        ;(f.managed??=[]).push(data)
        return Response.json({ok:true,name:data.name})
      }
      if(method==='POST' && (path==='/v1/assist' || path==='/v1/terminal')){
        const data=JSON.parse(body)
        if(path==='/v1/assist' && data.op==='frame') return Response.json({image:document.createElement('canvas').toDataURL('image/jpeg')})
        if(path==='/v1/assist' && data.op==='request'){
          f.requests.push(data)
          return Response.json({ok:true})
        }
        if(path==='/v1/assist' && data.op==='heartbeat') return Response.json({ok:true})
        if(path==='/v1/assist' && data.op==='stop'){
          f.stopped=data
          f.state.assistance.session=null
          return Response.json({ok:true})
        }
        if(data.op==='terminalFrame'){
          f.frames.push({path,data})
          const second=data.ref===f.otherRef
          const result={ok:true,frame:{pane:second?'%9':'%7',lines:[second?'Second output':'Synthetic output','Ready'],cols:80,rows:2,x:5,y:1,clipped:false}}
          if(f.holdFrame) await new Promise(resolve=>{f.pendingFrame={signal,release:resolve}})
          return Response.json(result)
        }
        if(['terminalAttach','terminalDetach','terminalInput'].includes(data.op)){
          f.terminals.push({path,data})
          const a=f.state.assistance,recipient=path==='/v1/assist'?a.session:data.target==='peer'?a.targets[0]:a
          if(f.holdTerminal) await new Promise(resolve=>{f.finishTerminal=resolve})
          if(f.rejectTerminal) return Response.json({error:'Session changed.'},{status:409})
          if(data.op==='terminalAttach'){
            recipient.terminalRefs?.push(data.ref)
            recipient.terminalRef=data.ref
          }else if(data.op==='terminalDetach'){
            recipient.terminalRefs=recipient.terminalRefs?.filter(r=>r!==data.ref)
            recipient.terminalRef=recipient.terminalRefs?.at(-1)
          }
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
      if(!data.countOnly) summary.sessions=[{name:f.name||'synthetic-label',windows:2,attached:true,ref:f.ref}]
      if(!data.countOnly && f.otherRef){
        summary.total=2
        summary.sessions.push({name:'second-label',windows:1,attached:false,ref:f.otherRef})
      }
      if(f.hold && !data.countOnly) return new Promise(resolve=>{
        f.hold=false
        f.pending={signal,release:()=>resolve(Response.json(summary))}
      })
      return Response.json(summary)
    }
  },{state:stateFor(),linked,desktop})
  await withKey(page,'synthetic')
  await page.goto(origin+(linked?'/linked/pool':'/pool'))
  await page.locator('.machine-card').first().waitFor()
  return page
}

// Hide glyphs for one screenshot, keeping their layout and computed color.
// Sampling the rendered pixels accounts for gradients, transparency and hover.
async function poolContrast(page,theme){
  await page.evaluate(()=>document.fonts.ready)
  const shot=await page.screenshot({animations:'disabled',style:'#content *{-webkit-text-fill-color:transparent!important}'})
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
    const nodes=document.createTreeWalker(document.querySelector('#content'),NodeFilter.SHOW_TEXT)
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
  for(const name of ['Add a computer','Add member','Manage sync','I have a code','High CPU','Available','Use machine','Discard'])
    assert(readings.some(row=>row.label===name),name)
  assert.deepEqual(readings.filter(r=>r.ratio<4.5),[],theme+' pool text or controls need stronger contrast')
  const banner=readings.find(r=>r.label.startsWith('Reserves'))
  assert.equal(banner.bg<.2,theme==='dark','Pool overview should match the selected theme')
  return Math.min(...readings.map(r=>r.ratio))
}

try{
  const page=await open('desktop')
  const inventory=page.locator('#advanced-sessions .session-view')
  const button=name=>inventory.getByRole('button',{name,exact:true})
  const row=inventory.getByText('synthetic-label',{exact:true})
  const terminal=inventory.locator('.sv-terminal pre')
  const calls=()=>page.evaluate(()=>fixture.calls)
  const set=patch=>page.evaluate(async({state,disconnect})=>{
    Object.assign(fixture,{state,disconnect})
    window.dispatchEvent(new Event('focus'))
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
  },{state:stateFor(patch),disconnect:patch?.disconnect})
  const closed=async()=>{
    await page.locator('.session-view').waitFor({state:'detached'})
    assert(!await page.evaluate(()=>[document.body.textContent,JSON.stringify([localStorage,sessionStorage])]
      .some(value=>value.includes('synthetic-label'))))
  }
  const names={target:'mac',countOnly:false}
  await page.setViewportSize({width:1160,height:2280})
  await page.evaluate(()=>{
    const state=fixture.state
    state.cloud={enabled:true}
    Object.assign(state.pool,{reserve:{cpu:20,memory:20,disk:10},configured:true,
      offers:[{id:'demo',summary:'Review this request',autoRun:true,alternative:'peer',original:'mac'}]})
    Object.assign(state.pool.machines[0],{status:'limited',metrics:{cores:6},usage:{cpu:94,memory:22,disk:40},
      pressure:['cpu'],series:[35,94],virtualDisplay:{count:1,automatic:true}})
    window.dispatchEvent(new Event('focus'))
  })
  await page.locator('.pool-choice').waitFor()
  const displays=page.getByRole('region',{name:'Virtual displays'})
  await displays.waitFor()
  assert.equal(await displays.locator('.cs-display-total').innerText(),'1 active')
  assert.match(await displays.innerText(),/Automatic on/)
  assert.equal(await displays.locator('li').count(),1)
  await displays.getByRole('button',{name:'Remove display…'}).press('Enter')
  assert.deepEqual(await page.evaluate(()=>fixture.native.pop()),['display','virtualDisplay'])
  for(const theme of ['dark','light']){
    await page.emulateMedia({colorScheme:theme})
    await page.locator('html[data-theme="'+theme+'"]').waitFor()
    await page.mouse.move(0,0)
    const normal=await poolContrast(page,theme)
    await page.locator('#pool-members [data-do="people-add"]').hover()
    const hover=await poolContrast(page,theme)
    console.log(theme+' pool minimum contrast '+Math.min(normal,hover).toFixed(2)+':1 including hover')
  }
  await page.setViewportSize({width:1120,height:820})
  await set()
  assert.equal(await displays.locator('.cs-display-state').innerText(),'Status unknown')
  assert.equal(await displays.locator('button').count(),0)
  assert.equal(await page.locator('[data-do=pool-inventory]').count(),0)
  await page.getByRole('button',{name:'Add member'}).click()
  assert.match(await page.locator('dialog[open]').innerText(),/local membership/i)
  await page.keyboard.press('Escape')
  const nav=page.locator('#account-panel [data-do=advanced]')
  const machine=page.locator('#advanced-machine')
  const go=to=>page.evaluate(to=>window.lumaNavigate(to),to)
  // The native check can complete before the first render or while a draft is open.
  const review=value=>page.evaluate(value=>{
    window.lumaMacPermissionReview=value
    window.dispatchEvent(new Event('lumaMacPermissionChange'))
  },value)
  const permission=page.locator('#alerts .mac-permission-warning'),storage=page.locator('#alerts .pool-warning')
  await set({pressure:['disk']})
  await go('home')
  const toggle=page.locator('[data-notification-control] .banner-toggle')
  await toggle.waitFor()
  assert(await permission.isHidden())
  assert.match(await permission.textContent(),/Accessibility and Screen Recording/)
  assert.equal(await toggle.getAttribute('aria-expanded'),'false')
  await toggle.press('Enter')
  assert.equal(await toggle.getAttribute('aria-expanded'),'true')
  assert(await storage.isVisible())
  await page.setViewportSize({width:760,height:820})
  await page.waitForFunction(()=>{
    const menu=document.querySelector('#alerts').getBoundingClientRect(),pane=document.querySelector('#app main').getBoundingClientRect()
    const mascot=document.querySelector('#luma-agent .la-launch')?.getBoundingClientRect()
    return menu.width>0 && menu.width<=460 && menu.left>=pane.left && menu.right<=pane.right &&
      (!mascot?.width || menu.left>=mascot.right || menu.top>=mascot.bottom)
  })
  await page.setViewportSize({width:1120,height:820})
  assert((await permission.boundingBox()).y<(await storage.boundingBox()).y)
  await permission.getByRole('button',{name:'Review permissions'}).press('Enter')
  assert.deepEqual(await page.evaluate(()=>fixture.native),[['permissions','open']])
  await page.locator('#input').fill('Unsent draft')
  for(const [state,reason] of [['reviewed','Low storage'],['accessibility','Accessibility'],['screenRecording','Screen Recording'],
    ['input','input control'],['helper','helper'],['unknown','Low storage']]){
    await review(state)
    const permissionsPresent=reason!=='Low storage'
    assert.equal(await storage.count(),1)
    assert.equal(await permission.count(),permissionsPresent?1:0)
    assert(await toggle.isVisible(),'The menu remains available while a notification remains')
    assert((await (permissionsPresent?permission:storage).innerText()).includes(reason))
    assert(await page.locator('#input').evaluate(el=>el===document.activeElement && el.value==='Unsent draft'))
  }
  await page.locator('#input').fill('')
  await go('overview')
  assert.equal(await page.locator('.workspace-home .cs-displays').count(),0)
  await review('both')
  if(await toggle.getAttribute('aria-expanded')==='false') await toggle.click()
  await permission.waitFor()
  await page.setViewportSize({width:375,height:740})
  await checkCompactWarning(permission,'Review permissions')
  await review('reviewed')
  assert.equal(await permission.count(),0)
  assert(await storage.isVisible())
  for(const screen of ['chats','notes','goals','schedules','workflows','clipboard','activity','pool','settings']){
    await go(screen)
    assert.equal(await page.locator('main').getAttribute('data-page'),screen)
    assert.equal(await storage.count(),screen==='pool'?0:1,screen+' keeps the warning only off its destination page')
    await review('both')
    assert(await toggle.isVisible())
    assert.equal(await storage.count(),screen==='pool'?0:1)
    if(await toggle.getAttribute('aria-expanded')==='false') await toggle.press('Enter')
    assert(await permission.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await review('reviewed')
  }
  await page.setViewportSize({width:1120,height:820})
  await set()
  await go('pool')
  // Navigating away while the lazy module loads must cancel the initial read.
  const release=Promise.withResolvers()
  await page.route('**/session-view.js',async route=>{await release.promise;await route.fallback()},{times:1})
  const panel=page.locator('#advanced-tmux'),sessions=panel.locator('summary')
  const skeleton=page.locator('#advanced-sessions .sv-loading')
  await page.locator('#account-button').click()
  await nav.press('Enter')
  await sessions.waitFor()
  await machine.selectOption('peer')
  await machine.selectOption('mac')
  await set()
  assert.equal(await panel.evaluate(el=>el.open),false)
  assert.equal(await skeleton.count(),0)
  assert.deepEqual(await calls(),[])
  await Promise.all([page.waitForRequest('**/session-view.js'),sessions.press('Enter')])
  await skeleton.waitFor()
  await review('accessibility')
  assert.equal(await permission.count(),1)
  await review('reviewed')
  assert.equal(await skeleton.getAttribute('aria-label'),'Loading tmux sessions')
  await go('activity')
  assert.equal(await skeleton.count(),0)
  const loaded=page.waitForEvent('requestfinished',request=>request.url().endsWith('/session-view.js'))
  release.resolve()
  await loaded
  await set()
  await closed()
  assert.deepEqual(await calls(),[])
  await page.keyboard.press('Control+8')
  await sessions.press('Space')
  await row.waitFor()
  assert.equal(new URL(page.url()).pathname,'/advanced')
  assert.equal(await machine.inputValue(),'mac')
  const guide=page.locator('.desktop-card .desktop-guide')
  await guide.locator('summary').press('Enter')
  assert.match(await guide.innerText(),/Virtual display/)
  await guide.locator('summary').press('Enter')
  assert.equal(await page.getByRole('heading',{name:'tmux sessions'}).count(),1)
  assert.equal(await inventory.count(),1)
  assert.equal(await page.locator('dialog[open], [data-do=pool-inventory]').count(),0)
  assert.equal(await page.getByRole('button',{name:'Check sessions'}).count(),0)
  assert.match(await inventory.innerText(),/2 windows/)
  assert(await inventory.locator('.sv-attached').isVisible())
  await set({status:'limited'}) // Routine state reads should keep the mounted listing.
  assert.deepEqual(await calls(),[names])
  await machine.selectOption('peer')
  await closed()
  assert.match(await page.innerText('#advanced-status'),/Request screen access/)
  await set({trusted:true})
  await page.locator('#advanced-sharing').getByRole('button',{name:'Connect',exact:true}).waitFor()
  assert.match(await page.innerText('#advanced-status'),/Connect to the desktop/)
  await set({trusted:false})
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[])
  await page.getByRole('button',{name:'Request control'}).press('Enter')
  assert.deepEqual(await page.evaluate(()=>fixture.requests),[{op:'request',target:'peer'}])
  assert.deepEqual(await calls(),[names])
  assert.deepEqual(await page.evaluate(()=>fixture.unexpected),[])
  await go('home')
  await page.fill('#input','Keep my draft')
  await page.keyboard.press('Control+8')
  await page.evaluate(()=>fixture.hold=true)
  await sessions.click()
  await page.waitForFunction(()=>fixture.pending)
  await skeleton.waitFor()
  assert.match(await inventory.locator('.sv-bottom [role=status]').textContent(),/Checking sessions/)
  await sessions.click()
  await closed()
  assert(await page.evaluate(()=>fixture.pending.signal.aborted))
  await page.evaluate(()=>{fixture.pending.release();delete fixture.pending})
  await set()
  await closed()
  assert.deepEqual(await calls(),[names,names])
  await sessions.click()
  await row.waitFor()
  assert.equal(await machine.inputValue(),'mac')
  await machine.selectOption('peer')
  await closed()
  await go('home')
  assert.equal(await page.inputValue('#input'),'Keep my draft')
  await page.keyboard.press('Control+8')
  await sessions.click()
  await row.waitFor()
  const count=(await calls()).length
  for(const patch of [
    {account:{id:'other'}},{account:{role:'member'}},{self:'peer'},{coordinator:'peer'},{status:'offline'},
    {device:{platform:'windows'}},{device:{online:false}},{device:{shared:true}},{device:{accountId:'other'}}
  ]){
    await set(patch)
    await closed()
    assert((await page.innerText('#advanced-status')).length>0,JSON.stringify(patch))
    assert.equal((await calls()).length,count)
  }
  // A delayed read from an old scope cannot repopulate the new pool.
  await page.evaluate(()=>fixture.hold=true)
  await set()
  await page.waitForFunction(()=>fixture.pending)
  await skeleton.waitFor()
  assert.equal(await inventory.locator('.sv-results').getAttribute('aria-busy'),'true')
  await page.evaluate(()=>fixture.name='replacement-label')
  await set({pool:'replacement'})
  await inventory.getByText('replacement-label').waitFor()
  assert(await page.evaluate(()=>fixture.pending.signal.aborted))
  await page.evaluate(()=>{fixture.pending.release();delete fixture.name})
  await set({pool:'replacement'})
  assert.equal(await row.count(),0)
  assert(await skeleton.isHidden())
  assert.equal(await inventory.locator('.sv-results').getAttribute('aria-busy'),'false')
  await set({account:{role:'member'}})
  await closed()
  await page.setViewportSize({width:320,height:720})
  await set({device:{platform:'linux'}})
  await row.waitFor()
  assert(await inventory.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  assert.deepEqual((await calls()).at(-1),names)
  await page.evaluate(()=>fixture.visibility(true))
  await closed()
  await page.evaluate(()=>fixture.visibility(false))
  await set({device:{platform:'linux'}})
  await row.waitFor()
  await set({disconnect:true})
  await closed()
  await set()
  await row.waitFor()
  await page.evaluate(()=>fixture.denied=true)
  await button('Refresh').click()
  await inventory.getByText(/Couldn’t verify/).waitFor()
  assert.equal(await row.count(),0)
  await page.evaluate(()=>fixture.denied=false)
  await button('Refresh').click()
  await row.waitFor()
  await go('activity')
  await closed()
  await go('home')
  assert.equal(await page.inputValue('#input'),'','Changing pool discards an old draft')
  await go('advanced')
  await sessions.click()
  await row.waitFor()
  await machine.selectOption('peer')
  await closed()
  await page.getByRole('button',{name:'Request control'}).press('Enter')
  assert.equal(await page.evaluate(()=>fixture.requests.length),2)
  const screen={id:'first',active:true,hosting:false,inventoryV1:true,target:'peer',sender:'mac',until:Date.now()+60000}
  const sharing=page.locator('#advanced-sharing')
  const control=name=>sharing.getByRole('button',{name,exact:true})
  const start=(await calls()).length
  await set({trusted:true,screen:{...screen,active:false,connecting:true}})
  await sharing.getByText('Connecting to the desktop…').waitFor()
  await set({screen:{...screen,active:false}})
  await control('Cancel request').click()
  assert.deepEqual(await page.evaluate(()=>fixture.stopped),{op:'stop',target:'peer',id:'first'})
  await set({screen})
  assert.equal(await machine.inputValue(),'peer')
  await row.waitFor()
  await control('View screen').click()
  await page.locator('#live-assist.expanded [data-do="assist-zoom"]:focus').press('Enter')
  assert.equal(await page.locator('#live-assist.expanded').count(),0)
  assert.equal(await control('Stop sharing').count(),1)
  assert.deepEqual((await calls()).slice(start),[{target:'peer',sessionId:'first',countOnly:false}])
  for(const patch of [{manual:true},{inventoryV1:false},{active:false},{sender:'third'},{until:0}]){
    await set({screen:{...screen,...patch}})
    await closed()
  }
  assert.equal((await calls()).length,start+1)
  await set({screen})
  await row.waitFor()
  await set({screen:{...screen,id:'next'}})
  await row.waitFor()
  assert.deepEqual((await calls()).at(-1),{target:'peer',sessionId:'next',countOnly:false})
  await set()
  await closed()

  // A row's Attached badge is never sufficient for input access. Both the
  // current inventory and explicit inline support on that target are required.
  const terminalCalls=()=>page.evaluate(()=>fixture.terminals)
  const expected=[]
  for(const remote of [false,true]){
    const target=remote?'peer':'mac',ref=(remote?'b':'a').repeat(32)
    const shared={...screen,terminalV1:true,terminalInline:true,until:Date.now()+60000}
    const patch=remote?{screen:shared}:{terminal:true}
    const call=(op,input)=>({path:remote?'/v1/assist':'/v1/terminal',data:{op,target,ref,
      ...(remote?{id:shared.id}:{}),...(input?{input}:{})}})
    await page.evaluate(value=>{fixture.ref=value},ref)
    await set(remote?{screen:{...shared,terminalInline:false}}:{terminal:true,inline:false})
    await machine.selectOption(target)
    await row.waitFor()
    assert.equal(await button('Attach').count(),0,'Older terminal support must not unlock inline input')
    await set(patch)
    const stale=await button('Attach').elementHandle()
    await set(remote?{screen:{...shared,id:'new-grant'}}:{account:{role:'member'}})
    await stale.evaluate(node=>node.click())
    assert.deepEqual(await terminalCalls(),expected,'A stale listing must never attach')
    await set(patch)
    await button('Attach').waitFor()
    assert(await inventory.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    const loadCount=(await calls()).length
    await page.evaluate(()=>{fixture.holdTerminal=true})
    await button('Attach').press('Enter')
    await page.waitForFunction(()=>fixture.finishTerminal)
    await page.keyboard.press('Enter')
    expected.push(call('terminalAttach'))
    assert.deepEqual(await terminalCalls(),expected)
    await page.evaluate(()=>{fixture.holdTerminal=false;fixture.finishTerminal();delete fixture.finishTerminal})
    await inventory.locator('pre:focus').waitFor()
    assert.equal(await terminal.textContent(),'Synthetic output\nReady')
    assert.deepEqual(await page.evaluate(()=>fixture.frames.at(-1)),call('terminalFrame'))
    assert.equal((await calls()).length,loadCount+1)
    assert.equal(await page.locator('dialog[open]').count(),0)
    assert.equal(await inventory.count(),1)
    await page.keyboard.press('Control+1')
    assert.equal(new URL(page.url()).pathname,'/advanced')
    await terminal.press('ArrowUp')
    await terminal.pressSequentially('Sample')
    const toggle=inventory.locator('.sv-keyboard-toggle'),keyA=inventory.locator('.sv-keyboard [data-char="a"]')
    assert.equal(await toggle.getAttribute('aria-expanded'),'false')
    assert(await keyA.isHidden())
    await button('Show keyboard').press('Enter')
    assert.equal(await toggle.getAttribute('aria-expanded'),'true')
    assert.equal(await inventory.locator('.sv-layout option:checked').textContent(),remote?'Linux · Auto':'Mac · Auto')
    assert.equal(await inventory.locator('[data-key=Enter]').innerText(),remote?'Enter':'Return')
    assert.equal(await inventory.locator('[data-mod=Alt]').innerText(),remote?'Alt':'Option')
    await keyA.click()
    assert(await inventory.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await toggle.click()
    assert(await keyA.isHidden())
    await terminal.press('ArrowLeft')
    await page.waitForFunction(()=>fixture.terminals.at(-1)?.data.input?.key==='Left')
    // The queue may coalesce adjacent printable keys. Verify all packet
    // destinations and the exact concatenated text between special keys.
    expected.push(call('terminalInput',{pane:'%7',key:'Up'}))
    const chunks=(await terminalCalls()).slice(expected.length,-1).map(c=>c.data.input.text)
    assert.equal(chunks.join(''),'Samplea')
    for(const text of chunks) expected.push(call('terminalInput',{pane:'%7',text}))
    expected.push(call('terminalInput',{pane:'%7',key:'Left'}))
    assert.deepEqual(await terminalCalls(),expected)
    await button('Detach').press('Enter')
    await button('Attach').waitFor()
    assert(await terminal.isHidden())
    assert.equal(await terminal.textContent(),'')
    assert.equal((await calls()).length,loadCount+2)
    expected.push(call('terminalDetach'))
    assert.deepEqual(await terminalCalls(),expected)
    assert(!await page.evaluate(value=>[value,'Synthetic output','synthetic-label','Sample'].some(s=>
      JSON.stringify([sessionStorage,localStorage]).includes(s)),ref))
  }
  // A rejected reference must not replay on state updates or fall back to the local endpoint.
  await page.evaluate(()=>{fixture.rejectTerminal=true})
  await button('Attach').press('Enter')
  await inventory.getByText(/not confirmed/).waitFor()
  expected.push({...expected.at(-1),data:{...expected.at(-1).data,op:'terminalAttach'}})
  assert.deepEqual(await terminalCalls(),expected)
  await page.evaluate(()=>{fixture.rejectTerminal=false;fixture.holdFrame=true})
  await button('Refresh').click()
  // A refresh can briefly leave the previous disabled row mounted. Wait
  // for an actionable button before checking cancellation of a late frame.
  await button('Attach').click()
  await page.waitForFunction(()=>fixture.pendingFrame)
  assert.equal(await terminal.getAttribute('aria-busy'),'true')
  await set({disconnect:true})
  await closed()
  assert.equal(await page.evaluate(()=>fixture.pendingFrame.signal.aborted),true)
  await page.evaluate(()=>{fixture.pendingFrame.release();delete fixture.ref})
  await set()
  await closed()
  assert.equal(await page.getByText(/Synthetic output/).count(),0)
  const ref='d'.repeat(32)
  await page.evaluate(ref=>{fixture.ref=ref;fixture.holdFrame=false},ref)
  await set({direct:true})
  await row.waitFor()
  assert.deepEqual((await calls()).at(-1),{target:'peer',countOnly:false})
  assert.equal(await page.getByRole('button',{name:'Request control'}).count(),0)
  await button('New session').click()
  await inventory.locator('.sv-edit input').fill('Review')
  await button('Create').click()
  await button('End session synthetic-label').click()
  await button('End session').click()
  await button('Attach').click()
  await inventory.locator('pre:focus').waitFor()
  assert.equal(await terminal.textContent(),'Synthetic output\nReady')
  assert.deepEqual((await terminalCalls()).at(-1),{path:'/v1/terminal',data:{op:'terminalAttach',target:'peer',ref}})
  assert.deepEqual(await page.evaluate(()=>fixture.managed),[
    {target:'peer',action:'create',name:'Review'},{target:'peer',action:'kill',ref}
  ])
  await set()
  await closed()
  assert.equal(await page.evaluate(()=>fixture.requests.length),2)
  // The selected grant is the only source of control. In particular, the
  // local owner's open clients cannot appear in a direct or attended view.
  const otherRef='e'.repeat(32)
  await page.evaluate(second=>{fixture.otherRef=second},otherRef)
  for(const mode of ['direct','attended','local']){
    const target=mode==='local'?'mac':'peer'
    const patch=mode==='local'?{terminal:true,localRefs:[]}:
      {localRefs:['f'.repeat(32)],...(mode==='direct'?{direct:true,directRefs:[]}:
        {screen:{...screen,terminalV1:true,terminalInline:true,terminalRefs:[],until:Date.now()+60000}})}
    const start=(await terminalCalls()).length
    await set(patch)
    if(await machine.inputValue()!==target) await machine.selectOption(target)
    const first=inventory.locator('li').filter({hasText:'synthetic-label'})
    const second=inventory.locator('li').filter({hasText:'second-label'})
    await first.locator('.sv-attach').click()
    await terminal.filter({hasText:'Synthetic output'}).waitFor()
    await second.locator('.sv-attach').click()
    await terminal.filter({hasText:'Second output'}).waitFor()
    await inventory.getByRole('button',{name:'Show terminal synthetic-label'}).click()
    await terminal.filter({hasText:'Synthetic output'}).waitFor()
    await terminal.press('ArrowLeft')
    await page.waitForFunction(start=>fixture.terminals.length===start+3,start)
    await first.locator('.sv-detach').click()
    await terminal.filter({hasText:'Second output'}).waitFor()
    await second.locator('.sv-detach').click()
    await terminal.waitFor({state:'hidden'})
    const calls=(await terminalCalls()).slice(start)
    assert.deepEqual(calls.map(({data})=>[data.op,data.ref]),[
      ['terminalAttach',ref],['terminalAttach',otherRef],['terminalInput',ref],
      ['terminalDetach',ref],['terminalDetach',otherRef]
    ])
    assert.deepEqual(calls[2].data.input,{key:'Left',pane:'%7'})
    for(const call of calls){
      assert.equal(call.path,mode==='attended'?'/v1/assist':'/v1/terminal')
      assert.equal(call.data.id,mode==='attended'?screen.id:undefined)
      assert.equal(call.data.target,target)
    }
  }
  await page.evaluate(()=>{delete fixture.otherRef})
  await set()
  await go('home')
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
  await row.waitFor()
  assert.equal(new URL(page.url()).pathname,'/advanced')
  assert.equal(await machine.inputValue(),'mac')
  assert.equal(await page.locator('dialog[open]').count(),0)
  assert.deepEqual((await calls()).slice(before),[names])
  // A coordinator offers a destination on another device, never requests
  // itself. Setting up an existing account and opening a QR are distinct.
  await row.evaluate(el=>{window.initialRow=el})
  await set({host:true})
  assert.equal(await control('Set up screen access').count(),1)
  await set({host:true,allow:true})
  assert.equal(await control('Connect workspace').count(),1)
  const host={host:true,allow:true,paired:true}
  await set(host)
  assert(await row.evaluate(el=>el===window.initialRow))
  assert.equal(await control('Request control').count(),0)
  const settings=page.locator('#advanced-sharing .display-options')
  const coordinates=()=>control('Share this screen').evaluate(el=>{
    const {top,left}=el.getBoundingClientRect(),card=el.closest('.desktop-card').getBoundingClientRect()
    return [top-card.top,left-card.left]
  })
  const beforeGuide=await coordinates()
  await guide.locator('summary').click()
  assert.deepEqual(await coordinates(),beforeGuide)
  await guide.locator('summary').click()
  const headingStyles=page.locator('#advanced-sharing h2, #advanced-tmux > summary h2')
  const styles=await headingStyles.evaluateAll(headings=>headings.map(heading=>{
    const {fontSize,fontWeight,lineHeight}=getComputedStyle(heading)
    return [fontSize,fontWeight,lineHeight]
  }))
  assert.equal(styles.length,2)
  assert.deepEqual(styles[0],styles[1])
  const ready=settings.locator('[data-id=displayReady]')
  assert.match(await ready.innerText(),/On/)
  await ready.press('Enter')
  await control('Manage access').click()
  await page.getByRole('dialog',{name:'Screen control · This Mac'}).waitFor()
  const virtual=page.locator('dialog[open] [data-id=virtualDisplay]')
  assert.match(await virtual.innerText(),/Auto/)
  await virtual.click()
  assert.deepEqual(await page.evaluate(()=>fixture.native.slice(1)),[['display','displayReady'],['display','virtualDisplay']])
  await page.evaluate(()=>{
    Object.assign(window.lumaMacDisplaySetup,{displayReady:false,virtualDisplay:true})
    window.dispatchEvent(new Event('lumaMacDisplayChange'))
  })
  assert.match(await ready.innerText(),/Off/)
  assert.match(await virtual.innerText(),/On/)
  await page.keyboard.press('Escape')
  await page.setViewportSize({width:375,height:740})
  assert(await sharing.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  const narrowBefore=await coordinates()
  await guide.locator('summary').click()
  assert.deepEqual(await coordinates(),narrowBefore)
  await guide.locator('summary').click()
  await control('Share this screen').click()
  const link=page.locator('dialog[open] #screen-qr')
  await link.locator('img').waitFor()
  await link.getByRole('button',{name:'Copy link'}).click()
  assert.equal(await page.evaluate(()=>fixture.copied),'https://self-host.example/workspace/remotes/desktops')
  assert.equal(await page.evaluate(()=>fixture.requests.length),2)
  const incoming={id:'incoming',target:'mac',hosting:true,active:false,sender:'viewer',name:'Viewer',account:'Ada',until:Date.now()+60000}
  await set({...host,screen:incoming})
  await link.waitFor({state:'detached'})
  await control('Review request').click()
  await page.locator('dialog[open] #assist-consent').waitFor()
  await page.keyboard.press('Escape')
  await set({...host,screen:{...incoming,active:true}})
  assert.equal(await control('View screen').count(),0)
  await control('Stop sharing').click()
  assert.deepEqual(await page.evaluate(()=>fixture.stopped),{op:'stop',id:'incoming'})
  await control('Share this screen').waitFor()
  await set({...host,trustedCount:0})
  await go('desktops')
  const local=page.locator('#desktops li').filter({hasText:'Studio & Desk'})
  await local.getByRole('button',{name:'Set up full control'}).click()
  assert.deepEqual(await page.evaluate(()=>fixture.native.pop()),['permissions','fullControl'])
  await set({...host,trustedCount:1})
  await local.getByRole('button',{name:'Manage full control'}).waitFor()
  assert.match(await local.innerText(),/1 trusted pairing/)
  await go('home')
  await closed()
  assert(!await page.evaluate(()=>JSON.stringify(localStorage).includes('2026-09-01T08:00:00Z')))
  assert.deepEqual(await page.evaluate(()=>fixture.unexpected),[])
  // A 401 for the page's own key is final.
  await page.evaluate(()=>{window.fetch=async()=>Response.json({},{status:401});window.dispatchEvent(new Event('focus'))})
  await page.getByRole('heading',{name:'Open the dashboard again'}).waitFor()
  await page.close()
  for(const mode of ['linked','direct']){
    const peer=await open(mode)
    await peer.evaluate(()=>{
      fixture.state.pool.machines[0].pressure=['disk']
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await peer.locator('main>#alerts .pool-warning').waitFor()
    assert.equal(await peer.locator('[data-do=pool-inventory]').count(),0)
    assert.deepEqual(await peer.evaluate(()=>[fixture.calls,fixture.unexpected]),[[],[]])
    await peer.close()
  }
  assert.deepEqual(errors,[])
  console.log('Desktop inventory passed owner-only access, on-demand session list, scoped inline local and remote terminals, focus, stale reads, visibility, disconnection and navigation.')
}finally{await browser.close()}

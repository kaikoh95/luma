// All requests are intercepted. No live workspace, real devices or customer data.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'

await portalFixture(async({page,settled,hub,web,chatId,turnId})=>{
  const check=async selector=>{
    const loader=page.locator(selector)
    await loader.waitFor({state:'visible'})
    assert(await loader.evaluate(node=>{
      const rect=node.getBoundingClientRect()
      return rect.width>100 && rect.x>=0 && rect.right<=innerWidth+1 && rect.height>=60 &&
        getComputedStyle(node).animationName==='none' && getComputedStyle(node,'::before').content==='""'
    }),selector+' must reserve room, fit the viewport and respect reduced motion')
  }
  const complete=()=>page.locator('.luma-skeleton:visible').first().waitFor({state:'hidden'})
  const desktop='http://127.0.0.1:19386'
  const account={id:'owner',role:'owner',name:'Ada'}
  const state={self:'mac',profile:{},account,accounts:[account],jobs:[],timers:[],goals:[],schedules:[],notes:[],
    devices:[{id:'mac',platform:'macos',accountId:'owner',capabilities:[],name:'Desk',online:true}],
    managedDevices:[],addresses:[],clips:[],chatSessions:[],
    pool:{id:'studio',coordinatorId:'mac',offers:[],reserve:{},machines:[{id:'mac',coordinator:true,status:'ready'}]}}
  await page.addInitScript(origin=>{
    if(location.origin===origin) history.replaceState(history.state,'',location.pathname+location.search+'#code=test')
    window.didWake=false
    document.addEventListener('readystatechange',()=>{
      const splash=document.querySelector('.la-splash')
      if(!splash) return
      new MutationObserver(()=>{
        if(splash.classList.contains('la-awake')) window.didWake=true
      }).observe(splash,{attributeFilter:['class']})
    },{once:true})
  },desktop)
  async function noWake(){
    assert.deepEqual(await page.evaluate(()=>[window.didWake,!!document.querySelector('.la-splash'),
      document.querySelector('#app,.workspace').inert]),[false,false,false])
  }
  let response
  await page.route(desktop+'/**',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/v1/state') return route.fulfill(await response.promise)
    if(path==='/v1/organizer') return route.fulfill(await response.promise)
    if(path==='/') return route.fulfill({path:'web/index.html'})
    assert.match(path,/^\/[a-z.-]+\.(html|css|js|woff2|png)$/)
    return route.fulfill({path:'web'+path})
  })
  await page.route(desktop+'/v1/dashboard-key',route=>route.fulfill({json:{key:'synthetic'}}))
  for(const width of [360,1280]){
    await page.setViewportSize({width,height:780})
    await page.emulateMedia({colorScheme:width<500?'dark':'light',reducedMotion:'reduce'})
    response=Promise.withResolvers()
    await page.goto(desktop,{waitUntil:'commit'})
    await check('#desktop-loading')
    assert(!await page.locator('#app').isVisible())
    assert(await page.locator('#desktop-loading [data-mood=sleeping]').isVisible())
    response.resolve({json:state})
    await page.locator('#input').waitFor()
    await complete()
    await noWake()
    response=Promise.withResolvers()
    await page.evaluate(()=>window.lumaNavigate('notes'))
    await check('.nl-results .luma-skeleton')
    response.resolve({status:503,json:{error:'Test failure'}})
    await page.locator('.nl-error').waitFor()
    await complete()
  }
  // An authentication check is followed by a transcript, then a coordinator
  // snapshot. A loaded transcript remains accessible during later refreshes.
  for(const width of [360,1280]){
    await page.goto('about:blank')
    await page.setViewportSize({width,height:780})
    await page.emulateMedia({colorScheme:width<500?'dark':'light',reducedMotion:'reduce'})
    const auth=Promise.withResolvers(),history=Promise.withResolvers(),snapshot=Promise.withResolvers()
    await page.route('**/api/session',async route=>{await auth.promise;return route.fallback()},{times:1})
    const reading=Promise.withResolvers(),gettingState=Promise.withResolvers()
    const pending=async route=>{
      const op=route.request().postDataJSON().op
      if(op==='transcript'){reading.resolve();await history.promise}
      if(op==='send'){gettingState.resolve();await snapshot.promise}
      return route.fallback()
    }
    await page.route('**/api/tasks',pending)
    await page.goto(site+'/workspace#chats',{waitUntil:'commit'})
    await check('#portal-loading')
    auth.resolve()
    await reading.promise
    await check('#portal-loading')
    assert(!await page.locator('#account-button').isVisible())
    assert(!await page.locator('#chat-library').isVisible())
    history.resolve()
    await gettingState.promise
    assert(await page.locator('#portal-loading [data-mood=sleeping]').isVisible())
    assert(!await page.locator('#rail').isVisible())
    snapshot.resolve()
    await settled()
    await page.locator('#chat-library').waitFor()
    await complete()
    await noWake()
    await page.locator('[data-nav="advanced"]').first().evaluate(node=>node.click())
    await page.locator('#advanced').waitFor()
    // The terminal inventory mounts lazily on Advanced. Return to Chats
    // before checking the background refresh of a fully populated page.
    await page.locator('[data-nav="chats"]').first().evaluate(node=>node.click())
    await page.locator('#chat-library').waitFor()
    await complete()
    await page.unroute('**/api/tasks',pending)
    const refresh=Promise.withResolvers()
    await page.route('**/api/session',async route=>{await refresh.promise;return route.fallback()},{times:1})
    await page.locator('#refresh').evaluate(node=>node.click())
    await page.locator('#refresh[aria-busy=true]').waitFor({state:'attached'})
    assert.equal(await page.locator('.luma-skeleton:visible').count(),0)
    refresh.resolve()
    await settled()
  }
  await page.goto('about:blank')
  await page.emulateMedia({reducedMotion:'no-preference'})
  // A custom stretch longer than the old 850 ms timeout must still play
  // to completion. Keep a normal-duration case for the signed-in portal.
  const css=await readFile(new URL('../web/conductor.css',import.meta.url),'utf8')
  const longStretch=()=>page.route('**/conductor.css',route=>route.fulfill({contentType:'text/css',
    body:css+'\n.la-awake .la-sleeper>.run-luma{animation-duration:1.1s!important}'}),{times:1})
  // Inspect real animation events so even a fast local read must show the
  // wake. A mood attribute change alone doesn't guarantee a visible frame.
  await page.addInitScript(()=>{
    window.wakeFrames=[]
    window.launcherAnimations=[]
    document.addEventListener('animationstart',event=>{
      if(event.target.closest('.la-launch') && ['la-launch-stretch','la-launch-yawn','la-think'].includes(event.animationName))
        launcherAnimations.push(event.animationName)
    })
    window.sleepPaints=[]
    window.awakePaints=[]
    requestAnimationFrame(function sample(time){
      const splash=document.querySelector('.la-splash')
      if(!splash && document.readyState!=='loading') return
      const face=splash?.querySelector('.la-sleeper')
      if(face?.getBoundingClientRect().width && getComputedStyle(splash).visibility==='visible' &&
         getComputedStyle(splash).opacity==='1' && document.querySelector('[data-luma-pending]')?.inert){
        if(face.dataset.mood==='sleeping') sleepPaints.push(time)
        else if(wakeFrames.at(-1)?.phase==='stretched') awakePaints.push(time)
      }
      requestAnimationFrame(sample)
    })
    function capture(event){
      const splash=event.target.closest('.la-splash')
      if(!splash) return
      const phase=event.animationName==='la-stretch' && event.type==='animationstart'?'stretch':
        event.animationName==='la-stretch' && event.type==='animationend'?'stretched':
        event.animationName==='la-eyes-open' && event.pseudoElement==='::before' && event.type==='animationend'?'eyes':
        event.animationName==='la-wake-out' && event.type==='animationstart'?'dissolve':''
      if(!phase) return
      const app=document.querySelector('#app,.workspace')
      const eye=getComputedStyle(splash.querySelector('.run-luma i'),'::before')
      window.wakeFrames.push({phase,time:performance.now(),elapsed:event.elapsedTime,opaque:getComputedStyle(splash).opacity==='1',
        open:parseFloat(eye.height)>=6.9 && eye.transform==='none',
        hidden:getComputedStyle(app).visibility==='hidden',inert:app.inert})
    }
    document.addEventListener('animationstart',capture)
    document.addEventListener('animationend',capture)
  })
  async function checkWake(extended=false){
    await page.locator('.la-splash').waitFor({state:'detached'})
    const {frames,sleep,awake}=await page.evaluate(()=>({frames:wakeFrames,sleep:sleepPaints,awake:awakePaints}))
    assert.deepEqual(frames.map(frame=>frame.phase),['stretch','eyes','stretched','dissolve'])
    assert(sleep.length>=2 && frames[0].time-sleep[0]>=155,'Sleep must span paints, even on fast reads')
    assert(frames.slice(0,3).every(frame=>frame.opaque && frame.hidden && frame.inert))
    if(extended) assert(frames[2].elapsed>=1.09,'The full custom stretch should complete before reveal')
    assert(awake.length>0,'The awake pose needs a painted beat before the dissolve')
    assert(frames[1].open && frames[2].open && !frames[3].hidden && !frames[3].inert)
  }
  async function checkLauncherWake(){
    await page.waitForFunction(()=>launcherAnimations.includes('la-launch-yawn'))
    await page.locator('.la-launch[data-wake]').waitFor({state:'detached'})
    assert.deepEqual(await page.evaluate(()=>launcherAnimations.filter(name=>name!=='la-think').sort()),
      ['la-launch-stretch','la-launch-yawn'])
  }
  async function checkWorkingLauncher(){
    await page.locator('.la-launch[data-mood=working]').waitFor()
    await page.locator('.la-splash').waitFor({state:'detached'})
    await page.waitForFunction(()=>launcherAnimations.includes('la-think'))
    assert.deepEqual(await page.evaluate(()=>launcherAnimations),['la-think'])
  }
  async function checkBlink(){
    await page.locator('.la-launch').click()
    await page.locator('#la-panel .la-orb').waitFor()
    // Sample both eyes through a blink and the following second. They must
    // stay painted with the orb as it moves, including in a floating chat.
    for(const selector of ['.la-launch','.la-orb']){
      const frames=await page.locator(selector+' .run-luma i').evaluate(face=>{
        // WebKit can omit pseudo-elements from getAnimations(). Restart the
        // blink paused, then seek by applying a negative animation delay.
        const orb=getComputedStyle(face.parentElement)
        if(orb.scale!=='none'||parseFloat(orb.width)<56) throw Error('Paint the mascot at display size')
        const style=document.createElement('style')
        const eyes='.run-luma i::before,.run-luma i::after'
        style.textContent=eyes+'{animation-name:none!important}'
        document.head.append(style)
        try{
          getComputedStyle(face,'::before').animationName
          return [0,3350,3450,3500,3800,4200,4450].map(time=>{
            style.textContent=eyes+'{animation-play-state:paused!important;animation-delay:-'+time+'ms!important}'
            return ['::before','::after'].map(pseudo=>{
              const eye=getComputedStyle(face,pseudo)
              return {height:40*parseFloat(eye.height)/parseFloat(eye.fontSize),transform:eye.transform}
            })
          })
        }finally{style.remove()}
      })
      for(const [i,pair] of frames.entries()){
        assert.deepEqual(pair[0],pair[1])
        assert.equal(pair[0].transform,'none')
        assert(Math.abs(pair[0].height-(i===1?1.5:7))<.04)
      }
    }
    await page.locator('#la-panel .la-collapse').click()
  }
  await longStretch()
  response=Promise.withResolvers()
  response.resolve({json:state})
  await page.goto(desktop)
  await page.locator('#input').waitFor()
  await checkWake(true)
  assert(await page.locator('#input').evaluate(input=>input===document.activeElement))
  await checkLauncherWake()
  await checkBlink()
  await page.evaluate(()=>window.lumaNavigate('usage'))
  assert.equal(await page.evaluate(()=>launcherAnimations.filter(name=>name==='la-launch-yawn').length),1)
  const running={chatId,turnId,luma:true,target:'mac',state:'running',updatedAt:new Date().toISOString()}
  response=Promise.withResolvers()
  response.resolve({json:{...state,chatSessions:[running]}})
  await page.goto(desktop)
  await checkWorkingLauncher()
  response=Promise.withResolvers()
  response.resolve({status:503,json:{error:'Unavailable'}})
  await page.reload()
  await page.getByText('Open your private Luma link',{exact:true}).waitFor()
  assert.deepEqual(await page.evaluate(()=>window.wakeFrames),[])
  await noWake()
  const waiting=Promise.withResolvers()
  await page.route('**/api/session',async route=>{await waiting.promise;return route.fallback()},{times:1})
  await page.goto(site+'/workspace',{waitUntil:'commit'})
  await page.locator('#portal-loading [data-mood=sleeping]').waitFor()
  assert.deepEqual(await page.evaluate(()=>window.wakeFrames),[])
  waiting.resolve()
  await page.locator('#overview').waitFor()
  await checkWake()
  await checkLauncherWake()
  await checkBlink()
  const snapshot=hub.state.bind(hub)
  hub.state=id=>id===web.id?{...snapshot(id),chatSessions:[running]}:snapshot(id)
  await page.goto(site+'/workspace')
  await checkWorkingLauncher()
  hub.state=snapshot
  await page.goto('about:blank')
  await longStretch()
  await page.route('**/api/session',route=>route.fulfill({json:{user:null}}),{times:1})
  await page.goto(site+'/workspace')
  await page.locator('#signin').waitFor()
  await checkWake(true)
  await page.goto('about:blank')
  await page.route('**/api/session',route=>route.fulfill({status:500,json:{error:'Unavailable'}}),{times:1})
  await page.goto(site+'/workspace')
  await page.locator('#load-failed').waitFor()
  await complete()
  await noWake()
  assert.deepEqual(await page.evaluate(()=>window.wakeFrames),[])
})
// Empty results must not announce "No notes" while a new read is in flight.
// Goals, schedules and workflows come with the machine snapshot and opening
// them should neither blank the screen nor incur another network round trip.
await portalFixture(async({page,cloud,settled})=>{
  await page.setViewportSize({width:360,height:780})
  const handle=cloud.handle.bind(cloud)
  let hold,reads=0
  cloud.handle=async(self,request,signal)=>{
    if(request.op==='organizer'){
      reads++
      await hold?.promise
    }
    return handle(self,request,signal)
  }
  const nav=target=>page.locator('#rail [data-nav="'+target+'"]').evaluate(n=>n.click())
  const pending=async(selector,action)=>{
    hold=Promise.withResolvers()
    try{
      await action()
      const loader=page.locator('#organizer '+selector)
      await loader.waitFor()
      assert(await loader.evaluate(node=>{
        const bounds=node.getBoundingClientRect()
        return bounds.width>200 && bounds.right<=innerWidth && bounds.height>100 &&
          getComputedStyle(node).opacity==='1'
      }))
      assert(await page.locator('#organizer .library-blank').isHidden())
    }finally{hold.resolve()}
    await settled()
  }
  await page.goto(site+'/workspace')
  await settled()
  for(const target of ['goals','schedules','workflows']){
    await nav(target)
    await page.locator('#'+target+' .library-head').waitFor()
    assert(await page.locator('#page-loading').isHidden())
  }
  assert.equal(reads,0)
  const blank=page.locator('#organizer .library-blank button')
  for(let i=0;i<2;i++){
    await pending('.luma-skeleton',()=>nav('organizer'))
    await blank.waitFor()
    assert.equal(reads,i+1)
    if(!i) await nav('workflows')
  }
  await pending('.note-opening',()=>blank.click())
  await page.locator('#organizer .ne-rich').waitFor()
  assert.equal(await page.locator('.luma-skeleton:visible').count(),0)
},{hasTouch:true})
console.log('Loading states passed desktop and phone widths, light and dark, wake before reveal, reduced motion, first reads, notes, cached libraries, errors and refresh.')

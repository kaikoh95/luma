// Regression coverage for the retired portal shortcuts. Intercepted requests
// only, using the real workspace and a temporary, synthetic owner profile.
import assert from 'node:assert/strict'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {handleOrganizer} from '../hub/organizer.js'
import {checkMachineRail} from './sidebar-layout.js'

await portalFixture(async({page,cloud,settled,desk,hub,refresh,open,other,fixture})=>{
  fixture.methods={passkey:false,password:true,google:true}
  if(process.env.LUMA_SHOTS) await page.emulateMedia({colorScheme:'dark'})
  const unexpected=[],handle=cloud.handle.bind(cloud)
  cloud.handle=async(self,request,signal)=>{
    if(['catalog','ask','approve','resolve'].includes(request.op)) unexpected.push(request.op)
    return handle(self,request,signal)
  }
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'platform',{value:'MacIntel'})
    Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Macintosh) Desktop'})
    Object.defineProperty(navigator,'maxTouchPoints',{value:1})
  })
  await page.goto(site+'/workspace#chat')
  await settled()
  const input=page.locator('#text'),usage=page.locator('#rail [data-nav=usage]')
  const account=page.locator('#account-button'),menu=page.locator('#account-panel')
  const native=page.locator('#open-desktop')
  await page.setViewportSize({width:1494,height:800})
  const wide=async selector=>{
    const el=page.locator(selector)
    await el.waitFor()
    const box=await el.boundingBox()
    assert(box.width>1150 && box.x>235 && box.x<276,selector+' '+JSON.stringify(box))
  }
  await wide('#ask')
  const navButtons=page.locator('#rail nav button')
  assert.deepEqual(await navButtons.evaluateAll(items=>items.map(item=>[...item.childNodes].find(n=>n.nodeType===3)?.textContent)),
    ['New chat','Chats','Remotes','Notes','Goals','Schedules','Workflows','Clipboard'])
  const numbered=page.locator('#rail nav [data-nav]')
  assert.deepEqual(await numbered.evaluateAll(nodes=>nodes.map(el=>el.getAttribute('aria-keyshortcuts'))),
    [1,2,3,4,5,6,7].map(n=>`Meta+${n} Control+${n} Alt+Shift+${n}`))
  assert.equal(await page.locator('#rail [data-nav=chat]').count(),0)
  const toggle=page.locator('#sidebar-toggle')
  assert.equal(await toggle.getAttribute('aria-expanded'),'true')
  assert.equal(await page.locator('#rail kbd:visible').count(),0)
  const hints=()=>page.locator('#rail kbd:visible').evaluateAll(items=>
    items.map(el=>getComputedStyle(el,'::after').content.replaceAll('"','')))
  const destinations=['1','2','3','4','5','6','7','9',',']
  await page.keyboard.down('Meta')
  assert.deepEqual(await hints(),['⌘⇧H','⌘K',...destinations.map(key=>'⌘'+key)])
  await page.keyboard.up('Meta')
  await page.keyboard.down('Alt')
  assert.deepEqual(await hints(),['⌥⇧H','⌘K',...destinations.map(key=>'⌥⇧'+key)])
  await page.keyboard.up('Alt')
  await page.keyboard.press('Alt+Shift+2')
  await page.locator('#browsers h1').filter({hasText:/^Remotes$/}).waitFor()
  assert.equal(await page.title(),'Luma · Remotes')
  assert.equal(page.url(),site+'/workspace/remotes/browsers')
  assert.equal(await page.locator('#rail [data-nav=browsers]').getAttribute('aria-current'),'page')
  await page.click('#browsers .remote-tabs a[href$="/remotes/desktops"]')
  await page.locator('#desktops h1').filter({hasText:/^Remotes$/}).waitFor()
  assert.equal(page.url(),site+'/workspace/remotes/desktops')
  assert.equal(await page.locator('#rail [data-nav=browsers]').getAttribute('aria-current'),'page')
  assert.equal(await native.getAttribute('href'),'luma://open/desktops')
  await page.goBack()
  await page.locator('#browsers').waitFor()
  await page.goBack()
  await input.waitFor()
  await page.keyboard.press('Meta+b')
  assert.equal(await toggle.getAttribute('aria-expanded'),'false')
  await page.keyboard.press('Control+b')
  assert.equal(await toggle.getAttribute('aria-expanded'),'true')
  assert.equal(await page.locator('#rail kbd:visible').count(),0)
  assert.equal(await page.locator('.topbar #account,#pair-device,.rail-bottom > [data-nav=settings]').count(),0)
  assert.equal(await page.innerText('#rail .rail-bottom #profile-name'),'Alex')
  assert.equal(await page.getAttribute('#rail .rail-bottom #profile-avatar','data-initials'),'A')
  assert.deepEqual(await page.evaluate(async()=> (await axe.run('#account')).violations.map(v=>v.id)),[])
  assert.equal(await page.locator('#rail .devices button[aria-label="Add a computer"]').count(),1)
  assert.equal(await page.locator('#rail button svg').evaluateAll(nodes=>nodes.every(svg=>!!svg.childElementCount)),true)
  await account.click()
  assert(await menu.locator('#pool-picker').isHidden())
  assert.equal(await menu.locator('[data-nav=accounts]').count(),0)
  assert.deepEqual(await menu.locator(':scope > [data-nav]:visible').allInnerTexts(),['Account','Usage','Settings','Advanced'])
  await account.click()
  await page.locator('#rail .machine-links [data-nav=machines]').click()
  await page.locator('[data-page=machines]').waitFor()
  assert.equal(new URL(page.url()).pathname,'/workspace/constellation')
  assert.equal(await page.title(),'Luma · Constellation')
  const profile=page.locator('#workspace-account')
  for(const width of [1494,320]){
    await page.setViewportSize({width,height:730})
    await page.keyboard.press('Control+,')
    await page.click('#settings-links [data-nav=account]')
    await profile.locator('#account-actions #account-computers').waitFor()
    assert.equal(page.url(),site+'/workspace/account')
    await page.reload()
    await settled()
    await profile.locator('#account-actions #account-computers').waitFor()
    await profile.locator('#passport-settings ul[aria-busy="false"]').waitFor()
    assert.deepEqual(await profile.locator('.method-state').allTextContents(),['Not set up','Set up','Linked'])
    assert.deepEqual(await profile.locator('[data-method] a').allTextContents(),['Add passkey','Change password','Manage Google'])
    assert(await profile.locator('#account-passport').isHidden())
    assert(await profile.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.deepEqual(await profile.evaluate(async el=>(await axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(v=>[v.id,v.nodes.map(n=>n.target)])),[])
    if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/portal-account-'+width+'.png'})
    await profile.locator('[data-nav=settings]').click()
    await page.locator('#settings-links [data-nav=account]').waitFor()
    assert.equal(page.url(),site+'/workspace/settings')
  }
  await page.setViewportSize({width:1494,height:800})
  for(const legacy of ['accounts','settings/accounts']){
    await page.keyboard.press('Control+,')
    await page.goto(site+'/workspace#'+legacy)
    await page.locator('[data-page=machines]').waitFor()
    assert.equal(await page.locator('#settings-links [data-nav=accounts]').count(),0)
    assert.equal(await native.getAttribute('href'),'luma://open/pool')
  }
  for(const [pageName,screen] of Object.entries({browsers:'browsers',advanced:'advanced',workflows:'workflows',organizer:'notes',clips:'clipboard',
      machines:'pool',goals:'goals',schedules:'schedules',activity:'activity',usage:'usage',settings:'settings',chats:'chats',chat:'home'})){
    if(['advanced','usage','settings'].includes(pageName)){
      await account.click()
      await menu.locator('[data-nav='+pageName+']').click()
    }else if(pageName==='activity'){
      await account.click()
      await menu.locator('[data-nav=settings]').click()
      await page.click('#settings-links [data-nav=activity]')
    }else await page.click(pageName==='chat'?'#new-chat':'#rail [data-nav='+pageName+']')
    const section=page.locator('[data-page='+pageName+']')
    await section.waitFor()
    const slug=({browsers:'remotes/browsers',organizer:'notes',machines:'constellation',activity:'history',clips:'clipboard'})[pageName]||pageName
    assert.equal(page.url(),site+'/workspace/'+slug)
    if(pageName!=='chat') await wide('[data-page='+pageName+']')
    await account.click()
    assert(await native.isVisible())
    assert.equal(await native.getAttribute('href'),'luma://open/'+screen)
    await page.keyboard.press('Escape')
    await settled()
  }
  await input.fill('An unsent draft')
  await input.evaluate(input=>input.setSelectionRange(3,9,'backward'))
  const selection=()=>input.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd,el.selectionDirection])
  const initial=await selection()
  for(const keys of ['Control+/','Meta+/']){
    await input.press(keys)
    assert.equal(await page.locator('dialog[open],#command-palette,#quick-actions,#quick').count(),0)
    assert.deepEqual(await selection(),initial)
  }
  assert.equal(await page.getByRole('button',{name:'Quick actions'}).count(),0)
  for(const width of [1170,390,320]){
    const mobile=width<400
    const activate=element=>mobile?element.tap():element.click()
    await page.setViewportSize({width,height:770})
    const bar=page.locator('.topbar')
    await bar.locator('#luma-agent .la-launch').waitFor()
    assert(await bar.evaluate(el=>{
      const box=q=>el.querySelector(q).getBoundingClientRect()
      const header=el.getBoundingClientRect(),luma=box('.la-launch')
      return Math.abs(luma.left+luma.right-header.left-header.right)<=1 &&
        box('#sidebar-toggle').right<=luma.left && !box('.header-appearance summary').width &&
        !box('.workspace-support').width && !el.querySelector('.workspace-header-divider')
    }),'Luma stays centred with appearance and support in the account menu')
    if(mobile) await page.tap('#sidebar-toggle')
    await checkMachineRail(page,{canPair:false})
    // Reproduce a composited WebKit sidebar clipping its fixed descendants.
    const sidebar=page.locator('#rail')
    await sidebar.evaluate(el=>{el.style.contain='paint'})
    await activate(account)
    assert(await menu.evaluate(el=>{
      const rect=el.getBoundingClientRect(),anchor=document.getElementById('account-button').getBoundingClientRect()
      return rect.left>=0 && rect.top>=0 && rect.right<=innerWidth && rect.bottom<=anchor.top
    }))
    assert.doesNotMatch(await menu.innerText(),/quick actions/i)
    assert.deepEqual(await menu.locator(':scope > [data-nav]:visible').allInnerTexts(),['Account','Usage','Settings','Advanced'])
    const support=menu.locator('#account-support:has(+ .appearance)')
    assert.equal(await support.innerText(),'Buy me a coffee')
    assert.equal(await support.getAttribute('href'),'https://buymeacoffee.com/kaikoh')
    assert.equal(await support.getAttribute('target'),'_blank')
    assert.equal(await support.getAttribute('rel'),'noopener noreferrer')
    assert.deepEqual(await menu.locator('luma-appearance span:visible').allTextContents(),['Light','Dark','System'])
    for(const choice of ['light','dark','system']){
      const button=menu.locator('[data-theme-choice='+choice+']')
      if(choice==='system'){
        // Layout bounds alone miss clipping by an ancestor or drawer overlay.
        await button.scrollIntoViewIfNeeded()
        const point=await button.evaluate(button=>{
          const box=button.getBoundingClientRect(),x=box.right-6,y=box.top+box.height/2
          const edge=document.getElementById('rail').getBoundingClientRect().right
          if(x>edge && button.contains(document.elementFromPoint(x,y))) return {x,y}
        })
        assert(point,choice+' is reachable outside the portal sidebar at '+width+'px')
        if(mobile) await page.touchscreen.tap(point.x,point.y)
        else await page.mouse.click(point.x,point.y)
      }else if(mobile) await button.tap()
      else await button.press('Enter')
      assert.equal(await button.getAttribute('aria-pressed'),'true')
      assert(await menu.isVisible())
      assert(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    }
    if(mobile) await account.tap()
    else await page.keyboard.press('Escape')
    assert(await menu.isHidden())
    await sidebar.evaluate(el=>el.style.removeProperty('contain'))
    assert(await page.locator('.rail-bottom').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
    await activate(account)
    await activate(usage)
    await page.locator('[data-page=usage]').waitFor()
    if(mobile) await page.tap('#sidebar-toggle')
    assert.equal(await usage.getAttribute('aria-current'),'page')
    assert(await account.evaluate(el=>el.classList.contains('selected')))
    const layout=await page.locator('#rail [data-nav]:visible').evaluateAll(buttons=>buttons.map(el=>({
      x:el.querySelector('svg').getBoundingClientRect().left,
      height:el.getBoundingClientRect().height,
      padding:parseFloat(getComputedStyle(el).paddingLeft)
    })))
    const first=layout[0]
    assert(first.padding>=10 && first.height>=(mobile?44:39))
    assert(layout.every(row=>row.x===first.x && row.padding===first.padding))
    await activate(page.locator('#rail [data-nav=chats]'))
    const resume=page.locator('#chat-library .cl-list button').filter({hasText:'Unsent draft'})
    assert.match(await resume.textContent(),/Unsent draft/)
    assert.doesNotMatch(await resume.textContent(),/An unsent draft/)
    await activate(resume)
    assert.deepEqual(await selection(),initial)
  }
  assert.equal(await page.textContent('#rail .machine-heading'),'Machines')
  let online=true
  const state=hub.state.bind(hub)
  hub.state=id=>{
    const current=state(id)
    return {...current,devices:current.devices.map(d=>d.id===desk.id?{...d,online}:d)}
  }
  await refresh()
  await toggle.tap()
  await account.tap()
  await usage.tap()
  await toggle.tap()
  const pc=page.locator('#device-list [data-id="'+desk.id+'"]')
  await pc.tap()
  assert.equal(await page.inputValue('#target'),desk.id)
  assert(await input.isVisible() && await page.isHidden('#rail'))
  assert.equal(await input.inputValue(),initial[0])
  // A machine shortcut outside chat must not move a saved conversation.
  await toggle.tap()
  await open(other)
  await input.fill('Keep this with the original chat')
  await toggle.tap()
  await account.tap()
  await usage.tap()
  await toggle.tap()
  await pc.tap()
  assert.equal(await page.inputValue('#target'),desk.id)
  assert.equal(await input.inputValue(),'')
  await toggle.tap()
  await open(other)
  assert.equal(await input.inputValue(),'Keep this with the original chat')
  online=false
  await refresh()
  await toggle.tap()
  await pc.tap()
  assert(await page.isVisible('[data-page=machines]'))
  assert(await page.isHidden('#rail'))
  assert.deepEqual(unexpected,[])
},{hasTouch:true})
console.log('PASS portal sidebar, appearance menu, draft selection and retired shortcuts using desktop controls and phone touch input')

await portalFixture(async({page,hub,settled})=>{
  const {id}=handleOrganizer(hub,'mac',{op:'create',kind:'notes',text:'Note for route test'}).notes[0]
  for(const path of ['/browsers','/remotes','#browsers']){
    await page.goto(site+'/workspace'+path)
    await settled()
    await page.locator('#browsers').waitFor()
    assert.equal(page.url(),site+'/workspace/remotes/browsers')
  }
  const routes={'':'overview',chat:'chat',chats:'chats','remotes/browsers':'browsers','remotes/desktops':'desktops',
    notes:'organizer',goals:'goals',schedules:'schedules',
    workflows:'workflows',clipboard:'clips',advanced:'advanced',history:'activity',settings:'settings',usage:'usage',
    constellation:'machines',install:'install','notes/new':'organizer',['notes/'+id]:'organizer'}
  for(const [name,target] of Object.entries(routes)){
    const url=site+'/workspace'+(name?'/'+name:'')
    await page.goto(url)
    await settled()
    await page.locator('[data-page='+target+']').first().waitFor()
    if(name.startsWith('remotes/')){
      assert.equal(await page.locator('#rail [data-nav=browsers]').getAttribute('aria-current'),'page')
      assert.equal(await page.title(),'Luma · Remotes')
    }
    if(name.startsWith('notes/')) await page.locator('.note-page .ne-rich').waitFor()
    assert.equal(page.url(),url)
  }
  await page.reload()
  await settled()
  const text=page.locator('.note-page .ne-rich')
  assert.match(await text.innerText(),/Note for route test/)
  await page.click('#rail [data-nav=chats]')
  await page.goBack()
  await text.waitFor()
  await page.goForward()
  await page.locator('#chat-library').waitFor()
  assert.equal(page.url(),site+'/workspace/chats')
})
console.log('PASS workspace deep links, saved note reload and browser history')

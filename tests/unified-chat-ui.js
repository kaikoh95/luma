// Both main composers talk to temporary real coordinators. Model decisions,
// attachment bytes and the portal account exist only inside this fixture.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {start} from './apple-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

const decide=(tool,input={},answer='')=>({text:JSON.stringify({tool,input:JSON.stringify(input),answer}),usage:{input:10,output:6}})
const first='Start a project brief',other='Plan the launch',follow='Read my attachment and save its contents in a note.'
const name='Minutes.md',text='Review the mockups on Thursday 🌿'
async function checkMachinePicker(page,trigger){
  const original=page.viewportSize()
  const select=await trigger.evaluate(el=>el instanceof HTMLSelectElement)
  const menu=page.getByRole(select?'listbox':'menu',{name:'Run on'})
  for(const size of [original,{width:320,height:580}]){
    await page.setViewportSize(size)
    await trigger.press(select?'Space':'ArrowDown')
    await menu.waitFor()
    const anchor=await trigger.boundingBox(),box=await menu.boundingBox()
    const expected=Math.min(anchor.x,size.width-box.width-12)
    assert.ok(Math.abs(box.x-expected)<2 && box.x>=0 && box.y>=0 &&
      box.y+box.height<=size.height && box.x+box.width<=size.width &&
      (box.y+box.height<=anchor.y || box.y>=anchor.y+anchor.height),
      'Machine menu stays next to its trigger and in the viewport '+JSON.stringify({size,anchor,box}))
    await page.keyboard.press('End')
    await page.keyboard.press('Home')
    await page.keyboard.press('Escape')
    assert(await menu.isHidden() && await trigger.evaluate(el=>el===document.activeElement))
  }
  await page.setViewportSize(original)
}
async function checkActions(menu){
  const layout=await menu.evaluate(async el=>{
    await new Promise(resolve=>requestAnimationFrame(resolve))
    const rows=[...el.querySelectorAll('button')].filter(item=>item.offsetHeight).map(item=>item.offsetHeight)
    const box=el.getBoundingClientRect()
    return {rows,height:box.height,fits:box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight &&
      el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1}
  })
  const content=layout.rows.reduce((sum,row)=>sum+row,0)
  assert(layout.fits && layout.rows.length && layout.rows.every(row=>row>=44 && row<=64) &&
    layout.height<=content+32,'More actions hugs its visible rows · '+JSON.stringify(layout))
}
async function check({page,hub,settled,url}){
  const portal=!!settled,calls=[],errors=[]
  const firstTurn=Promise.withResolvers()
  const decisions=[decide('finish',{},'Brief started.'),decide('finish',{},'Launch planned.'),
    decide('files.read',{name}),decide('notes.create',{text})]
  hub.ai.agentModel=()=>({provider:'ollama',name:'Fixture assistant',enabled:true,local:true})
  hub.data.agentSettings={...hub.agent.settings(),enabled:true}
  hub.agent.browser.detect=()=>false
  hub.agent.chatProviders=async()=>({host:'mac',revision:'fixture',providers:[{id:'model',name:'Fixture assistant'}]})
  hub.ai.agentCompletion=async(id,prompt)=>{
    calls.push({...JSON.parse(prompt.user),system:prompt.system})
    if(calls.length===1) await firstTurn.promise
    assert(decisions.length,'Unexpected model request')
    return decisions.shift()
  }
  page.setDefaultTimeout(9000)
  page.on('pageerror',e=>errors.push(e.message))
  const input=page.getByRole('textbox',{name:'Message Luma',exact:true})
  const form=page.locator(portal?'#ask':'#composer')
  const transcript=page.locator(portal?'#transcript':'#content')
  const newChat=page.locator('aside .new')
  const header=page.locator(portal?'.topbar':'#app main > header')
  async function checkHeader(){
    await header.locator('#luma-agent .la-launch').waitFor()
    assert.equal(await header.getByRole('button',{name:'New chat',exact:true,includeHidden:true}).count(),0)
    assert.equal(await newChat.count(),1)
    assert.equal(await page.locator('aside .recents').count(),0)
  }
  const switchTo=async title=>{
    await page.click(portal?'aside [data-nav=chats]':'aside [data-do=chats]')
    await page.locator('#chat-library .cl-list').getByRole('button').filter({hasText:title}).click()
  }
  const remove=form.getByRole('button',{name:'Remove '+name})
  const more=form.locator('.la-more'),menu=page.getByRole('menu',{name:'More actions',exact:true})
  const attach=menu.getByRole('menuitem',{name:'Attach files'})
  const library=menu.getByRole('menuitem',{name:'Chat files'})
  const preview=menu.getByRole('menuitem',{name:'Preview file'})
  try{
    await page.goto(portal?site+'/workspace':url)
    if(portal){
      await settled()
      await newChat.click()
    }
    // A new chat can pick an attachment or open a private preview.
    await form.getByRole('button',{name:'More actions'}).waitFor()
    await checkHeader()
    await checkMachinePicker(page,form.locator('#target'))
    await more.click()
    assert(await preview.isVisible())
    assert(await library.isHidden())
    await checkActions(menu)
    const direct=page.waitForEvent('filechooser')
    await attach.click()
    await (await direct).setFiles([])
    assert(await menu.isHidden())
    await form.locator('.la-options:not([hidden])').waitFor({state:'attached'})
    await input.fill(first)
    await input.press('Enter')
    try{
      await page.locator('#luma-agent[data-phase=working] .la-launch .run-luma').waitFor()
    }finally{firstTurn.resolve()}
    await transcript.getByText('Brief started.',{exact:true}).waitFor()
    async function checkActivity(surface){
      const answer=surface.getByText('Brief started.',{exact:true})
      const activity=surface.locator('details.agent-activity').first()
      await activity.waitFor()
      const selector=await activity.evaluate(el=>({
        label:el.querySelector('summary strong').textContent,closed:!el.open,
        height:el.querySelector('summary').getBoundingClientRect().height
      }))
      assert.deepEqual(selector,{label:'Agent activity',closed:true,height:44})
      const handle=await answer.elementHandle()
      assert(await activity.evaluate((el,reply)=>!!(el.compareDocumentPosition(reply)&Node.DOCUMENT_POSITION_FOLLOWING),handle))
    }
    await checkActivity(transcript)
    const avatar=transcript.locator('.luma-chat-avatar').first()
    assert.equal(await avatar.locator('img').getAttribute('src'),'/orb.png')
    assert.equal(await avatar.evaluate(el=>el.getBoundingClientRect().width),38)
    await page.emulateMedia({reducedMotion:'no-preference'})
    assert.equal(await avatar.locator('.luma-chat-face span').first().evaluate(el=>getComputedStyle(el).animationName),'luma-chat-blink')
    await page.emulateMedia({reducedMotion:'reduce'})
    assert.equal(await avatar.locator('.luma-chat-face span').first().evaluate(el=>getComputedStyle(el).animationName),'none')
    await page.locator('#luma-agent[data-phase=idle]').waitFor()
    assert.equal(calls[0].goal,first)
    assert.match(calls[0].system,/You are Luma,/)

    await form.locator('.la-more[aria-haspopup=menu]').waitFor()
    await more.press('ArrowDown')
    await checkActions(menu)
    const settings=menu.getByRole('menuitem',{name:/Chat settings/})
    const draw=menu.getByRole('menuitem',{name:'Draw a diagram'})
    const reference=menu.getByRole('menuitem',{name:'Add reference'})
    for(const item of [settings,attach,draw,reference,library,preview]){
      assert(await item.evaluate(el=>el===document.activeElement))
      await page.keyboard.press('ArrowDown')
    }
    assert(await settings.evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Escape')
    assert(await menu.isHidden() && await more.evaluate(el=>el===document.activeElement))
    const viewport=page.viewportSize()
    const panel=page.locator('#la-panel')
    await header.locator('.la-launch').click()
    await checkActivity(panel)
    assert.equal(await panel.getByRole('button',{name:'Chat files',exact:true}).count(),0)
    assert(await panel.locator('.la-tools button[type=submit]').evaluate(el=>{
      const {width,height}=el.getBoundingClientRect()
      return width===40 && height===width && getComputedStyle(el).borderRadius==='50%'
    }))
    const target=panel.locator('.la-target')
    await checkMachinePicker(page,target)
    await target.click()
    await panel.getByRole('listbox',{name:'Run on'}).getByRole('option',{selected:true}).click()
    assert(await panel.isVisible() && await panel.getByRole('listbox').isHidden())
    await panel.locator('.la-more').press('ArrowDown')
    await checkActions(panel.locator('.la-extras'))
    await page.setViewportSize({width:320,height:660})
    await checkActions(panel.locator('.la-extras'))
    await page.keyboard.press('Escape')
    await panel.locator('.la-more:focus').waitFor()
    await page.keyboard.press('Escape')
    await panel.waitFor({state:'hidden'})
    await checkHeader()
    await input.fill(follow)
    await header.locator('.la-launch').click()
    const popupInput=panel.locator('.la-compose textarea')
    assert.equal(await popupInput.inputValue(),follow)
    await popupInput.fill('Continue the same draft from the popup')
    assert.equal(await input.inputValue(),'Continue the same draft from the popup')
    await input.evaluate((el,text)=>{
      el.value=text
      el.dispatchEvent(new Event('input',{bubbles:true}))
    },follow)
    assert.equal(await popupInput.inputValue(),follow)
    await panel.locator('.la-collapse').click()
    await input.evaluate(el=>el.setSelectionRange(2,6))
    assert(await form.locator('.la-voice').isVisible())
    assert.equal(await form.locator('.la-options:visible,.lm-trigger:visible,.la-attach:visible').count(),0)
    await more.press('ArrowDown')
    await page.keyboard.press('Enter')
    await page.getByRole('dialog',{name:'Chat settings'}).getByRole('combobox',{name:/Provider/}).waitFor()
    await page.keyboard.press('Escape')
    await form.locator('.la-more:focus').waitFor()
    await more.click()
    await reference.click()
    assert(await input.evaluate(el=>el===document.activeElement && el.hasAttribute('aria-controls')))
    await page.keyboard.press('Escape')
    assert.equal(await input.inputValue(),follow)
    assert.deepEqual(await input.evaluate(el=>[el.selectionStart,el.selectionEnd]),[2,6])
    await more.click()
    await checkActions(menu)
    const issues=await menu.evaluate(async el=>(await axe.run(el,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}
    })).violations.map(issue=>issue.id))
    assert.deepEqual(issues,[])
    await page.mouse.click(1,1)
    await menu.waitFor({state:'hidden'})
    // The software keyboard or a short landscape display can leave less room than the menu needs.
    await page.setViewportSize({width:660,height:260})
    await more.press('ArrowUp')
    assert(await preview.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight))
    await page.keyboard.press('Home')
    assert(await settings.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().top>=0))
    await page.keyboard.press('Tab')
    assert(await menu.isHidden() && await form.locator('.la-voice:focus').count())
    await page.setViewportSize(viewport)
    await more.press('ArrowUp')
    await page.keyboard.press('ArrowUp')
    assert(await library.evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Enter')
    await page.locator(portal?'#chat-file-search:focus':'#file-search:focus').waitFor()
    await page.keyboard.press('Escape')
    await (portal?form.locator('.la-more:focus'):form.locator('#input:focus')).waitFor()
    await more.click()
    const picking=page.waitForEvent('filechooser')
    await attach.click()
    await (await picking).setFiles({name,mimeType:'text/markdown',buffer:Buffer.from(text)})
    await remove.waitFor()
    await input.fill(follow)
    await header.locator('.la-launch').click()
    await panel.getByRole('button',{name:'Remove '+name}).waitFor()
    await page.keyboard.press('Control+0')
    await popupInput.fill('Draft edited away from Chat')
    await panel.locator('.la-collapse').click()
    await switchTo(first)
    assert.equal(await input.inputValue(),'Draft edited away from Chat')
    await remove.waitFor()
    await input.fill(follow)
    await newChat.click()
    assert.equal(await input.inputValue(),'')
    assert.equal(await remove.count(),0)
    assert.equal(calls.length,1)
    await input.fill(other)
    await form.locator('#send').click()
    await transcript.getByText('Launch planned.',{exact:true}).waitFor()
    assert.equal(calls[1].goal,other)
    assert(!calls[1].attachments && !calls[1].previousMessages)
    await switchTo(first)
    await remove.waitFor()
    assert.equal(await input.inputValue(),follow)
    await input.press('Enter')
    await remove.waitFor({state:'detached'})
    const open=page.locator('.la-results button').filter({hasText:'Open note'})
    await open.waitFor()
    assert.equal(calls.length,4)
    assert.deepEqual(calls[2].attachments,[name])
    assert.equal(calls[2].goal,follow)
    assert(calls[2].previousMessages.includes(first))
    assert(!calls[2].previousMessages.includes(other))
    assert(calls[3].observations.includes(text))
    assert.deepEqual(hub.data.notes.map(n=>n.text),[text])
    const note=hub.data.notes[0].id
    // A result belongs to a specific turn. Switching conversations must
    // neither expose its action elsewhere nor replay the note creation.
    await switchTo(other)
    await transcript.getByText('Launch planned.',{exact:true}).waitFor()
    await open.waitFor({state:'hidden'})
    await switchTo(first)
    await open.click()
    await page.waitForFunction(({portal,note})=>location.pathname===(portal?'/workspace/notes/':'/notes/')+note && !location.hash,{portal,note})
    assert.deepEqual(hub.data.notes.map(n=>n.id),[note])
    assert.equal(calls.length,4)
    assert.deepEqual(errors,[])
    console.log('PASS '+(portal?'Portal':'Desktop')+' main Luma chat · model orchestration, independent chats, draft files and note navigation')
  }catch(error){
    console.error('Synthetic chat state',portal?'portal':'desktop',calls.length,errors,await page.evaluate(()=>
      ['#status','#toast','#session-detail','#transcript','#content'].map(s=>document.querySelector(s)?.innerText.slice(-240))))
    throw error
  }
}

await portalFixture(check)
const none=async()=>[],dir=mkdtempSync(join(tmpdir(),'luma-unified-chat-'))
let app,browser
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,providerKey:null,
    catalog:{apps:[],browsers:[]},sample:()=>({cores:4}),think:async()=>({available:false}),
    providerFetch:async()=>Response.json({models:[]}),
    agentOptions:{scanApps:none,scanCLI:none,scanWorkers:none,scanInstalled:none}})
  const base='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
  await withKey(page,app.token)
  await check({page,hub:app.hub,url:base+'/'})
}finally{
  await browser?.close()
  await app?.close()
  rmSync(dir,{recursive:true,force:true})
}

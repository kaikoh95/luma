// Use a disposable local coordinator and a fully intercepted portal. No
// messages, notes or tasks are sent and no provider discovery leaves the fixture.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'
import {site} from '../hub/cloud.js'
import {portalFixture} from './portal-outbound-ui.js'
import {withKey} from './dashboard-key.js'

const pages=[[1,'chats'],[3,'notes'],[4,'goals'],[5,'schedules'],[6,'workflows']]
async function exercise(page,portal,settled){
  const shell=portal?'portal':'desktop'
  const host=page.locator(portal?'.page:visible':'#content')
  const head=host.locator('.library-head'),blank=host.locator('.library-blank')
  for(const [width,height,theme] of [[1180,800,'light'],[320,660,'dark']]){
    await page.setViewportSize({width,height})
    await page.emulateMedia({colorScheme:theme})
    let first
    for(const [digit,key] of pages){
      await settled()
      await page.keyboard.press('Control+'+digit)
      await head.locator('h1').filter({hasText:new RegExp('^'+key+'$','i')}).waitFor()
      await blank.getByRole('heading',{name:'No '+key+' yet',exact:true}).waitFor()
      const create=head.getByRole('button',{name:'New '+key.slice(0,-1),exact:true})
      assert(await create.isEnabled())
      assert(await blank.getByRole('button').isEnabled())
      assert.equal(await host.getByRole('searchbox').count(),0)
      const box=await host.evaluate(async root=>{
        await document.fonts.ready
        const rect=selector=>root.querySelector(selector).getBoundingClientRect()
        const head=rect('.library-head'),action=rect('.library-head button'),icon=rect('.library-blank > svg')
        const center=rect('.library-blank button')
        return {top:head.top,left:head.left,right:head.right,icon:icon.top,button:center.top,
          centered:Math.abs(center.left+center.right-head.left-head.right)<2,
          aligned:Math.abs(head.right-action.right)<1 && Math.abs(action.top-head.top)<1,
          fits:root.scrollWidth<=root.clientWidth+1 && center.bottom<innerHeight && head.right<=innerWidth,
          issues:(await window.axe.run(root,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>v.id)}
      })
      if(process.env.LUMA_SHOTS)
        await page.screenshot({path:join(process.env.LUMA_SHOTS,[shell,width,key].join('-')+'.png')})
      first??=box
      assert.deepEqual(box.issues,[],shell+' '+width+' '+key)
      assert(box.aligned && box.centered && box.fits,JSON.stringify({shell,width,key,box}))
      for(const metric of ['top','left','right','icon','button'])
        assert(Math.abs(first[metric]-box[metric])<=1,JSON.stringify({shell,width,key,first,box,metric}))
      if(width===320){
        await blank.getByRole('button').press('Enter')
        if(key==='chats') await page.locator(portal?'#text':'#input').waitFor()
        else{
          const editor=page.locator('dialog[open],.note-editor').first()
          await editor.waitFor()
          await page.keyboard.press('Escape')
          await editor.waitFor({state:'hidden'})
        }
      }
    }
    await page.keyboard.press('Control+Shift+H')
    const homeTitle=host.locator('.wh-greeting h1')
    await homeTitle.waitFor()
    const greeting=await homeTitle.boundingBox()
    const date=await host.locator('.wh-date').boundingBox()
    assert(Math.abs(greeting.x-first.left)<=1 && Math.abs(greeting.y-first.top)<=1 &&
      date.y>=greeting.y+greeting.height,shell+' '+width+' greeting aligns with library titles and date below')
    await page.keyboard.press('Control+7')
    await head.getByRole('heading',{name:'Clipboard',exact:true}).waitFor()
    const clipboard=await head.boundingBox()
    assert(Math.abs(first.top-clipboard.y)<=1 && Math.abs(first.left-clipboard.x)<=1 &&
      Math.abs(first.right-clipboard.x-clipboard.width)<=1,shell+' '+width+' Clipboard header should align with Workflows')
    const heading=async(title,content=host)=>{
      const node=content.locator('.library-head h1').filter({hasText:new RegExp('^'+title+'$')})
      await node.waitFor()
      const {fontSize,x}=await node.evaluate(el=>({fontSize:getComputedStyle(el).fontSize,x:el.getBoundingClientRect().left}))
      assert(Math.abs(x-first.left)<=1,shell+' '+width+' '+title+' heading aligns with Workflows')
      return fontSize
    }
    const librarySize=await heading('Clipboard')
    await page.keyboard.press('Control+0')
    assert.equal(await heading('Usage'),librarySize)
    await page.keyboard.press('Control+8')
    assert.equal(await heading('Advanced'),librarySize)
    await page.keyboard.press('Control+,')
    const settings=page.locator(portal?'[data-page=settings]':'#settings-index')
    assert.equal(await heading('Settings',settings),librarySize)
    await settings.locator('#settings-links button').first().click()
    const profile=page.locator('#workspace-account')
    assert.equal(await heading('Account',profile),librarySize)
    const crumb=await profile.locator('.settings-back').boundingBox()
    assert(crumb.y+crumb.height<=(await profile.locator('h1').boundingBox()).y,shell+' breadcrumb is above Account')
    await profile.locator('.settings-back').click()
    await settings.locator('#settings-links button').nth(1).click()
    assert.equal(await heading('History'),librarySize)
  }
  console.log('PASS',shell,'library headers, empty actions, keyboard, accessibility and 320px alignment')
}

const none=async()=>[]
const dir=mkdtempSync(join(tmpdir(),'luma-library-pages-'))
let app,browser
try{
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,providerKey:null,
    catalog:{apps:[],browsers:[]},sample:()=>({cores:4}),think:async()=>({available:true}),
    providerFetch:async()=>Response.json({models:[]}),
    agentOptions:{scanApps:none,scanCLI:none,scanWorkers:none,scanInstalled:none}})
  app.hub.data.agentSettings={...app.hub.agent.settings(),enabled:true}
  const base='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({reducedMotion:'reduce'})
  const errors=[]
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort())
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await withKey(page,app.token)
  await page.goto(base+'/')
  await page.waitForSelector('#target svg')
  await exercise(page,false,async()=>{})
  assert.deepEqual(errors,[])
}finally{
  await browser?.close()
  app?.close()
  rmSync(dir,{recursive:true,force:true})
}

await portalFixture(async({page,hub,chats,other,chatId,settled})=>{
  await chats.clear(chatId)
  await chats.clear(other)
  Object.assign(hub.agent,{scanCLI:none,scanApps:none,scanWorkers:none,scanInstalled:none})
  Object.assign(hub.ai,{settings:async()=>({configs:{}}),discoverServers:async()=>({providers:[],servers:[]})})
  hub.ai.agentModel=()=>({provider:'ollama',name:'Fixture',enabled:true,local:true})
  hub.data.agentSettings={...hub.agent.settings(),enabled:true}
  await page.goto(site+'/workspace')
  await exercise(page,true,settled)
})

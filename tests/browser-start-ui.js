// Both shells use the real session lifecycle and an isolated, offline tab.
// The website and model are test doubles. No cloud accounts or external requests.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {fixture} from './cloud-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'

const url='https://example.org/garden?q=red+roses&page=1#result',task='Describe the current plant.'
const answer='The open tab shows roses.',followAnswer='Roses.'
async function exercise({page,hub,origin,token}){
  const portal=!origin
  const calls=[],pages=[],empty=async()=>[],planning=Promise.withResolvers()
  const browser={info:()=>({preferred:'Comet',selected:'Comet',available:['Google Chrome','Comet']}),detect:()=>'/fixture',canOpenWindow:()=>portal,async live(path,signal,mode){
    assert.equal(mode,'background')
    const context=await page.context().browser().newContext({offline:true,serviceWorkers:'block'})
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',
      body:new URL(route.request().url()).pathname==='/search'?
        '<h1>Plants</h1><button onclick="document.querySelector(\'h1\').textContent=\'Fresh roses\'">Garden view</button>':
        '<style>form{margin:18vh auto;width:50%}textarea{width:100%;height:46px}</style>'+
        '<form role="search" action="/search" method="get"><textarea name="q" aria-label="Search"></textarea><input type="submit" value="Search"></form>'}))
    return {async create(address){
      assert.equal(address.href,url)
      const tab=await context.newPage()
      pages.push(tab)
      await tab.goto(url)
      return {page:tab,signal,serial:1,readable:true,check:()=>signal.throwIfAborted(),close:()=>tab.close()}
    },close:()=>context.close()}
  }}
  const model={name:'Test model',enabled:true,provider:'ollama',local:true}
  Object.assign(hub.agent,{scanCLI:empty,scanWorkers:empty,scanApps:empty,scanInstalled:empty,browser})
  Object.assign(hub.ai,{info:()=>model,agentModel:()=>model,settings:async()=>({configs:{}}),
    discoverServers:async()=>({providers:[],servers:[]}),agentCompletion:async(_,prompt)=>{
      calls.push(JSON.parse(prompt.user))
      if(calls.length===2) await planning.promise
      const step=calls.length===1?{tool:'liveBrowser',input:{op:'handoff'},answer:''}:
        {tool:'finish',input:{},answer:calls.length===2?answer:followAnswer}
      return {text:JSON.stringify(step),usage:{input:4,output:3}}
    }})
  page.setDefaultTimeout(10000)
  await page.goto(portal?site+'/workspace/browsers':origin+'/browsers#token='+token)
  const library=page.locator('.browser-library')
  const panel=library.locator('.bl-tab')
  await library.getByText(/Comet · Machine default/).waitFor()
  const button=name=>panel.getByRole('button',{name,exact:true})
  await library.getByRole('button',{name:'New browser'}).click()
  const address=library.getByRole('textbox',{name:'Website'})
  assert.equal(await library.locator('select').inputValue(),'mac')
  await address.fill(url)
  await library.locator('[type=submit]').click()
  const composer=page.locator(portal?'#text':'#input')
  const stop=page.locator(portal?'#session-stop':'#session-bar [data-do=stop-turn]')
  const follow='Summarize the result.'
  await panel.waitFor()
  assert.equal(hub.data.chatRuns.length,0)
  assert.equal(calls.length,0)
  assert.match(page.url(),/browsers/)
  if(process.env.LUMA_CAPTURE_TEST){
    await panel.locator('.bs-photo img').waitFor()
    await panel.screenshot({path:'tmp/tabs61-'+(portal?'portal':'app')+'.png'})
  }
  // A public search can use a textarea. Exercise the real form and action
  // checks on this isolated website, with no request to a search service.
  await panel.locator('.bs-photo').getByRole('button',{name:'Search',exact:true}).click()
  const query=panel.locator('.bs-choice input')
  await query.fill('spring gardens')
  assert.equal(pages[0].url(),url)
  await query.press('Enter')
  await panel.locator('.bs-photo').getByRole('button',{name:'Garden view'}).click()
  assert.equal(pages[0].url(),'https://example.org/search?q=spring+gardens')
  assert.equal(await panel.locator('.bs-address').inputValue(),'https://example.org/search')
  await button('Click once').click()
  await panel.getByText(/Fresh roses/).first().waitFor({state:'attached'})
  assert.equal(pages.length,1)
  assert.equal(await pages[0].locator('h1').innerText(),'Fresh roses')
  await button('All browsers').click()
  const sessions=library.getByRole('list',{name:'Browser sessions'})
  await sessions.getByRole('button',{name:/Your turn/}).waitFor()
  assert(!((await sessions.innerText()).includes('red+roses')))
  await page.keyboard.press(portal?'Alt+Shift+1':'Control+1')
  await page.waitForURL(/chats/)
  const home=page.getByRole('link',{name:'Luma workspace home'}).or(page.locator('aside [data-do=overview]'))
  assert.equal(await home.getAttribute('aria-keyshortcuts'),'Meta+Shift+H Control+Shift+H Alt+Shift+H')
  await page.keyboard.press(portal?'Alt+Shift+h':'Control+Shift+h')
  await page.waitForURL(url=>url.pathname===(portal?'/workspace':'/overview'))
  await page.keyboard.press(portal?'Alt+Shift+2':'Control+2')
  await sessions.getByRole('button',{name:/Your turn/}).click()
  await panel.getByText(/Fresh roses/).first().waitFor({state:'attached'})
  assert.equal(hub.data.chatRuns.length,0)
  await panel.getByRole('textbox',{name:'Task for Luma'}).fill(task)
  assert.equal(calls.length,0)
  await button('Hand to Luma').click()
  const review=page.locator('#agent-handoff'),dock=page.locator('#chat-browser-review')
  await dock.locator('.bs-photo img').waitFor()
  await dock.getByRole('button',{name:'Expand browser'}).click()
  const dialog=page.getByRole('dialog',{name:'Luma Browser'})
  await dialog.locator('.bs-photo img').waitFor()
  assert(await dialog.locator('.bs-photo img').evaluate(img=>img.naturalWidth>0))
  await dialog.getByRole('button',{name:'Back to chat'}).click()
  const popup=page.locator('#la-panel')
  const launch=page.locator('.la-launch')
  const expand=popup.getByRole('button',{name:'Open browser',exact:true})
  await launch.click()
  const frame=await dock.locator('.bs-photo img').elementHandle()
  await expand.click()
  await dialog.locator('.bs-photo img').waitFor()
  assert(await frame.evaluate(el=>!!el.closest('dialog')),'A popup over the same chat reuses its current viewport')
  await dialog.getByRole('button',{name:'Back to chat'}).click()
  await popup.locator('.la-collapse').click()
  await page.keyboard.press(portal?'Alt+Shift+1':'Control+1')
  await page.waitForURL(/chats/)
  await launch.click()
  await expand.click()
  await dialog.locator('.bs-photo img').waitFor()
  await dialog.getByText(/Fresh roses/).first().waitFor({state:'attached'})
  await dialog.getByRole('button',{name:'Back to chat'}).click()
  assert.match(page.url(),/chats/)
  assert(await popup.isVisible())
  await popup.locator('.la-view').click()
  await dock.locator('.bs-photo img').waitFor()
  assert.equal(calls.length,1)
  await composer.fill(follow)
  await composer.press('Enter')
  await page.locator('#queued-follow-up').filter({hasText:follow}).waitFor()
  assert(await review.isVisible())
  assert.equal(calls.length,1,'A queued message must not approve or resume a paused browser')
  assert.equal(await composer.inputValue(),'')
  await review.getByRole('button',{name:'Hand back to agent',exact:true}).click()
  const watching=page.locator('#chat-browser-live .br-frame img')
  try{
    await watching.waitFor()
    assert(await watching.evaluate(img=>{
      const dock=img.closest('#chat-remotes')
      return img.naturalWidth>0 && dock.nextElementSibling.id==='controls' &&
        dock.getBoundingClientRect().bottom<=document.querySelector('#controls').getBoundingClientRect().top+1
    }))
    if(process.env.LUMA_CAPTURE_TEST) await page.screenshot({path:'tmp/watching73-'+(portal?'portal':'app')+'.png'})
  }finally{planning.resolve()}
  await page.getByText(answer,{exact:true}).first().waitFor()
  await page.getByText(followAnswer,{exact:true}).first().waitFor()
  await stop.waitFor({state:'hidden'})
  assert.equal(calls.length,3)
  assert.equal(calls[2].goal,follow)
  assert.equal(calls[0].goal,task)
  assert.match(calls[0].observations,/Fresh roses/)
  assert.equal(pages.length,1)
  assert.equal(hub.data.chatRuns.length,2)
  assert.equal(hub.data.chatRuns.filter(row=>row.text===task).length,1)
  assert.equal(new Set(hub.data.chatRuns.map(row=>row.chatId)).size,1)
  const result=page.locator('#chat-browser-results .br-result')
  const liveImage=result.locator('.bs-photo img')
  await liveImage.waitFor()
  await watching.waitFor({state:'detached'})
  if(process.env.LUMA_CAPTURE_TEST) await page.screenshot({path:'tmp/returned73-'+(portal?'portal':'app')+'.png'})
  const liveView=await result.locator('.br-surface').elementHandle()
  await result.getByRole('button',{name:'Open browser'}).click()
  assert(await liveView.evaluate(node=>!!node.closest('dialog')))
  await dialog.locator('.bs-photo img').waitFor()
  await dialog.getByText(/Fresh roses/).first().waitFor({state:'attached'})
  await dialog.getByRole('button',{name:'Back to chat'}).click()
  await launch.click()
  await popup.locator('.br-result .bs-photo img').waitFor()
  assert(await liveView.evaluate(node=>!!node.closest('#la-panel')),'Only one result viewer should inspect this tab')
  await popup.locator('.br-result').getByRole('button',{name:'Open browser'}).click()
  await dialog.locator('.bs-photo img').waitFor()
  await dialog.getByRole('button',{name:'Back to chat'}).click()
  await popup.locator('.la-collapse').click()
  await liveImage.waitFor()
  assert.equal(pages.length,1)
  assert.equal(calls.length,3)
  assert.equal(await composer.inputValue(),'')
  await result.getByRole('button',{name:'Open browser'}).click()
  await dialog.locator('.bs-photo img').waitFor()
  await dialog.getByRole('button',{name:'Close tab',exact:true}).click()
  await result.waitFor({state:'detached'})
  assert(pages[0].isClosed())
  await page.keyboard.press(portal?'Alt+Shift+2':'Control+2')
  await address.waitFor()
  await address.fill(url)
  await library.locator('[type=submit]').click()
  await panel.locator('.bs-photo img').waitFor()
  await button('Close tab').click()
  await address.waitFor()
  assert.equal(calls.length,3)
  assert.equal(hub.data.chatRuns.length,2)
  console.log('PASS',portal?'portal':'desktop','· Browsers → human control → same tab handoff → completed chat')
}

const source=await fixture(),browser=await chromium.launch()
try{
  const errors=[],page=await browser.newPage({reducedMotion:'reduce',serviceWorkers:'block'})
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>new URL(route.request().url()).origin===source.origin?route.continue():route.abort())
  await exercise({page,...source})
  assert.deepEqual(errors,[])
}finally{await browser.close();source.close()}

await portalFixture(exercise)

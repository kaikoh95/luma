// Both shells use the real session lifecycle and an isolated, offline tab.
// The website and model are test doubles. No cloud accounts or external requests.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {site} from '../hub/cloud.js'
import {fixture} from './cloud-fixture.js'
import {portalFixture} from './portal-outbound-ui.js'

const url='https://example.org/garden',task='Describe the current plant.'
const answer='The open tab shows roses.',followAnswer='Roses.'
async function exercise({page,hub,origin,token}){
  const portal=!origin
  const calls=[],pages=[],empty=async()=>[]
  const browser={detect:()=>'/fixture',canOpenWindow:()=>portal,async live(path,signal,mode){
    assert.equal(mode,'background')
    const context=await page.context().browser().newContext({offline:true,serviceWorkers:'block'})
    await context.route('**/*',route=>route.fulfill({contentType:'text/html',
      body:'<h1>Plants</h1><button onclick="document.querySelector(\'h1\').textContent=\'Fresh roses\'">Garden view</button>'}))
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
      return {text:JSON.stringify({tool:'finish',input:{},answer:calls.length===1?answer:followAnswer}),usage:{input:4,output:3}}
    }})
  page.setDefaultTimeout(10000)
  await page.goto(portal?site+'/workspace/browsers':origin+'/browsers#token='+token)
  const library=page.locator('.browser-library')
  const panel=page.locator('#agent-handoff')
  const button=name=>panel.getByRole('button',{name,exact:true})
  await library.getByRole('button',{name:'New browser'}).click()
  const address=library.getByRole('textbox',{name:'Website'})
  assert.equal(await library.locator('select').inputValue(),'mac')
  await address.fill(url)
  await library.locator('[type=submit]').click()
  const approve=button('Run in background')
  await approve.waitFor()
  assert.equal(await button('Open in window').isVisible(),portal)
  assert.match(await panel.locator('.br-hint').textContent(),portal?/in the background by default/:/without a display/)
  const description=await panel.locator('.br-hint').getAttribute('id')
  assert((await approve.getAttribute('aria-describedby')).split(/\s+/).includes(description))
  const composer=page.locator(portal?'#text':'#input')
  const stop=page.locator(portal?'#session-stop':'#session-bar [data-do=stop-turn]')
  await stop.waitFor()
  assert(await stop.isEnabled())
  assert(await page.locator(portal?'#session-pause':'#session-bar [data-do=pause-turn]').isHidden())
  if(portal) assert(await page.locator('#session-steer').isHidden())
  else assert.match(await page.innerText('#session-hint'),/browser controls/)
  const follow='Summarize the result.'
  await composer.fill(follow)
  assert(await page.locator('#send').isDisabled())
  assert.doesNotMatch(await page.locator('#send').getAttribute('title'),/Steer/)
  await page.locator('.la-launch').click()
  const floating=page.locator('#la-panel')
  await floating.locator('.la-chats').click()
  await floating.locator('#la-list button').first().click()
  await floating.locator('.la-stop').waitFor()
  assert(await floating.locator('.la-steer').isHidden())
  assert.doesNotMatch(await floating.locator('textarea').getAttribute('placeholder'),/Steer/)
  await floating.locator('.la-view').click()
  await floating.waitFor({state:'hidden'})
  await approve.waitFor()
  assert.equal(calls.length+pages.length,0)
  await approve.click()
  await panel.locator('.bs-options button').filter({hasText:'Garden view'}).click()
  await button('Click once').click()
  await panel.getByText(/Fresh roses/).first().waitFor()
  assert.equal(pages.length,1)
  assert.equal(await pages[0].locator('h1').innerText(),'Fresh roses')
  await page.keyboard.press(portal?'Alt+Shift+8':'Control+8')
  const sessions=library.getByRole('list',{name:'Browser sessions'})
  await sessions.getByRole('button',{name:/Your turn/}).click()
  await button('Hand back to agent').click()
  await panel.getByRole('textbox',{name:'Your answer'}).fill(task)
  assert.equal(calls.length,0)
  await button('Send answer').click()
  await page.getByText(answer,{exact:true}).first().waitFor()
  assert.equal(calls.length,1)
  assert.equal(calls[0].goal,task)
  assert.match(calls[0].observations,/Fresh roses/)
  assert.equal(pages.length,1)
  await page.keyboard.press(portal?'Alt+Shift+8':'Control+8')
  await sessions.getByRole('button',{name:/Complete/}).click()
  await page.getByText(answer,{exact:true}).first().waitFor()
  assert.equal(calls.length,1)
  assert(await page.locator(portal?'#agent-continue':'[data-do=continue-agent]').isHidden())
  assert.equal(await composer.inputValue(),follow)
  await page.locator('#send').click()
  await page.getByText(followAnswer,{exact:true}).first().waitFor()
  await stop.waitFor({state:'hidden'})
  assert.equal(calls.length,2)
  assert.equal(calls[1].goal,follow)
  assert.equal(pages.length,1)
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

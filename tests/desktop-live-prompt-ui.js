// Real loopback coordinator, isolated dashboard and synthetic local model.
// Only the model is scripted. The dashboard and session protocol run end to end.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from './apple-fixture.js'

const dir=mkdtempSync(join(tmpdir(),'luma-live-prompt-'))
const goal='Write a one-line invitation for our picnic.'
const question='Which location should the invitation mention?'
const answer='Aster Meadow, north entrance'
const final='Join us for a picnic at the north entrance to Aster Meadow!'
const prompts=[],asks=[],statuses=[],responses=[],unexpected=[]
const originalFetch=globalThis.fetch
let app,browser
const deny=async()=>{unexpected.push('Unexpected service');throw Error('Offline fixture')}
async function think(input,args){
  if(args[0]==='--check') return {available:true}
  if(args[0]!=='--agent') return deny()
  const prompt=JSON.parse(input.text)
  prompts.push(prompt)
  if(prompts.length===1) return {tool:'askUser',input:JSON.stringify({question}),answer:''}
  const received=prompt.observations?.includes(answer)
  return {tool:'finish',input:'{}',answer:received?final:'The model did not receive the answer.'}
}
try{
  globalThis.fetch=deny
  app=await start({dir,releaseDir:dir,token:randomBytes(32).toString('base64url'),instance:'',
    port:0,lanPort:0,hosts:()=>[],sample:()=>({cores:4}),execute:null,think,
    providerKey:null,providerFetch:deny,cloudSend:deny,agentOptions:{scanCLI:async()=>[],cli:deny,
      worker:deny,fetcher:deny,browser:{detect:()=>false,open:deny,fetch:deny}}})
  app.hub.data.profile.name=app.hub.data.accounts[0].name='Fixture owner'
  const origin='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce'})
  page.setDefaultTimeout(8000)
  page.on('pageerror',()=>unexpected.push('Dashboard error'))
  await page.addInitScript(value=>sessionStorage.setItem('luma',value),app.token)
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.origin!==origin){
      unexpected.push('Unexpected browser request')
      return route.abort()
    }
    if(url.pathname==='/v1/ask') asks.push(request.postDataJSON())
    if(url.pathname==='/v1/sessions'){
      const body=request.postDataJSON()
      if(body.op==='status') statuses.push(body)
      if(body.op==='respond') responses.push(body)
    }
    return route.continue()
  })
  await page.goto(origin)
  await page.waitForSelector('#composer .la-options:not([hidden])',{state:'attached'})
  assert.equal(await page.locator('#agent-toggle').count(),0)
  await page.fill('#input',goal)
  await page.press('#input','Enter')
  const card=page.getByRole('region',{name:'Agent has a question'})
  await card.getByText(question,{exact:true}).waitFor()
  assert.equal(asks.length,1)
  const {chatId,turnId}=asks[0]
  const [pending]=app.hub.sessions.list('mac')
  const {id:handoffId}=pending.agent.handoff
  assert.equal(pending.chatId,chatId)
  assert.equal(pending.turnId,turnId)
  assert.equal(pending.state,'running')
  assert.deepEqual(pending.agent.handoff,{id:handoffId,kind:'question'})
  assert.ok(prompts[0].interactive.some(([id])=>id==='askUser'))
  assert.ok(!JSON.stringify(app.hub.data.chatRuns).includes(question))
  // Reload must recover the question without resubmitting the original task.
  await page.reload()
  await card.getByText(question,{exact:true}).waitFor()
  assert.equal(prompts.length,1)
  assert.ok(statuses.length>=2)
  assert.ok(statuses.every(s=>s.chatId===chatId && s.turnId===turnId))
  assert.deepEqual(responses,[])
  await card.getByRole('textbox',{name:'Your answer'}).fill(answer)
  await card.getByRole('button',{name:'Send answer'}).click()
  await page.locator('.answer .bubble').getByText(final,{exact:true}).waitFor()
  assert.deepEqual(responses,[{op:'respond',chatId,turnId,handoffId,decision:'answer',answer}])
  assert.equal(asks.length,1)
  assert.deepEqual(prompts.map(p=>p.goal),[goal,goal])
  assert.ok(prompts[1].observations.includes(answer))
  assert.equal(await card.count(),0)
  assert.deepEqual(await page.locator('.chat-turn .user').allTextContents(),[goal])
  assert.deepEqual(await page.locator('.answer .bubble').allTextContents(),[final])
  const [done]=app.hub.sessions.list('mac')
  assert.equal(done.state,'complete')
  assert.equal(done.turnId,turnId)
  assert.equal(done.chatId,chatId)
  assert.ok(!done.agent.handoff)
  const chats=await page.evaluate(()=>localStorage.getItem('chats'))
  assert.equal(JSON.parse(chats)[0].items.length,1)
  for(const text of [chats,JSON.stringify(app.hub.data.chatRuns)]){
    assert.ok(!text.includes(question) && !text.includes(answer) && !text.includes(handoffId))
  }
  assert.deepEqual(unexpected,[])
  console.log('PASS Agent follow-up · exact owner turn, reload, answer, resumed model and one completed chat entry')
}finally{
  await browser?.close()
  app?.close()
  globalThis.fetch=originalFetch
  rmSync(dir,{recursive:true,force:true})
}

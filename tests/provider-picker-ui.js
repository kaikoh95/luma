// Only the temporary owner's dashboard is served. No browser or coordinator
// request reaches a provider, LAN machine or the user's settings.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'
import {withKey} from './dashboard-key.js'

const dir=mkdtempSync(join(tmpdir(),'luma-provider-ui-'))
const original=globalThis.fetch
const key='test-only-masked-value',unexpected=[],errors=[],calls=[]
let app,browser,rejectList=false,rejectSet=false
const providerFetch=async(url,options)=>{
  if(url!=='https://api.openai.com/v1/models' || options.method!=='GET' || options.headers.authorization!=='Bearer '+key)
    unexpected.push('Unexpected provider request')
  if(rejectList) return Response.json({error:key},{status:401})
  const ids=['fixture-chat','fixture-chat','studio:3b','bad id','<b>html</b>',key]
  return Response.json({data:ids.map(id=>({id}))})
}
try{
  globalThis.fetch=async()=>{unexpected.push('unexpected coordinator request');throw Error('No outgoing requests allowed')}
  app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,sample:()=>({cores:4}),think:async()=>({available:true}),
    providerFetch,providerKey:null})
  app.hub.data.profile.name='Alex'
  const origin='http://127.0.0.1:'+app.port
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
  const page=await browser.newPage({viewport:{width:1160,height:800},reducedMotion:'reduce'})
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(5500)
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==origin){unexpected.push('unexpected browser request');return route.abort()}
    if(url.pathname==='/v1/intelligence'){
      assert.equal(req.method(),'POST')
      const data=req.postDataJSON()
      calls.push(data)
      if(rejectSet && data.op==='set') return route.fulfill({status:400,json:{error:key}})
      return route.continue()
    }
    if(req.url().includes(key) || req.postData()?.includes(key)) unexpected.push('key outside the provider API')
    return route.continue()
  })
  const open=async()=>{
    if(!await page.isVisible('#account-button')) await page.click('header [data-do=sidebar]')
    await page.click('#account-button')
    await page.click('#account-panel [data-do=account-page]')
    await page.click('#workspace-account #privacy')
    assert(await page.isHidden('#model-provider'))
    await page.click('#model-manual>summary')
    await page.waitForSelector('#model-provider:enabled')
  }
  const choose=id=>page.selectOption('#model-provider',id)
  const accept=()=>page.check('#model-consent')
  const save=()=>page.click('[data-do=save-settings]')
  const commit=async()=>{
    await save()
    await page.locator('#dialog').waitFor({state:'hidden'})
    assert.equal(await page.inputValue('#provider-key'),'')
  }
  const quiet=async()=>{
    const visible=await page.evaluate(()=>[
      document.body.textContent,document.documentElement.outerHTML,JSON.stringify(localStorage),JSON.stringify(sessionStorage)
    ].join(''))
    assert.ok(!visible.includes(key),'No raw API key in DOM, errors or storage')
  }
  const validation=async message=>{
    const count=calls.length
    await save()
    await page.locator('#model-error').filter({hasText:message}).waitFor()
    assert.equal(calls.length,count)
    await quiet()
  }
  const fits=async()=>{
    assert.ok(await page.locator('#dialog').evaluate(e=>e.scrollWidth<=e.clientWidth))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  await withKey(page,app.token)
  await page.goto(origin+'/')
  await page.waitForSelector('#target svg')
  await open()
  assert.equal(await page.inputValue('#model-provider'),'local')
  assert.deepEqual(calls,[{op:'describe'}])
  await choose('openai')
  assert.equal(await page.getAttribute('#provider-key','type'),'password')
  assert.equal(await page.getAttribute('#provider-key','autocomplete'),'off')
  assert.match(await page.innerText('#model-scope'),/automated tasks/)
  assert.match(await page.innerText('#consent-copy'),/prompts and recent context.*charges/)
  await page.click('#model-manual>summary')
  assert(await page.isHidden('#model-provider'))
  await validation('Enter an API key')
  assert(await page.isVisible('#provider-key:focus'))
  await page.fill('#provider-key',key)
  await validation('valid model ID')
  rejectList=true
  await page.click('#discover-models')
  await page.locator('#model-status').filter({hasText:'Couldn’t list models'}).waitFor()
  await quiet()
  rejectList=false
  await page.click('#discover-models')
  await page.waitForSelector('#available-models')
  assert.deepEqual(calls.at(-1),{op:'list',provider:'openai',apiKey:key})
  assert.deepEqual(await page.locator('#available-models option').evaluateAll(o=>o.map(x=>x.value)),['','fixture-chat','studio:3b'])
  await page.selectOption('#available-models','fixture-chat')
  await validation('possible charges')
  await accept()
  await page.click('#model-prices summary')
  await page.fill('#rate-input','0.15')
  assert.ok(!await page.isChecked('#model-consent'))
  await validation('both input and output')
  await page.fill('#rate-output','-1')
  await validation('both input and output')
  await page.fill('#rate-output','1000001')
  await validation('both input and output')
  await page.fill('#rate-output','2.5')
  await page.fill('#rate-cached','0')
  await page.fill('#rate-cacheWrite','1')
  await accept()
  await fits()
  rejectSet=true
  await save()
  await page.locator('#model-error').filter({hasText:'Couldn’t save'}).waitFor()
  await quiet()
  rejectSet=false
  await commit()
  assert.deepEqual(calls.at(-1),{op:'set',provider:'openai',model:'fixture-chat',enabled:true,consent:true,apiKey:key,
    rates:{input:0.15,output:2.5,cached:0,cacheWrite:1}})
  assert.equal(await page.textContent('#privacy-status'),'OpenAI')
  await page.click('#account-button')
  await page.locator('#account-panel luma-appearance').getByRole('button',{name:'Dark'}).click()
  await page.keyboard.press('Escape')
  await open()
  assert.equal(await page.inputValue('#provider-key'),'')
  assert.match(await page.getAttribute('#provider-key','placeholder'),/Saved on coordinator/)
  assert.equal(await page.inputValue('#rate-input'),'0.15')
  assert.ok(await page.isHidden('#model-consent'))
  await quiet()
  const previous=calls.length
  await page.fill('#name','Morgan')
  assert.equal(await page.locator('#modal luma-appearance').count(),0)
  assert.equal(await page.getAttribute('html','data-theme'),'dark')
  assert.equal(await page.inputValue('#name'),'Morgan')
  await commit()
  assert.equal(calls.length,previous)
  await open()
  await page.uncheck('#ai')
  await commit()
  assert.equal(app.hub.ai.info().enabled,false)
  await open()
  await page.check('#ai')
  await validation('possible charges')
  await page.click('#discover-models')
  await page.waitForSelector('#available-models')
  assert.deepEqual(calls.at(-1),{op:'list',provider:'openai'})
  await page.fill('#provider-model','second-model')
  await accept()
  await commit()
  assert.deepEqual(calls.at(-1),{op:'set',provider:'openai',enabled:true,model:'second-model',rates:null,consent:true})
  await page.setViewportSize({width:360,height:740})
  for(const [id,badge] of [['anthropic','Claude'],['gemini','Gemini'],['xai','Grok']]){
    await open()
    const before=calls.length
    await choose(id)
    await page.fill('#provider-key',key)
    await page.fill('#provider-model',id+'-demo')
    await accept()
    await fits()
    await commit()
    assert.equal(calls.length,before+1,'Typed IDs work without discovery')
    assert.equal(calls.at(-1).provider,id)
    assert.equal(await page.textContent('#privacy-status'),badge)
  }
  await open()
  await choose('ollama-custom')
  await page.fill('#provider-model','studio:3b')
  for(const invalid of ['http://example.invalid','http://127.example.invalid','https://name:secret@example.invalid','https://example.invalid/?q=test']){
    await page.fill('#provider-endpoint',invalid)
    await validation('HTTPS address')
  }
  for(const host of ['localhost','127.0.0.1','[::1]']){
    await page.fill('#provider-endpoint','http://'+host+':11434/api')
    assert.ok(await page.isEnabled('#provider-key'))
  }
  const custom='https://example.invalid/ollama/v1'
  await page.fill('#provider-endpoint',custom)
  await page.fill('#provider-key',key)
  await accept()
  await fits()
  await commit()
  assert.equal(calls.at(-1).endpoint,custom)
  await open()
  assert.equal(await page.inputValue('#provider-endpoint'),custom+'/')
  await page.fill('#provider-key',key)
  await page.fill('#provider-endpoint','https://different.invalid/api')
  assert.equal(await page.inputValue('#provider-key'),'')
  assert.doesNotMatch(await page.getAttribute('#provider-key','placeholder'),/Saved/)
  for(const host of ['[fd33::1]','ollama','ollama.lan','studio.local','host.docker.internal','192.168.20.5','100.120.1.4']){
    await page.fill('#provider-endpoint','http://'+host+':11434/proxy/api')
    assert.ok(await page.isDisabled('#provider-key'))
    assert.match(await page.innerText('#key-info'),/unencrypted/)
  }
  await validation('forget the previous provider')
  await page.click('#forget-provider')
  await page.click('#forget-yes')
  await page.locator('#model-status').filter({hasText:'settings removed'}).waitFor()
  await choose('ollama-custom')
  await page.fill('#provider-endpoint','http://100.120.1.4:11434/proxy/api')
  await page.fill('#provider-model','studio:3b')
  await accept()
  await commit()
  assert.deepEqual(calls.at(-1),{op:'set',provider:'ollama-custom',endpoint:'http://100.120.1.4:11434/proxy/api',
    enabled:true,model:'studio:3b',rates:null,consent:true})
  await open()
  await page.click('#forget-provider')
  await page.click('#forget-no')
  assert.equal(app.hub.ai.info().provider,'ollama-custom')
  await page.click('#forget-provider')
  await page.click('#forget-yes')
  await page.locator('#model-status').filter({hasText:'settings removed'}).waitFor()
  assert.equal(await page.inputValue('#model-provider'),'local')
  assert.equal(app.hub.ai.info().provider,'commands')
  assert.equal(app.hub.ai.info().enabled,false)
  assert.equal(await page.isDisabled('#ai'),true)
  await choose('openai')
  await page.fill('#provider-key',key)
  await choose('xai')
  assert.equal(await page.inputValue('#provider-key'),'')
  await page.click('#forget-provider')
  await page.click('#forget-yes')
  await page.locator('#model-status').filter({hasText:'xAI'}).waitFor()
  assert.doesNotMatch(await page.innerText('#model-provider option[value=xai]'),/Saved/)
  assert.equal(app.hub.ai.info().provider,'commands')
  await choose('openai')
  await page.fill('#provider-key',key)
  await page.keyboard.press('Escape')
  assert.equal(await page.inputValue('#provider-key'),'')
  await quiet()
  assert.deepEqual(errors,[])
  assert.deepEqual(unexpected,[])
  await page.close()
  console.log('PASS Provider settings · consent, private keys, manual IDs, discovery, rates, endpoint checks, narrow layout and forget')
}finally{
  await browser?.close()
  app?.close()
  globalThis.fetch=original
  rmSync(dir,{recursive:true,force:true})
}

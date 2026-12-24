// The temporary coordinator exercises its actual local AI routes against synthetic models.
import assert from 'node:assert/strict'
import {existsSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {start} from '../hub/server.js'
import {withKey} from './dashboard-key.js'

const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
async function exercise(apple){
  const dir=mkdtempSync(join(tmpdir(),'luma-model-ui-'))
  const errors=[],calls=[],unexpected=[]
  const installed='studio:3b',long='library/'+'a'.repeat(110)
  const original=globalThis.fetch
  let offline=false,empty=false,app,page
  const local=async(url,init)=>{
    if(url==='http://127.0.0.1:11434/api/tags'){
      calls.push('list')
      if(offline) throw new Error('Simulated outage')
      const models=empty?[]:[{name:installed},{name:long},{name:installed},{name:'example:cloud'},{name:'remote',remote_host:'example.invalid'}]
      return Response.json({models:models.map(m=>({...m,size:4000000}))})
    }
    if(url==='http://127.0.0.1:11434/api/chat'){
      calls.push(JSON.parse(init.body).model)
      return Response.json({done:true,message:{content:JSON.stringify({action:'chat',value:'',reply:'Local reply'})},prompt_eval_count:27,eval_count:12})
    }
    unexpected.push('unexpected coordinator request')
    throw new Error('Unexpected request')
  }
  try{
    // Block any unexpected coordinator requests for the lifetime of this fixture.
    globalThis.fetch=local
    app=await start({dir,releaseDir:dir,port:0,lanPort:0,hosts:()=>[],execute:null,sample:()=>({cores:4}),
      think:apple?async(_data,args)=>args[0]==='--check'?{available:true}:{action:'chat',reply:'Apple fixture'}:null})
    app.hub.data.profile.name='Alex'
    // Exercise the fallback model independently of the primary Agent provider.
    app.hub.data.agentSettings={...app.hub.agent.settings(),enabled:false}
    const origin='http://127.0.0.1:'+app.port
    page=await browser.newPage({viewport:apple?{width:1160,height:800}:{width:360,height:740},colorScheme:'dark',reducedMotion:'reduce'})
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(5500)
    await page.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin) return route.continue()
      unexpected.push('unexpected browser request')
      return route.abort()
    })
    const open=async()=>{
      if(!await page.isVisible('#account-button')) await page.click('header [data-do=sidebar]')
      await page.click('#account-button')
      await page.click('#account-panel [data-do=account-page]')
      await page.click('#workspace-account #privacy')
      assert(await page.locator('#model-manual').isVisible())
      assert(await page.locator('#local-model').isHidden())
      assert.match(await page.innerText('#dialog [data-do="agent-setup"]'),/Models by feature/)
      await page.locator('#model-manual>summary').press('Enter')
      await page.waitForSelector('#model-provider:enabled')
    }
    const save=async()=>{
      await page.click('[data-do=save-settings]')
      await page.locator('#dialog').waitFor({state:'hidden'})
    }
    const find=async match=>{
      await page.getByRole('button',{name:'Refresh list'}).click()
      await page.locator('#model-status').filter({hasText:match}).waitFor()
    }
    const ask=async reply=>{
      await page.goBack()
      await page.fill('#input','What is a quiet evening activity?')
      await page.press('#input','Enter')
      await page.getByText(reply,{exact:true}).last().waitFor()
    }
    const model=page.getByRole('combobox',{name:'Ollama model'})
    await withKey(page,app.token)
    await page.goto(origin+'/')
    await page.waitForSelector('#target svg')
    await open()
    assert.equal(await model.inputValue(),'')
    assert.equal(await page.isChecked('#ai'),false)
    assert.equal(await page.isDisabled('#ai'),true)
    assert.equal(await page.locator('#model-provider option[value=apple]').count(),Number(apple))
    assert.match(await page.locator('#local-model option').first().textContent(),/No model selected/)
    assert.match(await page.innerText('#model-agent-path'),/Luma intelligence.*Models by feature/)
    assert.equal(app.hub.ai.info().provider,'commands')
    assert.equal(app.hub.ai.info().appleAvailable,apple)
    assert.deepEqual(calls,[])
    empty=true
    await find('No installed local models')
    empty=false
    await find('Found 2 local models')
    assert.deepEqual(await page.locator('#local-model option').evaluateAll(options=>options.map(o=>o.value)),['',installed,long])
    await model.selectOption(long)
    assert.ok(await page.locator('#dialog').evaluate(d=>d.scrollWidth<=d.clientWidth))
    await model.selectOption(installed)
    assert.ok(await page.isChecked('#ai'))
    app.hub.thinking=true
    await page.click('[data-do=save-settings]')
    await page.locator('#model-status').filter({hasText:'Wait for the current AI task'}).waitFor()
    assert.ok(!app.hub.data.profile.ollama)
    app.hub.thinking=false
    await page.uncheck('#ai')
    await save()
    assert.equal(app.hub.data.profile.ollama,installed)
    assert.equal(app.hub.data.profile.intelligence,false)
    await open()
    assert.equal(await model.inputValue(),installed)
    const queries=calls.length
    await page.check('#ai')
    await save()
    assert.equal(calls.length,queries,'Enabled state alone should not probe Ollama')
    assert.equal(await page.textContent('#privacy-status'),'Ollama')
    await ask('Local reply')
    assert.equal(calls.at(-1),installed)
    assert.match(await page.locator('.answer-label').innerText(),/Ollama · studio:3b/)
    assert.equal(await page.locator('#content [data-do=usage]').count(),0)
    await page.keyboard.press('Control+0')
    await page.waitForSelector('.usage-summary')
    assert.match(await page.locator('.usage-current').innerText(),/39 tokens · \$0\.00[\s\S]+1 AI call/)
    assert.equal(await page.locator('.usage-summary strong').first().textContent(),'39')
    assert.match(await page.locator('.usage-info').innerText(),/Model-reported token counts/)
    await page.click('.usage-row summary')
    const work=await page.locator('.usage-row[open] .usage-work').innerText()
    assert.match(work,/27 input · 12 output/)
    assert.match(work,/Ollama · Model studio:3b/)
    await page.goBack()
    await page.waitForSelector('.answer-label')
    await open()
    await find('Found 2 local models')
    await model.selectOption(long)
    offline=true
    await page.click('[data-do=save-settings]')
    await page.locator('#model-status').filter({hasText:'Ollama is unavailable'}).waitFor()
    assert.equal(app.hub.data.profile.ollama,installed)
    await find('Couldn’t reach Ollama')
    await model.selectOption('')
    const beforeReset=calls.length
    await save()
    assert.equal(calls.length,beforeReset,'Reset works without contacting Ollama')
    assert.equal(app.hub.data.profile.ollama,undefined)
    assert.equal(app.hub.data.profile.intelligence,false)
    assert.equal(app.hub.ai.info().provider,'commands')
    if(apple){
      await open()
      await page.selectOption('#model-provider','apple')
      assert.equal(await page.isChecked('#ai'),true)
      assert.ok(await page.isHidden('#local-fields'))
      assert.ok(await page.isHidden('#provider-fields'))
      assert.equal(app.hub.ai.info().provider,'commands','Selection alone makes no change')
      await save()
      assert.equal(app.hub.ai.info().provider,'apple')
      assert.ok(app.hub.ai.info().enabled)
      await ask('Apple fixture')
      assert.match(await page.locator('.answer-label').last().innerText(),/Apple Intelligence/)
      await page.keyboard.press('Control+0')
      await page.locator('.usage-info').filter({hasText:'1 of 2 calls reported counts'}).waitFor()
      assert.match(await page.locator('.usage-current').innerText(),/~\d+ tokens[\s\S]+2 AI calls/)
      assert.match(await page.locator('.usage-summary strong').first().textContent(),/^~/)
      await open()
      assert.equal(await page.inputValue('#model-provider'),'apple')
      await page.selectOption('#model-provider','local')
      assert.ok(await page.isDisabled('#ai'))
      await save()
      assert.equal(app.hub.ai.info().provider,'commands')
      assert.equal(app.hub.think,null)
    }else{
      assert.equal(await page.textContent('#privacy-status'),'Set up Chat')
      await open()
      assert.equal(await model.inputValue(),'')
      assert.ok(await page.isDisabled('#ai'))
    }
    assert.deepEqual(errors,[])
    assert.deepEqual(unexpected,[])
  }finally{
    globalThis.fetch=original
    await page?.close()
    app?.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
try{
  await exercise(true)
  await exercise(false)
  console.log('PASS Local AI settings · command default, optional Apple, discovery, opt-out, busy and offline recovery, measured and estimated usage')
}finally{await browser.close()}

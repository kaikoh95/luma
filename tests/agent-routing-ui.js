// Both settings screens use injected descriptors only. No actual coordinator,
// provider, executable, credential, account or network access.
import assert from 'node:assert/strict'
import {existsSync,readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const origin='https://fixture.test'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
const template=readFileSync(new URL('../site/public/workspace.html',import.meta.url),'utf8')
const portalDialog=template.match(/<dialog id="agent-config"[\s\S]*?<\/dialog>/)[0]
const root='<span id="agent-summary"></span><div id="agent-management"></div><span id="agent-intro"></span><button id="agent-setup">Configure Agent</button>'
const localDialog='<dialog id="dialog" aria-label="Agent settings"><div id="modal"></div></dialog>'

async function exercise(portal){
  const page=await browser.newPage({locale:'en-US',offline:true,reducedMotion:'reduce',serviceWorkers:'block',
    viewport:portal?{width:320,height:650}:{width:1160,height:820}})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(3500)
  const styles=[...(portal?['workspace.css','workspace-agent-settings.css']:['app.css','panels.css','appearance.css']),'agent-routing.css']
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)
    if(url.origin===origin && route.request().method()==='GET'){
      if(!name) return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><meta charset="utf-8"><title>Settings</title>'+
        styles.map(name=>'<link rel="stylesheet" href="/'+name+'">').join('')+'<body>'+root+(portal?portalDialog:localDialog)+'</body></html>'})
      if([...styles,'workspace-agent-settings.js','agent.js','agent-files.js','agent-routing.js','inter.woff2'].includes(name))
        return route.fulfill({path:fileURLToPath(new URL((name.startsWith('workspace')?'../site/public/':'../web/')+name,import.meta.url))})
    }
    errors.push('Unexpected browser request')
    return route.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async portal=>{
    const choices=[
      {id:'current',name:'Saved writer',external:true,kind:'current',available:false},
      {id:'local:sample',name:'Garden 3B',external:false,kind:'model',available:true},
      {id:'worker:synthetic',name:'Studio CLI',external:true,kind:'worker',available:true}
    ]
    const f=window.f={calls:[],data:{
      enabled:true,canConfigure:true,provider:'current',revision:'v1',modelLed:true,tools:[],catalog:[],
      providers:choices,discovery:{apps:[],servers:[]},routing:{
        host:'Studio computer',platform:'macos',canSetChat:true,chatProvider:'default',chatChoices:choices.slice(1),
        chat:'Basic AI · External',agent:'Saved writer · Unavailable',notes:'Garden 3B · Local',scheduled:'Reviewed per schedule'
      }}}
    const send=async(path,data)=>{
      if(path!=='agent') throw Error('Unexpected action')
      f.calls.push(data)
      if(data.op==='setChat'){
        if(f.gate) await f.gate.promise
        if(f.stale) throw Object.assign(new Error('Stale'),{status:409})
        f.data.routing.chatProvider=data.provider
        f.data.routing.chat=data.provider==='default'?'Basic AI · External':choices.find(p=>p.id===data.provider).name
        f.data.revision='v'+(+f.data.revision.slice(1)+1)
      }
      if(data.op==='routes'){
        if(f.gate) await f.gate.promise
        const routes=f.data.routes
        if(f.stale || data.revision!==f.data.revision || data.routeRevision!==routes.revision)
          throw Object.assign(new Error('Stale'),{status:409})
        if(data.action==='add') routes.items.push({...data,id:'new-'+routes.revision,enabled:true,origin:'custom'})
        else if(data.action==='remove') routes.items=routes.items.filter(item=>item.id!==data.id)
        else routes.items.find(item=>item.id===data.id).enabled=data.action==='enable'
        routes.revision='r'+(+routes.revision.slice(1)+1)
        f.data.revision='v'+(+f.data.revision.slice(1)+1)
      }
      return structuredClone(f.data)
    }
    const state=()=>({self:'mac',agent:f.data,account:{id:'owner',role:'owner'},devices:[]})
    if(portal){
      const {agentSettings}=await import('/workspace-agent-settings.js')
      const app=agentSettings({task:send,run:fn=>fn(),session:async()=>{},saved(){},status(){}})
      app.render(state())
      f.revoke=()=>app.reset()
    }else{
      const {agentPanel}=await import('/agent.js')
      const dialog=document.querySelector('dialog')
      const panel=agentPanel({api:send,state,scope:()=>true,dialog,icon:()=>'',toast(){},refresh:async()=>{},
        esc(text){const span=document.createElement('span');span.textContent=text;return span.innerHTML},
        $:s=>document.querySelector(s),modal(title,html){dialog.firstChild.innerHTML='<h2>'+title+'</h2>'+html;dialog.showModal()}})
      document.getElementById('agent-setup').onclick=()=>panel.command('agent-setup')
      f.revoke=()=>dialog.close()
    }
  },portal)
  const by=id=>page.locator('#agent-'+id)
  const route=by('routing'),model=by('chat-provider'),save=by('chat-save'),consent=by('chat-consent')
  const workerConsent=by('chat-worker-consent'),provider=by('provider')
  const open=async()=>{
    await by('setup').click()
    await provider.waitFor()
  }
  const disclose=async()=>{
    if(!await route.evaluate(el=>el.open)) await route.locator('summary').press('Enter')
  }
  const edits=()=>page.evaluate(()=>f.calls.filter(data=>data.op==='setChat'))
  const fits=async(panel=route)=>{
    assert(await panel.evaluate(root=>[root,root.closest('dialog'),root.closest('.agent-scroll'),...root.querySelectorAll('dd,label,button,li')]
      .every(el=>!el?.clientWidth || el.scrollWidth<=el.clientWidth+1)))
    const issues=await panel.evaluate(async root=>(await axe.run(root,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
      .violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
    assert.deepEqual(issues,[])
  }
  await open()
  assert.equal(await route.evaluate(el=>el.open),!portal)
  await disclose()
  assert.deepEqual(await route.locator('dd').allTextContents(),['Basic AI · External','Saved writer · Unavailable','Garden 3B · Local','Reviewed per schedule'])
  assert.match(await route.innerText(),/Studio computer · macOS/)
  assert.match(await route.innerText(),/selected device/)
  const ordered=await provider.locator('option').evaluateAll(entries=>entries.filter(el=>el.value).map(el=>el.value))
  assert.deepEqual(ordered,['local:sample','worker:synthetic','current'])
  assert.equal(await provider.inputValue(),'current')
  assert.equal(await model.inputValue(),'default')
  assert.equal(await model.locator('option').first().textContent(),'Use AI provider settings')
  await fits()
  await provider.selectOption('local:sample')
  await by('consent').check()
  await model.selectOption('worker:synthetic')
  assert.equal(await provider.inputValue(),'local:sample')
  assert.match(await route.innerText(),/Studio CLI.*recent context.*charges/)
  assert.match(await route.innerText(),/isolated temporary workspace/)
  await consent.check()
  assert(await save.isDisabled())
  await workerConsent.check()
  assert(await save.isEnabled())
  await fits()
  if(process.env.LUMA_SHOTS){
    await route.evaluate(el=>el.scrollIntoView({block:'start'}))
    await page.screenshot({path:process.env.LUMA_SHOTS+'/routing-'+(portal?'portal':'desktop')+'.png'})
  }
  await model.selectOption('local:sample')
  assert(!await consent.isChecked() && !await workerConsent.isVisible())
  assert(await save.isDisabled())
  await model.selectOption('worker:synthetic')
  await consent.check()
  await workerConsent.check()
  await by('chat-scan').press('Enter')
  await by('chat-scan').and(page.locator(':focus')).waitFor()
  assert.equal(await model.inputValue(),'default')
  assert(!await by('consent').isChecked())
  assert.equal(await provider.inputValue(),'local:sample')
  assert.deepEqual(await edits(),[])
  await model.selectOption('worker:synthetic')
  await consent.check()
  await workerConsent.check()
  await page.evaluate(()=>{f.gate=Promise.withResolvers()})
  await save.press('Enter')
  await save.evaluate(el=>el.click())
  assert.deepEqual(await edits(),[{op:'setChat',provider:'worker:synthetic',revision:'v1',consent:true,workerConsent:true}])
  await page.evaluate(()=>{f.gate.resolve();f.gate=null})
  await by('chat-saved').filter({hasText:'Chat model saved'}).waitFor()
  assert(await model.evaluate(el=>document.activeElement===el))
  assert.equal(await provider.inputValue(),'local:sample')
  assert.equal(await model.inputValue(),'worker:synthetic')
  assert.equal(await route.locator('dd').first().textContent(),'Studio CLI')
  assert.equal(await save.isVisible(),false)
  await model.selectOption('default')
  assert.equal(await save.textContent(),'Reset Chat model')
  assert.match(await route.innerText(),/already authorized/)
  await save.click()
  await by('chat-saved').filter({hasText:'Chat model saved'}).waitFor()
  assert.deepEqual((await edits()).at(-1),{op:'setChat',provider:'default',revision:'v2',consent:true,workerConsent:false})
  await model.selectOption('local:sample')
  assert(!await workerConsent.isVisible())
  await consent.check()
  assert(await save.isEnabled())
  await page.evaluate(()=>{f.stale=true})
  await save.click()
  await by('feedback').filter({hasText:/Settings changed/}).waitFor()
  assert(!await consent.isChecked())
  assert(await save.isDisabled())
  assert.deepEqual((await edits()).at(-1),{op:'setChat',provider:'local:sample',revision:'v3',consent:true,workerConsent:false})
  await page.evaluate(()=>{f.stale=false})
  await by(portal?'reload':'chat-scan').click()
  await page.waitForFunction(()=>document.getElementById('agent-chat-provider').value==='default')
  // A reload intentionally restores the saved Agent form after a conflict.
  if(portal) await provider.selectOption('local:sample')
  await page.evaluate(()=>{
    f.data.routing.host='Left <img src=x> desk'
    f.data.routing.notes='Model'.repeat(27)
    f.data.routing.chatProvider='obsolete'
    if(!document.querySelector('#agent-form')) document.documentElement.dataset.theme='dark'
  })
  await page.setViewportSize({width:320,height:620})
  await by('scan').click()
  await route.getByText(/Left <img/).waitFor()
  assert.equal(await route.locator('img').count(),0)
  assert.equal(await model.inputValue(),'')
  await fits()
  await page.evaluate(()=>{delete f.data.routing.canSetChat})
  await by('scan').click()
  await model.waitFor({state:'detached'})
  assert(await route.isVisible())
  await page.evaluate(()=>{delete f.data.routing})
  await by('scan').click()
  await route.waitFor({state:'detached'})
  assert.equal(await provider.inputValue(),'local:sample')
  assert.equal((await edits()).length,3)
  const skills=by('routes'),summary=skills.locator('summary')
  assert.equal(await skills.count(),0)
  if(!portal) await page.setViewportSize({width:1160,height:820})
  await page.evaluate(()=>{
    f.data.routes={revision:'r1',canManage:true,items:[
      {id:'one',name:'Morning digest',via:'Codex',kind:'skill',origin:'installed',enabled:false,detail:'private instructions'},
      {id:'two',name:'Studio calendar',via:'Claude Code',kind:'connector',origin:'installed',enabled:true},
      {id:'opaque/path',name:'Office index',via:'Luma',kind:'mcp',origin:'installed',enabled:true},
      {id:'four',name:'/private/example',via:'Codex',kind:'skill',origin:'installed',enabled:false}
    ]}
  })
  await by('scan').click()
  await summary.press('Enter')
  const calls=()=>page.evaluate(()=>f.calls.filter(data=>data.op==='routes'))
  const click=name=>skills.getByRole('button',{name,exact:true}).click()
  const savedAction=async(index,action)=>{
    await summary.and(page.locator(':focus')).waitFor()
    const changes=await calls()
    assert.equal(changes.length,index)
    assert.deepEqual(changes.at(-1),{op:'routes',revision:'v'+(index+2),routeRevision:'r'+index,...action})
    assert.equal(await provider.inputValue(),'local:sample')
  }
  assert.match(await summary.innerText(),/2 of 3 enabled/)
  assert.match(await skills.innerText(),/Via Claude Code/)
  assert.match(await skills.innerText(),/Detected/)
  assert.doesNotMatch(await skills.innerHTML(),/private|opaque/)
  assert.equal(await skills.locator('li').filter({hasText:'Office index'}).locator('button').count(),0)
  await fits(skills)
  const trigger='Enable Morning digest · Via Codex'
  await click(trigger)
  assert.match(await skills.innerText(),/waits in chat/)
  await page.keyboard.press('Escape')
  assert(await skills.getByRole('button',{name:trigger}).evaluate(el=>el===document.activeElement))
  assert.deepEqual(await calls(),[])
  await click(trigger)
  await page.evaluate(()=>{f.gate=Promise.withResolvers()})
  await click('Enable skill')
  await skills.getByText('Enable skill',{exact:true}).evaluate(el=>el.click())
  await page.evaluate(()=>{f.gate.resolve();f.gate=null})
  await savedAction(1,{action:'enable',id:'one',consent:true})
  await click('Disable Morning digest · Via Codex')
  await savedAction(2,{action:'disable',id:'one'})
  await page.setViewportSize({width:320,height:620})
  await fits(skills)
  const add='Add skill or connector',type=by('route-type'),detail=by('route-detail')
  const allowed=by('route-consent'),name=by('route-name'),via=by('route-via')
  const create=skills.getByRole('button',{name:'Add & enable'})
  await click(add)
  assert(!await via.isVisible())
  await name.fill('Weekly notes')
  await name.press('Enter')
  assert(await create.isDisabled())
  await detail.fill('a'.repeat(1501))
  await allowed.check()
  assert(await create.isDisabled())
  await detail.fill('Condense the weekly notes.')
  assert(!await allowed.isChecked())
  await allowed.check()
  await type.selectOption('skill')
  assert.equal(await detail.inputValue(),'')
  assert(!await allowed.isChecked())
  await type.selectOption('luma')
  assert.equal(await detail.inputValue(),'Condense the weekly notes.')
  assert(await create.isDisabled())
  await allowed.check()
  await fits(skills)
  await create.press('Enter')
  await savedAction(3,{action:'add',kind:'skill',via:'Luma',name:'Weekly notes',detail:'Condense the weekly notes.',consent:true})
  assert.doesNotMatch(await skills.innerHTML(),/Condense/)
  await click('Remove Weekly notes · Luma')
  await click('Cancel')
  assert.equal((await calls()).length,3)
  await click('Remove Weekly notes · Luma')
  await click('Remove skill')
  await savedAction(4,{action:'remove',id:'new-r3'})
  await click(add)
  await type.selectOption('connector')
  await name.fill('Studio mail')
  await via.fill('Luma')
  await allowed.check()
  assert(await create.isDisabled())
  await via.fill('Sample AI')
  await detail.fill('x'.repeat(201))
  await allowed.check()
  assert(await create.isDisabled())
  await detail.fill('')
  await allowed.check()
  await fits(skills)
  await create.click()
  await savedAction(5,{action:'add',kind:'connector',name:'Studio mail',via:'Sample AI',consent:true})
  await page.evaluate(()=>{f.stale=true})
  await click('Disable Studio mail · Via Sample AI')
  await by('feedback').filter({hasText:/Settings changed/}).waitFor()
  assert.equal((await calls()).length,6)
  await page.evaluate(()=>{
    f.stale=false
    f.data.routes.canManage=false
    for(let i=1;i<=6;i++) f.data.routes.items.push({id:'example'+i,kind:'skill',enabled:false,name:'Sample '+i,via:'Sample AI',origin:'installed'})
  })
  await by(portal?'reload':'scan').click()
  await skills.getByRole('button',{name:'Show 4 more'}).press('Enter')
  await skills.getByText('Sample 6',{exact:true}).waitFor()
  assert.equal(await skills.locator('button').count(),0)
  assert.match(await skills.innerText(),/Studio mail/)
  await page.evaluate(()=>{
    f.data.routing={host:'Elsewhere',chat:'Basic AI',chatProvider:'default',canSetChat:true,
      chatChoices:[{id:'local:sample',name:'Another model',external:false,kind:'model'}]}
    f.gate=Promise.withResolvers()
  })
  // Lose this account before receipt. Late content cannot repopulate settings.
  await by('scan').click()
  await route.waitFor()
  await disclose()
  await model.selectOption('local:sample')
  await consent.check()
  await save.click()
  await page.evaluate(()=>{f.revoke();f.gate.resolve()})
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  assert.equal(await page.locator('dialog[open]').count(),0)
  if(portal){
    assert.equal(await route.count(),0)
    assert.equal(await skills.count(),0)
  }
  assert.equal((await edits()).length,4)
  await page.close()
}
try{
  await exercise(false)
  await exercise(true)
  assert.deepEqual(errors,[])
  console.log('PASS Chat + Agent settings • models, skills and connectors, separate consent, scan, save, reset, legacy, keyboard, axe and 320px')
}finally{await browser.close()}

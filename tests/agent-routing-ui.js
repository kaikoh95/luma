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
const localDialog='<dialog id="dialog" aria-label="Luma intelligence"><div id="modal"></div></dialog>'

async function exercise(portal,cli=false){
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
      if([...styles,'workspace-agent-settings.js','agent.js','usage-report.js','agent-files.js','agent-routing.js','inter.woff2'].includes(name))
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
      if(data.workerOptions){
        const selected=choices.find(p=>p.id===data.provider)
        Object.assign(selected.options,data.workerOptions)
      }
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
      const panel=agentPanel({api:send,state,scope:()=>true,dialog,icon:()=>'',toast(){},refresh:async()=>{},close:()=>dialog.close(),
        esc(text){const span=document.createElement('span');span.textContent=text;return span.innerHTML},
        $:s=>document.querySelector(s),modal(title,html){dialog.firstChild.innerHTML='<h2>'+title+'</h2>'+html;dialog.showModal()}})
      document.getElementById('agent-setup').onclick=()=>panel.command('agent-setup')
      f.revoke=()=>dialog.close()
    }
  },portal)
  const by=id=>page.locator('#agent-'+id)
  const route=by('routing'),model=by('chat-provider'),save=by('chat-save')
  const provider=by('provider')
  const open=async()=>{
    await by('setup').click()
    await provider.waitFor()
    assert.equal(await by('route-info').locator('bdi').textContent(),'Studio computer')
    assert.match(await by('route-info').textContent(),/Use your own AI on Studio computer\. Luma is free\. No extra subscription\. Your provider’s rates and limits still apply\./)
    assert.equal(await page.locator('#agent-enabled,#agent-start,#agent-access,#agent-permissions,#agent-consent,#agent-worker-consent,#agent-chat-consent,#agent-chat-worker-consent').count(),0)
    assert(await by('save').isDisabled())
  }
  const disclose=async()=>{
    if(!await route.evaluate(el=>el.open)) await route.locator(':scope > summary').press('Enter')
  }
  const edits=()=>page.evaluate(()=>f.calls.filter(data=>data.op==='setChat'))
  const fits=async(panel=route)=>{
    assert(await panel.evaluate(root=>[root,root.closest('dialog'),root.closest('.agent-scroll'),...root.querySelectorAll('dd,label,button,li')]
      .every(el=>!el?.clientWidth || el.scrollWidth<=el.clientWidth+1)))
    const issues=await panel.evaluate(async root=>(await axe.run(root,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
      .violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
    assert.deepEqual(issues,[])
  }
  if(cli==='services'){
    await page.evaluate(()=>{
      const options=[
        ['model','garden','Garden','Oak','local:a'],['model','garden','Garden','Fern','local:b'],
        ['saved','studio','Studio Cloud','Lite','saved:a'],['saved','studio','Studio Cloud','Pro','variant:opaque']
      ].map(([kind,service,serviceName,model,id])=>({id,kind,service,serviceName,
        name:serviceName+' · '+model,external:kind==='saved',available:true}))
      f.data.providers.push(...options)
      f.data.routing.chatChoices.push(...options)
      f.data.provider='local:b'
      f.data.routing.chatProvider='saved:a'
    })
    await open()
    await disclose()
    const primary=by('cli-model'),fallback=by('chat-cli-model')
    const scans=()=>page.evaluate(()=>f.calls.filter(c=>c.op==='scan'))
    assert.deepEqual(await scans(),[{op:'scan'}],'Opening Settings does not contact saved APIs')
    assert.match(await by('scan-note').textContent(),/saved APIs/)
    assert.equal(await provider.locator('option').filter({hasText:'Garden · 2 models'}).count(),1)
    assert.equal(await model.locator('option').filter({hasText:'Studio Cloud · 2 models'}).count(),1)
    assert.equal(await primary.inputValue(),'local:b')
    assert.equal(await fallback.inputValue(),'saved:a')
    assert.deepEqual(await primary.locator('option').allTextContents(),['Oak','Fern'])
    assert.deepEqual(await fallback.locator('option').allTextContents(),['Lite','Pro'])
    assert.equal(await by('cli').locator('select').count(),1)
    assert.equal(await by('chat-cli').locator('select').count(),1)
    await primary.selectOption('local:a')
    assert.equal(await provider.inputValue(),'local:a')
    assert(await by('save').isEnabled())
    await by('discovery').locator('summary').click()
    await page.getByRole('button',{name:'Choose Garden · Fern'}).click()
    assert.equal(await primary.inputValue(),'local:b')
    assert(await by('save').isDisabled())
    await fallback.selectOption('variant:opaque')
    assert.equal(await model.inputValue(),'variant:opaque')
    await fits()
    await fits(by('cli'))
    assert.deepEqual(await edits(),[])
    await save.press('Enter')
    await by('chat-saved').filter({hasText:'Fallback saved'}).waitFor()
    assert.deepEqual(await edits(),[{op:'setChat',provider:'variant:opaque',revision:'v1',consent:true,workerConsent:false}])
    await by('chat-scan').press('Enter')
    await by('chat-scan').and(page.locator(':focus')).waitFor()
    await by('scan').press('Enter')
    await by('scan').and(page.locator(':focus')).waitFor()
    assert.deepEqual(await scans(),[{op:'scan'},{op:'scan',includeSaved:true},{op:'scan',includeSaved:true}])
    await primary.selectOption('local:a')
    await by('save').click()
    await page.waitForSelector('dialog[open]',{state:'detached'})
    const [sent]=await page.evaluate(()=>f.calls.filter(c=>c.op==='set'))
    assert.equal(sent.provider,'local:a')
    assert(!('workerOptions' in sent))
    await page.close()
    return
  }
  if(cli==='info'){
    await page.evaluate(()=>{
      const p=f.data.providers.find(p=>p.kind==='worker')
      f.data.provider=p.id
      p.options={cliOnlyPermissions:['Full access','<b>Interactive</b>','Full access']}
    })
    await open()
    assert(await by('cli').isHidden())
    assert.equal(await by('cli').textContent(),'')
    await page.close()
    return
  }
  if(cli==='defaults'){
    await page.evaluate(()=>{
      const worker=f.data.providers.find(p=>p.kind==='worker')
      f.data.provider=f.data.routing.chatProvider=worker.id
      worker.options={models:['teal-6','fern'],customModel:true,efforts:['low','medium','high'],
        byModel:{'teal-6':['medium','high'],fern:['low','high']},
        permissionModes:[{id:'read',label:'Read only'},{id:'auto',label:'Automatic review'}],
        cliDefaults:{model:'teal-6',effort:'high',permission:'auto'}}
    })
    await open()
    await disclose()
    const labels=field=>field.locator('option').allTextContents()
    for(const prefix of ['cli-','chat-cli-']){
      const model=by(prefix+'model'),effort=by(prefix+'effort'),mode=by(prefix+'permission-default')
      assert.equal((await labels(model))[0],'Default · teal-6')
      assert.deepEqual(await labels(effort),['Default · high','medium','high'])
      assert.deepEqual(await labels(mode),['Default · Automatic review','Read only','Always use Automatic review'])
      for(const field of [model,effort,mode]) assert.equal(await field.inputValue(),'')
      await model.selectOption('fern')
      assert.deepEqual(await labels(effort),['Provider default','low','high'])
      await model.selectOption('')
      assert.equal((await labels(effort))[0],'Default · high')
    }
    assert.match(await by('cli').innerText(),/Luma coordinates tasks and checks approvals/)
    await fits(by('cli'))
    assert(await by('save').isDisabled())
    await by('cli-permission-default').selectOption('auto')
    assert(await by('save').isEnabled())
    await by('save').click()
    await page.waitForSelector('dialog[open]',{state:'detached'})
    const saved=await page.evaluate(()=>f.calls.find(c=>c.op==='set').workerOptions)
    assert.deepEqual(saved,{model:'',effort:'',permissions:{default:'auto',chat:'',notes:'',schedules:'',goals:''}})
    await page.close()
    return
  }
  if(cli==='manual'){
    await page.evaluate(()=>{
      const p=f.data.providers.find(p=>p.kind==='worker')
      f.data.provider=p.id
      p.options={customModel:true,models:[],efforts:[]}
      f.data.providers.push({kind:'worker',id:'worker:other',name:'Artist',detected:true,available:false,
        detail:'Finish setup on this machine.'})
    })
    await open()
    const model=by('cli-model'),other=by('cli-custom')
    assert.deepEqual(await model.locator('option').allTextContents(),['Provider default','Other model…'])
    assert.match(await by('cli').innerText(),/didn’t list model names/)
    const setup=page.locator('.ar-alternatives details')
    await setup.locator('summary').click()
    assert.match(await setup.innerText(),/Artist · Needs setup.*Finish setup/s)
    assert(await by('save').isDisabled())
    await model.selectOption('*')
    await other.fill('user-choice')
    await page.evaluate(()=>{
      const p=f.data.providers.find(p=>p.kind==='worker')
      p.options={customModel:false,models:['listed']}
    })
    await by('scan').click()
    await by('cli-error').filter({hasText:'no longer available'}).waitFor()
    assert.equal(await model.inputValue(),'user-choice')
    assert(await by('save').isDisabled())
    await model.selectOption('listed')
    assert(await by('save').isEnabled())
    assert.equal(await by('cli-custom').count(),0)
    assert.equal(await by('cli-effort').count(),0)
    await fits(by('cli'))
    assert.deepEqual(await page.evaluate(()=>f.calls.filter(c=>c.op==='set')),[])
    await page.close()
    return
  }
  if(cli==='fallback'){
    await page.evaluate(()=>{
      f.data.enabled=false
      for(const p of f.data.providers) p.available=false
    })
    await open()
    assert.equal(await provider.inputValue(),'')
    assert.match(await by('provider-info').innerText(),/scan again/i)
    assert(await by('save').isDisabled())
    await page.evaluate(()=>{
      const worker=f.data.providers.find(p=>p.kind==='worker')
      worker.available=true
      worker.options={permissionModes:[{id:'read',label:'Read only'}],defaultPermission:'read',permissions:{goals:'gone'}}
    })
    await by('scan').click()
    await page.locator('#agent-provider option[value="worker:synthetic"]:enabled').waitFor({state:'attached'})
    assert.equal(await provider.inputValue(),'')
    assert(await by('save').isDisabled())
    await provider.selectOption('worker:synthetic')
    assert.equal(await by('cli-model').count(),0)
    assert.equal(await by('cli-effort').count(),0)
    assert(await by('save').isDisabled())
    const goals=by('cli-permission-goals')
    assert(await goals.isVisible())
    assert.equal(await goals.getAttribute('aria-invalid'),'true')
    await goals.selectOption('')
    assert(await by('save').isEnabled())
    // An older coordinator only supports planning. Never advertise native
    // execution solely because the selected provider is a CLI worker.
    assert.match(await by('provider-note').innerText(),/charges.*dedicated workspace/)
    await page.evaluate(()=>{f.data.providers.find(p=>p.kind==='worker').nativeTasks=true})
    await by('scan').click()
    await by('provider-note').filter({hasText:'its own tools, settings and permissions'}).waitFor()
    assert.match(await by('provider-note').innerText(),/Luma handles actions in the app/)
    assert.doesNotMatch(await by('provider-note').innerText(),/dedicated workspace/)
    await fits(by('cli'))
    assert.deepEqual(await page.evaluate(()=>f.calls.filter(c=>c.op==='set')),[])
    await by('save').click()
    await page.waitForSelector('dialog[open]',{state:'detached'})
    const sent=await page.evaluate(()=>f.calls.filter(c=>c.op==='set'))
    assert.equal(sent.length,1)
    assert.deepEqual(sent[0].workerOptions,{model:'',effort:'',permissions:{default:'',chat:'',notes:'',schedules:'',goals:''}})
    await page.close()
    return
  }
  if(cli){
    await page.evaluate(cliModes=>{
      const option=f.data.providers.find(p=>p.kind==='worker')
      option.options={models:['cobalt','jade','shell'],customModel:true,efforts:['low','medium','high'],
        byModel:{cobalt:['medium','high'],jade:['low'],shell:[]},model:'cobalt',effort:'high',
        ...(cliModes?{permissionModes:[{id:'project',label:'Workspace access'},{id:'read',label:'Read only'}],
          defaultPermission:'project',permissions:{default:'',notes:'read'},cliOnlyPermissions:['Full access']}:{})}
      f.data.provider=option.id
      f.data.routing.chatProvider=option.id
      f.data.canCheck=true
    },cli==='modes')
    await open()
    await disclose()
    const agentModel=by('cli-model'),agentEffort=by('cli-effort')
    const chatModel=by('chat-cli-model'),chatEffort=by('chat-cli-effort')
    assert.match(await provider.locator('option:checked').getAttribute('title'),/Command line/)
    assert.equal(await provider.locator('option:checked').textContent(),'Studio CLI · 3 models')
    assert.match(await provider.textContent(),/Local/)
    assert.equal(await agentModel.inputValue(),'cobalt')
    assert.equal(await agentEffort.inputValue(),'high')
    assert.equal(await chatModel.inputValue(),'cobalt')
    assert.equal(await chatEffort.inputValue(),'high')
    assert(await by('check').isVisible())
    assert(await save.isHidden())
    const permission=(key,chat=false)=>by((chat?'chat-':'')+'cli-permission-'+key)
    const permissions=cli==='modes'?{permissions:{default:'',chat:'',notes:'read',schedules:'',goals:''}}:{}
    if(cli==='modes'){
      assert.deepEqual(await permission('default').locator('option').allTextContents(),['Provider default','Workspace access','Read only'])
      for(const group of [by('cli'),by('chat-cli')]){
        assert.doesNotMatch(await group.textContent(),/CLI only|About permissions|Full access/i)
        await fits(group)
      }
      assert.equal(await permission('default').inputValue(),'')
      await by('chat-cli').locator('.ar-permission-overrides summary').click()
      assert.equal(await permission('notes',true).inputValue(),'read')
      assert.equal(await permission('goals',true).inputValue(),'')
      await permission('schedules',true).selectOption('read')
      permissions.permissions.schedules='read'
      assert(await save.isEnabled())
      assert.deepEqual(await edits(),[])
    }else assert.equal(await permission('default').count(),0)
    assert.deepEqual(await chatModel.locator('option').allTextContents(),['Provider default','cobalt','jade','shell','Other model…'])
    assert.equal(await by('chat-cli-custom').isVisible(),false)
    await chatModel.selectOption('jade')
    assert.equal(await chatEffort.inputValue(),'')
    assert.deepEqual(await chatEffort.locator('option').allTextContents(),['Provider default','low'])
    await chatEffort.selectOption('low')
    assert(await save.isEnabled())
    await chatModel.selectOption('*')
    const other=by('chat-cli-custom')
    assert(await other.isVisible())
    assert(await save.isDisabled())
    await other.fill('--not-a-model')
    assert(await save.isDisabled())
    assert.equal(await other.getAttribute('aria-invalid'),'true')
    await other.press('Enter')
    assert.deepEqual(await edits(),[])
    await chatModel.selectOption('shell')
    assert(await other.isHidden())
    assert(await chatEffort.isHidden())
    await chatModel.selectOption('jade')
    assert.equal(await chatEffort.inputValue(),'low','Switching back restores this model’s effort')
    await chatEffort.selectOption('low')
    await fits()
    await save.press('Enter')
    await by('chat-saved').filter({hasText:'Fallback saved'}).waitFor()
    assert.deepEqual((await edits()).at(-1).workerOptions,{model:'jade',effort:'low',...permissions})
    assert(await by('save').isDisabled())
    if(cli==='modes'){
      await by('cli').locator('.ar-permission-overrides summary').click()
      assert.equal(await permission('schedules').inputValue(),'read')
      await permission('default').selectOption('read')
      await permission('chat').selectOption('project')
      await permission('notes').selectOption('')
      await permission('goals').selectOption('read')
      Object.assign(permissions.permissions,{default:'read',chat:'project',notes:'',goals:'read'})
      assert(await by('save').isEnabled())
      assert(await by('check').isHidden())
      await fits(by('cli'))
    }
    assert.equal(await agentModel.inputValue(),'jade')
    assert.equal(await agentEffort.inputValue(),'low')
    await agentModel.selectOption('cobalt')
    assert(await by('check').isHidden())
    assert.equal(await agentEffort.inputValue(),'')
    await agentEffort.selectOption('medium')
    const alternatives=page.locator('.ar-alternatives')
    await fits(alternatives)
    await alternatives.getByRole('button',{name:'Garden 3B'}).click()
    assert.equal(await provider.inputValue(),'local:sample')
    assert(await agentModel.isHidden())
    await alternatives.getByRole('button',{name:'Studio CLI · 3 models'}).click()
    assert.equal(await agentModel.inputValue(),'cobalt')
    assert.equal(await agentEffort.inputValue(),'medium')
    await page.evaluate(()=>{
      const options=f.data.providers.find(p=>p.kind==='worker').options
      options.models=['cobalt','jade','new-model']
      options.byModel['new-model']=['high']
    })
    await by('scan').press('Enter')
    await by('scan').and(page.locator(':focus')).waitFor()
    assert.equal(await agentModel.inputValue(),'cobalt')
    assert.deepEqual(await agentModel.locator('option').allTextContents(),['Provider default','cobalt','jade','new-model','Other model…'])
    await agentModel.selectOption('new-model')
    assert.deepEqual(await agentEffort.locator('option').allTextContents(),['Provider default','high'])
    assert.equal(await agentEffort.inputValue(),'')
    await agentModel.selectOption('*')
    await by('cli-custom').fill('custom-1')
    assert(await by('save').isEnabled())
    await by('cli-custom').fill('---')
    assert(await by('save').isDisabled())
    assert.equal(await by('cli-custom').getAttribute('aria-invalid'),'true')
    assert(!await page.evaluate(()=>f.calls.some(c=>c.op==='set')))
    await agentModel.selectOption('')
    await agentEffort.selectOption('')
    await fits(by('cli'))
    await by('save').press('Enter')
    await page.waitForSelector('dialog[open]',{state:'detached'})
    const sent=await page.evaluate(()=>f.calls.filter(c=>c.op==='set'))
    assert.equal(sent.length,1)
    assert.equal(sent[0].enabled,true)
    assert.equal(sent[0].consent,true)
    assert.equal(sent[0].workerConsent,true)
    assert.deepEqual(sent[0].workerOptions,{model:'',effort:'',...permissions})
    await page.close()
    return
  }
  await open()
  assert.equal(await route.evaluate(el=>el.open),false)
  await disclose()
  assert.deepEqual(await route.locator('dd').allTextContents(),['Saved writer · Unavailable','Basic AI · External','Garden 3B · Local','Reviewed per schedule'])
  assert.match(await route.innerText(),/Studio computer · macOS/)
  assert.match(await route.innerText(),/selected device/)
  const ordered=await provider.locator('option').evaluateAll(entries=>entries.filter(el=>el.value).map(el=>el.value))
  assert.deepEqual(ordered,['local:sample','worker:synthetic','current'])
  assert.equal(await provider.inputValue(),'current')
  assert.equal(await model.inputValue(),'default')
  assert.equal(await model.locator('option').first().textContent(),'Use AI provider settings')
  await fits()
  await provider.selectOption('local:sample')
  await model.selectOption('worker:synthetic')
  assert.equal(await provider.inputValue(),'local:sample')
  assert.match(await route.innerText(),/Studio CLI.*recent context.*charges/)
  assert.match(await route.innerText(),/dedicated workspace/)
  assert(await save.isEnabled())
  assert.deepEqual(await edits(),[])
  await fits()
  if(process.env.LUMA_SHOTS){
    await route.evaluate(el=>el.scrollIntoView({block:'start'}))
    await page.screenshot({path:process.env.LUMA_SHOTS+'/routing-'+(portal?'portal':'desktop')+'.png'})
  }
  await model.selectOption('local:sample')
  assert(await save.isEnabled())
  assert.doesNotMatch(await by('chat-hint').innerText(),/charges|native tools/i)
  await model.selectOption('worker:synthetic')
  await by('chat-scan').press('Enter')
  await by('chat-scan').and(page.locator(':focus')).waitFor()
  assert.equal(await model.inputValue(),'default')
  assert.equal(await provider.inputValue(),'local:sample')
  assert.deepEqual(await edits(),[])
  await model.selectOption('worker:synthetic')
  await page.evaluate(()=>{f.gate=Promise.withResolvers()})
  await save.press('Enter')
  await save.evaluate(el=>el.click())
  assert.deepEqual(await edits(),[{op:'setChat',provider:'worker:synthetic',revision:'v1',consent:true,workerConsent:true}])
  await page.evaluate(()=>{f.gate.resolve();f.gate=null})
  await by('chat-saved').filter({hasText:'Fallback saved'}).waitFor()
  assert(await model.evaluate(el=>document.activeElement===el))
  assert.equal(await provider.inputValue(),'local:sample')
  assert.equal(await model.inputValue(),'worker:synthetic')
  assert.equal(await route.locator('dd').nth(1).textContent(),'Studio CLI')
  assert.equal(await save.isVisible(),false)
  await model.selectOption('default')
  assert.equal(await save.textContent(),'Use AI provider settings')
  assert.match(await route.innerText(),/already authorized/)
  await save.click()
  await by('chat-saved').filter({hasText:'Fallback saved'}).waitFor()
  assert.deepEqual((await edits()).at(-1),{op:'setChat',provider:'default',revision:'v2',consent:true,workerConsent:false})
  await model.selectOption('local:sample')
  assert(await save.isEnabled())
  await page.evaluate(()=>{f.stale=true})
  await save.click()
  await by('feedback').filter({hasText:/Settings changed/}).waitFor()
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
  await exercise(false,true)
  await exercise(true,true)
  await exercise(false,'modes')
  await exercise(true,'modes')
  await exercise(false,'defaults')
  await exercise(true,'defaults')
  await exercise(false,'manual')
  await exercise(true,'manual')
  await exercise(false,'fallback')
  await exercise(true,'fallback')
  await exercise(false,'services')
  await exercise(true,'services')
  await exercise(false,'info')
  await exercise(true,'info')
  assert.deepEqual(errors,[])
  console.log('PASS Chat + Luma intelligence • CLI models and effort, native permission overrides, skills and connectors, explicit saves, scan, save, reset, legacy, keyboard, axe and 320px')
}finally{await browser.close()}

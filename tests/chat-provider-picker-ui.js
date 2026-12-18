// Real controls and styles in an offline fixture. No provider, device, login
// or clipboard is connected. Discovery never has permission to write settings.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const origin='https://fixture.test'
const browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
const errors=[]
async function check({portal=false,floating=false,width,height,colorScheme}){
  const page=await browser.newPage({viewport:{width,height},hasTouch:width<500,locale:'en-US',
    offline:true,reducedMotion:'reduce',colorScheme,serviceWorkers:'block'})
  page.setDefaultTimeout(3500)
  page.on('pageerror',error=>errors.push(error.message))
  const styles=[...(portal?['workspace.css']:['app.css','panels.css','appearance.css']),'theme.css','agent-routing.css','workflows.css','session-view.css','conductor.css']
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1)
    if(url.origin===origin && route.request().method()==='GET'){
      if(!name) return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><meta charset="utf-8"><title>Chat</title>'+
        styles.map(s=>'<link rel="stylesheet" href="/'+s+'">').join('')+'<script src="/theme.js"></script>'+
        '<body><main id="'+(floating?'la-panel':portal?'ask':'composer')+'" style="position:fixed;left:10px;right:10px;bottom:10px;top:auto;width:auto;padding:12px">'+
        '<form><button id="settings" class="la-options" type="button"></button></form></main></body></html>'})
      if([...styles,'theme.js','agent-routing.js','sidebar.js','icons.js','inter.woff2',
        'conductor.js','phone-preview.js','browser-review.js','chat-rich.js','agent-files.js','voice-session.js','workflows.js','workflow-plan.js','diagram-export.js','diagram.js','orb.png'].includes(name))
        return route.fulfill({path:fileURLToPath(new URL((name.startsWith('workspace')?'../site/public/':'../web/')+name,import.meta.url))})
    }
    errors.push('Unexpected request '+url.pathname)
    return route.abort()
  })
  await page.addInitScript({path:fileURLToPath(import.meta.resolve('axe-core/axe.min.js'))})
  await page.goto(origin)
  await page.evaluate(async()=>{
    const {chatProviderPicker}=await import('/agent-routing.js')
    const context={agent:{chatProviders:true,enabled:true,canConfigure:true,name:'Studio',provider:'worker:a',revision:'v1',permissionModes:[{id:'read',label:'Inspect'}]},
      target:'mac',scope:'pool-a',chatId:'',eligible:true,machineName:'Desk'}
    const catalog={host:'mac',defaultProvider:'worker:a',revision:'scan-1',providers:[
      {id:'worker:a',name:'Studio',kind:'worker',external:true,options:{
        models:['small','deep','lite'],model:'small',customModel:true,effort:'low',efforts:['low','max'],
        byModel:{small:['low','high'],deep:['deep','max'],lite:[]},
        permissionModes:[{id:'read',label:'Inspect'},{id:'confirm',label:'Ask first'}],permissions:{chat:'confirm'},
        cliOnlyPermissions:['Full access','Bypass approvals and sandbox']}},
      {id:'server:a',name:'On-device',kind:'model',external:false},
      {id:'worker:b',name:'Notebook',kind:'cli',external:true,options:{customModel:true,models:[]}},
      {id:'opaque:1',name:'Garden · Fern',service:'garden',serviceName:'Garden',kind:'model',external:false},
      {id:'opaque:2',name:'Garden · Oak',service:'garden',serviceName:'Garden',kind:'model',external:false},
      {id:'saved:one',name:'Studio API · Lite',service:'studio',serviceName:'Studio API',kind:'saved',external:true},
      {id:'variant:key',name:'Studio API · Pro',service:'studio',serviceName:'Studio API',kind:'saved',external:true},
      {id:'worker:info',name:'Flow',kind:'worker',external:true,options:{cliOnlyPermissions:['<i>Interactive</i>']}},
      {id:'offline',name:'Not available',available:false}
    ]}
    const f=window.f={context,catalog,queries:[],changes:0}
    f.picker=chatProviderPicker({button:document.querySelector('#settings'),
      changed(){f.changes++},
      async discover(data,signal){
        f.queries.push(data)
        f.signal=signal
        if(f.delay) await new Promise(resolve=>{f.resume=resolve})
        if(f.fail) throw new Error('Disconnected')
        return f.catalog
      }})
    f.picker.sync(context)
    f.picker.sync(context)
  })
  const trigger=page.locator('#settings'),dialog=page.getByRole('dialog',{name:'Chat settings'})
  const provider=dialog.getByRole('combobox',{name:/Provider/}),model=dialog.getByRole('combobox',{name:'Model'})
  const effort=dialog.getByRole('combobox',{name:'Reasoning effort'}),permission=dialog.getByRole('combobox',{name:'Permissions'})
  const apply=dialog.getByRole('button',{name:'Apply'})
  const fields=async id=>page.evaluate(id=>f.picker.fields(f.context,id),id)
  const update=async values=>page.evaluate(values=>{Object.assign(f.context,values);f.picker.sync(f.context)},values)
  const fits=async()=>dialog.evaluate(async d=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    const r=d.getBoundingClientRect()
    return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=visualViewport.height &&
      d.scrollWidth<=d.clientWidth+1 && d.lastElementChild.getBoundingClientRect().bottom<=r.bottom
  })
  assert.equal(await page.evaluate(()=>f.queries.length),0)
  assert.deepEqual(await fields(),{})
  await trigger.press('Enter')
  await provider.waitFor()
  assert.equal(await dialog.evaluate(e=>e.classList.contains('ar-chat-floating')),floating)
  assert.equal(await provider.locator('option[value=offline]').count(),0)
  assert.equal(await provider.locator('option:checked').textContent(),'Studio · CLI · Default')
  assert.equal(await model.inputValue(),'small')
  assert.equal(await effort.inputValue(),'low')
  assert.deepEqual(await permission.locator('option').allTextContents(),['Use saved permissions','Inspect','Ask first'])
  assert.equal(await dialog.locator('.ar-saved-permission').innerText(),'Saved for chat · Ask first')
  assert.doesNotMatch(await dialog.textContent(),/CLI only|About permissions|Full access|Bypass approvals/i)
  assert(await fits())
  // selectOption bypasses the shared popup. Exercise its actual layout with the
  // action bar still present, including menus that must open above the field.
  if(await page.evaluate(()=>matchMedia('(pointer:fine)').matches)){
    const menu=dialog.getByRole('listbox')
    const actions=await apply.boundingBox()
    for(const field of [provider,model,effort,permission]){
      await field.click()
      await menu.waitFor()
      assert(await menu.evaluate(list=>{
        const box=list.getBoundingClientRect()
        const rows=[...list.querySelectorAll('[role=option]')].map(row=>row.getBoundingClientRect())
        return box.top>=0 && box.bottom<=innerHeight && list.scrollWidth===list.clientWidth &&
          rows.length>1 && rows.every((r,i)=>r.width>=list.clientWidth-16 && (!i || r.top>=rows[i-1].bottom))
      }),'Each dropdown option must occupy its own full-width row')
      assert.deepEqual(await apply.boundingBox(),actions,'Opening a menu must leave the dialog in place')
      await page.keyboard.press('Escape')
      assert(await field.evaluate(el=>el===document.activeElement))
    }
  }
  if(process.env.LUMA_SHOTS)
    await page.screenshot({path:process.env.LUMA_SHOTS+'/picker-'+width+'-'+colorScheme+'.png'})
  const violations=await dialog.evaluate(async root=>(await axe.run(root)).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
  assert.deepEqual(violations,[])
  await model.selectOption('deep')
  assert.deepEqual(await effort.locator('option').evaluateAll(items=>items.map(item=>item.value)),['','deep','max'])
  await effort.selectOption('max')
  await permission.selectOption('read')
  assert(await dialog.locator('.ar-saved-permission').isHidden())
  await model.selectOption('lite')
  assert(await effort.isHidden())
  await model.selectOption('deep')
  assert.equal(await effort.inputValue(),'max')
  await provider.selectOption('worker:info')
  assert.doesNotMatch(await dialog.textContent(),/CLI only|About permissions|Interactive/i)
  assert.equal(await dialog.locator('select,input').count(),1)
  await provider.selectOption('worker:a')
  assert.equal(await model.inputValue(),'deep')
  assert.equal(await effort.inputValue(),'max')
  assert.equal(await permission.inputValue(),'read')
  await apply.click()
  assert.equal(await page.evaluate(()=>document.activeElement.id),'settings')
  const pick={agentChoice:{id:'worker:a',revision:'scan-1',model:'deep',effort:'max',permission:'read'}}
  assert.deepEqual(await fields('first'),pick)
  await update({chatId:'other'})
  assert.deepEqual(await fields(),{})
  await update({chatId:'first'})
  assert.deepEqual(await fields(),pick)
  await page.evaluate(()=>{f.catalog.providers[0].options.byModel.deep=['deep']})
  await trigger.click()
  assert(await apply.isDisabled())
  assert.equal(await effort.getAttribute('aria-invalid'),'true')
  await effort.selectOption('deep')
  assert(await apply.isEnabled())
  await page.keyboard.press('Escape')
  await page.evaluate(()=>{f.catalog.providers[0].options.byModel.deep=['deep','max']})
  assert.deepEqual(await fields(),pick)
  await trigger.click()
  await model.selectOption('lite')
  assert(await effort.isHidden())
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual(await fields(),pick)
  await trigger.click()
  await provider.selectOption('server:a')
  assert(await model.isHidden() && await effort.isHidden() && await permission.isHidden())
  await page.mouse.click(width-2,2)
  await dialog.waitFor({state:'hidden'})
  assert.deepEqual(await fields(),pick)
  await trigger.click()
  await model.selectOption('small')
  await effort.selectOption('')
  await apply.click()
  assert.deepEqual(await fields(),{agentChoice:{id:'worker:a',revision:'scan-1',effort:'',permission:'read'}})
  await trigger.click()
  assert.equal(await effort.inputValue(),'')
  await provider.selectOption('worker:b')
  const custom=dialog.getByRole('textbox',{name:'Model'})
  await custom.fill('bad flag')
  assert(await apply.isDisabled())
  await custom.fill('model.v2')
  await page.evaluate(()=>{
    Object.defineProperty(visualViewport,'height',{configurable:true,value:260})
    visualViewport.dispatchEvent(new Event('resize'))
  })
  assert(await fits())
  await page.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'))})
  await apply.click()
  assert.deepEqual(await fields(),{agentChoice:{id:'worker:b',revision:'scan-1',model:'model.v2'}})
  await trigger.click()
  await dialog.getByRole('button',{name:'Use default'}).click()
  assert.deepEqual(await fields(),{})
  await page.evaluate(()=>{
    const options=f.catalog.providers[0].options
    options.defaultPermission='read'
    options.permissions={}
  })
  await trigger.click()
  assert.deepEqual(await permission.locator('option').allTextContents(),['Provider default','Inspect','Ask first'])
  await apply.click()
  assert.deepEqual(await fields(),{},'The provider default does not force the planner permission')
  await page.evaluate(()=>{
    Object.assign(f.catalog.providers[0].options,{model:'',effort:'',
      cliDefaults:{model:'small',effort:'high',permission:'read'}})
  })
  await trigger.click()
  assert.equal(await model.locator('option:checked').innerText(),'Default · small')
  assert.deepEqual(await effort.locator('option').allTextContents(),['Default · high','low','high'])
  assert.deepEqual(await permission.locator('option').allTextContents(),['Default · Inspect','Always use Inspect','Ask first'])
  assert(await fits())
  await apply.click()
  assert.deepEqual(await fields(),{},'Following CLI defaults must not pin them to the chat')
  await trigger.click()
  await model.selectOption('deep')
  assert.deepEqual(await effort.locator('option').allTextContents(),['Provider default','deep','max'])
  await model.selectOption('small')
  await effort.selectOption('high')
  await permission.selectOption('read')
  await apply.click()
  assert.deepEqual(await fields(),{agentChoice:{id:'worker:a',revision:'scan-1',model:'small',effort:'high',permission:'read'}})
  await trigger.click()
  await dialog.getByRole('button',{name:'Use default'}).click()
  assert.deepEqual(await fields(),{})
  await page.evaluate(()=>{
    const options=f.catalog.providers[0].options
    options.cliDefaults.effort='max'
    options.cliDefaults.permission='gone'
  })
  await trigger.click()
  assert.deepEqual(await effort.locator('option').allTextContents(),['Provider default','low','high'])
  assert.deepEqual(await permission.locator('option').allTextContents(),['Provider default','Inspect','Ask first'])
  await page.keyboard.press('Escape')
  await trigger.click()
  assert.equal(await provider.locator('option').filter({hasText:'Garden · Local'}).count(),1)
  await provider.selectOption('opaque:1')
  assert.deepEqual(await model.locator('option').allTextContents(),['Fern','Oak'])
  assert(await effort.isHidden() && await permission.isHidden())
  await model.selectOption('opaque:2')
  await apply.click()
  assert.deepEqual(await fields(),{agentChoice:{id:'opaque:2',revision:'scan-1'}})
  await trigger.click()
  assert.equal(await model.inputValue(),'opaque:2')
  await provider.selectOption('saved:one')
  await model.selectOption('variant:key')
  assert.match(await dialog.innerText(),/External provider charges/)
  await apply.click()
  assert.deepEqual(await fields(),{agentChoice:{id:'variant:key',revision:'scan-1'}})
  await update({target:'other-machine'})
  await page.evaluate(()=>{f.catalog.host='other-machine';f.catalog.revision='remote-scan'})
  await trigger.click()
  assert.deepEqual(await fields(),{})
  await provider.selectOption('worker:a')
  await apply.click()
  assert.deepEqual(await fields(),{agentChoice:{id:'worker:a',revision:'remote-scan'}})
  assert.equal(await page.evaluate(()=>f.picker.selection(f.context).remote),true)
  await page.evaluate(()=>{f.context.agent.revision='v2'})
  await assert.rejects(fields(),/Review chat settings/)
  assert.match(await trigger.textContent(),/Review/)
  await page.evaluate(()=>{f.fail=true})
  await trigger.click()
  const retry=dialog.getByRole('button',{name:'Try again'})
  await retry.waitFor()
  await page.evaluate(()=>{f.fail=false})
  await retry.click()
  await provider.selectOption('server:a')
  await apply.click()
  assert.deepEqual(await fields(),{agentChoice:{id:'server:a',revision:'remote-scan'}})
  await page.evaluate(()=>{f.delay=true})
  await trigger.click()
  await dialog.getByRole('status',{name:'Checking providers'}).waitFor()
  await update({scope:'pool-b'})
  assert(await dialog.isHidden())
  assert(await page.evaluate(()=>{f.resume();return f.signal.aborted}))
  assert.deepEqual(await fields(),{})
  await update({eligible:false})
  assert(await trigger.isHidden())
  await page.evaluate(()=>{f.context.agent.chatProviders=false})
  await update({eligible:true})
  await trigger.click()
  assert(await provider.isHidden())
  await permission.selectOption('read')
  await apply.click()
  assert.deepEqual(await fields(),{agentPermission:'read',agentRevision:'v2'})
  await page.evaluate(async()=>{
    const {chatAgent}=await import('/agent-routing.js')
    f.context.agent=chatAgent({enabled:false,canConfigure:true,revision:'v3',
      phoneProviders:[{target:f.context.target,id:'phone:ios',revision:'on-device',name:'Apple Intelligence'}]},f.context.target)
    f.picker.sync(f.context)
  })
  assert.deepEqual(await fields(),{agentChoice:{id:'phone:ios',revision:'on-device'}})
  await update({agent:{chatProviders:true,canConfigure:true,enabled:true,revision:'v4',name:'New provider'}})
  await assert.rejects(fields(),/Review chat settings/)
  assert(await page.evaluate(()=>f.queries.every(q=>q.op==='chatProviders' && ['mac','other-machine'].includes(q.target))))
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage)),'{}')
  if(floating) await panelCheck(page)
  else if(width===320 || !portal) await workflowCheck(page,width)
  await page.close()
}
async function workflowCheck(page,width){
  await page.evaluate(async()=>{
    const {workflowProviderPicker}=await import('/agent-routing.js')
    const editor=document.createElement('dialog')
    editor.setAttribute('aria-label','Workflow editor')
    editor.innerHTML='<button>AI settings</button>'
    document.body.append(editor)
    editor.showModal()
    const state=window.workflow={requests:[],host:'peer',open({choice,inherited,delay,saved,phone}={}){
      state.abort=new AbortController()
      state.result=workflowProviderPicker({target:'peer',machine:phone?'Personal phone':'Design Mac',signal:state.abort.signal,choice,inherited,phone,
        async discover(data,signal){
          state.requests.push(data)
          state.signal=signal
          if(delay) await new Promise(resolve=>{state.resume=resolve})
          const providers=[
            {id:'studio',name:'Studio',kind:'worker',external:true,options:{
              models:['small','deep'],byModel:{small:['low','medium'],deep:['high','max']},
              cliDefaults:{model:'small',effort:'medium',permission:'read'},cliOnlyPermissions:['Full access'],
              permissionModes:[{id:'read',label:'Read only'},{id:'confirm',label:'Ask first'}]}},
            {id:'garden:oak',kind:'model',name:'Garden · Oak',service:'garden',serviceName:'Garden',external:false},
            {id:'garden:fern',kind:'model',name:'Garden · Fern',service:'garden',serviceName:'Garden',external:false},
            {id:'other',name:'Hidden',available:false}
          ]
          if(saved) Object.assign(providers[0].options,saved)
          return {providers,host:state.host,revision:'scan-7',defaultProvider:'studio'}
        }})
    }}
  })
  const open=async args=>page.evaluate(args=>workflow.open(args),args)
  const result=()=>page.evaluate(()=>workflow.result)
  const dialog=page.getByRole('dialog',{name:'Workflow AI settings'})
  const button=name=>dialog.getByRole('button',{name,exact:true})
  const field=name=>dialog.getByRole('combobox',{name,exact:true})
  const provider=field('Provider on Design Mac'),model=field('Model'),apply=button('Apply')
  const effort=field('Reasoning effort'),permission=field('Permissions')
  await open()
  assert.equal(await provider.inputValue(),'')
  assert.equal(await provider.locator('option[value=""]').textContent(),'Machine default · Studio')
  assert.equal(await provider.locator('option[value=studio]').textContent(),'Studio · CLI')
  assert.match(await dialog.innerText(),/Studio · small · medium · Read only/)
  assert.equal(await provider.locator('option[value=other]').count(),0)
  if(await page.evaluate(()=>matchMedia('(pointer:fine)').matches)){
    await provider.click()
    const list=dialog.getByRole('listbox')
    await list.waitFor()
    assert.deepEqual(await list.getByRole('option').allTextContents(),['Machine default · Studio','Studio · CLI','Garden · Local'])
    await page.keyboard.press('Escape')
    assert(await provider.evaluate(field=>document.activeElement===field))
  }
  await apply.click()
  assert.deepEqual(await result(),{choice:null})
  await open()
  await provider.selectOption('studio')
  assert.doesNotMatch(await dialog.textContent(),/CLI only|About permissions|Full access/i)
  await model.selectOption('deep')
  assert.deepEqual(await effort.locator('option').allTextContents(),['Provider default','high','max'])
  await effort.selectOption('max')
  await permission.selectOption('confirm')
  const inherited={id:'studio',model:'deep',effort:'max',permission:'confirm'}
  await apply.click()
  assert.deepEqual(await result(),{choice:inherited})
  await open({choice:inherited,saved:{model:'deep',effort:'max'}})
  await apply.click()
  assert.deepEqual(await result(),{choice:inherited},'Pins can match current defaults')
  await open({inherited})
  assert.equal(await provider.inputValue(),'')
  assert.match(await dialog.innerText(),/Machine settings · Studio · deep · max · Ask first/)
  await provider.selectOption('studio')
  assert.equal(await model.inputValue(),'')
  await permission.selectOption('read')
  if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/workflow-ai-'+width+'.png'})
  assert(await dialog.evaluate(root=>root.scrollWidth===root.clientWidth && root.getBoundingClientRect().bottom<=innerHeight))
  assert.deepEqual(await dialog.evaluate(async root=>(await axe.run(root)).violations.map(v=>v.id)),[])
  await apply.click()
  const choice={id:'studio',permission:'read'}
  assert.deepEqual(await result(),{choice},'A phase replaces the machine choice as a whole')
  await open({choice,inherited})
  assert.equal(await permission.inputValue(),'read')
  await button('Use machine settings').click()
  assert.deepEqual(await result(),{choice:null})
  await open({choice:inherited})
  assert.equal(await model.inputValue(),'deep')
  assert.equal(await effort.inputValue(),'max')
  await provider.selectOption('garden:oak')
  await model.selectOption('garden:fern')
  await apply.click()
  assert.deepEqual(await result(),{choice:{id:'garden:fern'}})
  await open({choice:{id:'studio',permission:'gone'}})
  assert(await apply.isDisabled())
  assert.match(await dialog.innerText(),/unavailable.*Studio · small · medium · gone/)
  await permission.selectOption('read')
  assert(await apply.isEnabled())
  await page.keyboard.press('Escape')
  assert.equal(await result(),undefined)
  await open({choice:{id:'removed',model:'deep'}})
  assert(await apply.isDisabled())
  assert.match(await dialog.innerText(),/removed · deep/)
  await button('Machine default').click()
  assert.deepEqual(await result(),{choice:null})
  await page.evaluate(()=>{workflow.host='mac'})
  await open({phone:true})
  assert.match(await dialog.innerText(),/Studio on the coordinator.*Actions run on Personal phone/)
  await button('Cancel').click()
  await open({phone:true,choice:{id:'phone:ios'}})
  assert.match(await dialog.innerText(),/Luma will pause for review/)
  await button('Machine default').click()
  assert.deepEqual(await result(),{choice:null})
  await open({choice})
  await button('Try again').waitFor()
  assert(await provider.isHidden(),'Never offer the coordinator as a replacement')
  await button('Machine default').click()
  assert.deepEqual(await result(),{choice:null})
  await open()
  await button('Try again').waitFor()
  await page.evaluate(()=>{workflow.host='peer'})
  await button('Try again').click()
  await provider.waitFor()
  await button('Cancel').click()
  assert.equal(await result(),undefined)
  await open({delay:true})
  await dialog.getByRole('status',{name:'Checking providers'}).waitFor()
  assert(await page.evaluate(()=>{workflow.abort.abort();workflow.resume();return workflow.signal.aborted}))
  assert.equal(await result(),undefined)
  assert.equal(await dialog.count(),0)
  assert(await page.getByRole('dialog',{name:'Workflow editor'}).isVisible())
  assert(await page.evaluate(()=>workflow.requests.every(q=>q.op==='chatProviders' && q.target==='peer')))
}
async function panelCheck(page){
  await page.setViewportSize({width:320,height:690})
  await page.evaluate(async()=>{
    document.body.innerHTML='<div id="luma-agent"></div>'
    const {mountConductor}=await import('/conductor.js')
    const data=f.data={agent:{...f.context.agent,chatProviders:true},scope:'test',available:true,defaultTarget:'mac',
      devices:[{id:'mac',name:'This Mac',online:true},{id:'other-machine',name:'Studio',online:true},
        {id:'browser',name:'Web',platform:'web',online:true}]}
    window.SpeechRecognition=class{
      start(){window.mic=this;this.onstart()}
      abort(){window.mic=null}
    }
    f.speak=text=>mic.onresult({results:[Object.assign([{transcript:text}],{isFinal:true})]})
    f.sent=[]
    f.assistant=mountConductor({
      references:()=>[{kind:'Workflow',name:'Research',id:'r',text:'Gather sources.'},
        {kind:'Machine',name:'Studio',id:'other-machine',text:'Use Studio.'}],
      discover:async({target})=>({...f.catalog,host:target}),
      async submit(text,id,turn,options){
        if(f.reject) throw Error('Try that again.')
        f.sent.push({text,id,turn,options})
        return {chatId:'c',turnId:String(f.sent.length),receipt:{reply:'Done.'}}
      }
    })
    f.assistant.sync(data)
  })
  const panel=page.locator('#la-panel'),field=panel.getByRole('textbox')
  const target=panel.getByRole('combobox',{name:'Run on'})
  const chat=page.locator('.ar-chat-floating')
  const send=panel.getByRole('button',{name:'Send to Luma'})
  const more=panel.getByRole('button',{name:'More actions'})
  const extras=panel.getByRole('group',{name:'More actions'})
  const change=async id=>{
    await more.click()
    await panel.locator('.la-options').click()
    await chat.getByRole('combobox',{name:/Provider/}).selectOption(id)
    await chat.getByRole('button',{name:'Apply'}).click()
    assert(await extras.isHidden())
    assert(await panel.isVisible())
  }
  await page.click('.la-launch')
  assert.equal(await field.getAttribute('placeholder'),'Ask Luma…')
  assert(await extras.isHidden())
  assert.equal(await panel.locator('.la-tools button:visible').count(),2)
  await more.press('ArrowDown')
  assert.equal(await extras.locator('button:visible').count(),4)
  assert(await extras.locator('.la-steer').isHidden())
  assert(await extras.locator('.la-options').evaluate(el=>el===document.activeElement))
  await page.keyboard.press('End')
  assert(await extras.getByRole('button',{name:'Add reference'}).evaluate(el=>el===document.activeElement))
  if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/floating-actions.png'})
  await page.keyboard.press('Escape')
  assert(await extras.isHidden())
  assert(await more.evaluate(el=>el===document.activeElement))
  await more.tap()
  await extras.waitFor()
  await field.tap()
  assert(await extras.isHidden())
  assert(await panel.isVisible())
  if(process.env.LUMA_SHOTS) await page.screenshot({path:process.env.LUMA_SHOTS+'/floating-idle.png'})
  assert.equal(await target.locator('option').count(),2)
  await field.fill('Use @')
  await field.press('Escape')
  assert(await panel.isVisible())
  await field.fill('Use @Research')
  await field.press('Enter')
  await panel.locator('.lm-chip').waitFor()
  await field.pressSequentially('@Studio')
  await field.press('Enter')
  assert.equal(await target.inputValue(),'other-machine')
  await change('worker:a')
  await more.click()
  await panel.locator('.lm-draw').click()
  const drawing=page.locator('.dg-editor')
  await drawing.getByRole('button',{name:'Rectangle',exact:true}).click()
  await drawing.locator('.dg-surface').click()
  await drawing.getByRole('textbox',{name:'Label'}).fill('Draft sketch')
  await drawing.getByRole('button',{name:'Insert diagram'}).click()
  await panel.locator('.lm-chip').nth(2).waitFor()
  const chooser=page.waitForEvent('filechooser')
  await more.click()
  await panel.locator('.la-attach').click()
  await (await chooser).setFiles({name:'sample.md',mimeType:'text/markdown',buffer:Buffer.from('Draft copy')})
  const chip=panel.getByRole('button',{name:'Remove sample.md'})
  await chip.waitFor()
  if(process.env.LUMA_SHOTS)
    await page.screenshot({path:process.env.LUMA_SHOTS+'/floating-320.png'})
  assert(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && el.querySelector('.la-tools').clientHeight<=50))
  await page.evaluate(()=>{
    Object.defineProperty(visualViewport,'height',{configurable:true,value:340})
    visualViewport.dispatchEvent(new Event('resize'))
  })
  assert(await panel.evaluate(el=>el.getBoundingClientRect().bottom<=visualViewport.height &&
    el.getBoundingClientRect().top>=0))
  await page.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'))})
  const violations=await panel.evaluate(async root=>(await axe.run(root,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations.map(v=>[v.id,v.nodes.map(n=>n.target)]))
  assert.deepEqual(violations,[])
  await panel.locator('.la-start').click()
  await page.evaluate(()=>f.speak('Review this'))
  assert.match(await field.textContent(),/Review this/)
  await send.click()
  assert.equal(await page.evaluate(()=>f.sent.length),0)
  await panel.getByText(/choose the coordinator model/i).waitFor()
  await change('')
  await page.evaluate(()=>{f.reject=true})
  await send.click()
  await panel.getByText('Try that again.').waitFor()
  assert(await chip.isVisible())
  assert.equal(await panel.locator('.lm-chip').count(),3)
  await page.evaluate(()=>{f.reject=false})
  await send.click()
  await chip.waitFor({state:'hidden'})
  const first=await page.evaluate(()=>f.sent[0])
  assert.equal(first.options.target,'other-machine')
  assert.equal(first.options.agentChoice,undefined)
  assert.equal(first.options.attachments[0].text,'Draft copy')
  assert.match(first.text,/Gather sources\.[\s\S]*Use Studio\.[\s\S]*Draft sketch/)
  assert.equal(await field.inputValue(),'')
  // The local reply may arrive before the first session list refresh.
  assert(await panel.locator('.la-new').isHidden())
  await panel.locator('.la-chats').click()
  const chats=panel.locator('#la-list')
  await chats.locator('button.la-new:first-child').click()
  assert(await chats.isHidden())
  assert.equal(await target.inputValue(),'mac')
  await change('server:a')
  await field.fill('First')
  await send.click()
  await field.fill('Second')
  await send.click()
  const sent=await page.evaluate(()=>f.sent.slice(1))
  assert.equal(sent[1].id,'c')
  assert.equal(sent[1].turn,'2')
  assert.equal(sent[1].options.agentChoice.id,'server:a')
  assert.deepEqual(sent[1].options,sent[0].options)
  await field.fill('Private draft')
  await page.evaluate(()=>f.assistant.sync({...f.data,scope:'other'}))
  await page.click('.la-launch')
  assert.equal(await field.inputValue(),'')
  assert.equal(await panel.locator('.la-options[data-custom]').count(),0)
}
try{
  await check({width:1080,height:720,colorScheme:'light'})
  await check({portal:true,width:560,height:620,colorScheme:'dark'})
  await check({portal:true,width:320,height:640,colorScheme:'dark'})
  await check({floating:true,width:390,height:450,colorScheme:'light'})
  assert.deepEqual(errors,[])
  console.log('PASS Chat and workflow settings · provider, model, effort, permissions, keyboard, machine inheritance, phase overrides, revocation, stale discovery and touch layouts')
}finally{await browser.close()}

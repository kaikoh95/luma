import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {start} from './apple-fixture.js'
import {fixture} from './cloud-fixture.js'
import {desktopEnvironment,openBrowserWindow} from '../hub/browser-window.js'
import {canOpenWindow,installedBrowser} from '../hub/agent-browser.js'

// Use the production window, bindings, checks, agent loop and handoff API.
// Only the model, browser display and network responses are fixtures.
const site='https://example.com'
const body='<h1>Plant journal</h1><label>Plant <input id="plant"></label>'+
  '<button onclick="document.querySelector(\'h1\').textContent=\'Saved locally\'">Save entry</button>'+
  '<button onclick="document.querySelector(\'h1\').textContent=\'Changed by person\'">Change heading</button>'
const gate='<h1>Sign in</h1><form><label>Password <input type=password></label></form><p>Private screen marker</p>'
const command=(op,args={})=>({tool:'liveBrowser',input:JSON.stringify({op,...args}),answer:''})
const open=command('open',{url:site+'/'})
const finish={tool:'finish',input:'{}',answer:'Task reviewed.'}
const last=prompt=>JSON.parse(JSON.parse(prompt.observations.split('\n').at(-1)).result)
const ref=(prompt,label)=>last(prompt).controls.find(c=>c.label===label).ref
async function setup(t,decide,{background=false,display=true}={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-tab-'))
  const prompts=[],pages=[],requests=[]
  let instance
  async function launch(options){
    assert.equal(options.headless,background)
    if(background) assert(!options.env.DISPLAY && !options.env.WAYLAND_DISPLAY)
    assert.equal(options.chromiumSandbox,true)
    instance=await chromium.launch({...options,headless:true})
    const create=instance.newContext.bind(instance)
    instance.newContext=async settings=>{
      const context=await create(settings)
      const makePage=context.newPage.bind(context)
      context.newPage=async()=>{
        const page=await makePage()
        // This test never visits a real sign-in or contacts a website.
        await page.route('**/*',route=>{
          const url=new URL(route.request().url())
          requests.push(url.pathname)
          return route.fulfill({contentType:'text/html',body:url.pathname==='/step'?gate:body})
        })
        pages.push(page)
        return page
      }
      return context
    }
    return instance
  }
  const browser={detect:()=>installedBrowser()||chromium.executablePath(),canOpenWindow:()=>display,
    live:(path,signal,mode)=>openBrowserWindow(path,signal,launch,mode)}
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],hostPlatform:'macos',sample:()=>({cores:4}),
    catalog:{apps:[],browsers:[]},providerKey:null,providerFetch:async()=>Response.json({models:[]}),
    think:async(input,args)=>{
      if(args[0]==='--check') return {available:true}
      const prompt=JSON.parse(input.text)
      prompts.push(prompt)
      return await decide(prompt,prompts.length)||finish
    },agentOptions:{browser,scanCLI:async()=>[],scanApps:async()=>[],scanWorkers:async()=>[]}})
  t.after(async()=>{app.close();await instance?.close();rmSync(dir,{recursive:true,force:true})})
  const {hub}=app
  const settings=await hub.agent.handle('mac',{op:'set',enabled:true,provider:'current',consent:true})
  assert.ok(settings.interactive.includes('liveBrowser'))
  const ids={turnId:randomUUID(),chatId:randomUUID()}
  const handle=(op,opts)=>hub.sessions.handle('mac',{...ids,op,...opts})
  async function pending(kind){
    for(let i=0;i<1000;i++){
      const {session,result}=handle('status')
      const h=session.agent?.handoff
      if(kind==='control' && session.agent?.browserControl) return session.agent.browserControl
      if(h?.kind===kind) return h
      if(result || session.state==='failed') assert.fail('Ended before '+kind+' with '+(result?.reply||session.detail))
      await delay(10)
    }
    assert.fail('No '+kind+' request')
  }
  const run=()=>hub.sessions.ask('mac',{...ids,agent:true,target:'mac',text:'Open Luma live browser and fill in the plant journal'})
  const act=(h,decision,more)=>handle('respond',{handoffId:h.id,decision,
    ...(!background && h.canOpenWindow && decision==='approve'?{browserMode:'visible'}:{}),...more})
  const saved=()=>readFileSync(hub.file,'utf8')
  return {run,pending,act,pages,requests,handle,prompts,saved,ids,hub,connected:()=>!!instance?.isConnected()}
}

test('live site actions are reviewed, replaced by human input and verified in the same task tab',async t=>{
  const f=await setup(t,(p,n)=>{
    if(n===1) return open
    if(n===2) return command('fill',{ref:ref(p,'Plant'),value:'Tulip',
      impact:'Changes the plant field',alternative:'Leave it blank'})
    if(n===3||n===4) return command('click',{ref:ref(p,'Save entry')})
  })
  const done=f.run()
  const entry=await f.pending('approval')
  assert.equal(entry.liveTab,undefined)
  assert.throws(()=>f.act(entry,'takeover'),{status:400})
  assert.equal(f.pages.length,0)
  f.act(entry,'approve')
  const fill=await f.pending('approval')
  assert.equal(fill.liveTab,'b1')
  assert.match(fill.action,/Plant.*Tulip/)
  assert.equal(fill.impact,'Changes the plant field')
  assert.equal(fill.alternative,'Leave it blank')
  const [page]=f.pages
  assert.equal(await page.locator('#plant').inputValue(),'')
  f.act(fill,'approve')
  const click=await f.pending('approval')
  assert.equal(await page.locator('#plant').inputValue(),'Tulip')
  assert.match(click.action,/Save entry/)
  assert.throws(()=>f.act(click,'takeover',{answer:'wrong'}),{status:400})
  f.act(click,'takeover')
  const back=await f.pending('browser')
  assert.equal(back.liveTab,'b1')
  assert.equal(back.website,undefined)
  assert.throws(()=>f.act(click,'approve'),{status:409})
  assert.equal(await page.locator('h1').innerText(),'Plant journal')
  await page.getByText('Change heading').click()
  assert.equal(f.prompts.length,3)
  f.act(back,'continue')
  const again=await f.pending('approval')
  assert.match(last(f.prompts.at(-1)).text,/Changed by person/)
  assert.notEqual(again.id,click.id)
  f.act(again,'approve')
  const final=await done
  assert.equal(final.session.state,'complete',final.reply)
  assert.equal(f.pages.length,1)
  assert.match(last(f.prompts.at(-1)).text,/Saved locally/)
  assert.equal(f.connected(),false)
  assert.doesNotMatch(f.saved(),/Changed by person|Tulip|Save entry|Saved locally|browserControl|example\.com/)
  assert.ok(f.prompts.slice(1).every(p=>p.interactive.length===1 && p.interactive[0][0]==='liveBrowser' &&
    !p.availableTools.some(([name])=>name==='machines.act')))
})

test('private site steps suspend content, require a safe return and discard early handbacks',async t=>{
  const f=await setup(t,(_,n)=>n===1?command('open',{url:site+'/step'}):finish)
  const done=f.run()
  f.act(await f.pending('approval'),'approve')
  const handoff=await f.pending('browser')
  const [page]=f.pages
  assert.equal(f.prompts.length,1)
  f.act(handoff,'continue')
  const retry=await f.pending('browser')
  assert.notEqual(retry.id,handoff.id)
  assert.match(retry.message,/Handback received.*still paused.*Return to a regular page/)
  assert.equal(f.prompts.length,1)
  await page.goto(site+'/journal')
  f.act(retry,'continue')
  assert.equal((await done).session.state,'complete')
  assert.match(last(f.prompts[1]).text,/Plant journal/)
  assert.doesNotMatch(JSON.stringify(f.prompts)+f.saved(),/Private screen marker|Password/)
  assert.deepEqual(f.requests,['/step','/journal'])
})

test('a proactive takeover immediately pauses the tab and discards the pending model decision',async t=>{
  const gate=Promise.withResolvers()
  t.after(()=>gate.resolve(finish))
  const f=await setup(t,(_,n)=>n===1?open:n===2?gate.promise:finish)
  const done=f.run()
  f.act(await f.pending('approval'),'approve')
  const offer=await f.pending('control')
  assert.equal(offer.tab,'b1')
  assert.equal(offer.canPreview,undefined)
  await assert.rejects(f.handle('browserPreview',{handoffId:offer.id}),{status:409})
  assert.throws(()=>f.act(offer,'takeover',{answer:'extra'}),{status:400})
  f.act(offer,'takeover')
  const back=await f.pending('browser')
  assert.throws(()=>f.act(offer,'takeover'),{status:409})
  await f.pages[0].getByText('Change heading').click()
  gate.resolve(command('close',{tab:'b1'}))
  f.act(back,'continue')
  const completed=await done
  assert.equal(completed.session.state,'complete',completed.reply)
  assert.equal(f.prompts.length,3)
  assert.match(last(f.prompts[2]).text,/Changed by person/)
  assert.equal(completed.session.agent.browserControl,undefined)
})

test('closing a live tab retires the pending review, and Stop closes the whole browser',async t=>{
  for(const stop of [false,true]){
    const f=await setup(t,(p,n)=>n===1?open:command('click',{ref:ref(p,'Save entry')}))
    const done=f.run()
    f.act(await f.pending('approval'),'approve')
    const pending=await f.pending('approval')
    if(stop) f.handle('stop')
    else await f.pages[0].close()
    const result=await done
    assert.ok(['failed','stopped'].includes(result.session.state))
    assert.throws(()=>f.act(pending,'approve'),{status:409})
    assert.equal(f.connected(),false)
  }
})

test('each live site has its own context, switching re-inspects and a different origin stays private',async t=>{
  const f=await setup(t,(_,n)=>[
    open,command('open',{url:'https://example.org/'}),command('tabs'),
    command('switch',{tab:'b1'}),command('handoff'),command('close',{tab:'b2'})
  ][n-1])
  const done=f.run()
  f.act(await f.pending('approval'),'approve')
  const second=await f.pending('approval')
  assert.equal(second.origin,'https://example.org')
  f.act(second,'approve')
  const wait=await f.pending('browser')
  assert.equal(wait.liveTab,'b1')
  const [a,b]=f.pages
  assert.notEqual(a.context(),b.context())
  assert.deepEqual(last(f.prompts[3]).tabs.map(t=>t.tab),['b1','b2'])
  assert.notEqual(ref(f.prompts[1],'Save entry'),ref(f.prompts[4],'Save entry'))
  await a.goto('https://example.org/person')
  f.act(wait,'continue')
  const retry=await f.pending('browser')
  assert.equal(retry.origin,site)
  assert.equal(f.prompts.length,5)
  await a.goto(site+'/done')
  f.act(retry,'continue')
  const res=await done
  assert.equal(res.session.state,'complete',res.reply)
  assert.deepEqual(last(f.prompts.at(-1)).tabs,[{tab:'b1',site}])
  assert(a.isClosed() && b.isClosed())
})

test('display-less Linux still detects Chromium and headless children do not inherit display or provider access',()=>{
  const env={HOME:'/fixture',LANG:'en',DISPLAY:':0',WAYLAND_DISPLAY:'display',DBUS_SESSION_BUS_ADDRESS:'bus',API_TOKEN:'private'}
  assert.equal(installedBrowser('linux',{},path=>path==='/usr/bin/chromium'),'/usr/bin/chromium')
  assert.equal(canOpenWindow('linux',{}),false)
  assert.equal(canOpenWindow('linux',env),true)
  assert.deepEqual(desktopEnvironment(env,'background'),{HOME:'/fixture',LANG:'en'})
})

const background={background:true,display:false}
async function review(t){
  const f=await setup(t,(p,n)=>n===1?open:n===2?command('click',{ref:ref(p,'Save entry')}):finish,background)
  const done=f.run()
  const entry=await f.pending('approval')
  assert.equal(entry.browserMode,'background')
  assert.equal(entry.canOpenWindow,false)
  assert.throws(()=>f.act(entry,'approve',{browserMode:'visible'}),{status:400})
  const preview=(id=entry.id)=>f.handle('browserPreview',{handoffId:id})
  await assert.rejects(preview(),{status:409})
  f.act(entry,'approve')
  const h=await f.pending('approval')
  assert.equal(h.liveTab,'b1')
  assert.equal(h.browserMode,'background')
  assert.equal(h.canPreview,true)
  const [page]=f.pages
  assert.deepEqual(page.viewportSize(),{width:1280,height:800})
  const read=()=>preview(h.id)
  const click=({previewId,preview})=>f.act(h,'click',{previewId,controlId:preview.controls.find(c=>c.label==='Change heading').controlId})
  return {...f,h,read,click,done,page}
}

test('a background action has an exact, one-use public layout, allowing a different ordinary click',async t=>{
  const f=await review(t)
  await f.page.locator('input').fill('PRIVATE FIELD')
  const earlier=await f.read(),current=await f.read()
  assert.equal(current.handoffId,f.h.id)
  assert.equal(current.liveTab,'b1')
  assert.notEqual(current.previewId,earlier.previewId)
  assert.ok(current.preview.frame?.startsWith('/9j/'))
  assert.doesNotMatch(JSON.stringify(current),/PRIVATE FIELD|https:|value|"ref"|manualRef|image|base64/)
  const {controls}=current.preview
  assert.equal(controls.length,3)
  for(const c of controls){
    assert(c.x>=0 && c.y>=0 && c.width>0 && c.height>0 && c.x+c.width<=1 && c.y+c.height<=1)
    assert.equal(c.target,c.label==='Save entry')
    assert.equal(!!c.controlId,c.label==='Change heading')
  }
  assert.throws(()=>f.click(earlier),{status:409})
  assert.throws(()=>f.act(f.h,'click',{previewId:current.previewId,controlId:randomUUID()}),{status:409})
  assert.throws(()=>f.act(f.h,'approve',{browserMode:'visible'}),{status:400})
  const guess={op:'browserPreview',...f.ids,handoffId:f.h.id}
  const other=f.hub.pair({name:'Other device',platform:'windows',code:f.hub.createInvite().code,capabilities:['note']}).deviceId
  assert.throws(()=>f.hub.sessions.handle(other,guess),{status:404})
  assert.throws(()=>f.handle('browserPreview',{handoffId:f.h.id,extra:true}),{status:400})
  assert.doesNotMatch(JSON.stringify(f.hub.state('mac').chatSessions)+f.saved(),/PRIVATE FIELD|Plant journal|Change heading|Save entry|previewId|controlId/)
  f.click(current)
  assert.throws(()=>f.click(current),{status:409})
  await assert.rejects(f.read(),{status:409})
  const final=await f.done
  assert.equal(final.session.state,'complete',final.reply)
  assert.equal(final.session.agent.steps.at(-1).title,'Your button choice')
  assert.match(last(f.prompts[2]).text,/Changed by person/)
  assert.match(last(f.prompts[2]).ownerChoice,/replaced/)
  assert.doesNotMatch(JSON.stringify(f.prompts),/Saved locally|PRIVATE FIELD/)
  assert.equal(f.connected(),false)
})

test('a changed or private document retires a preview and cannot dispatch the replacement click',async t=>{
  for(const scenario of ['private','changed']){
    const f=await review(t),snapshot=await f.read()
    if(scenario==='private'){
      await f.page.goto(site+'/step')
      await assert.rejects(f.read(),{status:409})
      assert.throws(()=>f.click(snapshot),{status:409})
      f.handle('stop')
    }else{
      await f.page.getByText('Change heading').evaluate(node=>node.replaceWith(node.cloneNode(true)))
      f.click(snapshot)
      const check=await f.pending('browser')
      assert.match(check.message,/skipped/)
      assert.equal(check.canControl,true)
      assert.equal(await f.page.locator('h1').textContent(),'Plant journal')
      f.handle('stop')
    }
    const final=await f.done
    assert.equal(final.session.state,'stopped')
    assert.doesNotMatch(JSON.stringify(f.prompts)+f.saved(),/Private screen marker|Changed by person|Saved locally/)
    assert.equal(f.connected(),false)
  }
})

test('approval after a target replacement shows the current tab and never replays the proposed action',async t=>{
  const f=await review(t)
  await f.page.getByText('Save entry').evaluate(node=>node.replaceWith(node.cloneNode(true)))
  await assert.rejects(f.read(),{status:409})
  f.act(f.h,'approve')
  const check=await f.pending('browser')
  assert.equal(check.canControl,true)
  assert.match(check.message,/skipped/)
  assert.equal(await f.page.locator('h1').textContent(),'Plant journal')
  assert.throws(()=>f.act(f.h,'approve'),{status:409})
  f.act(check,'continue')
  assert.equal((await f.done).session.state,'complete')
  assert.match(last(f.prompts[2]).actionStatus,/did not run/)
  assert.doesNotMatch(JSON.stringify(f.prompts),/Saved locally/)
  assert.deepEqual(f.requests,['/'])
})

test('an unrelated change during review leaves the exact action available once',async t=>{
  const f=await review(t)
  await f.page.locator('h1').evaluate(node=>node.textContent='Garden list')
  const {preview}=await f.read()
  assert.ok(preview.frame?.startsWith('/9j/'))
  assert.match(preview.text,/Garden list/)
  assert.deepEqual(preview.controls.map(c=>[c.label,c.target]),[['Save entry',true]])
  f.act(f.h,'approve')
  assert.equal((await f.done).session.state,'complete')
  assert.match(last(f.prompts[2]).text,/Saved locally/)
  assert.equal(f.prompts.length,3)
})

test('private background transition offers only a fresh landing page, never exports state or retries',async t=>{
  const f=await setup(t,(_,n)=>n===1?command('open',{url:site+'/step'}):finish,background)
  const done=f.run()
  f.act(await f.pending('approval'),'approve')
  const h=await f.pending('browser')
  assert.equal(h.browserMode,'background')
  assert.equal(h.liveTab,undefined)
  assert.equal(h.canRequestScreen,undefined)
  assert.equal(h.website,site+'/step')
  assert.equal(f.prompts.length,1)
  await assert.rejects(f.handle('browserPreview',{handoffId:h.id}),{status:409})
  f.act(h,'continue')
  assert.equal((await done).session.state,'complete')
  assert.deepEqual(f.requests,['/step'])
  assert.match(last(f.prompts[1]).handoff,/No action/)
  assert.doesNotMatch(JSON.stringify(f.prompts)+f.saved(),/Private screen marker|password|Password/)
  assert.equal(f.connected(),false)
})

test('the owner controls the same public tab, retires the proposal and hands back a fresh view',async t=>{
  const f=await review(t)
  const snapshot=await f.read()
  assert.equal(f.h.canControl,true)
  f.act(f.h,'takeover')
  const h=await f.pending('browser')
  assert.equal(h.liveTab,'b1')
  assert.equal(h.website,undefined)
  assert.equal(h.canControl,true)
  assert.equal(h.browserMode,'background')
  assert.equal(h.canPreview,undefined)
  assert.throws(()=>f.click(snapshot),{status:409})
  const surface=input=>f.handle('browserSurface',{handoffId:h.id,input})
  const first=await surface({op:'inspect'})
  assert.equal(first.liveTab,'b1')
  assert.ok(first.view.frame?.startsWith('/9j/'))
  assert.equal(first.view.controls.some(c=>c.label==='Save entry'),false)
  const plant=first.view.controls.find(c=>c.label==='Plant')
  const fill={op:'fill',ref:plant.ref,viewId:first.viewId,value:'Orchid'}
  const next=await surface(fill)
  assert.equal(await f.page.locator('#plant').inputValue(),'Orchid')
  assert.doesNotMatch(JSON.stringify(next),/Orchid/)
  await assert.rejects(surface(fill),{status:409})
  const change=next.view.controls.find(c=>c.label==='Change heading')
  const after=await surface({op:'click',ref:change.ref,viewId:next.viewId})
  assert.match(after.view.text,/Changed by person/)
  assert.equal(f.prompts.length,2)
  assert.equal(f.pages.length,1)
  assert.deepEqual(f.requests,['/'])
  f.act(h,'continue')
  await assert.rejects(surface({op:'inspect'}),{status:409})
  assert.equal((await f.done).session.state,'complete')
  assert.match(last(f.prompts[2]).handoff,/may have acted/)
  assert.match(last(f.prompts[2]).text,/Changed by person/)
  assert.doesNotMatch(JSON.stringify(f.prompts)+f.saved(),/Orchid|Saved locally/)
  assert.ok(!(JSON.stringify(f.prompts)+f.saved()).includes(first.view.frame))
  assert.equal(f.connected(),false)
})

test('the owner sees a frame only during this planning interval without consuming the agent’s control',async t=>{
  const wait=Promise.withResolvers()
  t.after(()=>wait.resolve(finish))
  const f=await setup(t,(_,n)=>n===1?open:n===2?wait.promise:finish,background)
  const done=f.run()
  f.act(await f.pending('approval'),'approve')
  const offer=await f.pending('control')
  assert.equal(offer.canPreview,true)
  const read=()=>f.handle('browserPreview',{handoffId:offer.id})
  await assert.rejects(f.handle('browserPreview',{handoffId:randomUUID()}),{status:409})
  await assert.rejects(f.handle('browserSurface',{handoffId:offer.id,input:{op:'inspect'}}),{status:409})
  const first=await read()
  assert.deepEqual(first,{handoffId:offer.id,liveTab:'b1',preview:{frame:first.preview.frame}})
  assert.ok(first.preview.frame?.startsWith('/9j/'))
  const [page]=f.pages
  await page.locator('#plant').fill('Private field')
  await page.locator('#plant').blur()
  assert.deepEqual(await read(),first)
  assert.equal(f.prompts.length,2)
  wait.resolve(command('click',{ref:ref(f.prompts[1],'Save entry')}))
  const review=await f.pending('approval')
  await assert.rejects(read(),{status:409})
  assert.match(review.action,/Save entry/)
  f.act(review,'approve')
  assert.equal((await done).session.state,'complete')
  assert.match(last(f.prompts.at(-1)).text,/Saved locally/)
  const kept=JSON.stringify([f.prompts,f.hub.data])+f.saved()
  assert.ok(!kept.includes(first.preview.frame))
  assert.doesNotMatch(kept,/Private field/)
})

test('a planning frame cannot survive a private page transition or takeover during capture',async t=>{
  const wait=Promise.withResolvers(),started=Promise.withResolvers(),release=Promise.withResolvers()
  t.after(()=>{wait.resolve(finish);release.resolve()})
  const f=await setup(t,(_,n)=>n===1?open:n===2?wait.promise:finish,background)
  const done=f.run()
  f.act(await f.pending('approval'),'approve')
  const offer=await f.pending('control'),[page]=f.pages
  const read=()=>f.handle('browserPreview',{handoffId:offer.id})
  await page.setContent(gate)
  await assert.rejects(read(),{status:409})
  await page.setContent(body)
  const capture=page.screenshot.bind(page)
  page.screenshot=async options=>{
    const frame=await capture(options)
    started.resolve()
    await release.promise
    return frame
  }
  const pending=assert.rejects(read(),{status:409})
  await started.promise
  await assert.rejects(read(),{status:409})
  f.act(offer,'takeover')
  await f.pending('browser')
  release.resolve()
  await pending
  await assert.rejects(read(),{status:409})
  f.handle('stop')
  wait.resolve(finish)
  assert.equal((await done).session.state,'stopped')
})

test('a proactive background takeover scrolls the same tab and Stop retires every owner control',async t=>{
  const wait=Promise.withResolvers()
  t.after(()=>wait.resolve(finish))
  const f=await setup(t,(_,n)=>n===1?open:n===2?wait.promise:finish,background)
  const done=f.run()
  f.act(await f.pending('approval'),'approve')
  const offer=await f.pending('control')
  assert.equal(offer.canControl,true)
  f.act(offer,'takeover')
  const h=await f.pending('browser')
  const [page]=f.pages
  await page.evaluate(()=>{
    document.body.style.height='2100px'
    const el=document.createElement('button')
    el.style.cssText='position:absolute;top:1050px;left:20px'
    el.textContent='More plants'
    document.body.append(el)
  })
  const surface=input=>f.handle('browserSurface',{handoffId:h.id,input})
  const top=await surface({op:'inspect'})
  assert.doesNotMatch(top.view.text,/More plants/)
  const lower=await surface({op:'scroll',direction:'down',viewId:top.viewId})
  assert.match(lower.view.text,/More plants/)
  assert.equal(lower.view.controls.find(c=>c.label==='More plants').op,'click')
  const back=await surface({op:'scroll',direction:'up',viewId:lower.viewId})
  assert.match(back.view.text,/Plant journal/)
  assert.equal(f.prompts.length,2)
  f.handle('stop')
  wait.resolve(finish)
  await assert.rejects(surface({op:'inspect'}),{status:409})
  assert.equal((await done).session.state,'stopped')
  assert.equal(f.connected(),false)
  assert.equal(f.pages.length,1)
})

test('a private step reached during owner control returns only the separate review',async t=>{
  const f=await review(t)
  f.act(f.h,'takeover')
  const h=await f.pending('browser')
  const surface=()=>f.handle('browserSurface',{handoffId:h.id,input:{op:'inspect'}})
  await surface()
  await f.page.setContent(gate)
  assert.deepEqual((await surface()).view,{private:true,text:'',controls:[]})
  f.act(h,'continue')
  const personal=await f.pending('browser')
  assert.equal(personal.website,site+'/')
  assert.equal(personal.canControl,undefined)
  assert.equal(personal.liveTab,undefined)
  assert.equal(f.prompts.length,2)
  f.act(personal,'continue')
  await f.done
  assert.doesNotMatch(JSON.stringify(f.prompts)+f.saved(),/Private screen marker|Password/)
  assert.equal(f.connected(),false)
})

test('encrypted portal previews are scoped to the requesting workspace, expire and require a fresh owner choice',async t=>{
  const f=await fixture()
  const {hub}=f,prompts=[]
  const siteOwner=await f.pair('owner','web','Private workspace')
  const another=await f.pair('owner','web','Another workspace')
  let instance
  t.after(async()=>{await instance?.close();f.close()})
  hub.sessions.grace=1
  hub.ai.agentModel=()=>({enabled:true,provider:'ollama',local:true,name:'Fixture'})
  hub.ai.agentCompletion=async(provider,prompt)=>{
    const parsed=JSON.parse(prompt.user)
    prompts.push(parsed)
    const decision=prompts.length===1?open:
      prompts.length===2?command('click',{ref:ref(parsed,'Save entry')}):finish
    return {text:JSON.stringify(decision)}
  }
  hub.agent.browser={detect:()=>installedBrowser()||chromium.executablePath(),canOpenWindow:()=>false,
    live:(path,signal,mode)=>openBrowserWindow(path,signal,async options=>{
      assert.equal(options.headless,true)
      instance=await chromium.launch(options)
      const make=instance.newContext.bind(instance)
      instance.newContext=async settings=>{
        const context=await make(settings),startPage=context.newPage.bind(context)
        context.newPage=async()=>{
          const page=await startPage()
          await page.route('**/*',route=>route.fulfill({body,contentType:'text/html'}))
          return page
        }
        return context
      }
      return instance
    },mode)}
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  const send=data=>siteOwner.call('sessions',{...turn,...data})
  const wait=async ready=>{
    for(let i=0;i<350;i++){
      const status=await send({op:'status'})
      if(ready(status)) return status
      if(status.result) assert.fail('Unexpected browser result '+status.result.reply)
      await delay(20)
    }
    assert.fail('No synthetic browser approval')
  }
  await siteOwner.call('ask',{...turn,agent:true,modelFirst:true,background:true,target:'mac',text:'Review the journal'})
  const initial=(await wait(s=>s.session.agent?.handoff)).session.agent.handoff
  await send({op:'respond',decision:'approve',handoffId:initial.id})
  const h=(await wait(s=>s.session.agent?.handoff?.canPreview)).session.agent.handoff
  const request={op:'browserPreview',handoffId:h.id}
  await assert.rejects(another.call('sessions',{...turn,...request}),{status:404})
  const choice=async()=>{
    const {previewId,preview}=await send(request)
    assert.match(preview.text,/Plant journal/)
    return {op:'respond',handoffId:h.id,decision:'click',previewId,
      controlId:preview.controls.find(c=>c.label==='Change heading').controlId}
  }
  const old=await choice()
  const expired=performance.now()+31000
  const timer=t.mock.method(performance,'now',()=>expired)
  try{assert.throws(()=>hub.sessions.handle(siteOwner.id,{...turn,...old}),{status:409})}
  finally{timer.mock.restore()}
  await send(await choice())
  assert.equal((await wait(s=>s.result)).session.state,'complete')
  assert.match(last(prompts.at(-1)).text,/Changed by person/)
  assert.doesNotMatch(JSON.stringify(f.wire)+readFileSync(hub.file,'utf8'),
    /Plant journal|Save entry|Change heading|Changed by person|controlId|previewId/)
})

test('paused owner navigation stays in one public tab and keeps address details out of chat',async t=>{
  const f=await review(t)
  f.act(f.h,'takeover')
  const h=await f.pending('browser')
  const surface=input=>f.handle('browserSurface',{handoffId:h.id,input})
  const first=await surface({op:'inspect'})
  assert.equal(first.view.navigation.address,site+'/')
  for(const url of ['https://example.org/','file:///bad','https://example.com/login'])
    await assert.rejects(surface({op:'navigate',viewId:first.viewId,url}),{status:400})
  const next=await surface({op:'navigate',viewId:first.viewId,url:site+'/journal?q=violet'})
  assert.equal(next.view.navigation.address,site+'/journal')
  assert.equal(next.view.navigation.back,true)
  assert.doesNotMatch(JSON.stringify(next),/violet/)
  await assert.rejects(surface({op:'history',viewId:first.viewId,direction:'back'}),{status:409})
  const back=await surface({op:'history',viewId:next.viewId,direction:'back'})
  assert.equal(back.view.navigation.address,site+'/')
  assert.equal(back.view.navigation.forward,true)
  const forward=await surface({op:'history',viewId:back.viewId,direction:'forward'})
  assert.equal(forward.view.navigation.address,site+'/journal')
  assert.equal(f.pages.length,1)
  f.act(h,'continue')
  assert.equal((await f.done).session.state,'complete')
  assert.doesNotMatch(JSON.stringify(f.prompts)+f.saved(),/violet/)
})

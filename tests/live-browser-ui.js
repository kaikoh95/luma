import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import {start} from './apple-fixture.js'
import {openBrowserWindow} from '../hub/browser-window.js'
import {installedBrowser} from '../hub/agent-browser.js'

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
async function setup(t,decide){
  const dir=mkdtempSync(join(tmpdir(),'luma-tab-'))
  const prompts=[],pages=[],requests=[]
  let instance
  async function launch(options){
    assert.equal(options.headless,false)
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
  const browser={detect:()=>installedBrowser()||chromium.executablePath(),live:(path,signal)=>openBrowserWindow(path,signal,launch)}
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
  const act=(h,decision,more)=>handle('respond',{handoffId:h.id,decision,...more})
  const saved=()=>readFileSync(hub.file,'utf8')
  return {run,pending,act,pages,requests,handle,prompts,saved,connected:()=>!!instance?.isConnected()}
}

test('live site actions are reviewed, replaced by human input and verified in the same task tab',async t=>{
  const f=await setup(t,(p,n)=>{
    if(n===1) return open
    if(n===2) return command('fill',{ref:ref(p,'Plant'),value:'Tulip'})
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

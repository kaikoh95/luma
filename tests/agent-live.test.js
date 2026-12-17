import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {start} from './apple-fixture.js'
import {Problem} from '../hub/core.js'

const call=(tool,input={})=>({tool,input:JSON.stringify(input),answer:''})
const finish={tool:'finish',input:'{}',answer:'Completed the fixture.'}
const url='https://example.com/guide'
const browse=(op,extra={})=>call('browser',{op,...extra})
const open=browse('open',{url})
async function setup(t,decisions){
  const dir=mkdtempSync(join(tmpdir(),'luma-live-')),prompts=[],actions=[],visits=[]
  const browser={operations:[],detect:()=>'/fixture',fetch:async u=>{visits.push(u.href);return 'Synthetic content'},windows:0,
    modes:[],async open(_path,_signal,_initialTab,mode){
      this.modes.push(mode)
      this.windows++
      const operations=this.operations
      return {check:()=>{},async show(){},close:()=>{this.windows--},async select(id){operations.push('select '+id)},
        async closeTab(id){operations.push('close '+id)},
        async render(address,html,id){
          operations.push('render '+id)
          return {title:'Synthetic article '+address.pathname,
            text:'Marker headline '+'🐚'.repeat(630)+' Article ending',links:[{label:'Article two',url:new URL('/more',url)}]}
        }}
    }}
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],hostPlatform:'macos',sample:()=>({cores:4}),
    catalog:{apps:['Calendar'],browsers:['Safari']},providerKey:null,providerFetch:async()=>Response.json({models:[]}),
    think:async(input,args)=>{
      if(args[0]==='--check') return {available:true}
      prompts.push(JSON.parse(input.text))
      return decisions[prompts.length-1]||finish
    },
    execute:async input=>{actions.push(input);return {ok:true,result:'Opened in the fixture'}},
    agentOptions:{browser,receiptTimeout:1800,scanCLI:async()=>[],scanApps:async()=>[],scanWorkers:async()=>[]}})
  const {hub}=app,{agent,sessions}=hub
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const settings=await agent.handle('mac',{op:'set',enabled:true,provider:'current',consent:true})
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  const handle=(op,data={})=>sessions.handle('mac',{...turn,op,...data})
  const run=(text='Help prepare a briefing',extra={},job)=>sessions.ask('mac',{...turn,agent:true,target:'mac',text,...extra},job)
  const prompt=async kind=>{
    for(let n=0;n<250;n++){
      const {session,result}=handle('status')
      const item=session.agent?.handoff
      if(item?.kind===kind) return item
      if(result) assert.fail('Finished before '+kind+' request: '+result.reply)
      await delay(8)
    }
    assert.fail('Expected '+kind)
  }
  const respond=(item,decision,answer)=>handle('respond',{handoffId:item.id,decision,...(answer?{answer}:{})})
  const disk=()=>readFileSync(hub.file,'utf8')
  return {browser,settings,run,handle,prompt,respond,hub,turn,prompts,visits,actions,disk}
}

test('live follow-up resumes the same model turn without storing prompt or raw answer',async t=>{
  const f=await setup(t,[call('askUser',{question:'Choose a marker colour?'})])
  const result=f.run()
  const item=await f.prompt('question')
  assert.equal(item.message,'Choose a marker colour?')
  assert.deepEqual(f.settings.interactive,['askUser','computer','browser'])
  assert(f.prompts[0].interactive.some(([id])=>id==='askUser'))
  assert.throws(()=>f.respond(item,'answer','Verification code 778812'),{status:400})
  f.respond(item,'answer','Celadon fixture')
  const final=await result
  assert.equal(final.session.turnId,f.turn.turnId)
  assert.equal(final.session.state,'complete')
  assert.match(f.prompts[1].observations,/Celadon fixture/)
  assert.doesNotMatch(f.disk()+JSON.stringify(final),/Celadon fixture|marker colour/)
  assert.equal(f.prompts.length,2)
})

test('a declined page never launches or sends a request, and cannot be retried by the model',async t=>{
  const f=await setup(t,[open,open])
  const result=f.run()
  const item=await f.prompt('approval')
  assert.equal(item.origin,'https://example.com')
  assert(item.action.includes(url))
  assert.equal(f.browser.windows,0)
  f.respond(item,'decline')
  assert.match((await result).reply,/declined/)
  assert.equal(f.browser.windows,0)
  assert.deepEqual(f.visits,[])
  assert.equal(f.prompts.length,1)
})

test('public reader follows current references only, paginates Unicode, waits and closes',async t=>{
  const f=await setup(t,[open,browse('read',{offset:700}),browse('links'),browse('follow',{ref:'p1-1'}),
    browse('follow',{ref:'p1-1'}),browse('handoff')])
  const result=f.run('Open https://example.com/guide and summarize the article')
  f.respond(await f.prompt('approval'),'approve')
  const review=await f.prompt('browser')
  assert.equal(f.browser.windows,1)
  assert.deepEqual(f.visits,[url,'https://example.com/more'])
  assert.match(f.prompts[1].observations,/Marker headline/)
  assert.match(f.prompts[2].observations,/Article ending/)
  assert.match(f.prompts[3].observations,/p1-1 Article two/)
  assert.match(f.prompts[5].observations,/exact reference/)
  assert(!f.prompts[1].availableTools.some(([id])=>id==='machines.act'))
  assert(!f.prompts[1].interactive.some(([id])=>id==='askUser'))
  f.respond(review,'continue')
  const final=await result
  assert.equal(final.session.state,'complete')
  assert.equal(f.browser.windows,0)
  assert.doesNotMatch(f.disk()+JSON.stringify(final),/Marker headline|Article ending|Article two/)
  assert.deepEqual(f.actions,[])
})

test('a page cannot cause a device action even if the model asks for one',async t=>{
  const f=await setup(t,[open,call('machines.act',{command:'Open Calendar'}),browse('links')])
  const result=f.run()
  f.respond(await f.prompt('approval'),'approve')
  await result
  assert.match(f.prompts[2].observations,/Choose a tool/)
  assert.deepEqual(f.actions,[])
  assert.equal(f.browser.windows,0)
})

test('Stop closes the background reader and retires a pending handoff',async t=>{
  const f=await setup(t,[open,browse('handoff')])
  const result=f.run()
  f.respond(await f.prompt('approval'),'approve')
  const review=await f.prompt('browser')
  assert.deepEqual(f.browser.modes,['background'])
  f.handle('stop')
  assert.equal((await result).session.state,'stopped')
  assert.throws(()=>f.respond(review,'continue'),{status:409})
  assert.equal(f.browser.windows,0)
})

test('no browser capability on another target or host with no supported browser, no interactive prompts in schedules',async t=>{
  const f=await setup(t,[finish,finish,finish])
  const {hub}=f
  const code=hub.createInvite('owner').code
  const target=hub.pair({code,name:'Test phone',platform:'windows',capabilities:['note']}).deviceId
  await f.run(undefined,{target})
  f.browser.detect=()=>undefined
  await f.run(undefined,{turnId:randomUUID()})
  await f.run(undefined,{turnId:randomUUID()},{id:randomUUID(),name:'Scheduled task'})
  assert.deepEqual(f.prompts.map(p=>p.interactive?.map(([id])=>id)),[['askUser','computer'],['askUser','computer'],undefined])
})


test('named tmux status in model-led chat reads the selected machine without a model or a device handoff',async t=>{
  const f=await setup(t,[])
  const checks=[]
  f.hub.assistance.observeDesktop('locked')
  f.hub.readTmux=async options=>{
    assert(options.authorized())
    checks.push(options.select)
    return {pending:['waiting','clear']}
  }
  const final=await f.run('Show me what’s pending in my tmux for companion app and zodiac app',{luma:true,modelFirst:true})
  assert.equal(final.session.state,'complete')
  assert.match(final.reply,/companion app.*waiting for input/s)
  assert.match(final.reply,/zodiac app.*No recognizable/s)
  assert.deepEqual(checks,[['companion app','zodiac app']])
  assert.equal(f.prompts.length,0)
  assert.equal(final.session.agent.handoff,undefined)
})

test('web research recovers from a proposed personal launch and uses observed public content',async t=>{
  const f=await setup(t,[call('machines.act',{command:'Open '+url}),open])
  const result=f.run('Open '+url+' and tell me what’s trending')
  f.respond(await f.prompt('approval'),'approve')
  assert.equal((await result).session.state,'complete')
  assert.deepEqual(f.actions,[])
  assert.deepEqual(f.visits,[url])
  assert.match(f.prompts[1].observations,/only confirms the launch/)
  assert.match(f.prompts[2].observations,/Marker headline/)
})

test('a real browser action receipt can lead to a manual step without sharing a browser session',async t=>{
  const f=await setup(t,[call('machines.act',{command:'Open https://example.com/guide'}),call('waitForUser')])
  const result=f.run('Help me check a public website')
  for(let n=0;n<120 && !f.hub.data.jobs.length;n++) await delay(8)
  const job=f.hub.data.jobs[0]
  assert.equal(job.action,'open_url')
  if(job.status==='pending') await f.hub.resolve('mac',job.id,{status:'running'})
  const item=await f.prompt('browser')
  assert(f.prompts[1].interactive.some(([id])=>id==='waitForUser'))
  assert.match(item.message,/private information/)
  assert.throws(()=>f.respond(item,'continue','unwanted data'),{status:400})
  f.respond(item,'continue')
  assert.equal((await result).session.state,'complete')
  assert.match(f.prompts[2].observations,/private and unverified/)
  assert.equal(f.actions.length,1)
  assert.deepEqual(f.visits,[])
})

test('a visible reader holds the desktop and an independent background turn can still read',async t=>{
  const f=await setup(t,[open,browse('handoff'),open])
  const first=f.run()
  const start=await f.prompt('approval')
  assert(start.canOpenWindow)
  f.handle('respond',{handoffId:start.id,decision:'approve',browserMode:'visible'})
  await f.prompt('browser')
  const turn={chatId:randomUUID(),turnId:randomUUID()}
  const second=f.run(undefined,turn)
  let h
  for(let i=0;i<100 && !h;i++){
    await delay(5)
    h=f.handle('status',turn).session.agent.handoff
  }
  assert.equal(h.canOpenWindow,false)
  const data={...turn,handoffId:h.id,decision:'approve'}
  assert.throws(()=>f.handle('respond',{...data,browserMode:'visible'}),{status:400})
  f.handle('respond',data)
  assert.equal((await second).session.state,'complete')
  assert.deepEqual(f.browser.modes,['visible','background'])
  assert.deepEqual(f.visits,[url,url])
  assert.equal(f.browser.windows,1)
  f.handle('stop')
  await first
  assert.equal(f.browser.windows,0)
})

test('agent can compare public task tabs, search, switch and close with a single review of the site',async t=>{
  const f=await setup(t,[open,browse('links'),browse('follow',{ref:'p1-1',newTab:true}),browse('tabs'),
    browse('find',{query:'article ENDING'}),browse('switch',{tab:'t1'}),browse('close',{tab:'t2'}),
    browse('tabs'),browse('handoff')])
  const result=f.run()
  f.respond(await f.prompt('approval'),'approve')
  const handoff=await f.prompt('browser')
  assert.equal(handoff.website,url)
  assert.equal(handoff.origin,'https://example.com')
  assert(!f.disk().includes(handoff.website))
  assert.deepEqual(f.visits,[url,'https://example.com/more'])
  assert.deepEqual(f.browser.operations,['render t1','render t2','select t1','close t2'])
  const latest=index=>JSON.parse(f.prompts[index].observations.split('\n').at(-1)).result
  const list=JSON.parse(latest(4))
  assert.equal(list.active,'t2')
  assert.deepEqual(list.tabs.map(item=>item.tab),['t1','t2'])
  assert.match(latest(5),/Article ending/)
  assert.equal(JSON.parse(latest(6).split('\n')[0]).tab,'t1')
  assert.deepEqual(JSON.parse(latest(8)).tabs.map(item=>item.tab),['t1'])
  f.respond(handoff,'continue')
  const final=await result
  assert.equal(final.session.state,'complete')
  assert.deepEqual(final.session.agent.steps.map(step=>step.title),[
    'Open in Luma Browser','List links','Follow link','List tabs','Find text','Switch tabs','Close tab','List tabs','Review page'])
  assert.equal(f.browser.windows,0)
  assert.doesNotMatch(f.disk(),/Article ending|Synthetic article|example\.com/)
})

test('Back renews references. Closing the last tab releases the browser without reusing its id',async t=>{
  const next='https://example.com/second'
  const f=await setup(t,[open,browse('follow',{ref:'p1-1'}),browse('back'),browse('follow',{ref:'p1-1'}),
    browse('tabs'),browse('close',{tab:'t1'}),browse('open',{url:next})])
  const result=f.run()
  f.respond(await f.prompt('approval'),'approve')
  const prompt=await f.prompt('approval')
  assert.equal(prompt.action,'Read '+next)
  assert.equal(f.browser.windows,0)
  f.respond(prompt,'approve')
  const final=await result
  assert.equal(final.session.state,'complete')
  assert.deepEqual(f.visits,[url,'https://example.com/more',url,next])
  assert.match(f.prompts[4].observations,/exact reference/)
  assert.deepEqual(f.browser.operations,['render t1','render t1','render t1','close t1','render t2'])
  assert.equal(f.browser.windows,0)
})

test('a user-specified private handoff never sends the page to the agent or makes a site request',async t=>{
  const f=await setup(t,[browse('handoff',{url:'https://example.org/other'}),browse('handoff',{url})])
  const result=f.run('Let me check '+url+' myself before you go on')
  const item=await f.prompt('browser')
  assert.equal(item.website,url)
  assert.equal(f.browser.windows,0)
  assert.deepEqual(f.visits,[])
  assert.deepEqual(f.actions,[])
  f.respond(item,'continue')
  const final=await result
  assert.equal(final.session.state,'complete')
  assert.match(f.prompts.at(-1).observations,/No sign-in, site action or outcome was observed/)
  assert.doesNotMatch(f.prompts.at(-1).observations,/example.org/)
})

test('a failed public read leaves other approved sources available in the same turn',async t=>{
  const other='https://example.com/another-guide'
  const f=await setup(t,[open,browse('open',{url:other}),finish])
  const read=f.browser.fetch
  f.browser.fetch=async address=>{
    if(address.href===url) throw Object.assign(new Problem(409,'Unavailable'),{readerUnavailable:true})
    return read(address)
  }
  const result=f.run('Review '+url+' and '+other)
  f.respond(await f.prompt('approval'),'approve')
  const alternative=await f.prompt('approval')
  assert.match(alternative.action,/another-guide/)
  f.respond(alternative,'approve')
  const final=await result
  assert.equal(final.session.state,'complete')
  assert.deepEqual(f.visits,[other])
  assert.equal(final.session.agent.steps[0].title,'Open in Luma Browser')
  assert.equal(final.session.agent.steps[0].state,'failed')
  assert.match(f.prompts[1].observations,/Continue with other permitted sources/)
  assert.match(f.prompts[2].observations,/Marker headline/)
})

test('site refusal transfers to a human once, closes task tabs and prevents further website automation',async t=>{
  const f=await setup(t,[open])
  let attempts=0
  f.browser.fetch=async()=>{attempts++;throw Object.assign(new Problem(409,'Declined'),{needsPerson:true})}
  const result=f.run()
  f.respond(await f.prompt('approval'),'approve')
  const item=await f.prompt('browser')
  assert.equal(item.website,url)
  assert.match(item.message,/won’t retry/)
  assert.equal(f.browser.windows,0)
  f.respond(item,'continue')
  const final=await result
  assert.equal(attempts,1)
  assert.equal(final.session.agent.steps[0].title,'Review page')
  assert.doesNotMatch(f.disk(),/example\.com|No content was read/)
  assert.match(f.prompts[1].observations,/Public page unavailable/)
  assert.deepEqual(f.prompts[1].interactive,undefined)
  assert(!f.prompts[1].availableTools.some(([id])=>id==='machines.act'))
})

test('model-led machine actions bracket a hands-on step while personal input and screen stay private',async t=>{
  const task=call('computer',{instruction:'Set the preferred display layout and review the margins.'})
  const f=await setup(t,[call('machines.act',{command:'Open Calendar'}),task,call('math.calculate',{expression:'23*9'}),finish])
  const result=f.run('Prepare the workspace, let me review it, then verify the numbers')
  const item=await f.prompt('computer')
  assert.equal(f.actions.length,1)
  assert.equal(item.machineId,'mac')
  assert.equal(item.canRequestScreen,false)
  assert.match(item.message,/margins/)
  assert.doesNotMatch(f.disk(),/margins|display layout/)
  assert.throws(()=>f.respond(item,'answer','anything'),{status:400})
  f.respond(item,'continue')
  const final=await result
  assert.equal(final.session.state,'complete')
  assert.equal(final.session.agent.stepCount,3)
  assert.match(f.prompts[2].observations,/not verified/)
  assert.match(f.prompts[3].observations,/207/)
  assert.doesNotMatch(JSON.stringify(final),/margins|display layout/)
  assert.equal(f.actions.length,1)
})

test('a declined guided step terminates all remaining machine actions',async t=>{
  const f=await setup(t,[call('computer',{instruction:'Review the selected document.'}),call('machines.act',{command:'Open Calendar'})])
  const result=f.run('Help review a document')
  const item=await f.prompt('computer')
  f.respond(item,'decline')
  const final=await result
  assert.match(final.reply,/declined/i)
  assert.equal(f.prompts.length,1)
  assert.equal(f.actions.length,0)
})

test('a named Luma skill loads on demand, without putting its instructions in discovery',async t=>{
  const f=await setup(t,[call('route',{ref:'r1'})])
  const agent=f.hub.agent
  const add={op:'routes',revision:f.settings.revision,routeRevision:f.settings.routes.revision,action:'add',
    name:'Weekly brief',kind:'skill',via:'Luma',detail:'Use three concise sections.'}
  await assert.rejects(agent.handle('mac',add),e=>e.status===400)
  const saved=await agent.handle('mac',{...add,consent:true})
  assert.equal(saved.routes.items.length,1)
  assert(!JSON.stringify(saved).includes(add.detail))
  await assert.rejects(agent.handle('mac',{...add,consent:true}),e=>e.status===409)
  const reply=await f.run('Use Weekly brief on my text')
  assert.equal(reply.session.state,'complete')
  assert.equal(f.prompts[0].preferredRoute,'r1')
  assert.deepEqual(f.prompts[0].routes,[['r1','skill','Weekly brief','Luma']])
  assert(!JSON.stringify(f.prompts[0]).includes(add.detail))
  assert(JSON.stringify(f.prompts[1]).includes(add.detail))
  assert.equal(f.actions.length,0)
  const item=saved.routes.items[0]
  const update={op:'routes',revision:saved.revision,routeRevision:saved.routes.revision,id:item.id}
  const disabled=await agent.handle('mac',{...update,action:'disable'})
  assert(!disabled.routes.items[0].enabled)
  assert(!agent.featureRoutes.turn('Weekly brief'))
  const removed=await agent.handle('mac',{...update,action:'remove',routeRevision:disabled.routes.revision})
  assert.deepEqual(removed.routes.items,[])
})

test('installed connections stay private and disabled until approved. Owner handoff names their provider',async t=>{
  const f=await setup(t,[call('route',{ref:'r1',request:'Find the review date for the map.'})])
  const agent=f.hub.agent
  agent.scanInstalled=async()=>[
    {kind:'connector',name:'Atlas',via:'Codex',privateValue:'excluded marker'},
    {kind:'connector',name:'Atlas',via:'Gemini'},
    {kind:'mcp',name:'https://private.example/',via:'Codex'}]
  const view=await agent.handle('mac',{op:'scan'})
  assert.equal(view.routes.items.length,2)
  assert(!JSON.stringify(view).includes('excluded marker'))
  assert(!agent.featureRoutes.turn('Atlas'))
  const [item]=view.routes.items.filter(row=>row.via==='Codex')
  const enable={op:'routes',revision:view.revision,routeRevision:view.routes.revision,id:item.id,action:'enable'}
  await assert.rejects(agent.handle('mac',enable),e=>e.status===400)
  await agent.handle('mac',{...enable,consent:true})
  const result=f.run('Use Atlas via Codex to check our review date')
  const card=await f.prompt('question')
  assert.match(card.message,/Atlas through Codex/)
  assert(!JSON.stringify(f.prompts[0]).includes('Gemini'))
  assert.equal(f.actions.length,0)
  f.respond(card,'answer','Thursday')
  assert.equal((await result).session.state,'complete')
  assert(JSON.stringify(f.prompts[1]).includes('ownerReported'))
  assert(!f.disk().includes('Thursday'))
  agent.scanInstalled=async()=>[]
  const latest=await agent.handle('mac',{op:'scan'})
  assert.equal(latest.routes.items.length,0)
  assert(!agent.featureRoutes.turn('Atlas'))
})

test('routes reject credentials and new approvals from other accounts',async t=>{
  const f=await setup(t,[])
  const agent=f.hub.agent
  const guest=f.hub.manage({op:'create',name:'Guest'}).account
  const id=f.hub.pair({code:f.hub.createInvite(guest.id).code,name:'Test',platform:'windows',capabilities:['note']}).deviceId
  const add={op:'routes',action:'add',consent:true,revision:f.settings.revision,routeRevision:f.settings.routes.revision,
    name:'Research',kind:'connector',via:'Gemini'}
  await assert.rejects(agent.handle(id,add),e=>e.status===403)
  for(const fields of [{detail:'Enter your password'}, {name:'../hidden'}, {via:'Luma'}, {endpoint:'other'}])
    await assert.rejects(agent.handle('mac',{...add,...fields}),e=>e.status===400)
})

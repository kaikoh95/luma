import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {pairedBrowser} from './paired-browser-fixture.js'
import {PairedAgents} from '../hub/paired-agents.js'
import {browserReview,reviewProof,PairedSurface,serveSurface} from '../hub/paired-browser.js'

const url='https://example.com/garden'
function reader(t,options={}){
  const opened=[],pages=[]
  const browser={detect:()=>'/fixture',fetch:async address=>{pages.push(address.href);return 'Synthetic garden'},
    async open(path,signal,initial,mode){
      opened.push(mode)
      return {check(){},async show(){},async close(){},async render(){return {title:'Garden',text:'Public flowers',links:[]}}}
    }}
  const plan=(_,round)=>round===1?{tool:'browser',input:{op:'open',url}}:round===2?
    {tool:'browser',input:{op:'handoff'}}:{tool:'finish',input:{},answer:'Read on Study'}
  return pairedBrowser(t,{browser,plan,...options}).then(f=>({...f,opened,pages}))
}

test('paired browser tasks default to background on approval even when the host offers a window',async t=>{
  for(const desktop of [false,true]){
    const f=await reader(t,{desktop})
    await f.run()
    const request=await f.wait('approval')
    assert.equal(request.browserMode,'background')
    assert.equal(request.canOpenWindow,true)
    assert.deepEqual(f.opened,[])
    assert.deepEqual(f.pages,[])
    await f.respond(request,'approve')
    const step=await f.wait('browser')
    assert.deepEqual(f.opened,['background'])
    assert.deepEqual(f.pages,[url])
    await f.respond(step,'continue')
    assert.equal((await f.finish()).reply,'Read on Study')
  }
})

test('portal review selects the host window, hands back from a private page and receives the paired reply',async t=>{
  const f=await reader(t)
  await f.run()
  const request=await f.wait('approval')
  assert.equal(request.origin,'https://example.com')
  assert.equal(request.machine,'Study')
  assert.equal(request.machineId,f.machine.id)
  assert.equal(request.canOpenWindow,true)
  assert.deepEqual(f.pages,[])
  const host=f.destination.hub.sessions
  const original=host.handoffs.view(host.rows[0],true)
  assert.notEqual(original.id,request.id)
  await assert.rejects(f.respond(original,'approve'),{status:409})
  assert.throws(()=>f.source.hub.sessions.handle('mac',{...f.ids,op:'respond',handoffId:request.id,decision:'approve'}),{status:404})
  await f.respond(request,'approve',{browserMode:'visible'})
  await assert.rejects(f.respond(request,'approve'),{status:409})
  const privateStep=await f.wait('browser')
  assert.equal(privateStep.website,url)
  assert.equal(privateStep.canControl,undefined)
  assert.equal(privateStep.canRequestScreen,undefined)
  assert.deepEqual(f.opened,['visible'])
  assert.deepEqual(f.pages,[url])
  await f.respond(privateStep,'continue')
  assert.equal((await f.finish()).reply,'Read on Study')
  assert.equal(f.calls.length,3)
  assert.doesNotMatch(JSON.stringify(f.source.wire),/garden|flowers|Read on Study|handoff/)
  assert.doesNotMatch(JSON.stringify(f.source.hub.data),/Public flowers|example\.com|Review this site/)
})

test('desktop rejection reaches only the exact hosted task and no page opens',async t=>{
  const f=await reader(t,{desktop:true})
  await f.run()
  const item=await f.wait('approval')
  const entry=[...f.host.tasks.values()][0],job=[...f.host.tasks.keys()][0]
  const prompt=f.destination.hub.sessions.handoffs.view(entry.row)
  f.host.respond([{id:job,handoffId:prompt.id,decision:'approve',proof:'changed'}])
  assert(f.destination.hub.sessions.handoffs.has(entry.row))
  await f.respond(item,'decline')
  assert.match((await f.finish()).reply,/declined/)
  assert.deepEqual(f.opened,[])
  assert.deepEqual(f.pages,[])
})

test('legacy host reviews locally, and withdrawal cancels active reviews without fallback execution',async t=>{
  for(const legacy of [true,false]){
    const f=await reader(t,{legacy})
    await f.run()
    await f.advance(()=>f.packets.some(p=>p.data.update?.review))
    const {session}=await f.read('status')
    if(legacy){
      assert.equal(session.agent.handoff,undefined)
      assert.match(session.detail,/paired machine/)
      assert(!f.packets.some(p=>p.data.update?.browser))
    }else assert.equal(session.agent.handoff.kind,'approval')
    f.link.info.hostGoals=false
    await f.poll()
    assert.equal(f.host.tasks.size,0)
    assert.equal((await f.read('status')).session.agent.handoff,undefined)
    assert.deepEqual(f.opened,[])
  }
})

test('only public browser reviews can travel and surface commands are scoped and single-use',async()=>{
  const prompt={id:randomUUID(),kind:'browser',origin:'https://example.com',action:'Use tab b1',message:'Your turn',
    liveTab:'b1',canControl:true,browserMode:'background'}
  for(const bad of [{origin:'https://127.0.0.1'},{action:'Enter your password'},{kind:'computer'},{liveTab:'b0'},{website:url}])
    assert.equal(browserReview({...prompt,...bad}),undefined)
  assert.deepEqual(browserReview({...prompt,machine:'Wrong computer',canRequestScreen:true,canPreview:true}),prompt)
  const id=randomUUID(),entry={row:{},browser:true,proof:reviewProof(id,prompt)},abort=new AbortController()
  const bridge=new PairedSurface(id,prompt,abort.signal)
  let reads=0
  const handoffs={view:()=>prompt,surface:async()=>{
    reads++
    return {handoffId:prompt.id,liveTab:'b1',viewId:randomUUID(),view:{text:'Hi'.repeat(500),controls:Array.from({length:36},
      ()=>({op:'click',role:'button',ref:randomUUID(),label:'月'.repeat(92),x:0,y:0,width:1,height:1,privateField:'ignored'}))}}
  }}
  const result=bridge.read({op:'inspect'}),query=bridge.query
  await serveSurface(entry,handoffs,{...query,proof:'bad'})
  assert.equal(reads,0)
  await serveSurface(entry,handoffs,query)
  await serveSurface(entry,handoffs,query)
  assert.equal(reads,1)
  bridge.finish({...entry.read.reply,request:randomUUID()})
  assert(bridge.query)
  bridge.finish(entry.read.reply)
  const view=await result
  assert.equal(view.text.length,800)
  assert(view.controls.length && view.controls.length<36)
  assert(Buffer.byteLength(JSON.stringify(view))<12288)
  assert(!JSON.stringify(view).includes('ignored'))
  const pending=bridge.read({op:'click',ref:view.controls[0].ref})
  assert.throws(()=>bridge.read({op:'inspect'}),{status:409})
  abort.abort()
  await assert.rejects(pending,{status:409})
  assert.throws(()=>bridge.read({op:'inspect'}),{status:409})
})

test('a lost browser approval does not execute on a later heartbeat or silently retry',async t=>{
  const f=await reader(t)
  await f.run()
  const first=await f.wait('approval')
  const call=f.link.call
  let lost=false
  f.link.call=async(...args)=>{
    const response=await call(...args)
    if(!lost && response.answers?.length){
      lost=true
      return {...response,answers:[]}
    }
    return response
  }
  await f.respond(first,'approve')
  const next=await f.wait('approval')
  assert(lost)
  assert.notEqual(next.id,first.id)
  assert.deepEqual(f.opened,[])
  await assert.rejects(f.respond(first,'approve'),{status:409})
  await f.respond(next,'decline')
  assert.match((await f.finish()).reply,/declined/)
  assert.deepEqual(f.pages,[])
})

test('approval, takeover, one-shot browser inputs and Stop wake the active host without a timer tick',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:5000})
  const target=randomUUID(),device={id:target,platform:'linux',accountId:'owner',cloudPin:'fixture'}
  const machines=new PairedAgents({clipOwner:()=>device})
  t.after(()=>machines.close())
  const identity={instance:randomUUID(),revision:'e'.repeat(64)}
  const poll=data=>machines.poll(target,{...identity,...data})
  const watch=()=>machines.watch(target,identity)
  const provider={id:'test',name:'Fixture',external:false}
  poll({providers:[provider],defaultProvider:provider.id,chatV1:true,browserV1:true})
  const controller=new AbortController()
  let response,take,read
  const run=machines.run({target,id:provider.id,chat:true,providerRevision:identity.revision},'Visit a page',controller.signal,{
    browser:details=>{
      read=details.surface
      response=Promise.withResolvers()
      return response.promise
    },
    offer:(_,choose)=>{take=choose;return ()=>{take=undefined}}
  })
  const {task:{id},watch:waiting}=poll()
  assert.equal(waiting,true)
  const origin='https://example.com',message='Review this task',browserMode='background'
  poll({update:{id,browser:{id:randomUUID(),kind:'approval',origin,message,browserMode,action:'Read '+url}}})
  const immediate=async act=>{
    const notified=watch()
    assert.deepEqual(await watch(),{ready:false},'there is only one pending watch')
    act()
    await Promise.resolve()
    assert.deepEqual(await Promise.race([notified,Promise.resolve('still waiting')]),{ready:true})
  }
  await immediate(()=>response.resolve({decision:'approve'}))
  assert.equal(poll().answers[0].decision,'approve')
  assert.equal(poll().answers,undefined)
  poll({update:{id,tab:{id:randomUUID(),tab:'b1',browserMode,canControl:true}}})
  await immediate(()=>take())
  assert.equal(poll().answers[0].decision,'takeover')
  const prompt={id:randomUUID(),kind:'browser',origin,message,browserMode,liveTab:'b1',action:'Use this tab',canControl:true}
  poll({update:{id,browser:prompt}})
  let inspect
  await immediate(()=>{inspect=read({op:'inspect'})})
  const [query]=poll().queries
  assert.equal(poll().queries,undefined,'subsequent heartbeats never reissue the command')
  const viewId=randomUUID()
  poll({surface:{...query,liveTab:'b1',viewId,view:{text:'Ready',controls:[]}}})
  assert.equal((await inspect).text,'Ready')
  const scrolled=read({op:'scroll',direction:'up'})
  assert.deepEqual(await watch(),{ready:true},'an input just before the next watch is not missed')
  const scroll=poll().queries[0]
  assert.equal(scroll.command.viewId,viewId)
  assert.equal(poll().queries,undefined)
  const stopped=assert.rejects(run,{status:409}),cancelled=assert.rejects(scrolled,{status:409})
  await immediate(()=>controller.abort())
  await Promise.all([stopped,cancelled])
  assert.deepEqual(poll().active,[])
  const idle=watch()
  t.mock.timers.tick(13000)
  assert.deepEqual(await idle,{ready:false},'idle expiration does not wake the browser loop')
})

test('an encrypted active browser watch delivers an owner choice before the next periodic poll',async t=>{
  const f=await reader(t)
  await f.run()
  const approval=await f.wait('approval')
  const signal=Promise.withResolvers()
  let wakes=0
  f.host.wake=()=>{wakes++;signal.resolve()}
  await f.poll()
  const start=performance.now()
  await f.respond(approval,'decline')
  await Promise.race([signal.promise,new Promise((_,reject)=>{
    const timer=setTimeout(()=>reject(Error('The active watch did not wake in time')),850)
    timer.unref()
    signal.promise.then(()=>clearTimeout(timer))
  })])
  t.diagnostic('Active owner decision reached the paired desktop watch in '+(performance.now()-start).toFixed(1)+' ms (in-memory relay).')
  f.host.wake=undefined
  assert.equal(wakes,1)
  assert.match((await f.finish()).reply,/declined/)
})

test('browser-enabled cloud hosts share the same eight-watch ceiling and release their slot on disconnect',async t=>{
  const devices=new Map()
  const hosts=new PairedAgents({clipOwner:id=>devices.get(id)})
  t.after(()=>hosts.close())
  const provider={id:'test',name:'Fixture',external:false}
  const identity={instance:randomUUID(),revision:'b'.repeat(64)}
  const ids=Array.from({length:9},()=>{
    const id=randomUUID()
    devices.set(id,{id,platform:'linux',accountId:'owner',cloudPin:'fixture'})
    hosts.poll(id,{...identity,providers:[provider],defaultProvider:provider.id,chatV1:true,browserV1:true})
    return id
  })
  const pending=ids.slice(0,8).map(id=>hosts.watch(id,identity))
  assert.deepEqual(await hosts.watch(ids[8],identity),{ready:false})
  hosts.remove(ids[0])
  pending.push(hosts.watch(ids[8],identity))
  assert.equal([...hosts.hosts.values()].filter(h=>h.wake).length,8)
  hosts.close()
  assert((await Promise.all(pending)).every(result=>!result.ready))
})

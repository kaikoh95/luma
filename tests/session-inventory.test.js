import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {fixture} from './cloud-fixture.js'
import {Hub} from '../hub/core.js'
import {Assistance} from '../hub/assist.js'
import {TerminalSessions,terminalState} from '../hub/terminal.js'
import {sessionInventory} from '../hub/session-inventory.js'
import {tmuxSnapshot} from '../hub/observations.js'

globalThis.location={origin:'https://test.invalid'}
const {exchange}=await import('../site/public/workspace-pools.js')
delete globalThis.location
const counts={target:'mac',countOnly:true}
const names={...counts,countOnly:false}
const line=n=>'$'+n+'\t3\t'+(n%2===1?2:0)+'\t1700100100'

async function setup(t){
  const f=await fixture()
  t.after(f.close)
  const {hub}=f
  const calls=[]
  const run=async(_file,args)=>{
    calls.push(args[0])
    if(args[0]==='list-sessions') return {stdout:line(1)+'\n'+line(2)+'\n'}
    const n=Number(args[3].slice(1,-1))
    return {stdout:line(n)+'\tprivate-label-'+n+'\n'}
  }
  hub.readTmux=opts=>tmuxSnapshot({...opts,run,installed:()=>true})
  const owner=await f.pair('owner','web','Owner')
  const send=async(data,target=owner)=>(await exchange(target.peer,'inventory',data,undefined,f.send)).data
  return {...f,owner,send,calls,relay:f.send}
}

test('tmux status checks only requested pane IDs and never returns pane contents',async()=>{
  const calls=[]
  const metadata=(id,name)=>line(id)+'\t'+name+'\n'
  const result=await tmuxSnapshot({installed:()=>true,inspect:true,select:['companion app','zodiac app'],
    run:async(_binary,args)=>{
      calls.push(args)
      if(args[0]==='list-sessions') return {stdout:[1,2,3].map(line).join('\n')+'\n'}
      if(args[0]==='display-message'){
        const id=Number(args[3].slice(1,-1))
        if(args[4].includes('session_name')) return {stdout:metadata(id,['companion','zodiac','unrelated'][id-1])}
        return {stdout:'$'+id+'\t1700100100\t%'+id+'\n'}
      }
      assert.equal(args[0],'capture-pane')
      return {stdout:'Private contents\n'+(args[3]==='%1'?'Would you like to run the command?':'Task finished yesterday')}
    }})
  assert.deepEqual(result,{pending:['waiting','clear']})
  assert.deepEqual(calls.filter(args=>args[0]==='capture-pane').map(args=>args[3]).sort(),['%1','%2'])
})

test('on-demand session counts and names use distinct fresh reads without touching chat',async t=>{
  const f=await setup(t),{calls,hub,send,wire}=f
  const totals=await send(counts)
  assert.deepEqual(totals,{total:2,attached:1,checkedAt:totals.checkedAt})
  assert(Number.isFinite(Date.parse(totals.checkedAt)))
  assert.deepEqual(calls,['list-sessions'])
  const list=await send(names)
  assert.deepEqual(list.sessions,[{name:'private-label-1',windows:3,attached:true},{name:'private-label-2',windows:3,attached:false}])
  const res=await fetch(f.origin+'/v1/inventory',{method:'POST',headers:{'Content-Type':'application/json',
    Authorization:'Bearer '+f.token},body:JSON.stringify(names)})
  assert.equal(res.status,200)
  assert.deepEqual((await res.json()).sessions,list.sessions)
  assert.equal(calls.filter(k=>k==='list-sessions').length,3)
  assert.equal(hub.data.jobs.length,0)
  assert(!JSON.stringify([wire,hub.data]).includes('private-label-'))
})

test('pool membership never grants session inspection, and no arguments or other targets are accepted',async t=>{
  const {pair,hub,send,calls}=await setup(t)
  const member=await pair(hub.manage({op:'create',name:'Member'}).account.id,'web')
  const desktop=await pair()
  for(const peer of [member,desktop]) await assert.rejects(send(names,peer),{status:403})
  for(const bad of [{},{...counts,target:desktop.id},{...names,countOnly:1},{...names,query:'unexpected'}]){
    await assert.rejects(send(bad),{status:400})
  }
  assert.deepEqual(calls,[])
})

test('cancel, revocation, replacement and concurrent reads never return the pending inventory',async t=>{
  const {hub,owner}=await setup(t)
  const original=hub.readTmux
  for(const event of ['cancel','replace','expire','revoke']){
    const entered=Promise.withResolvers(),release=Promise.withResolvers()
    const index=hub.data.devices.findIndex(d=>d.id===owner.id)
    const sender=hub.data.devices[index],expires=sender.expiresAt
    const controller=new AbortController()
    hub.readTmux=async opts=>{
      const value=await original(opts)
      entered.resolve()
      await release.promise
      return value
    }
    const read=()=>sessionInventory(hub,owner.id,names,controller.signal)
    const check=read()
    await entered.promise
    await assert.rejects(read(),{status:429})
    if(event==='cancel') controller.abort()
    if(event==='replace') hub.data.devices[index]={...sender}
    if(event==='expire') sender.expiresAt='2000-01-01T00:00:00Z'
    if(event==='revoke') hub.data.devices.splice(index,1)
    release.resolve()
    await assert.rejects(check,{status:403})
    sender.expiresAt=expires
    hub.data.devices[index]=sender
  }
  hub.readTmux=async()=>{throw Error('private-label')}
  await assert.rejects(sessionInventory(hub,owner.id,names),e=>e.status===503 && !e.message.includes('private-label'))
})

// Drive each poll ourselves, keeping both sides of the encrypted relay and
// the real receiving approval path. Every reader and frame is synthetic.
async function linked(t,{platform='linux',desktop=false,terminal=false}={}){
  const f=await setup(t)
  const host=await f.pair('owner',platform,'Other desktop')
  const path=join(f.dir,'receiver')
  mkdirSync(path)
  const hub=new Hub(path,{hostPlatform:platform})
  const clients=terminal?syntheticTerminal(hub):undefined
  hub.readTmux=f.hub.readTmux
  f.hub.readTmux=async()=>{f.calls.push('unexpected coordinator read')}
  const frames=[]
  const service=new Assistance(hub,async command=>{
    frames.push(command)
    return {ok:true,image:'data:image/jpeg;base64,TEST'}
  })
  const peer={info:{id:host.id},call:host.call}
  service.attach(peer)
  const {link}=service,poll=link.poll.bind(link)
  link.poll=()=>{}
  t.after(()=>{peer.info=null;service.close()})
  await service.handle('mac',{op:'upstream',allow:true})
  await poll()
  const viewer=desktop?'mac':f.owner.id,coordinator=f.hub.assistance
  const {session:{id}}=await coordinator.handle(viewer,{op:'request',target:host.id})
  const args={target:host.id,sessionId:id,countOnly:true}
  await poll()
  const send=data=>desktop?sessionInventory(f.hub,viewer,data):f.send(data)
  let pending
  const approve=async(options={})=>{
    await service.handle('mac',{op:'approve',id,...options})
    pending=poll()
    for(let i=0;!coordinator.session?.active && i<100;i++) await tick()
    assert.equal(coordinator.session?.active,true)
  }
  const progress=async()=>{await pending;pending=poll()}
  const read=async(data=args)=>{
    const response=send(data)
    await progress()
    return response
  }
  return {f,hub,service,peer,frames,coordinator,viewer,args,approve,read,progress,send,clients}
}

test('attended owner requests run only the linked Linux reader, alongside frames, over encrypted messages',async t=>{
  const {f,hub,service,frames,coordinator,viewer,args,approve,read,send,progress}=await linked(t)
  const state=()=>coordinator.status(viewer)
  assert.equal(state().targets.find(d=>d.id===args.target).inventoryV1,true)
  assert.equal(service.status('mac').session.inventoryV1,true)
  assert.equal(state().session.inventoryV1,undefined)
  await assert.rejects(send(args),{status:403})
  await approve()
  assert.equal((await f.owner.call('state')).assistance.session.inventoryV1,true)
  const other=await f.pair('owner','web')
  await assert.rejects(f.send(args,other),{status:403})
  await assert.rejects(sessionInventory(f.hub,'mac',args),{status:403})
  await assert.rejects(send({...args,sessionId:'old'}),{status:403})
  await assert.rejects(send({...args,target:other.id}),{status:403})
  await assert.rejects(send({...args,selector:'invalid'}),{status:400})
  assert.deepEqual(f.calls,[])
  const frame=coordinator.handle(viewer,{op:'frame',id:args.sessionId})
  const summary=send(args)
  await progress()
  assert.match((await frame).image,/TEST$/)
  await progress()
  assert.equal((await summary).total,2)
  assert.equal((await summary).sessions,undefined)
  assert.deepEqual(f.calls,['list-sessions'])
  assert.equal((await read({...args,countOnly:false})).sessions[0].name,'private-label-1')
  assert.deepEqual(f.calls,['list-sessions','list-sessions','display-message','display-message'])
  assert.deepEqual(frames,[{op:'frame'}])
  assert(!JSON.stringify([f.wire,hub.data,f.hub.data,state()]).includes('private-label'))
  await service.handle('mac',{op:'stop'})
  await tick()
  await assert.rejects(send(args),{status:403})
})

test('chat checks only the selected desktop under an exact attended grant and never transmits session names',async t=>{
  const {f,service,args,approve,progress}=await linked(t)
  const chatId=randomUUID()
  const filters=['all','all','all','detached','detached','all']
  f.hub.ai.enabled=()=>true
  f.hub.think=async query=>{
    assert(query.modelFirst && query.capabilities.includes('tmux'))
    return {action:'tmux',value:filters.shift(),reply:''}
  }
  const ask=(text,inventorySession)=>f.owner.call('ask',{chatId,text,turnId:randomUUID(),target:args.target,inventorySession,modelFirst:true})
  await approve()
  for(const id of [undefined,'stale']){
    const denied=await ask('List my tmux',id)
    assert.equal(denied.session.state,'failed')
    assert.equal(denied.session.target,args.target)
    assert.equal(denied.tmux.access,true)
    const exact=await f.owner.call('sessions',{op:'status',chatId,turnId:denied.session.turnId})
    assert.equal(exact.result.tmux.access,true)
  }
  assert.deepEqual(f.calls,[])
  for(const [text,filter,total,attached] of [['List my tmux','all',2,1],['Which are detached?','detached',1,0],['Refresh','detached',1,0]]){
    const pending=ask(text,args.sessionId)
    await progress()
    const response=await pending
    assert.equal(response.session.state,'complete',response.reply)
    assert.equal(response.session.target,args.target)
    assert.deepEqual(response.tmux,{filter,total,attached,checkedAt:response.tmux.checkedAt})
    assert.doesNotMatch(JSON.stringify(response),/private-label/)
  }
  await service.handle('mac',{op:'stop'})
  await tick()
  assert.equal((await ask('List my tmux',args.sessionId)).session.state,'failed')
  assert.deepEqual(f.calls,['list-sessions','list-sessions','list-sessions'])
  assert.doesNotMatch(JSON.stringify(f.hub.data.chatRuns),/private-label|inventorySession/)
})

test('the desktop viewer can check a linked Mac, and invalid host state or absent tmux never falls back to this machine',async t=>{
  const {f,hub,peer,coordinator,viewer,args,approve,read}=await linked(t,{platform:'macos',desktop:true})
  await approve()
  const call=peer.call
  // A check for a different scope cannot be substituted, even by the
  // receiving peer, and the host does not read until verification succeeds.
  peer.call=(path,data)=>call(path,data?.inventoryCheck?{...data,countOnly:!data.countOnly}:data)
  await assert.rejects(read(),{status:503})
  peer.call=call
  assert.deepEqual(f.calls,[])
  assert.equal((await read()).attached,1)
  hub.readTmux=async()=>({failed:true,text:'private-label'})
  await assert.rejects(read(),e=>e.status===503 && !e.message.includes('private-label'))
  assert.equal(coordinator.status(viewer).session.active,true)
  hub.readTmux=async()=>({inventory:{checkedAt:new Date().toISOString(),total:48,attached:0,
    sessions:Array.from({length:48},()=>({name:'電'.repeat(110),windows:1,attached:false}))}})
  const list=await read({...args,countOnly:false})
  assert.equal(list.partial,true)
  assert(list.sessions.length>0 && list.sessions.length<48)
  assert.deepEqual(f.calls,['list-sessions'])
})

test('a local sharing stop during a linked read discards results and ends the exact session',async t=>{
  const {hub,service,coordinator,args,approve,send}=await linked(t)
  await approve()
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  const original=hub.readTmux
  hub.readTmux=async opts=>{
    const result=await original(opts)
    entered.resolve(opts)
    await release.promise
    return result
  }
  const rejected=assert.rejects(send({...args,countOnly:false}),e=>[403,409].includes(e.status))
  const opts=await entered.promise
  assert(opts.authorized())
  await assert.rejects(send(args),{status:409})
  await service.handle('mac',{op:'upstream',allow:false})
  assert.equal(opts.signal.aborted,true)
  assert(!opts.authorized())
  release.resolve()
  await rejected
  assert.equal(coordinator.session,null)
})

test('the receiver never probes when the exact viewer leaves before the read confirmation',async t=>{
  const {f,peer,coordinator,viewer,args,approve,send}=await linked(t)
  const call=peer.call
  let checks=0
  peer.call=async(path,data)=>{
    if(data?.inventoryCheck){
      checks++
      await coordinator.handle(viewer,{op:'stop',id:args.sessionId})
    }
    return call(path,data)
  }
  await approve()
  await assert.rejects(send(args),{status:409})
  await tick()
  assert.equal(checks,1)
  assert.deepEqual(f.calls,[])
})

test('the coordinator projects only verified metadata and rejects malformed replies',async t=>{
  const {f,peer,args,approve,read}=await linked(t)
  const call=peer.call
  peer.call=(path,data)=>{
    const inventory=data?.reply?.result?.inventory
    if(inventory){
      inventory.unrelated='private-label'
      if(inventory.sessions) inventory.sessions[0].name='unexpected\nline'
      else inventory.sessions=[{name:'private-label'}]
    }
    return call(path,data)
  }
  await approve()
  assert.deepEqual(Object.keys(await read()).sort(),['attached','checkedAt','total'])
  await assert.rejects(read({...args,countOnly:false}),{status:503})
  assert(!JSON.stringify(f.hub.data).includes('private-label'))
})

test('manual handoffs, unsupported platforms and subsequent changes in scope do not authorize linked checks',async t=>{
  const {f,coordinator,viewer,args,approve,send}=await linked(t,{platform:'windows'})
  assert.equal(coordinator.status(viewer).targets.find(d=>d.id===args.target).inventoryV1,undefined)
  await approve()
  await assert.rejects(send(args),{status:403})
  assert.deepEqual(f.calls,[])
  const mac=await linked(t,{platform:'macos'})
  await mac.approve()
  mac.coordinator.session.manual=true
  await assert.rejects(mac.send(mac.args),{status:403})
  assert.equal(mac.coordinator.status(mac.viewer).session.inventoryV1,undefined)
  assert.deepEqual(mac.f.calls,[])
})

// Only the final native operation is replaced. No PTY, window, desktop input
// or real tmux server is used, including on a developer Mac with tmux installed.
function syntheticTerminal(hub){
  const clients={opened:[],detached:[],aborted:[],clock:1000}
  hub.terminal=new TerminalSessions(hub.hostPlatform,async options=>{
    const {promise:closed,resolve}=Promise.withResolvers()
    clients.opened.push(options)
    options.signal.addEventListener('abort',()=>{clients.aborted.push(options.id);resolve()},{once:true})
    if(clients.opening){
      clients.entered.resolve(options)
      await clients.opening.promise
    }
    return {closed,async detach(){clients.detached.push(options.id);resolve()},
      async frame(){return {...tty,internal:'synthetic ignored field'}},
      async input(value){clients.lastInput=value;clients.lastTarget=options.id}
    }
  },()=>clients.clock)
  return clients
}
const tty={pane:'%1',lines:['synthetic screen'],cols:40,rows:1,x:16,y:0,clipped:false}
const view=(ref,target='mac')=>({op:'terminalFrame',ref,target})
const type=(ref,input,target='mac')=>({op:'terminalInput',ref,target,input})
const attach=(ref,target='mac')=>({op:'terminalAttach',target,ref})
const detach=(ref,target='mac')=>({op:'terminalDetach',target,ref})
async function local(f,path,body,status=200){
  const response=await fetch(f.origin+'/v1/'+path,{method:'POST',headers:{
    'Content-Type':'application/json',Authorization:'Bearer '+f.token},body:JSON.stringify(body)})
  assert.equal(response.status,status,path)
  return response.json()
}
function privateResult(f,refs,other=[]){
  const saved=JSON.stringify([f.wire,f.hub.data,...other])
  assert(!saved.includes('private-label'))
  for(const ref of refs) assert(!saved.includes(ref))
  assert.equal(f.hub.data.jobs.length,0)
}

test('a terminal scope bounds active clients, rejects foreign operations and closes every client on shutdown',async()=>{
  const hub={hostPlatform:'linux'},clients=syntheticTerminal(hub)
  const owner={},other={},terminal=hub.terminal
  const issue=terminal.references(owner)
  const refs=Array.from({length:9},(_,i)=>issue('$'+i,'101'))
  const run=(scope,data)=>terminal.handle(scope,data,()=>true)
  const otherRef=terminal.references(other)('$9','101')
  for(const ref of refs.slice(0,8)) await run(owner,attach(ref))
  assert.deepEqual(terminal.currentRefs(owner),refs.slice(0,8))
  assert.deepEqual(terminal.currentRefs(other),[])
  await assert.rejects(run(owner,attach(refs[8])),{status:409})
  assert.throws(()=>terminal.consume(owner,refs[8]),{status:409})
  for(const op of [attach(otherRef),view(refs[3]),type(refs[3],{pane:'%1',key:'Tab'}),detach(refs[3])])
    await assert.rejects(run(other,op),{status:409})
  assert.equal(clients.lastInput,undefined)
  await run(owner,detach(refs[2]))
  await run(owner,attach(refs[8]))
  terminal.close()
  await tick()
  assert.equal(terminal.current,null)
  assert.deepEqual(clients.detached,['$2'])
  assert.deepEqual(clients.aborted,['$0','$1','$3','$4','$5','$6','$7','$8'])
  assert(clients.opened.every(c=>!c.authorized()))
})

test('legacy or malformed references cannot advertise multi-attachment through a relay',()=>{
  const a='a'.repeat(32),b='b'.repeat(32)
  assert.deepEqual(terminalState(b,[a,b]),{terminalRef:b,terminalRefs:[a,b]})
  for(const refs of [undefined,null,a,[],[a,a],[b],[a,'bad'],Array.from({length:9},(_,n)=>String(n).repeat(32))])
    assert.deepEqual(terminalState(a,refs),{terminalRef:a})
})

test('local owner terminal references expire, are single-use and never authorize another client',async t=>{
  const f=await setup(t),clients=syntheticTerminal(f.hub)
  const read=async()=>(await local(f,'inventory',names)).sessions
  const change=(data,status)=>local(f,'terminal',data,status)
  assert.equal((await f.send(names)).sessions[0].ref,undefined)
  assert.equal((await local(f,'inventory',counts)).sessions,undefined)
  const expired=(await read())[0].ref
  assert.match(expired,/^[a-f0-9]{32}$/)
  clients.clock+=120001
  await change(attach(expired),409)
  const [{ref},{ref:other}]=await read()
  const duplicate=(await read())[0].ref
  assert.notEqual(ref,other)
  for(const invalid of [attach('$1'),attach('private-label-1'),attach(ref,'peer'),{...attach(ref),name:'untrusted'},detach(null)])
    await change(invalid,403)
  await assert.rejects(exchange(f.owner.peer,'terminal',attach(ref),undefined,f.relay),{status:403})
  assert.equal(clients.opened.length,0)
  assert.deepEqual(await change(attach(ref)),{ok:true})
  assert.equal(f.hub.assistance.status('mac').terminalRef,ref)
  assert.equal((await f.owner.call('state')).assistance.terminalRef,undefined)
  assert.equal((await read())[0].ref,ref)
  assert.deepEqual(await change(view(ref)),{ok:true,frame:tty})
  await change(view(other),409)
  await change(type(other,{pane:'%1',text:'skip'}),409)
  for(const input of [{pane:'%1',text:'a\n'}, {pane:'%1',key:'Enter',text:'a'}, {pane:'%1',key:'Unknown'},
    {pane:'not a pane',text:'skip'}, {pane:'%1',text:'🐈'.repeat(129)}])
    await change(type(ref,input),400)
  assert.equal(clients.lastInput,undefined)
  const input={pane:'%1',text:'Hello 你好'}
  assert.deepEqual(await change(type(ref,input)),{ok:true})
  assert.deepEqual(clients.lastInput,input)
  await change(attach(duplicate),409)
  await change(detach(other),409)
  assert.deepEqual(clients.detached,[])
  assert.deepEqual(await change(attach(other)),{ok:true})
  const status=()=>f.hub.assistance.status('mac')
  assert.deepEqual(status().terminalRefs,[ref,other])
  assert.equal(status().terminalRef,other)
  assert.equal((await f.owner.call('state')).assistance.terminalRefs,undefined)
  assert.deepEqual((await read()).map(session=>session.ref),[ref,other])
  await change(attach(other),409)
  await change(view(other))
  await change(type(other,input))
  assert.equal(clients.lastTarget,'$2')
  await change(type(ref,input))
  assert.equal(clients.lastTarget,'$1')
  assert.deepEqual(await change(detach(other)),{ok:true})
  assert.equal(status().terminalRef,ref)
  assert.deepEqual(status().terminalRefs,[ref])
  await change(type(other,input),409)
  assert.deepEqual(await change(detach(ref)),{ok:true})
  await change(detach(ref),409)
  await change(view(ref),409)
  await change(type(ref,{pane:'%1',key:'Enter'}),409)
  assert.deepEqual(clients.lastInput,input)
  await change(attach(ref),409)
  assert.deepEqual(clients.opened.map(({platform,id,created})=>[platform,id,created]),[['linux','$1','1700100100'],['linux','$2','1700100100']])
  assert.deepEqual(clients.detached,['$2','$1'])
  assert.equal(f.hub.assistance.status('mac').terminalRef,undefined)
  assert.deepEqual(status().terminalRefs,[])
  privateResult(f,[expired,ref,other,duplicate])
})

async function portalHost(t){
  const f=await setup(t),service=f.hub.assistance,clients=syntheticTerminal(f.hub)
  const events=[]
  service.adapter=async cmd=>{events.push(cmd);return {ok:true,image:'data:image/jpeg;base64,TEST'}}
  const host=data=>local(f,'assist',data)
  const act=(data,sender=f.owner)=>sender.call('assist',data)
  const access=(allow,accountId='owner')=>host({op:'access',accountId,allow})
  const request=async sender=>(await act({op:'request',target:'mac'},sender)).session.id
  await access(true)
  return {f,service,clients,events,host,act,access,request}
}

test('neither a request to see this screen nor opening a different screen interrupts the local client',async t=>{
  const {f,clients,service,host,request}=await portalHost(t)
  const peer=await f.pair('owner','linux','Synthetic receiver')
  await peer.call('assist',{op:'host',instance:randomUUID(),enabled:true,inventoryV1:true})
  const [{ref},{ref:next}]=(await local(f,'inventory',names)).sessions
  await local(f,'terminal',attach(ref))
  const current=clients.opened[0]
  await assert.rejects(request(),{status:409})
  assert.equal(service.session,null)
  assert.equal(current.authorized(),true)
  const {session}=await host({op:'request',target:peer.id})
  assert.equal(session.target,peer.id)
  assert.equal(current.authorized(),true)
  assert.equal(current.signal.aborted,false)
  assert.equal(service.status('mac').terminalRef,ref)
  assert.deepEqual(clients.aborted,[])
  assert.deepEqual(clients.detached,[])
  await local(f,'terminal',detach(ref))
  assert.deepEqual(clients.detached,['$1'])
  await local(f,'terminal',attach(next))
  await local(f,'terminal',detach(next))
  await host({op:'stop',id:session.id})
})

test('coordinator screen approval alone, member access and manual handoffs confer no terminal grant',async t=>{
  const {f,service,clients,host,act,request,access}=await portalHost(t)
  const member=f.hub.manage({op:'create',name:'Sam'}).account
  const guest=await f.pair(member.id,'web','Guest')
  await access(true,member.id)
  for(const mode of ['default','member','manual']){
    const sender=mode==='member'?guest:f.owner
    if(mode==='manual') service.hub.sessions.handoffs.screenMode=()=> 'manual'
    const id=await request(sender)
    assert.equal(service.status('mac').session.terminalOffer,mode==='default'?true:undefined)
    assert.equal(service.status(sender.id).session.terminalV1,undefined)
    await host({op:'approve',id,...(mode==='default'?{}:{terminal:true})})
    assert.equal(service.status(sender.id).session.terminalV1,undefined)
    if(mode==='member') await assert.rejects(f.send(names,guest),{status:403})
    else assert((await f.send(names)).sessions.every(row=>!row.ref))
    await assert.rejects(act({...attach('a'.repeat(32)),id},sender),{status:403})
    await host({op:'stop',id})
  }
  assert.deepEqual(clients.opened,[])
})

test('a portal owner attaches only within the approved screen and revocation closes the exact client',async t=>{
  const {f,service,clients,events,host,act,request,access}=await portalHost(t)
  const other=await f.pair('owner','web','Other browser')
  const localRef=(await local(f,'inventory',names)).sessions[0].ref
  const id=await request()
  await host({op:'approve',id,terminal:true,agent:true})
  assert.equal((await f.owner.call('state')).assistance.session.terminalV1,true)
  assert.equal((await f.send(names,other)).sessions[0].ref,undefined)
  assert.equal((await local(f,'inventory',names)).sessions[0].ref,undefined)
  const [{ref},{ref:otherRef}]=(await f.send(names)).sessions
  const command={...attach(ref),id}
  await assert.rejects(act({...attach(localRef),id}),{status:409})
  await assert.rejects(act(command,other),{status:403})
  for(const bad of [{...command,id:'previous'},{...command,target:other.id},{...command,ref:'$1'},{...command,extra:true}])
    await assert.rejects(act(bad),{status:403})
  assert.deepEqual(clients.opened,[])
  assert.deepEqual(await act(command),{ok:true})
  assert.equal(service.status(f.owner.id).session.terminalRef,ref)
  assert.equal(service.status(other.id).session,null)
  for(const op of ['plan','run','goal','resumeGoal']) await assert.rejects(act({op,id,target:'mac'}),{status:409})
  await assert.rejects(act({...detach(otherRef),id}),{status:409})
  assert.deepEqual(await act({...detach(ref),id}),{ok:true})
  await assert.rejects(act(command),{status:409})
  await act({...attach(otherRef),id})
  const reopened=(await f.send(names)).sessions[0].ref
  await act({...attach(reopened),id})
  assert.deepEqual(service.status(f.owner.id).session.terminalRefs,[otherRef,reopened])
  await access(false)
  await tick()
  assert.equal(service.session,null)
  assert.deepEqual(clients.detached,['$1'])
  assert.deepEqual(clients.aborted,['$2','$1'])
  assert.equal(clients.opened.at(-1).authorized(),false)
  assert.equal(f.hub.terminal.current,null)
  assert.deepEqual(events,[])
  privateResult(f,[ref,otherRef,localRef,reopened])
})

test('linked Linux screen approval defaults to inventory alone',async t=>{
  const {f,service,args,approve,read,clients}=await linked(t,{terminal:true})
  assert.equal(service.status('mac').session.terminalOffer,true)
  await approve()
  assert.equal((await f.owner.call('state')).assistance.session.terminalV1,undefined)
  assert((await read({...args,countOnly:false})).sessions.every(s=>!s.ref))
  await assert.rejects(f.owner.call('assist',{...attach('a'.repeat(32),args.target),id:args.sessionId}),{status:403})
  assert.deepEqual(clients.opened,[])
})

test('a screen peer advertising only the legacy ref still accepts one attachment at a time',async t=>{
  const {f,service,peer,args,clients,approve,read,progress}=await linked(t,{terminal:true})
  const original=peer.call
  peer.call=(path,{terminalRefs,...legacy})=>original(path,legacy)
  await approve({terminal:true})
  const {target,sessionId:id}=args
  const [{ref},{ref:other}]=(await read({...args,countOnly:false})).sessions
  const command=data=>f.owner.call('assist',{...data,id})
  const open=command(attach(ref,target))
  await progress()
  await open
  const status=(await f.owner.call('state')).assistance.session
  assert.equal(status.terminalRef,ref)
  assert(!Object.hasOwn(status,'terminalRefs'))
  await assert.rejects(command(attach(other,target)),{status:409})
  const close=command(detach(ref,target))
  await progress()
  await close
  assert.deepEqual(clients.detached,['$1'])
  await service.handle('mac',{op:'upstream',allow:false})
})

test('an encrypted screen link attaches on the exact Linux receiver, verifies each command and stops on local withdrawal',async t=>{
  const {f,hub,peer,frames,service,args,coordinator,viewer,clients,approve,read,progress}=await linked(t,{terminal:true})
  const {target,sessionId:id}=args
  const act=data=>f.owner.call('assist',{...data,id})
  const deliver=async data=>{
    const result=act(data)
    await progress()
    return result
  }
  await approve({terminal:true,agent:true})
  assert.equal(coordinator.status(viewer).session.terminalV1,true)
  const [{ref},{ref:other}]=(await read({...args,countOnly:false})).sessions
  assert.match(ref,/^[a-f0-9]{32}$/)
  await assert.rejects(act(attach(ref)),{status:403})
  const call=peer.call
  peer.call=(path,data)=>call(path,data?.terminalOp?{...data,ref:other}:data)
  await assert.rejects(deliver(attach(ref,target)),{status:409})
  assert.deepEqual(clients.opened,[])
  peer.call=call
  assert.deepEqual(await deliver(attach(ref,target)),{ok:true})
  assert.deepEqual(await deliver(view(ref,target)),{ok:true,frame:tty})
  const input={pane:'%1',key:'Tab'}
  assert.deepEqual(await deliver(type(ref,input,target)),{ok:true})
  assert.deepEqual(clients.lastInput,input)
  assert.equal(service.status('mac').session.terminalRef,ref)
  assert.equal((await f.owner.call('state')).assistance.session.terminalRef,ref)
  const current=clients.opened[0]
  assert.deepEqual([current.platform,current.id,current.created],['linux','$1','1700100100'])
  assert.equal(current.authorized(),true)
  await assert.rejects(act(detach(other,target)),{status:409})
  await assert.rejects(act({op:'plan',target}),{status:409})
  await assert.rejects(service.receive(service.session,{op:'locate',label:'Example'}),{status:403})
  assert.deepEqual(frames,[])
  await deliver(attach(other,target))
  assert.deepEqual(service.status('mac').session.terminalRefs,[ref,other])
  assert.deepEqual((await f.owner.call('state')).assistance.session.terminalRefs,[ref,other])
  assert.deepEqual(await deliver(view(other,target)),{ok:true,frame:tty})
  await deliver(type(other,input,target))
  assert.equal(clients.lastTarget,'$2')
  await deliver(type(ref,input,target))
  assert.equal(clients.lastTarget,'$1')
  assert.deepEqual(await deliver(detach(ref,target)),{ok:true})
  assert.deepEqual(coordinator.status(viewer).session.terminalRefs,[other])
  assert.equal(coordinator.status(viewer).session.terminalRef,other)
  await assert.rejects(act({op:'plan',target}),{status:409})
  assert.deepEqual(clients.detached,['$1'])
  await assert.rejects(deliver(attach(ref,target)),{status:409})
  await service.handle('mac',{op:'upstream',allow:false})
  await tick()
  assert.deepEqual(clients.aborted,['$2'])
  assert.equal(clients.opened.at(-1).authorized(),false)
  assert.equal(hub.terminal.current,null)
  assert.equal(coordinator.session,null)
  privateResult(f,[ref,other],[hub.data])
})

test('stopping the linked screen while the terminal is opening rejects a late result and releases the client',async t=>{
  const {f,service,hub,args,approve,read,clients,frames,coordinator}=await linked(t,{terminal:true})
  await approve({terminal:true,agent:true})
  const [{ref}]=(await read({...args,countOnly:false})).sessions
  const command={...attach(ref,args.target),id:args.sessionId}
  clients.entered=Promise.withResolvers()
  clients.opening=Promise.withResolvers()
  const rejected=assert.rejects(f.owner.call('assist',command),e=>[403,409].includes(e.status))
  const current=await clients.entered.promise
  try{
    assert.equal(current.authorized(),true)
    // Exercise simultaneous dispatch below the normal per-sender cloud queue.
    await assert.rejects(coordinator.handle(f.owner.id,command),{status:409})
    await assert.rejects(coordinator.handle(f.owner.id,{op:'plan',id:command.id,target:command.target}),{status:409})
    await service.handle('mac',{op:'stop'})
    assert.equal(current.signal.aborted,true)
    assert.equal(current.authorized(),false)
  }finally{clients.opening.resolve()}
  await rejected
  await tick()
  assert.equal(hub.terminal.current,null)
  assert.equal(coordinator.session,null)
  assert.equal(clients.opened.length,1)
  assert.deepEqual(clients.detached,['$1'])
  assert.deepEqual(frames,[])
  privateResult(f,[ref],[hub.data])
})

test('a paired terminal grant works without a screen, is limited to its owner and detaches on revocation',async t=>{
  const f=await setup(t)
  const peer=await f.pair('owner','linux','Synthetic Linux')
  const target=peer.id,path=join(f.dir,'terminal-receiver')
  mkdirSync(path)
  const hub=new Hub(path,{hostPlatform:'linux'})
  const clients=syntheticTerminal(hub)
  hub.readTmux=f.hub.readTmux
  f.hub.readTmux=async()=>assert.fail('never redirect a paired read to the coordinator')
  const service=new Assistance(hub,null)
  const packets=[]
  service.attach({info:{id:target},call:async(...args)=>{
    const result=await peer.call(...args)
    if(result.direct) packets.push(result.direct)
    return result
  }})
  t.after(()=>service.close())
  const coordinator=f.hub.assistance,request={op:'request',target}
  const viewer=f.owner.id,client=randomUUID()
  const grant=allow=>service.handle('mac',{op:'terminalAccess',allow})
  const status=()=>coordinator.status('mac').targets.find(d=>d.id===target)
  const direct=(command,sender=viewer)=>coordinator.relay.direct(sender,target,command)
  const list={op:'inventory',countOnly:false}
  await assert.rejects(service.handle(viewer,{op:'terminalAccess',allow:true}),{status:403})
  await assert.rejects(direct(list,'mac'),{status:403})
  await grant(true)
  for(let i=0;i<100 && !status();i++) await tick()
  assert.equal(status()?.canRequest,false)
  assert.equal(status()?.sessionManage,true)
  assert.equal(service.status('mac').upstream.terminalDirect,true)
  await assert.rejects(coordinator.handle('mac',request),{status:403})
  await assert.rejects(direct(list),{status:403}) // A paired, unbound browser lacks authority.
  f.hub.workspaceOwner=id=>id===viewer
  const read=await local(f,'inventory',{target,countOnly:false})
  const [{ref},{ref:otherRef}]=read.sessions
  assert.match(ref,/^[a-f0-9]{32}$/)
  assert.equal((await service.link.terminal.receive(packets[0])).ok,false,'no replay')
  await local(f,'terminal',attach(ref,target))
  assert.equal(status().terminalRef,ref)
  await local(f,'terminal',attach(otherRef,target))
  assert.deepEqual(status().terminalRefs,[ref,otherRef])
  assert.equal(coordinator.status(viewer).targets[0].terminalRef,undefined)
  assert.equal(coordinator.status(viewer).targets[0].terminalRefs,undefined)
  assert.deepEqual(await local(f,'terminal',view(ref,target)),{ok:true,frame:tty})
  const input={pane:'%1',text:'Synthetic'}
  await local(f,'terminal',type(ref,input,target))
  assert.deepEqual(clients.lastInput,input)
  await local(f,'terminal',detach(ref,target))
  assert.deepEqual(status().terminalRefs,[otherRef])
  await local(f,'terminal',detach(otherRef,target))
  assert.equal(status().terminalRef,undefined)
  // An independent terminal is usable even when its console is blocked
  // and another computer occupies the coordinator's screen channel.
  service.observeDesktop('locked')
  const otherDesktop=await f.pair('owner','linux','Other screen')
  await otherDesktop.call('assist',{op:'host',instance:randomUUID(),enabled:true})
  const otherScreen=(await coordinator.handle('mac',{op:'request',target:otherDesktop.id})).session
  const reader=hub.readTmux
  hub.readTmux=options=>options.inspect?{pending:options.select.map(()=> 'waiting')}:reader(options)
  assert.deepEqual(await direct({op:'pending',select:['fixture'],client}),{pending:['waiting']})
  const result=await direct({...list,client})
  const webRef=result.inventory.sessions[0].ref
  const otherWebRef=result.inventory.sessions[1].ref
  await coordinator.handle('mac',{op:'stop',id:otherScreen.id})
  assert.deepEqual(result.terminalRefs,[])
  const open={op:'terminalAttach',ref:webRef,client}
  await assert.rejects(direct({...open,client:randomUUID()}),{status:409})
  await direct(open)
  assert.equal((await direct({...list,client})).terminalRef,webRef)
  await direct({...open,ref:otherWebRef})
  assert.deepEqual((await direct({...list,client})).terminalRefs,[webRef,otherWebRef])
  const otherTab=await direct({...list,client:randomUUID()})
  assert.deepEqual(otherTab.terminalRefs,[])
  await assert.rejects(direct({op:'terminalDetach',ref:webRef,client:randomUUID()}),{status:409})
  assert.equal(status().terminalRef,undefined)
  assert.deepEqual(status().terminalRefs,[])
  assert.equal(coordinator.session,null)
  assert.equal(service.session,null)
  assert.equal(hub.data.screenLink,undefined)
  await grant(false)
  await tick()
  assert.deepEqual(clients.aborted,['$1','$2'])
  assert.equal(hub.terminal.current,null)
  assert.equal(hub.data.terminalLink,undefined)
  assert.equal(status(),undefined)
  await assert.rejects(direct(list),{status:403})
  privateResult(f,[ref,otherRef,webRef,otherWebRef],[hub.data])
})

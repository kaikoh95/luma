import assert from 'node:assert/strict'
import test from 'node:test'
import {randomBytes,randomUUID} from 'node:crypto'
import {fixture} from './cloud-fixture.js'
import {cloudExchange} from '../hub/cloud.js'
import {pairingSecrets} from '../hub/pairing-code.js'
import {TerminalSessions} from '../hub/terminal.js'
import {manageLocalSession} from '../hub/session-manage.js'
import {availableTerminal} from '../hub/tmux-client.js'

async function pool(t){
  const source=await fixture()
  t.after(source.close)
  const {hub,cloud,pair}=source
  const member=hub.manage({op:'create',name:'Member'}).account
  const owner=await pair('owner','web'),guest=await pair(member.id,'web'),desktop=await pair()
  const bind=d=>assert.equal(cloud.workspace.restore(hub.clipOwner(d.id),{
    pool:randomBytes(16).toString('hex'),access:randomBytes(42).toString('base64url'),revision:0,box:null}),true)
  const call=(d,data,op='devicePairing')=>cloud.handle(d.id,{op,data})
  return {...source,owner,guest,member,desktop,call,bind}
}

test('only a bound owner workspace can pair a native machine to an existing account',async t=>{
  const {hub,call,owner,guest,member,desktop,bind,send}=await pool(t)
  const request={op:'create',accountId:member.id}
  bind(guest)
  for(const device of [owner,guest,desktop]) await assert.rejects(call(device,request),{status:403})
  bind(owner)
  await assert.rejects(call(owner,{...request,browser:true}),{status:400})
  const invite=await call(owner,request)
  assert.equal(hub.invite.browser,false)
  await assert.rejects(call(owner,request),{status:409})
  const state=await call(owner,{},'state')
  assert.equal(state.browserSession.openInvitation,invite.id)
  assert.ok(!JSON.stringify(state).includes(hub.invite.code))
  assert.ok(!JSON.stringify(hub.data).includes(hub.invite.code))
  assert.ok(!JSON.stringify(state).includes(invite.shortCode))
  assert.ok(!JSON.stringify(hub.data).includes(invite.shortCode))
  const params=new URL(invite.link).searchParams
  const derived=pairingSecrets(invite.shortCode)
  assert.ok(derived && derived.pin===params.get('pin') && derived.code===params.get('code'))
  const response=await cloudExchange({pin:params.get('pin')},'pair',Buffer.from(JSON.stringify({
    name:'Test desktop',platform:'linux',code:params.get('code'),capabilities:['timer']})),send)
  assert.equal(response.account.id,member.id)
  assert.equal(hub.invite,null)
  assert.equal(hub.clipOwner(response.deviceId).accountId,member.id)
})
test('an invitation cannot outlive issuer removal, replace a local invitation or cancel another ticket',async t=>{
  const {hub,call,owner,bind}=await pool(t)
  bind(owner)
  const create=()=>call(owner,{op:'create',accountId:'owner'})
  const first=await create()
  await call(owner,{op:'cancel',id:first.id})
  assert.equal(hub.invite,null)
  const local=hub.createInvite()
  await assert.rejects(create(),{status:409})
  await call(owner,{op:'cancel',id:first.id})
  assert.equal(hub.invite,local)
  local.expires=0
  const next=await create()
  await call(owner,{op:'cancel',id:first.id})
  assert.equal(hub.invite.invitationId,next.id)
  hub.unpair(owner.id)
  assert.equal(hub.invite,null)
})
test('owner terminal sessions bind scoped refs to a single tab and end on revocation without desktop sharing',async t=>{
  const {hub,call,owner,guest,bind}=await pool(t)
  let permitted,inputs=0
  const closed=Promise.withResolvers()
  hub.terminal=new TerminalSessions('linux',async({authorized,signal})=>{
    permitted=authorized
    signal.addEventListener('abort',closed.resolve)
    return {input:async()=>{inputs++},detach:async()=>closed.resolve(),closed:closed.promise}
  })
  hub.readTmux=async({issue})=>({inventory:{checkedAt:new Date().toISOString(),total:1,attached:0,
    sessions:[{ref:issue('$1','101'),name:'test',windows:1,attached:false}]}})
  const client=randomUUID(),target='mac',read={op:'inventory',target,countOnly:false,client}
  const invoke=(payload,who=owner)=>call(who,payload,'workspaceTerminal')
  await assert.rejects(invoke(read),{status:403})
  bind(owner);bind(guest)
  await assert.rejects(invoke(read,guest),{status:403})
  const {sessions}=await invoke(read)
  const ref=sessions[0].ref
  assert.ok(ref)
  const attach={op:'terminalAttach',target,client,ref}
  await assert.rejects(invoke({...attach,client:randomUUID()}),{status:403})
  assert.deepEqual(await invoke(attach),{ok:true})
  assert.equal(permitted(),true)
  assert.ok(!hub.assistance.session)
  const write={...attach,op:'terminalInput',input:{pane:'%1',text:'a'}}
  await assert.rejects(invoke(write,guest),{status:403})
  await invoke(write)
  assert.equal(inputs,1)
  assert.deepEqual(await invoke({...attach,op:'terminalDetach'}),{ok:true})
  await assert.rejects(invoke(attach),{status:409})
  hub.unpair(owner.id)
  assert.equal(permitted(),false)
  await assert.rejects(invoke(write),{status:403})
})
test('a workspace view can switch among its own attached sessions without exposing refs to another view',async t=>{
  const {hub,call,owner,bind}=await pool(t)
  bind(owner)
  const opened=[],inputs=[]
  hub.terminal=new TerminalSessions('linux',async({id,authorized,signal})=>{
    const {promise:closed,resolve}=Promise.withResolvers()
    opened.push({id,authorized,resolve})
    signal.addEventListener('abort',resolve,{once:true})
    return {closed,detach:async()=>resolve(),input:async()=>inputs.push(id)}
  })
  hub.readTmux=async({issue})=>({inventory:{checkedAt:new Date().toISOString(),total:2,attached:0,
    sessions:['$1','$2'].map(id=>({ref:issue(id,'101'),name:'session'+id.slice(1),windows:1,attached:false}))}})
  const client=randomUUID(),other=randomUUID()
  const send=(data,id=client)=>call(owner,{target:'mac',client:id,...data},'workspaceTerminal')
  const list={op:'inventory',countOnly:false}
  const {sessions,terminalRefs}=await send(list)
  assert.deepEqual(terminalRefs,[])
  const [a,b]=sessions.map(s=>s.ref)
  for(const ref of [a,b]) await send({op:'terminalAttach',ref})
  const live=await send(list)
  assert.deepEqual(live.terminalRefs,[a,b])
  assert.equal(live.terminalRef,b)
  assert.deepEqual(live.sessions.map(s=>s.ref),[a,b])
  const second=await send(list,other)
  assert.deepEqual(second.terminalRefs,[])
  assert.equal(second.terminalRef,undefined)
  assert(!second.sessions.some(s=>[a,b].includes(s.ref)))
  await assert.rejects(send({op:'terminalAttach',ref:second.sessions[0].ref},other),{status:409})
  await assert.rejects(send({op:'terminalDetach',ref:b},other),{status:409})
  for(const ref of [b,a]) await send({op:'terminalInput',ref,input:{pane:'%1',text:'test'}})
  assert.deepEqual(inputs,['$2','$1'])
  opened[1].resolve()
  await Promise.resolve()
  assert.deepEqual((await send(list)).terminalRefs,[a])
  await assert.rejects(send({op:'terminalFrame',ref:b}),{status:409})
  await send({op:'terminalDetach',ref:a})
  assert.deepEqual((await send(list)).terminalRefs,[])
  assert(opened.every(item=>!item.authorized()))
})
const platform=process.platform==='darwin'?'macos':'linux'
test('new and end session use a validated name or an issued numeric reference, with no command input',
 {skip:!availableTerminal(platform)},async()=>{
  const hub={hostPlatform:platform,terminal:new TerminalSessions(platform)}
  const scope={},calls=[]
  const manage=(args,allowed=true)=>manageLocalSession(hub,scope,args,()=>allowed,undefined,async(file,params,options)=>{
    assert.equal(options.shell,false)
    calls.push(params)
    return {stdout:params[0]==='new-session'?'sample':'ended'}
  })
  for(const name of ['-a','x y','x:y','x.y','bad\n','bad;','bad%']) await assert.rejects(manage({action:'create',name}),{status:400})
  await assert.rejects(manage({action:'create',name:'sample'},false),{status:403})
  assert.deepEqual(await manage({action:'create',name:'sample'}),{ok:true,name:'sample'})
  const ref=hub.terminal.references(scope)('$4','1234')
  assert.deepEqual(await manage({action:'kill',ref}),{ok:true})
  await assert.rejects(manage({action:'kill',ref}),{status:409})
  assert.equal(calls.length,2)
  assert.equal(calls[0][0],'new-session')
  assert.ok(calls[1].includes('$4:'))
})

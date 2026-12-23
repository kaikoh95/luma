// Today's gates, held as they are so the comparison with the engine rests on facts. A passing line here says
// what the product does today, not what it should do.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {bootCoordinator} from './baseline/coordinator.js'

async function boot(t,options={}){
  const baseline=await bootCoordinator({dir:mkdtempSync(join(tmpdir(),'luma-gates-')),...options})
  t.after(()=>baseline.close())
  return baseline.app.hub
}

// A paired device through an invitation for one account. A browser invitation is marked as cloud.invite marks it.
function pair(hub,accountId,platform){
  const invite=hub.createInvite(accountId,null)
  if(platform==='web') invite.browser=true
  const {deviceId,token}=hub.pair({platform,name:'Fixture '+platform+' '+randomUUID().slice(0,8),code:invite.code,
    capabilities:platform==='web'?[]:['note','timer']},platform==='web')
  // A paired device counts as online for 12 seconds after it was last heard from.
  const heard=()=>{hub.authenticate(token,platform==='web')}
  return {id:deviceId,heard}
}

async function settled(hub,self,ids,until=session=>!['queued','running'].includes(session.state)){
  for(let i=0;i<400;i++){
    const {session}=await hub.sessions.handle(self,{op:'status',...ids})
    if(until(session)) return session
    await delay(20)
  }
  assert.fail('The turn did not reach the awaited state.')
}
async function turn(hub,self,{target=self,luma=false}={}){
  const ids={chatId:randomUUID(),turnId:randomUUID()}
  await hub.sessions.ask(self,{...ids,text:'hello',target,agent:true,modelFirst:true,...(luma?{luma:true}:{})})
  return (await settled(hub,self,ids)).state
}
// 'started', or the status of the refusal.
async function outcome(start){
  try{
    await start()
    return 'started'
  }catch(error){
    if(!error.status) throw error
    return error.status
  }
}
// What a typed Chat command leaves: 'job' with its state, 'no job' with a reply in words, or a refusal.
async function command(hub,self,text,target){
  try{
    const {job}=await hub.ask(self,{text,target})
    return job?'job '+job.status:'no job'
  }catch(error){
    if(!error.status) throw error
    return error.status
  }
}

// Engine rule that replaces these gates: s2-contracts.md Contract F, RIGHTS. A member gets devices:propose with the
// actions and devices of the People grant; another account and a guest get nothing.
test('what a member, a guest, a phone and a shared machine may start today',async t=>{
  const hub=await boot(t)
  // Today has two roles, owner and member. A role asked for is ignored, so a guest is stored as a member.
  const {account}=hub.manage({op:'create',name:'Gallery',role:'guest'})
  assert.equal(account.role,'member')
  // Here the member is that account on its own desktop, and the guest the same account in a browser.
  const member=pair(hub,account.id,'windows'),guest=pair(hub,account.id,'web'),phone=pair(hub,'owner','ios')

  async function starts(self,own,other){
    return {
      agentTurn:await outcome(()=>turn(hub,self,{target:own})),
      lumaTurn:await outcome(()=>turn(hub,self,{target:'mac',luma:true})),
      timerOnOwn:await command(hub,self,'Timer 5 minutes',own),
      timerOnOther:await command(hub,self,'Timer 5 minutes',other),
      tmux:await outcome(()=>hub.createEmptySession(self,'mac','fixture'))
    }
  }
  // Without a share: a member or a guest starts no turn and no tmux session, and sees no owner machine.
  member.heard()
  assert.deepEqual(await starts(member.id,member.id,'mac'),
    {agentTurn:403,lumaTurn:403,timerOnOwn:'job pending',timerOnOther:404,tmux:404})
  // The browser has no machine of its own: the member's desktop is one of its account's devices.
  member.heard()
  assert.deepEqual(await starts(guest.id,'mac',member.id),
    {agentTurn:403,lumaTurn:403,timerOnOwn:404,timerOnOther:'job pending',tmux:404})
  // The owner's phone starts an Agent turn, but no Luma turn and no tmux session. Its timer on the coordinator
  // runs without a further press; on itself it waits for one.
  phone.heard()
  assert.deepEqual(await starts(phone.id,phone.id,'mac'),
    {agentTurn:'started',lumaTurn:403,timerOnOwn:'job pending',timerOnOther:'job done',tmux:403})

  // A shared machine, in both directions. Only the shared action becomes a job.
  hub.share('mac',{deviceId:'mac',accountId:account.id,capabilities:['note']})
  for(const self of [member.id,guest.id]){
    member.heard()
    assert.equal(await command(hub,self,'Note milk','mac'),'job pending')
    assert.equal(await command(hub,self,'Timer 5 minutes','mac'),'no job')
    assert.equal(await outcome(()=>turn(hub,self,{target:'mac'})),403)
    assert.equal(await outcome(()=>hub.createEmptySession(self,'mac','fixture')),403)
  }
  member.heard()
  hub.share(member.id,{deviceId:member.id,accountId:'owner',capabilities:['note']})
  assert.equal(await command(hub,'mac','Note milk',member.id),'job pending')
  assert.equal(await command(hub,'mac','Timer 5 minutes',member.id),'no job')
  assert.equal(await outcome(()=>hub.createEmptySession('mac',member.id,'fixture')),403)
  // The owner's Agent and Luma turns may be aimed at a machine that another account shares.
  member.heard()
  assert.equal(await turn(hub,'mac',{target:member.id}),'complete')
  member.heard()
  assert.equal(await turn(hub,'mac',{target:member.id,luma:true}),'complete')
})

const files=['files.list','files.write','files.edit','files.read','files.search','files.verify']
const work=['math.calculate','data.query','machines.inspect','machines.act','apps.search','notes.search','schedules.list']
const sessions=['sessions.list','sessions.create','workflows.create']
const luma=['luma.navigate','notes.create','agents.delegate']

// Only tool IDs are taken from a request. The rest of it holds model instructions and is not kept or shown.
function toolIds(seen){
  return ({body})=>{
    try{
      const prompt=JSON.parse(JSON.parse(body).input)
      seen.push({tools:prompt.availableTools.map(([id])=>id),interactive:prompt.interactive?.map(([id])=>id)??'none'})
    }catch{throw new Error('The request did not have the expected form.')}
  }
}

test('which tools a turn is offered today, by ID',async t=>{
  const seen=[]
  const hub=await boot(t,{model:{times:[0],script:[],observe:toolIds(seen)}})
  const phone=pair(hub,'owner','ios'),desk=pair(hub,'owner','macos')
  async function offered(self,options){
    seen.length=0
    phone.heard()
    desk.heard()
    assert.equal(await turn(hub,self,options),'complete')
    assert.equal(seen.length,1)
    return seen[0]
  }
  const interactive=['askUser','computer']
  const coordinator={tools:[...files,...work,'shortcuts.list',...sessions],interactive}
  assert.deepEqual(await offered('mac'),coordinator)
  assert.deepEqual(await offered('mac',{target:desk.id}),coordinator)
  // A paired device of the owner gets no session or workflow tools and is offered nothing that waits for a person.
  // It is still offered the coordinator's Shortcuts list.
  const paired={tools:[...files,...work,'shortcuts.list'],interactive:'none'}
  assert.deepEqual(await offered(phone.id),paired)
  assert.deepEqual(await offered(desk.id),paired)
  // A Luma turn adds Luma's own tools. Aimed at another machine it loses the Shortcuts list.
  assert.deepEqual(await offered('mac',{luma:true}),
    {tools:[...files,...work,'shortcuts.list',...luma,...sessions],interactive})
  assert.deepEqual(await offered('mac',{target:desk.id,luma:true}),{tools:[...files,...work,...luma,...sessions],interactive})
})

// Engine rule that replaces this: s2-contracts.md, the row review-store: an answer counts once and a repeat
// returns it (engine-handoffs).
test('a repeated review answer gets a refusal today',async t=>{
  let calls=0
  const hub=await boot(t,{model:{times:[0],observe:()=>{calls++},
    script:[{kind:'json',value:{tool:'askUser',input:{question:'Which one?'},answer:''}}]}})
  const ids={chatId:randomUUID(),turnId:randomUUID()}
  await hub.sessions.ask('mac',{...ids,text:'hello',target:'mac',agent:true,modelFirst:true,background:true})
  const {agent}=await settled(hub,'mac',ids,session=>!!session.agent?.handoff)
  const reply={op:'respond',...ids,handoffId:agent.handoff.id,decision:'answer',answer:'The first'}
  const respond=data=>outcome(()=>hub.sessions.handle('mac',data))

  assert.equal(await respond(reply),'started')
  // The same answer again, while the turn goes on and after it has ended: a refusal, not the first receipt.
  assert.equal(await respond(reply),409)
  assert.equal((await settled(hub,'mac',ids)).state,'complete')
  assert.equal(await respond(reply),409)
  assert.equal(await respond({...reply,answer:'The second'}),409)
  assert.equal(calls,2)
})

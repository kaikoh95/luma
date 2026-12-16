import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createChats} from '../site/public/workspace-chat.js'
import {readyRows} from '../site/public/workspace-progress.js'

const state={self:'viewer',agent:{enabled:true},devices:[{id:'mac',name:'Studio',online:true},
  {id:'phone',name:'Phone',shared:true,accountName:'Mira',online:true}]}
const turn=(chatId,phase='failed',agent={})=>({
  chatId,turnId:randomUUID(),target:'mac',state:phase,detail:'private',
  agent:{resume:true,steps:[{title:'private'}],files:[{name:'private'}],...agent}
})
function rows(...sessions){
  const threads=sessions.map(t=>({id:t.chatId,title:'Review '+t.chatId}))
  const turns=new Map(sessions.map(t=>[t.chatId,t]))
  const receipts=new Map(sessions.map(t=>[t.chatId,t.turnId]))
  return readyRows(state,threads,turns,receipts)
}

test('checkpoint reviews show only a title, visible machine, progress and an honest state',()=>{
  const result=rows(turn('manual','stopped',{paused:true,rounds:1}),
    {...turn('retry','failed',{rounds:2,files:[]}),requestedTarget:'phone'},turn('limit','complete',{files:[]}))
  assert.deepEqual(result.map(r=>[r.badge,r.machine,r.detail]),[
    ['Paused','Studio','1 round · 1 saved file'],
    ['Interrupted','Mira · Phone','2 rounds'],
    ['Checkpoint','Studio','Verified work']
  ])
  assert(result.every(r=>r.route==='checkpoint'))
  assert.doesNotMatch(JSON.stringify(result),/private/)
})

test('ordinary stops, unfinished work, other senders and inaccessible machines stay out',()=>{
  assert.deepEqual(rows(turn('stop','stopped'),turn('legacy','stopped',{paused:true,resume:undefined}),
    turn('proposal','failed',{pending:'approval'}),turn('gone','complete',{resume:false}),
    turn('waiting-tool','failed',{steps:[{state:'running'}]}),
    turn('unconfirmed','failed',{steps:[{state:'failed',jobId:'missing'}]}),
    {...turn('another-account'),accountId:'other'},{...turn('browser'),browserStart:true},
    ...['queued','running','waiting','review'].map(phase=>turn(phase,phase)),
    {...turn('foreign'),self:'elsewhere'},{...turn('revoked'),target:'private'},
    {...turn('goal'),goalId:'g'},{...turn('job'),jobId:'j'}),[])
  const t=turn('my-chat'),threads=[{id:t.chatId,title:'My chat'}],turns=new Map([[t.chatId,t]])
  const receipts=new Map([[t.chatId,t.turnId]])
  assert.deepEqual(readyRows(state,threads,turns,new Map([[t.chatId,randomUUID()]])),[])
  assert.deepEqual(readyRows(state,[],turns,receipts),[])
  assert.deepEqual(readyRows({...state,agent:{enabled:false}},threads,turns,receipts),[])
  assert.deepEqual(readyRows({...state,self:null},threads,turns,receipts),[])
  assert.deepEqual(readyRows({...state,account:{role:'member'}},threads,turns,receipts),[])
  for(const device of [{}, {online:false}, {online:true,accountId:'another'}]){
    assert.deepEqual(readyRows({...state,devices:[{id:'mac',...device}]},threads,turns,receipts),[])
  }
  turns.set(t.chatId,{...t,chatId:'different'})
  assert.deepEqual(readyRows(state,threads,turns,receipts),[])
})

test('only the latest saved prompt with its exact saved receipt is eligible',async()=>{
  let snapshot={revision:0,box:null},stall=false
  const hold=Promise.withResolvers(),writing=Promise.withResolvers()
  const chats=createChats({pool:'a'.repeat(32),load:async()=>snapshot,
    key:await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']),
    save:async({revision,box})=>{
      if(stall){writing.resolve();await hold.promise}
      return snapshot={revision:revision+1,box}
    }})
  const id=randomUUID(),first=randomUUID(),second=randomUUID()
  await chats.append(id,{role:'user',turnId:first,text:'First'})
  assert.equal(chats.latestReceipts().size,0)
  stall=true
  const pending=chats.append(id,{role:'assistant',turnId:first,text:'Saved work'})
  await writing.promise
  assert.equal(chats.latestReceipts().size,0)
  hold.resolve()
  await pending
  assert.equal(chats.latestReceipts().get(id),first)
  await chats.append(id,{role:'user',turnId:second,text:'Second'})
  await chats.append(id,{role:'assistant',turnId:first,text:'Delayed earlier result'})
  assert.equal(chats.latestReceipts().size,0)
  await chats.append(id,{role:'assistant',turnId:second,text:'Second result'})
  assert.equal(chats.latestReceipts().get(id),second)
  await chats.clear(id)
  assert.equal(chats.latestReceipts().size,0)
})

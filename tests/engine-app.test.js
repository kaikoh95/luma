import test from 'node:test'
import assert from 'node:assert/strict'
import {createAppTask} from '../hub/engine-app.js'

// Stands in for surfaces.app of Contract 3A, written here from the contract's text.
const browsers=['safari','chrome','chromium','browser','firefox','msedge','microsoftedge','brave','vivaldi','opera','comet','webkit']
const surfaces={app({application,bundle=null}){
  const letters=typeof application==='string'?application.toLowerCase().replace(/[^\p{L}\p{N}]/gu,''):''
  const id=String(bundle??'').toLowerCase()
  if(letters.includes('luma')||id==='local.luma'||id.startsWith('local.luma.')) return {ok:false,code:'unsupported',at:'own-surface'}
  if(!letters||letters==='arc'||browsers.some(name=>letters.includes(name))) return {ok:false,code:'unsupported',at:'application'}
  return {ok:true}
}}

const scope='a'.repeat(64),signature='b'.repeat(64),other='c'.repeat(64)
const seen=(over={})=>({ok:true,application:'TextEdit',scope,
  controls:[{label:'Save',role:'button',signature},{label:'Save',role:'checkbox',signature:other}],...over})
const save={role:'button',name:'Save'}
const command=(input={},over={})=>({action:'desktop.activate',version:1,target:{kind:'machine',id:'mac_1',revision:null},
  input:{machine:'mac_1',application:'TextEdit',goal:'Save the draft',steps:[save,save],...input},...over})
const yes={ok:true},no={ok:false,state:'blocked',code:'not_found'}

// The made-up adapter. looks[n] is the answer to the n-th inspect, and the last one repeats.
function made({looks=[seen()],activate=()=>({ok:true}),answers=[]}={}){
  const calls=[],log=[]
  let inspects=0,asks=0
  const adapter=async(sent,args,signal)=>{
    calls.push({sent,args,signal})
    log.push(sent.op)
    if(sent.op==='activate') return activate()
    const look=looks[Math.min(inspects++,looks.length-1)]
    if(look instanceof Error) throw look
    return look
  }
  const may=()=>{
    const answer=answers[asks++]??yes
    log.push(answer.ok?'may':'no')
    if(answer.ok) queueMicrotask(()=>log.push('later'))
    return answer
  }
  const activates=()=>calls.filter(call=>call.sent.op==='activate').length
  return {task:createAppTask({adapter,surfaces}),may,calls,log,activates}
}
const result=(outcome,proof)=>({outcome,proof,revision:null,evidence:null,data:[]})

test('each step is looked at, asked for and pressed, and the window is looked at once more',async()=>{
  const w=made()
  assert.equal(w.task.ready(command()),null)
  assert.deepEqual(await w.task.perform(command(),{may:w.may}),result('done','dispatched'))
  assert.deepEqual(w.log.filter(entry=>entry!=='later'),
    ['may','inspect','may','activate','may','inspect','may','activate','inspect'])
  assert.deepEqual(w.calls[0].sent,{op:'inspect'})
  assert.deepEqual(w.calls[1].sent,{op:'activate',scope,signature})
  for(const call of w.calls){
    assert.deepEqual(call.args,['--assist'])
    assert.equal(call.signal.aborted,false)
  }
  // nothing runs between the yes and the press
  const press=w.log.indexOf('activate')
  assert.equal(w.log[press-1],'may')
})

test('Luma and each listed browser as application: refused by ready, and the adapter is not called',async()=>{
  for(const application of ['Luma','Safari','Google Chrome','Chromium','Tor Browser','Firefox','msedge','Microsoft Edge',
    'Brave Browser','Vivaldi','Opera','Comet','WebKit','Arc']){
    const w=made()
    assert.equal(w.task.ready(command({application})),'unsupported',application)
    assert.deepEqual(await w.task.perform(command({application}),{may:w.may}),result('failed',null),application)
    assert.equal(w.calls.length,0,application)
  }
})

test('another action is refused by ready, and the adapter is not called',async()=>{
  const w=made(),wrong=command({},{action:'desktop.inspect'})
  assert.equal(w.task.ready(wrong),'unsupported')
  assert.deepEqual(await w.task.perform(wrong,{may:w.may}),result('failed',null))
  assert.equal(w.calls.length,0)
})

test('the app in front turns into Luma between two inspects: no activate',async()=>{
  for(const turned of [{application:'Luma'},{bundle:'local.luma.mac'}]){
    const w=made({looks:[seen(),seen(turned)]})
    assert.deepEqual(await w.task.perform(command(),{may:w.may}),result('failed','dispatched'))
    assert.equal(w.activates(),1)
  }
  const first=made({looks:[seen({bundle:'local.luma.mac'})]})
  assert.deepEqual(await first.task.perform(command(),{may:first.may}),result('failed',null))
  assert.equal(first.activates(),0)
})

test('the scope or the app changes: no activate',async()=>{
  for(const changed of [{scope:'d'.repeat(64)},{application:'Preview'},{ok:false}]){
    const w=made({looks:[seen(),seen(changed)]})
    assert.deepEqual(await w.task.perform(command(),{may:w.may}),result('failed','dispatched'))
    assert.equal(w.activates(),1)
  }
  const first=made({looks:[seen({application:'Preview'})]})
  assert.deepEqual(await first.task.perform(command(),{may:first.may}),result('failed',null))
  assert.equal(first.activates(),0)
})

test('the last look judges the window too',async()=>{
  const w=made({looks:[seen(),seen({application:'Luma'})]})
  assert.deepEqual(await w.task.perform(command({steps:[save]}),{may:w.may}),result('failed','dispatched'))
  assert.equal(w.activates(),1)
})

test('not exactly one control with the role and label: failed, and no activate',async()=>{
  for(const controls of [[],[{label:'Save all',role:'button',signature}],
    [{label:'Save',role:'button',signature},{label:'Save',role:'button',signature:other}],undefined]){
    const w=made({looks:[seen({controls})]})
    assert.deepEqual(await w.task.perform(command(),{may:w.may}),result('failed',null))
    assert.equal(w.activates(),0)
  }
})

test('an inspect that rejects is failed, for nothing was pressed by it',async()=>{
  const w=made({looks:[new Error('helper gone')]})
  assert.deepEqual(await w.task.perform(command(),{may:w.may}),result('failed',null))
  assert.equal(w.activates(),0)
})

test('a no of may before the press: no activate',async()=>{
  const atPress=made({answers:[yes,no]})
  assert.deepEqual(await atPress.task.perform(command(),{may:atPress.may}),result('stopped',null))
  assert.equal(atPress.activates(),0)

  const atStart=made({answers:[no]})
  assert.deepEqual(await atStart.task.perform(command(),{may:atStart.may}),result('stopped',null))
  assert.equal(atStart.calls.length,0)

  const later=made({answers:[yes,yes,yes,no]})
  assert.deepEqual(await later.task.perform(command(),{may:later.may}),result('stopped','dispatched'))
  assert.equal(later.activates(),1)
})

test('an activate without a yes makes perform throw and is not sent again',async()=>{
  for(const activate of [()=>({ok:false}),()=>({}),()=>undefined,()=>{throw new Error('no reply')}]){
    const w=made({activate})
    await assert.rejects(w.task.perform(command(),{may:w.may}))
    assert.equal(w.activates(),1)
    assert.equal(w.calls.length,2)
  }
})

test('steps that is no list: invalid_input, and the adapter is not called',async()=>{
  for(const steps of [undefined,null,'Save',{length:1,0:save}]){
    const w=made()
    assert.equal(w.task.ready(command({steps})),'invalid_input')
    assert.deepEqual(await w.task.perform(command({steps}),{may:w.may}),result('failed',null))
    assert.equal(w.calls.length,0)
  }
})

test('an empty list of steps: invalid_input, and the adapter is not called',async()=>{
  const w=made()
  assert.equal(w.task.ready(command({steps:[]})),'invalid_input')
  assert.deepEqual(await w.task.perform(command({steps:[]}),{may:w.may}),result('failed',null))
  assert.equal(w.calls.length,0)
})

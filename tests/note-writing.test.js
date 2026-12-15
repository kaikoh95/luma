import test from 'node:test'
import assert from 'node:assert/strict'
globalThis.location={origin:'https://fixture.test'}
const {exchange}=await import('../site/public/workspace-pools.js')
delete globalThis.location
import {fixture} from './cloud-fixture.js'
import {handleOrganizer} from '../hub/organizer.js'

const thought='Team violet chose Tuesday. [02:12] The map needs a new caption.'
async function setup(t){
  const f=await fixture()
  t.after(f.close)
  const {hub,cloud,wire}=f
  const {metrics}=cloud.services
  const owner=await f.pair('owner','web','Owner')
  const calls=[]
  let next
  hub.ai.info=()=>({name:'House writer',enabled:true,local:true,provider:'apple'})
  const install=()=>metrics.install(async(input,args,job,self)=>{
    calls.push({input,args,job,self})
    return next?next():{reply:'Draft from the model',usage:{input:23,output:12}}
  })
  install()
  const send=async(data,target=owner)=>(await exchange(target.peer,'organizer',data,undefined,f.send)).data
  const local=async data=>{
    const r=await fetch(f.origin+'/v1/organizer',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+f.token},body:JSON.stringify(data)})
    assert.equal(r.status,200)
    return r.json()
  }
  const profile=(await send({op:'list'})).writing
  const preview={op:'insights',mode:'brief',text:thought,consent:true,revision:profile.revision}
  return {f,hub,owner,calls,send,local,wire,metrics,profile,preview,install,setNext:value=>next=value}
}
test('note insights travel privately over the owner link and remain drafts until an explicit save',async t=>{
  const {hub,send,local,owner,wire,metrics,calls,preview}=await setup(t)
  const note=(await local({op:'create',kind:'notes',text:'Unrelated text'})).notes[0]
  assert.deepEqual((await local({op:'draft',id:note.id})).note,note)
  for(const mode of ['brief','actions','decisions','tidy']){
    const draft=await send({...preview,mode})
    assert.deepEqual(draft,{text:'Draft from the model',model:'House writer'})
    const call=calls.at(-1)
    assert.equal(call.self,owner.id)
    assert.deepEqual(call.args,['--write'])
    assert.deepEqual(call.input.capabilities,[])
    assert.equal(call.job,undefined)
    assert.equal(call.input.context,'')
    assert.match(call.input.text,/Team violet/)
    assert.doesNotMatch(call.input.text,/Unrelated text/)
  }
  assert.equal(new Set(calls.map(c=>c.input.text)).size,4)
  assert.equal(hub.data.notes.length,1)
  assert.equal(hub.data.chatRuns.length,0)
  assert.equal(hub.data.goals.length,0)
  assert.equal(hub.data.jobs.length,0)
  assert.doesNotMatch(JSON.stringify(wire),/Team violet|House writer|Unrelated text|Draft from the model/)
  assert.doesNotMatch(JSON.stringify(hub.data),/Team violet|Draft from the model/)
  const usage=metrics.view(owner.id)
  assert.equal(usage.total.calls,4)
  assert.equal(usage.total.input,92)
  assert.equal(usage.total.output,48)
  assert.ok(usage.sessions.every(s=>s.category==='Notes'))
  const updated=await send({op:'edit',id:note.id,kind:'notes',version:note.version,text:thought})
  assert.equal(updated.notes[0].text,thought)
  await assert.rejects(send({op:'edit',id:note.id,kind:'notes',version:note.version,text:'Old draft'}),{status:409})
  assert.equal((await local({op:'draft',id:note.id})).note.text,thought)
})
test('checklist previews ask for open commitments and leave ambiguous output for human review',async t=>{
  const {hub,local,send,calls,preview,setNext}=await setup(t)
  const text='[03:12] Mira will print the map by Friday.\n- [x] Call Alex\nCould we visit again?'
  const note=(await local({op:'create',kind:'notes',text})).notes[0]
  for(const [mode,reply] of [
    ['brief','Next steps\n- [ ] Mira will print the map by Friday. [03:12]\nOpen questions\nCould we visit again?'],
    ['actions','- Mira will print the map by Friday. [03:12]\n- Could we visit again?'],
    ['actions','No confirmed open actions.']
  ]){
    setNext(()=>({reply}))
    const result=await send({...preview,mode,text:reply.startsWith('No confirmed')?'No decisions yet.':text})
    assert.equal(result.text,reply)
    const instruction=calls.at(-1).input.text
    assert.match(instruction,/confirmed, still-open/)
    assert.match(instruction,/marked \[x\] or \[X\]/)
    assert.match(instruction,/"- \[ \] "/)
    if(mode==='actions') assert.match(instruction,/plain sentence without a list marker/)
  }
  assert.deepEqual((await local({op:'draft',id:note.id})).note,note)
  assert.equal(hub.data.jobs.length,0)
})
test('note preview rejects members, stale consent, incompatible options and missing consent before dispatch',async t=>{
  const {f,hub,send,preview,calls,install}=await setup(t)
  const member=await f.pair(hub.manage({op:'create',name:'Member'}).account.id,'web')
  await assert.rejects(send({...preview,accountId:'owner'},member),{status:403})
  const client=await f.pair('owner','windows')
  await assert.rejects(send(preview,client),{status:403})
  for(const data of [{consent:false},{consent:'true'},{mode:'run'},{text:''},{text:'x'.repeat(5001)},{mode:'__proto__'}])
    await assert.rejects(send({...preview,...data}),{status:400})
  install()
  await assert.rejects(send(preview),{status:409})
  assert.equal(calls.length,0)
  assert.equal(hub.data.notes.length,0)
})
test('revocation during a generation discards its output and still counts the attempt',async t=>{
  const {hub,metrics,owner,setNext,preview}=await setup(t)
  const release=Promise.withResolvers(),started=Promise.withResolvers()
  t.after(()=>release.resolve({}))
  setNext(()=>{started.resolve();return release.promise})
  const pending=handleOrganizer(hub,owner.id,preview,metrics)
  await started.promise
  hub.unpair(owner.id,false)
  release.resolve({reply:'A private response'})
  await assert.rejects(pending,{status:403})
  assert.equal(metrics.view('mac').total.calls,1)
  assert.doesNotMatch(JSON.stringify(hub.data),/A private response/)
})
test('local AI previews ignore action-shaped results and never expose internal provider errors',async t=>{
  const {local,send,preview,calls,hub,setNext}=await setup(t)
  setNext(()=>({reply:'Choose a date',action:'timer',value:'100'}))
  const draft=await local(preview)
  assert.deepEqual(draft,{text:'Choose a date',model:'House writer'})
  assert.equal(calls[0].self,'mac')
  assert.equal(hub.data.timers.length,0)
  setNext(()=>({error:'Do not display this fixture'}))
  await assert.rejects(send(preview),e=>e.status===422 && !e.message.includes('fixture'))
  setNext(()=>{throw Error('Private failure')})
  await assert.rejects(send(preview),e=>e.status===503 && !e.message.includes('Private'))
  assert.equal(hub.data.notes.length,0)
})

test('library search and draft reads keep write receipts available, pin and checklist changes retain them',async t=>{
  const {hub,owner,send}=await setup(t)
  const note=(await send({op:'create',kind:'notes',text:'- [ ] Draft map #field'})).notes[0]
  const peer=hub.clipOwner(owner.id),writes=peer.history.length
  for(let i=0;i<125;i++){
    const result=await send({op:'list',noteQuery:i%2?'#field':'map'})
    assert.equal(result.notes[0].id,note.id)
  }
  assert.equal((await send({op:'draft',id:note.id})).note.version,note.version)
  assert.equal(peer.history.length,writes)
  const target={kind:'notes',id:note.id}
  const pinned=(await send({...target,op:'pin',version:note.version,pinned:true})).notes[0]
  const next=await send({...target,op:'toggle',line:0,checked:true,version:pinned.version,noteFilter:'tasks'})
  assert.equal(peer.history.length,writes+2)
  assert.equal(next.totalNotes,0)
  assert.equal(next.pinnedCount,1)
  assert.equal(next.openTaskCount,0)
})

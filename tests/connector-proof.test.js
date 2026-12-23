// Contract 5.6, parts 1 and 2: the challenge client and the store of jobs. The portal is a scripted send in front of the
// real grant operations of Contract 5.5 (site/lib/connector-grants.js). All data is synthetic and nothing is stored.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createChallenges} from '../hub/connector-challenge.js'
import {createProofs} from '../hub/connector-proof.js'
import {createGrants,validGrant,Refused} from '../site/lib/connector-grants.js'
import {clock as fakeClock,random as seeded} from './simulator/clock.js'

const hex=value=>createHash('sha256').update(value).digest('hex')
const canonicalLines=lines=>JSON.stringify(lines.map(({label,text})=>({label,text})))
const site='https://portal.example'
const key='k'.repeat(43)
const settle=()=>new Promise(done=>setImmediate(()=>setImmediate(done)))

// The portal: the real createGrants, with the coordinator's key put into each body by the caller, as Contract 5.6 says.
function portal(clock){
  const calls=[], verifiers=[]
  const create=()=>createGrants({now:clock.now,limit:()=>{},digest:hex,
    proof:(kind,value)=>{ if(value!==key) throw new Refused(403); return 'computer-1' },
    routes:{computer:()=>({owner:'owner-1'}),key:()=>true},
    account:async()=>({user:{account:'owner-1',expires:clock.now()+3600000},signedInAt:clock.now()})})
  let run=create()
  const state={calls,verifiers,lost:false,answer:null,
    restart(){ run=create() },
    async send(body,{signal}={}){
      calls.push({...body})
      assert.ok(signal instanceof AbortSignal)
      if(body.verifier) verifiers.push(body.verifier)
      if(state.lost) throw Object.assign(new Error('no answer'),{status:0})
      const whole={...body,key}
      assert.equal(validGrant(whole),true)
      try{
        const answer=await run({headers:{}},whole)
        return state.answer?await state.answer(body,answer):answer
      }catch(error){ throw Object.assign(new Error('refused'),{status:error.status??0}) }
    },
    // The owner's press on the approval page.
    async claim(challenge){
      const started=calls.find(call=>call.op==='startGrant' && call.challenge===challenge)
      const {kind,grant,connection,revision}=started
      await run({headers:{origin:site}},{op:'claimGrant',challenge,kind,grant,connection,revision})
    }}
  return state
}

function world({at=1_000_000,seed='proof'}={}){
  const clock=fakeClock({at}), grants=portal(clock), random=seeded(seed)
  const challenges=createChallenges({send:grants.send,site,clock,random})
  const proofs=createProofs({challenges,clock,random})
  return {clock,grants,challenges,proofs}
}

const digestOf=name=>'sha256:'+hex(name)
function job(over={}){
  const commits=[]
  return {commits,kind:'grant',title:'Connect an agent',label:'desk',yes:'Allow',
    lines:[{label:'Label',text:'desk'},{label:'Access',text:'Ask and look'}],digest:digestOf('grant-1'),
    connection:'conn_abcdefgh12345678',revision:1,need:['os','challenge'],
    commit:async proved=>{ commits.push(proved); return {ok:true,value:{done:commits.length}} },...over}
}
const challengeOf=state=>/#([a-f0-9]{64})\./.exec(state.approve.url)[1]
const textOf=url=>Buffer.from(url.slice(url.indexOf('.',url.indexOf('#'))+1),'base64url')
const approve=async(w,state)=>{ await w.grants.claim(challengeOf(state)); await w.clock.advance(2200) }

test('the shown text, its digest, the code and the address are those of Contract 5.5, byte for byte against a written example',async()=>{
  const clock=fakeClock({at:1_000_000}), sent=[]
  const challenges=createChallenges({site,clock,random:bytes=>Buffer.alloc(bytes,1),
    send:async body=>{ sent.push(body); return {ok:true,expires:1_300_000} }})
  const open=await challenges.open({kind:'grant',grant:'sha256:'+'a'.repeat(64),connection:'conn_abcdefgh12345678',
    revision:1,label:'desk',lines:[{label:'Label',text:'desk'},{label:'Without Luma',text:'Luma’s tools stop.'}]})
  const verifier='AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE'
  const challenge='56d5fa7333f6d747db42c239407e5da4c32f4c79f35d092b134fd35a402d9c5c'
  const shown='{"code":"56D5FA73","kind":"grant","label":"desk","lines":[{"label":"Label","text":"desk"},'+
    '{"label":"Without Luma","text":"Luma’s tools stop."}],"v":1}'
  assert.equal(hex(verifier),challenge)
  assert.deepEqual(sent,[{op:'startGrant',challenge,kind:'grant',grant:'a'.repeat(64),connection:'conn_abcdefgh12345678',
    revision:1,shown:'9a5b4f0c13e6324fdfaf33cb007faf35ed42b9b26ffac1ce1538885d3fe72c5d'}])
  assert.equal(open.code,'56D5FA73')
  assert.equal(open.url,site+'/approve#'+challenge+
    '.eyJjb2RlIjoiNTZENUZBNzMiLCJraW5kIjoiZ3JhbnQiLCJsYWJlbCI6ImRlc2siLCJsaW5lcyI6W3sibGFiZWwiOiJMYWJlbCIsInRleHQiOiJkZXNr'+
    'In0seyJsYWJlbCI6IldpdGhvdXQgTHVtYSIsInRleHQiOiJMdW1h4oCZcyB0b29scyBzdG9wLiJ9XSwidiI6MX0')
  assert.equal(textOf(open.url).toString('utf8'),shown)
  assert.equal(open.expires,1_300_000)
  open.cancel()
  await assert.rejects(open.done,{code:'cancelled'})
})

test('connect-needs-fresh-proof: a finish that differs in kind, grant, connection, revision or shown by one character commits nothing',async()=>{
  const flip=text=>text.slice(0,-1)+(text.endsWith('0')?'1':'0')
  const changes={kind:()=>'grand',grant:flip,connection:flip,revision:value=>value+1,shown:flip}
  for(const [field,change] of Object.entries(changes)){
    const w=world(), one=job()
    w.grants.answer=(body,answer)=>answer.ok && body.op==='finishGrant'?{...answer,[field]:change(answer[field])}:answer
    const state=await w.proofs.open(one,'app')
    assert.equal(w.proofs.yes({handoff:state.id,digest:one.digest}),true)
    await approve(w,state)
    assert.equal(one.commits.length,0,field)
    assert.deepEqual([w.proofs.state(state.id).state,w.proofs.state(state.id).code],['refused','card_changed'],field)
  }
  // The same answer, unchanged, commits.
  const w=world(), one=job()
  const state=await w.proofs.open(one,'app')
  w.proofs.yes({handoff:state.id,digest:one.digest})
  await approve(w,state)
  assert.equal(one.commits.length,1)
})

test('one proof alone commits nothing, in either order, for each row of the table of needs. Both commit once, also when both come at the same moment',async()=>{
  const rows=[
    ...['grant','change','resume'].flatMap(kind=>[{kind,surface:'app',need:['os','challenge']},{kind,surface:'portal',need:['challenge']}]),
    {kind:'resume',surface:'app',need:['os']},{kind:'resume',surface:'portal',need:['challenge']},
    {kind:'press',surface:'app',need:['os']},{kind:'press',surface:'portal',need:['challenge']}]
  for(const {kind,surface,need} of rows){
    for(const order of need.length===2?[need,[...need].reverse()]:[need]){
      const w=world(), one=job({kind,need})
      const state=await w.proofs.open(one,surface)
      assert.deepEqual(state.waits,need)
      assert.equal(state.approve===null,!need.includes('challenge'))
      await w.clock.advance(4400)
      assert.equal(one.commits.length,0)
      for(const [index,proof] of order.entries()){
        if(proof==='os') assert.equal(w.proofs.yes({handoff:state.id,digest:one.digest}),true)
        else await approve(w,state)
        await settle()
        assert.equal(one.commits.length,index===order.length-1?1:0,kind+' '+surface+' '+order)
        if(index<order.length-1) assert.deepEqual(w.proofs.state(state.id).waits,order.slice(index+1))
      }
      const ended=w.proofs.state(state.id)
      assert.deepEqual([ended.state,ended.code,ended.waits,ended.value],['done',null,[],{done:1}])
      const passport=need.includes('challenge')
      const proved=one.commits[0]
      assert.deepEqual(proved,{surface,owner:true,passport,proofClass:surface==='app'?'os-prompt':'passport-session',
        signedInAt:passport?proved.signedInAt:null})
      if(passport) assert.ok(proved.signedInAt>=1_000_000)
    }
  }
  // Both at the same moment: the press lands in the same turn as the portal's answer, before and after it.
  for(const first of ['os','portal']){
    const w=world(), one=job()
    let state
    w.grants.answer=async(body,answer)=>{
      if(body.op!=='finishGrant' || !answer.ok) return answer
      if(first==='os') w.proofs.yes({handoff:state.id,digest:one.digest})
      else queueMicrotask(()=>w.proofs.yes({handoff:state.id,digest:one.digest}))
      return answer
    }
    state=await w.proofs.open(one,'app')
    await approve(w,state)
    await w.clock.advance(4400)
    assert.equal(one.commits.length,1,first)
  }
})

test('yes for a job of the portal, a wrong digest, an ended job or a second time is false',async()=>{
  const w=world()
  const portalJob=job({connection:'conn_portal000000001',need:['challenge']})
  const fromPortal=await w.proofs.open(portalJob,'portal')
  assert.equal(w.proofs.yes({handoff:fromPortal.id,digest:portalJob.digest}),false)
  assert.equal(w.proofs.card(fromPortal.id),null)

  const one=job()
  const state=await w.proofs.open(one,'app')
  assert.match(state.id,/^press_[A-Za-z0-9_-]{22}$/)
  assert.deepEqual(w.proofs.card(state.id),{handoff:state.id,digest:one.digest,title:one.title,label:one.label,
    lines:one.lines,files:[],yes:'Allow',approve:state.approve.url})
  assert.equal(w.proofs.yes({handoff:state.id,digest:digestOf('another')}),false)
  assert.equal(w.proofs.yes({handoff:'press_'+'x'.repeat(22),digest:one.digest}),false)
  assert.deepEqual(w.proofs.state(state.id).waits,['os','challenge'])
  assert.equal(w.proofs.yes({handoff:state.id,digest:one.digest}),true)
  assert.equal(w.proofs.yes({handoff:state.id,digest:one.digest}),false)
  await approve(w,state)
  assert.equal(w.proofs.state(state.id).state,'done')
  assert.equal(w.proofs.yes({handoff:state.id,digest:one.digest}),false)
  assert.equal(w.proofs.card(state.id),null)

  const two=job({connection:'conn_cancelled000001'})
  const cancelled=await w.proofs.open(two,'app')
  w.proofs.cancel(cancelled.id)
  assert.equal(w.proofs.yes({handoff:cancelled.id,digest:two.digest}),false)
  assert.equal(two.commits.length,0)
})

test('five minutes, a cancel, a lost portal and a restart each end the job with its code, and no verifier is in any STATE, error or log',async t=>{
  const logged=[]
  for(const name of ['log','info','warn','error','debug']) t.mock.method(console,name,(...parts)=>logged.push(parts.join(' ')))
  const seen=[], verifiers=[]
  const ended=(w,id)=>{
    const state=w.proofs.state(id)
    seen.push(state)
    verifiers.push(...w.grants.verifiers)
    return [state.state,state.code,state.waits,state.approve]
  }

  // Five minutes.
  let w=world({seed:'time'}), one=job()
  let state=await w.proofs.open(one,'app')
  assert.equal(state.expires,1_300_000)
  seen.push(state)
  await w.clock.advance(299_999)
  assert.equal(w.proofs.state(state.id).state,'open')
  await w.clock.advance(1)
  assert.deepEqual(ended(w,state.id),['expired','expired',[],null])
  assert.equal(w.proofs.yes({handoff:state.id,digest:one.digest}),false)
  // It answers its state for ten minutes more and nothing else.
  await w.clock.advance(599_999)
  assert.equal(w.proofs.state(state.id).state,'expired')
  await w.clock.advance(1)
  assert.equal(w.proofs.state(state.id),null)
  assert.equal(w.proofs.cancel(state.id),null)

  // Five minutes of a job that waits for the press alone.
  w=world({seed:'press only'}); state=await w.proofs.open(job({need:['os']}),'app')
  await w.clock.advance(300_000)
  assert.deepEqual(ended(w,state.id),['expired','expired',[],null])

  // A cancel stops the asking too.
  w=world({seed:'cancel'}); state=await w.proofs.open(job(),'app')
  await w.clock.advance(2200)
  seen.push(w.proofs.cancel(state.id))
  const asked=w.grants.calls.length
  await w.clock.advance(60_000)
  assert.equal(w.grants.calls.length,asked)
  assert.deepEqual(ended(w,state.id),['cancelled','cancelled',[],null])

  // A lost portal is asked again until the time has run out.
  w=world({seed:'lost'}); one=job(); state=await w.proofs.open(one,'app')
  w.proofs.yes({handoff:state.id,digest:one.digest})
  w.grants.lost=true
  await w.clock.advance(6600)
  assert.equal(w.grants.calls.filter(call=>call.op==='finishGrant').length,3)
  assert.equal(w.proofs.state(state.id).state,'open')
  await w.clock.advance(300_000)
  assert.deepEqual(ended(w,state.id),['expired','expired',[],null])
  assert.equal(one.commits.length,0)

  // A portal that restarted no longer knows the challenge.
  w=world({seed:'portal restart'}); state=await w.proofs.open(job(),'app')
  w.grants.restart()
  await w.clock.advance(2200)
  assert.deepEqual(ended(w,state.id),['refused','not_connected',[],null])

  // The coordinator stops, and the one that starts after it knows nothing of the job.
  w=world({seed:'hub restart'}); state=await w.proofs.open(job(),'app')
  w.proofs.close(); w.challenges.close()
  await w.clock.advance(4400)
  assert.deepEqual(ended(w,state.id),['cancelled','cancelled',[],null])
  assert.equal(world().proofs.state(state.id),null)

  // A refused start keeps nothing.
  for(const [status,code] of [[429,'limit_reached'],[401,'not_connected'],[403,'not_connected'],[0,'coordinator_offline']]){
    w=world({seed:'refused '+status}); one=job()
    const send=w.grants.send
    const challenges=createChallenges({site,clock:w.clock,random:seeded('r'+status),
      send:async(body,options)=>{ await send(body,options); throw Object.assign(new Error(body.challenge),{status}) }})
    const proofs=createProofs({challenges,clock:w.clock,random:seeded('p'+status)})
    const error=await proofs.open(one,'app').then(()=>null,caught=>caught)
    assert.deepEqual([error.code,error.status],[code,409])
    seen.push({message:error.message,stack:error.stack,...error})
  }

  assert.ok(verifiers.length>0)
  const everything=JSON.stringify(seen)+logged.join('\n')
  for(const verifier of verifiers){
    assert.equal(verifier.length,43)
    assert.equal(everything.includes(verifier),false)
  }
})

test('a ninth job is refused, and a new one for the same thing cancels the old one',async()=>{
  const w=world(), states=[]
  for(let n=1;n<=8;n++) states.push(await w.proofs.open(job({connection:'conn_number00000000'+n,need:['os']}),'app'))
  const ninth=job({connection:'conn_number000000009',need:['os','challenge']})
  await assert.rejects(w.proofs.open(ninth,'app'),{code:'limit_reached'})
  assert.equal(w.grants.calls.length,0)
  const again=await w.proofs.open(job({connection:'conn_number000000001',need:['os']}),'app')
  assert.notEqual(again.id,states[0].id)
  assert.equal(w.proofs.state(states[0].id).state,'cancelled')
  assert.equal(w.proofs.card(states[0].id),null)
  assert.equal(w.proofs.state(again.id).state,'open')
  for(const state of states.slice(1)) assert.equal(w.proofs.state(state.id).state,'open')
  // Another digest is another thing.
  await assert.rejects(w.proofs.open(job({connection:'conn_number000000002',digest:digestOf('other'),need:['os']}),'app'),{code:'limit_reached'})
  // An ended job leaves its place.
  w.proofs.cancel(states[1].id)
  assert.equal((await w.proofs.open(ninth,'app')).state,'open')
})

test('the cut: a line of 60,000 bytes, a grant of 40 long targets and a card of 200 short lines each give a shown text of at most 8,000 bytes that names what was cut by size, number and digest. grant is unchanged, and card(id) for the app has every text whole',async()=>{
  const cases={
    line:[{label:'Goal',text:'é'.repeat(30_000)},{label:'Machine',text:'desk'}],
    targets:Array.from({length:40},(_,n)=>({label:'Access',text:'target '+n+' '+'🙂'.repeat(100)+'x'.repeat(400)})),
    short:Array.from({length:200},(_,n)=>({label:'Field: '+n,text:'value number '+n+' of the card'}))
  }
  for(const [name,lines] of Object.entries(cases)){
    const w=world({seed:name}), one=job({kind:'press',lines,need:['os','challenge'],connection:'hand_'+'h'.repeat(32)})
    const state=await w.proofs.open(one,'app')
    const bytes=textOf(state.approve.url), shown=JSON.parse(bytes.toString('utf8'))
    assert.ok(bytes.length<=8000,name+' '+bytes.length)
    assert.equal(w.grants.calls[0].shown,hex(bytes))
    assert.equal(w.grants.calls[0].grant,one.digest.slice('sha256:'.length))
    const card=w.proofs.card(state.id)
    assert.equal(card.digest,one.digest)
    assert.deepEqual(card.lines,lines)
    const last=shown.lines.at(-1)
    const kept=last.label==='And more'?shown.lines.slice(0,-1):shown.lines
    for(const [n,line] of kept.entries()){
      const whole=lines[n].text
      assert.equal(line.label,lines[n].label)
      if(line.text===whole) continue
      assert.ok(line.text.startsWith(Array.from(whole).slice(0,200).join('')),name)
      assert.ok(line.text.includes(Buffer.byteLength(whole)+' bytes'),name)
      assert.ok(line.text.includes(hex(whole)),name)
    }
    if(name==='line') assert.deepEqual([shown.lines.length,shown.lines[1]],[2,lines[1]])
    else {
      const rest=lines.slice(kept.length)
      assert.equal(last.label,'And more')
      assert.ok(last.text.includes(rest.length+' lines'),last.text)
      assert.ok(last.text.includes(hex(canonicalLines(rest))),last.text)
      // As few lines as possible are folded: one more line would not have fitted.
      const wider={...shown,lines:[...kept,rest[0],last]}
      if(name==='short') assert.ok(Buffer.byteLength(JSON.stringify(wider))>8000)
    }
    w.proofs.close()
  }
})

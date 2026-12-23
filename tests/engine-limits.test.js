import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asks, limits as caps, moves } from '../hub/engine-contract.js'
import { createActivity } from '../hub/engine-activity.js'
import { openJournal } from '../hub/engine-journal.js'
import { createLimits } from '../hub/engine-limits.js'
import { sameShape } from './simulator/doubles.js'
import { createStore } from './simulator/store.js'

const hour=3600000, day=24*hour
const refused=code=>({ok:false,code,at:null,entries:[]})
const zero={runs:0,dispatches:0,calls:0,wallMs:0,outputBytes:0,money:null,raises:0,asks:0,drafts:0,draftBytes:0,
  addresses:0,fetches:0,webBytes:0,localMs:0}
const ask=fields=>({...zero,...fields})

const account='acct-1', machine='m-1'
const ref=(id,at=machine)=>({kind:'connection',id,account,machine:at,grant:1,origin:{connection:id,grant:1}})
const ownerRef={kind:'coordinator',id:'m-0',account,machine:'m-0',grant:'none',origin:'none'}
const record=(id,device='none',door='local')=>({v:1,id,account,confirmedBy:account,constellation:'c-1',door,device,
  label:'synthetic',reportedName:'synthetic',scopes:[],registryRevision:1,grantRevision:1,limits:{},switches:{version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',
    own_note_save:'press',web_address:'press'},
  approved:{by:account,at:1,surface:'app'},lastUse:1,base:'active',holds:[]})

function world(){
  const time={now:10*day}
  const clock={now:()=>time.now,sleep:async()=>{}}
  let drawn=0
  const limits=createLimits({clock,limits:caps,newId:prefix=>prefix+(++drawn)})
  const store=createStore({clock})
  const reopen=()=>openJournal({store,clock,moves,versions:[1,0]})
  const w={time,clock,limits,store,journal:reopen()}
  w.reopen=async()=>{ await w.journal.close(); w.journal=reopen() }
  let runs=0
  const head=(from,run,operation)=>({epoch:1,workspace:'ws-1',account,requester:from,run,step:null,operation})
  w.write=(entries,changes=[])=>w.journal.transact(()=>({entries,changes}),{flush:true})
  w.put=record_=>w.write([{...head(ownerRef,null,null),type:'connection',record:record_}])
  // One admission: fits and, on a yes, reserve, in the one transaction as the gate does it.
  w.admit=async(from,fields,{own=null,parent=null}={})=>{
    const run='run_'+(++runs), operation='op_'+runs
    const actor=from.origin==='none'?from.kind+':'+from.id:'connection:'+from.origin.connection
    return w.journal.transact(view=>{
      const said=limits.fits(view,actor,ask(fields),own)
      if(!said.ok) return {entries:[],changes:[],value:said}
      const made=limits.reserve(view,actor,ask(fields),parent)
      const opened={type:'run.opened',chat:'chat_1',turn:'turn_1',kind:'command',parent:null,contract:1,registry:1,
        asked:[0],deadline:null,automation:null,draftedBy:null}
      return {entries:[opened,...made.entries].map(e=>({...head(from,run,operation),...e})),changes:[],
        value:{ok:true,run,operation,reservation:made.reservation}}
    },{flush:true})
  }
  w.settle=(made,from,used)=>w.journal.transact(view=>({entries:limits.settle(view,made.reservation,used)
    .entries.map(e=>({...head(from,made.run,made.operation),...e})),changes:[]}),{flush:true})
  w.fits=(from,fields,own=null)=>limits.fits(w.journal.view,'connection:'+from.id,ask(fields),own)
  return w
}

test('parallel reservations never pass the same remainder', async()=>{
  const w=world(), a=ref('conn_a'), b=ref('conn_b','m-2')
  const made=await Promise.all([a,a,a,b].map(from=>w.admit(from,{runs:1})))
  assert.deepEqual(made.map(m=>m.ok),[true,true,false,false])
  assert.equal(made[2].code,'limit_reached')
  const asked=await Promise.all(Array.from({length:52},()=>w.admit(a,{asks:1})))
  assert.equal(asked.filter(m=>m.ok).length,caps.asksPerDay)
})

test('unpriced and stopped work counts at its bound', async()=>{
  const w=world(), a=ref('conn_a'), full=caps.localOnly.dayMs
  const lost=await w.admit(a,{localMs:full})
  await w.settle(lost,a,null)
  assert.deepEqual(w.fits(a,{localMs:1}),refused('limit_reached'))
  const done=await w.admit(ref('conn_b','m-2'),{localMs:full})
  await w.settle(done,ref('conn_b','m-2'),ask({localMs:10}))
  assert.equal(w.fits(ref('conn_b','m-2'),{localMs:full-10}).ok,true)
})

test('a money figure has no price here and is refused', async()=>{
  const w=world(), a=ref('conn_a')
  assert.deepEqual(w.fits(a,{money:1}),refused('unpriced_route'))
  assert.deepEqual(w.fits(a,{money:0}),refused('unpriced_route'))
  assert.equal(w.fits(a,{money:null}).ok,true)
  assert.equal((await w.admit(ownerRef,{money:1})).ok,true)
})

test('counters survive a restart and roll over 24 hours', async()=>{
  const w=world(), a=ref('conn_a')
  const made=await w.admit(a,{asks:caps.asksPerDay})
  await w.settle(made,a,ask({asks:caps.asksPerDay}))
  await w.reopen()
  assert.deepEqual(w.fits(a,{asks:1}),refused('limit_reached'))
  w.time.now+=day-1
  assert.equal(w.fits(a,{asks:1}).ok,false)
  w.time.now+=2
  assert.equal(w.fits(a,{asks:1}).ok,true)
})

test('a refusal costs the same whatever the message holds', ()=>{
  const {limits,time}=world()
  for(let i=0;i<caps.callsPerMinute.local;i++) assert.equal(limits.admit('connection:conn_a','local').ok,true)
  // admit is told who and by which door. A message handed to it anyway is never looked at.
  const message=new Proxy({},{get(){ throw new Error('read') },ownKeys(){ throw new Error('read') }})
  assert.equal(limits.admit.length,2)
  assert.deepEqual(limits.admit('connection:conn_a','local',message),refused('limit_reached'))
  for(let i=0;i<caps.callsPerMinute.paired;i++) assert.equal(limits.admit('no-connection','paired').ok,true)
  assert.deepEqual(limits.admit('no-connection','paired'),refused('limit_reached'))
  // Strangers take nothing from the share of all connections, which is allLocal.
  for(let i=0;i<caps.callsPerMinute.local;i++) assert.equal(limits.admit('connection:conn_b','bridge').ok,true)
  assert.deepEqual(limits.admit('connection:conn_c','local'),refused('limit_reached'))
  for(const door of ['app','portal','device','schedule']) assert.equal(limits.admit('connection:conn_a',door).ok,true)
  time.now+=60000
  assert.equal(limits.admit('connection:conn_a','local').ok,true)
})

const tick=()=>new Promise(resolve=>setImmediate(resolve))
// Starts waiters and records the order in which they are let in. Each is released by its own handle.
function queue(take){
  const order=[], releases={}
  return {order,releases,start(name,signal){
    return take(name,signal).then(release=>{ order.push(name); releases[name]=release })
  }}
}

test('the owner enters the model slot first', async()=>{
  const {limits}=world()
  const slot=queue((name,signal)=>limits.enter('p-1',name.replace(/\d$/,''),signal))
  const all=[slot.start('connection1'),slot.start('learning1'),slot.start('connection2')]
  await tick()
  all.push(slot.start('owner1'),slot.start('owner2'))
  const gone=new AbortController()
  const left=assert.rejects(slot.start('owner3',gone.signal))
  gone.abort()
  await left
  for(const name of ['connection1','owner1','owner2','connection2','learning1']){
    await tick()
    assert.equal(slot.order.at(-1),name)
    slot.releases[name](); slot.releases[name]()
  }
  await Promise.all(all)
  let other=false
  await limits.enter('p-1','connection')
  limits.enter('p-2','learning').then(()=>{ other=true })
  await tick()
  assert.equal(other,true)
})

test('one turn at a time in a chat', async()=>{
  const {limits}=world()
  const turns=queue((name,signal)=>limits.turn(name.slice(0,-1),signal))
  const all=[turns.start('a1'),turns.start('a2'),turns.start('a3'),turns.start('b1')]
  await tick()
  assert.deepEqual(turns.order,['a1','b1'])
  turns.releases.a1()
  await tick()
  assert.deepEqual(turns.order,['a1','b1','a2'])
  turns.releases.a2(); turns.releases.a2()
  await tick()
  assert.deepEqual(turns.order,['a1','b1','a2','a3'])
  turns.releases.a3()
  await Promise.all(all)
})

test('the real part has the shape of its stand-in (sameShape)', ()=>{
  const {limits,clock}=world()
  assert.deepEqual(sameShape(limits,'limits'),[])
  assert.deepEqual(sameShape(createActivity({clock,secret:Buffer.alloc(32,7)}),'activity'),[])
})

test('a recheck leaves out the reservation the call already holds', async()=>{
  const w=world(), a=ref('conn_a')
  const made=await w.admit(a,{runs:1,asks:caps.asksPerDay})
  assert.equal(w.fits(a,{asks:caps.asksPerDay}).ok,false)
  assert.equal(w.fits(a,{asks:caps.asksPerDay,runs:2},made.operation).ok,true)
  assert.equal(w.fits(a,{asks:caps.asksPerDay},'op_other').ok,false)
})

test('a run that waits for its start holds no place, one that waits later keeps it, and the third press finds none', async()=>{
  const w=world(), a=ref('conn_a')
  const start={...asks.dispatch,runs:0}
  const waiting=[]
  for(let i=0;i<3;i++) waiting.push(await w.admit(a,start))
  assert.deepEqual(waiting.map(m=>m.ok),[true,true,true])
  const press=made=>w.journal.transact(view=>{
    const said=w.limits.fits(view,'connection:conn_a',ask({runs:1}),made.operation)
    if(!said.ok) return {entries:[],changes:[],value:said}
    const place=w.limits.reserve(view,'connection:conn_a',ask({runs:1}),null)
    return {entries:place.entries.map(e=>({epoch:1,workspace:'ws-1',account,requester:a,run:made.run,step:null,
      operation:made.operation,...e})),changes:[],value:{ok:true,...made,reservation:place.reservation}}
  },{flush:true})
  const first=await press(waiting[0]), second=await press(waiting[1])
  assert.deepEqual([first.ok,second.ok],[true,true])
  assert.deepEqual(await press(waiting[2]),refused('limit_reached'))
  assert.equal(w.journal.view.running(null).length,2)
  await w.settle(first,a,zero)
  assert.equal((await press(waiting[2])).ok,true)
})

test("the owner's own calls are counted and never refused", async()=>{
  const w=world()
  for(let i=0;i<200;i++) assert.equal(w.limits.admit('coordinator:m-0','local').ok,true)
  for(let i=0;i<5;i++) assert.equal((await w.admit(ownerRef,{runs:1,asks:caps.asksPerDay})).ok,true)
  assert.equal(w.journal.view.used('coordinator:m-0',0).open.asks,5*caps.asksPerDay)
  // And they take no place and no share from a connection.
  assert.equal((await w.admit(ref('conn_a'),{runs:2,asks:1})).ok,true)
  for(let i=0;i<10;i++) assert.equal(w.limits.hold('coordinator:m-0').ok,true)
  assert.equal(w.limits.hold('connection:conn_a').ok,true)
})

test('a finished run counts what it used and holds no place', async()=>{
  const w=world(), a=ref('conn_a')
  const made=await w.admit(a,{...asks.words})
  await w.admit(a,{runs:1})
  assert.equal(w.fits(a,{runs:1}).ok,false)
  await w.settle(made,a,ask({asks:1,calls:2}))
  assert.equal(w.fits(a,{runs:1}).ok,true)
  const {settled}=w.journal.view.used('connection:conn_a',0)
  assert.equal(settled.calls,2)
  assert.equal(settled.runs??0,0)
})

const draftIn=(w,from,n,bytes,operation)=>{
  const id='draft_'+from.id+n, text='x'.repeat(bytes), author={kind:'connection',id:from.id,label:'none'}
  const head={epoch:1,workspace:'ws-1',account,requester:from,run:'run_d'+id,step:null,operation:operation??'op_'+id}
  return w.write([{...head,type:'draft.staged',draft:id,target:{kind:'note',id:'note-1',revision:1},base:1,
    patch:'text_'+id,patchDigest:'p',author,expires:1}],[
    {table:'texts',id:'text_'+id,value:{id:'text_'+id,author,text,bytes,sha:'s'}},
    {table:'drafts',id,value:{kind:'draft',id,revision:1,title:'Synthetic',account,workspace:'ws-1',author,
      draftedBy:null,withheld:false,restrictedTo:'none',draftOf:from.id,ownerOfChat:'none',universe:'none',
      status:'known',operation:null,digest:null,body:{}}}])
}

test('drafts are counted while they are open', async()=>{
  const w=world(), a=ref('conn_a'), b=ref('conn_b')
  await w.put(record('conn_a')); await w.put(record('conn_b'))
  for(let n=0;n<caps.drafts.open-1;n++) await draftIn(w,a,n,10)
  assert.equal(w.fits(a,{drafts:1}).ok,true)
  await draftIn(w,b,0,10)
  // The machine's union: 19 of one connection and 1 of the other fill the figure for both.
  assert.deepEqual(w.fits(a,{drafts:1}),refused('limit_reached'))
  assert.deepEqual(w.fits(b,{drafts:1}),refused('limit_reached'))
  assert.equal(w.fits(ref('conn_z','m-9'),{drafts:1}).ok,true)
  await w.write([{epoch:1,workspace:'ws-1',account,requester:a,run:null,step:null,operation:null,
    type:'draft.closed',draft:'draft_conn_a0',how:'discarded'}],[{table:'drafts',id:'draft_conn_a0',value:null}])
  assert.equal(w.fits(a,{drafts:1}).ok,true)
  assert.equal(w.fits(a,{draftBytes:caps.drafts.bytes-190}).ok,true)
  assert.deepEqual(w.fits(a,{draftBytes:caps.drafts.bytes-189}),refused('budget_reached'))
})

test('a hosted connection has no machine, so only it and all connections are counted', async()=>{
  const w=world(), a=ref('conn_a','none'), b=ref('conn_b','none')
  await w.put(record('conn_a','none','hosted')); await w.put(record('conn_b','none','hosted'))
  for(let n=0;n<caps.drafts.open;n++) await draftIn(w,a,n,10)
  assert.equal(w.fits(a,{drafts:1}).ok,false)
  assert.equal(w.fits(b,{drafts:1}).ok,true)
})

const card=(w,from,n,body={})=>{
  const head={epoch:1,workspace:'ws-1',account,requester:from,run:'run_h'+from.id+n,step:null,operation:'op_h'+from.id+n}
  const target={kind:'note',id:'note-1',revision:1}
  const admission={via:'local',connection:from.id,grant:1,epoch:1,registry:1,switches:null,standing:'owner',
    constellation:'c-1',review:false,at:1}
  return w.write([{...head,type:'operation.reserved',action:'notes.save',version:1,target,digest:'d',input:'text_in',
    chat:null,origin:'connection',keySha:'k',minted:false,separateFrom:null,deadline:null,base:null,commit:null,admission},
  {...head,type:'handoff.raised',handoff:'hand_'+from.id+n,class:'approval',reason:null,target,digest:'cd',card:'text_c',
    pinned:[],candidates:null,decline:null,prompt:null,expires:1,control:'press',private:false,answerers:'owner',...body}])
}

test('open cards and held reads are counted against their own figures', async()=>{
  const w=world(), a=ref('conn_a'), b=ref('conn_b')
  for(let n=0;n<caps.openCards.each;n++) await card(w,a,n)
  // A draft's card and a choice of the asker are none of the owner's open cards.
  await card(w,b,0,{class:'save'}); await card(w,b,1,{class:'ambiguity',answerers:'asker'})
  assert.deepEqual(w.fits(a,{raises:1}),refused('limit_reached'))
  assert.equal(w.fits(a,{asks:1}).ok,true)
  assert.equal(w.fits(b,{raises:1}).ok,true)
  for(const id of ['conn_b','conn_c']) for(let n=2;n<5;n++) await card(w,ref(id),n)
  await card(w,ref('conn_d'),0)
  assert.deepEqual(w.fits(ref('conn_e'),{raises:1}),refused('limit_reached'))
  const held=[w.limits.hold('connection:conn_a'),w.limits.hold('connection:conn_a')]
  assert.deepEqual(w.limits.hold('connection:conn_a'),refused('limit_reached'))
  w.limits.hold('connection:conn_b'); w.limits.hold('connection:conn_b')
  assert.deepEqual(w.limits.hold('connection:conn_c'),refused('limit_reached'))
  held[0].release(); held[0].release()
  assert.equal(w.limits.hold('connection:conn_c').ok,true)
  assert.equal(w.limits.hold('connection:conn_c').ok,false)
})

test('a bound that a reconcile replaced counts no more', async()=>{
  const w=world(), a=ref('conn_a')
  const made=await w.admit(a,{localMs:caps.localOnly.dayMs})
  await w.settle(made,a,null)
  assert.equal(w.fits(a,{localMs:1}).ok,false)
  await w.settle(made,a,ask({localMs:5}))
  assert.equal(w.fits(a,{localMs:caps.localOnly.dayMs-5}).ok,true)
})

test('a child reserves out of its parent, and only its cards count beside it', async()=>{
  const w=world(), a=ref('conn_a')
  const parent=await w.admit(a,{asks:caps.asksPerDay})
  const child=await w.admit(a,{raises:1},{own:parent.operation,parent:parent.reservation})
  assert.equal(child.ok,true)
  assert.equal(w.journal.view.used('connection:conn_a',0).open.asks,caps.asksPerDay)
  assert.equal(w.journal.view.used('connection:conn_a',0).open.raises,1)
  // A recheck of the parent's operation takes the parent's amounts out and leaves the child's card counted.
  assert.equal(w.fits(a,{asks:caps.asksPerDay},parent.operation).ok,true)
})

const activityRow={connection:'conn_a',action:'notes.save',target:'note-1',state:'done',receipt:'rcpt_1',route:'direct',
  count:1,address:null}
const usageRow={requester:ref('conn_a'),run:'run_1',call:'call_1',kind:'turn',input:5,cacheRead:0,cacheWrite:0,output:3,reasoning:0,
  source:'provider',price:'unpriced'}

// Appends what a function of activity answered to the real journal, at a time of the test's choosing.
const keep=async(w,made,at,run)=>{
  assert.ok(made.entries.length,JSON.stringify(made))
  w.time.now=at
  await w.write(made.entries.map(e=>({epoch:1,workspace:'ws-1',account,requester:ownerRef,run:run??null,step:null,
    operation:null,...e})))
}

test('a row with any other field is refused', async()=>{
  const w=world(), activity=createActivity({clock:w.clock,secret:Buffer.alloc(32,7)})
  const wrong=(fn,row,at)=>assert.deepEqual(activity[fn](row),{ok:false,code:'invalid_input',at,entries:[]})
  for(const fn of ['effect','read']){
    wrong(fn,{...activityRow,note:'x'},'row.note')
    wrong(fn,{...activityRow,seq:1},'row.seq')
    wrong(fn,{...activityRow,address:{domain:'example.com',digest:'d',length:9,path:'/a'}},'row.address.path')
    // Nor content in a field that there is: no sentence, no whole address, no state or route of another kind.
    wrong(fn,{...activityRow,address:{domain:'mail.example.com',digest:'d',length:9}},'row.address.domain')
    wrong(fn,{...activityRow,target:'a sentence somebody chose'},'row.target')
    wrong(fn,{...activityRow,address:{domain:'example.com/a',digest:'d',length:9}},'row.address.domain')
    wrong(fn,{...activityRow,state:'fine'},'row.state')
    wrong(fn,{...activityRow,route:'local'},'row.route')
    const {receipt,...short}=activityRow
    wrong(fn,short,'row.receipt')
    assert.deepEqual(activity[fn](activityRow).entries,[{type:'activity',kind:fn,row:activityRow}])
    await keep(w,activity[fn](activityRow),w.time.now)
  }
  wrong('usage',{...usageRow,text:'x'},'row.text')
  wrong('usage',{...usageRow,kind:'other'},'row.kind')
  assert.deepEqual(activity.usage(usageRow).entries,[{type:'activity',kind:'usage',row:usageRow}])
})

test('a refusal writes one row with its route, and the server log takes a code and opaque IDs', ()=>{
  const {clock,journal}=world(), lines=[]
  const activity=createActivity({clock,secret:Buffer.alloc(32,7)})
  const route={local:'direct',app:'direct',portal:'relay',device:'relay',paired:'relay',hosted:'hosted',bridge:'bridge',
    schedule:'none'}
  for(const [door,expected] of Object.entries(route))
    assert.equal(activity.refused(journal.view,{code:'paused',connection:'none',door}).entries[0].row.route,expected)
  assert.deepEqual(activity.refused(journal.view,{code:'budget_reached',connection:'conn_a',door:'local'}).entries,
    [{type:'activity',kind:'refused',row:{connection:'conn_a',action:'none',target:'none',state:'blocked',receipt:'none',route:'direct',
      count:1,address:null,code:'budget_reached'}}])
  const error=console.error
  console.error=line=>lines.push(line)
  try {
    activity.log('busy',['run_1','op_2'])
    activity.log('a sentence',['run_1'])
    activity.log('busy',['text that came from outside'])
  } finally { console.error=error }
  assert.deepEqual(lines,['luma busy run_1 op_2','luma unknown run_1','luma busy'])
})

const ownerRequester={kind:'coordinator',id:'m-0',account:{id:account,standing:'owner'},origin:'none'}

test('effect rows stay 90 days and read rows are rolled up', async()=>{
  const w=world(), {time}=w
  const activity=createActivity({clock:w.clock,secret:Buffer.alloc(32,7)})
  const start=200*day
  await keep(w,activity.effect(activityRow),start)
  await keep(w,activity.effect(activityRow),start+1)
  const read={...activityRow,action:'notes.read',receipt:'none'}
  await keep(w,activity.read(read),start)
  await keep(w,activity.read({...read,target:'note-2',count:2}),start+59999)
  await keep(w,activity.read(read),start+60000)
  await keep(w,activity.read({...read,connection:'conn_b'}),start+60000)
  for(const at of [start,start+hour]) await keep(w,activity.refused(w.journal.view,{code:'paused',connection:'none',door:'local'}),at)
  await keep(w,activity.refused(w.journal.view,{code:'paused',connection:'none',door:'local'}),start+day)
  await keep(w,activity.refused(w.journal.view,{code:'paused',connection:'conn_a',door:'local'}),start)
  await keep(w,activity.refused(w.journal.view,{code:'paused',connection:'conn_a',door:'local'}),start)
  await keep(w,activity.usage(usageRow),start)
  time.now=start+day
  const seen=()=>activity.list(w.journal.view,ownerRequester)
  assert.deepEqual(seen().map(row=>[row.seq,row.connection,row.action,row.target,row.count]),[
    [1,'conn_a','notes.save','note-1',1],[2,'conn_a','notes.save','note-1',1],
    [4,'conn_a','notes.read','note-2',3],[5,'conn_a','notes.read','note-1',1],[6,'conn_b','notes.read','note-1',1],
    [8,'none','none','none',2],[9,'none','none','none',1],
    [10,'conn_a','none','none',1],[11,'conn_a','none','none',1]])
  assert.deepEqual(seen()[0],{seq:1,at:start,...activityRow})
  // A simulated 90 days of reads drop no effect row, and only age does.
  for(let n=0;n<500;n++) await keep(w,activity.read(read),start+day+n*1000)
  time.now=start+caps.activityDays*day
  assert.deepEqual(seen().slice(0,2).map(row=>row.seq),[1,2])
  time.now+=2
  assert.equal(seen().some(row=>row.action==='notes.save'),false)
  // The owner alone, on an owner surface.
  assert.ok(activity.list(w.journal.view,{...ownerRequester,kind:'web'}).length)
  for(const other of [{kind:'connection',origin:{connection:'conn_a',grant:1}},{kind:'run'},{kind:'device'},
    {account:{id:account,standing:'member'}},{origin:{connection:'conn_a',grant:1}}])
    assert.deepEqual(activity.list(w.journal.view,{...ownerRequester,...other}),[])
})

test("each attempt counts once in the run's total", async()=>{
  const w=world(), {clock}=w
  const activity=createActivity({clock,secret:Buffer.alloc(32,7)})
  await keep(w,activity.usage(usageRow),clock.now(),'run_1')
  await keep(w,activity.usage({...usageRow,call:'call_2',kind:'retry',input:7}),clock.now(),'run_1')
  // call_1 written again, as after a reconcile: the newest stands.
  await keep(w,activity.usage({...usageRow,input:9}),clock.now(),'run_1')
  // The total as Contract L reads it from view.activity().
  const calls=new Map(w.journal.view.activity().filter(e=>e.kind==='usage' && e.run==='run_1').map(e=>[e.row.call,e.row]))
  assert.equal([...calls.values()].reduce((total,row)=>total+row.input,0),16)
  assert.deepEqual(activity.list(w.journal.view,ownerRequester),[])
})

test('a step of a run raises no card past the figure of the day', async()=>{
  const w=world(), a=ref('conn_a')
  const run=await w.admit(a,{raises:1})
  const step={own:run.operation,parent:run.reservation}
  for(let n=1;n<caps.raisesPerDay;n++) assert.equal((await w.admit(a,{raises:1},step)).ok,true)
  assert.deepEqual(await w.admit(a,{raises:1},step),refused('limit_reached'))
  assert.deepEqual(await w.admit(a,{raises:1}),refused('limit_reached'))
})

test('the last free draft place is given once before either draft is staged', async()=>{
  const w=world(), a=ref('conn_a'), b=ref('conn_b')
  await w.put(record('conn_a')); await w.put(record('conn_b'))
  for(let n=0;n<caps.drafts.open-1;n++) await draftIn(w,a,n,10)
  const two=await Promise.all([a,b].map(from=>w.admit(from,{drafts:1,draftBytes:100})))
  assert.deepEqual(two.map(m=>m.ok),[true,false])
  assert.equal(two[1].code,'limit_reached')
  // The bytes of the open reservation count too: 190 are staged and 100 reserved.
  assert.equal(w.fits(a,{draftBytes:caps.drafts.bytes-290}).ok,true)
  assert.deepEqual(w.fits(a,{draftBytes:caps.drafts.bytes-289}),refused('budget_reached'))
  // Staged while its reservation is still open, it is one draft and not two.
  await draftIn(w,a,'last',100,two[0].operation)
  assert.equal(w.fits(a,{draftBytes:caps.drafts.bytes-290}).ok,true)
  await w.settle(two[0],a,ask({drafts:1,draftBytes:100}))
  assert.equal(w.fits(a,{draftBytes:caps.drafts.bytes-290}).ok,true)
  assert.equal(w.fits(a,{drafts:1}).ok,false)
})

test('no row is lost over the domain of its address', ()=>{
  const {clock}=world(), activity=createActivity({clock,secret:Buffer.alloc(32,7)})
  const made=domain=>activity.read({...activityRow,address:{domain,digest:'d',length:30}})
  const stored=domain=>made(domain).entries[0]?.row.address.domain
  for(const domain of ['example.com','my_host.com','a_b.my_host','localhost','192.0.2.7','[::1]','[2001:db8::1]'])
    assert.equal(stored(domain),domain)
  assert.equal(stored('example.com.'),'example.com')
  assert.equal(stored('com.'),'com')
  for(const domain of ['mail.example.com','1.2.3.4.5','999.0.2.7','::1','[::1]/a','[example.com]','example.com..'])
    assert.equal(made(domain).at,'row.address.domain',domain)
})

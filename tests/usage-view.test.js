import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import { Metrics } from '../hub/metrics.js'
import { createUsageView } from '../hub/usage-view.js'
import { money, runReceipt, sessionWork, workSummary } from '../web/usage-report.js'
import { createStore } from './simulator/store.js'

// The values of Contracts 5.10, J and L as plain data. The journal is that of step 2, which checks every form.
const NOW=Date.parse('2026-06-15T12:00:00Z'), day=86400000
const all=['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves=Object.fromEntries(all.map(state=>[state,all.filter(next=>next!==state)]))
const machines={'m-0':'Desk','m-2':'Laptop'}
const titles={'chat-old':'Harbour survey'}
const names={machine:id=>machines[id]??id, chat:id=>titles[id]??null}
const account='acct-1'
const ref=(x={})=>({kind:'coordinator',id:'m-0',account,machine:'m-0',grant:'none',origin:'none',...x})
const member=ref({kind:'web',id:'pairing-2',account:'acct-2'})
const connected=ref({kind:'connection',id:'conn_a',grant:1,origin:{connection:'conn_a',grant:1}})
const price={currency:'USD',source:'owner',at:1,input:2000000,cacheRead:500000,cacheWrite:3000000,output:8000000}
const estimate=(amount)=>({currency:'USD',amount,source:'owner',at:1,basis:'estimate'})
const reported=(amount)=>({currency:'USD',amount,source:'provider',at:1,basis:'reported'})
const tokens={input:100,cacheRead:20,cacheWrite:10,output:50,reasoning:5,source:'provider'}

function world(){
  const time={now:NOW-10*60000}
  const clock={now:()=>time.now,sleep:async()=>{}}
  const store=createStore({clock})
  const journal=openJournal({store,clock,moves,versions:[1,0]})
  const w={time,journal,view:journal.view}
  let drawn=0
  w.write=(entries,changes=[])=>journal.transact(()=>({entries,changes}),{flush:true})
  // One run with one call or launch and its usage row. `more` adds calls to a run that is there.
  w.entries=(x={})=>{
    const n=++drawn
    const {requester=ref(),standing='owner',chat='chat-'+n,run='run_'+n,kind='turn',host='m-0',provider='openai',type='api',
      model='gpt-test',effort=null,use=tokens,cost=estimate(1000),outcome='answered',parent=null,opened=true,
      call=(kind==='provider'?'launch_':'call_')+n}=x
    const operation='op_'+run
    const head=(entry,step=0)=>({epoch:1,workspace:'ws-1',account:requester.account,requester,run,step,operation,...entry})
    const list=[]
    if(opened) list.push(
      head({type:'run.opened',chat,turn:'turn_'+n,kind:parent?'child':'turn',parent,contract:1,registry:1,asked:[0],deadline:null,
        automation:null,draftedBy:null},null),
      head({type:'operation.reserved',action:'luma.ask',version:1,target:{kind:'chat',id:chat,revision:null},digest:'d'+n,input:'text_in_'+n,
        chat,origin:requester.origin==='none'?'none':'connection',keySha:'k'+n,minted:false,separateFrom:null,deadline:null,
        base:null,commit:null,admission:{via:'app',connection:requester.origin==='none'?'none':'conn_a',grant:'none',epoch:1,
          registry:1,switches:null,standing,constellation:'c-1',review:false,at:5}},null))
    if(kind==='provider') list.push(head({type:'launch.intended',attempt:1,label:null,price,launch:{v:1,operation:call,run,step:0,
      machine:host,provider,connection:'conn_p',action:'tasks.run',version:1,target:{kind:'machine',id:host,revision:null},digest:'d'+n,
      requester,actor:requester,workspace:'ws-1',goal:'text_goal',continuity:null,inputs:[],model,effort,mode:'default',
      permission:'default',routeRevision:'r1',budget:{calls:1,wallMs:1,outputBytes:1,hold:'soft'},epoch:1,deadline:NOW,
      lostContactMs:1,needsApprover:false,approver:null,bridge:'none',resultTo:{chat,turn:null}}}))
    else list.push(head({type:'call.intended',call,purpose:'turn',route:{connection:'conn_p',provider,type,model,effort,host,
      revision:'r1'},parts:{request:1},transportBytes:1,restrictedTo:'none',caps:{calls:1,outputBytes:1,wallMs:1},attempt:1,
      price:type==='local'?{...price,input:0,cacheRead:0,cacheWrite:0,output:0,source:'local'}:price}),
    head({type:'call.settled',call,outcome,kept:false,usage:use,reply:null,partial:false}))
    list.push(head({type:'activity',kind:'usage',row:{requester,run,call,kind,...use,price:cost}}))
    return list
  }
  w.add=async(x)=>w.write(w.entries(x))
  w.imported=accounts=>w.write([],[{table:'texts',id:'text_usage',value:{id:'text_usage',author:{kind:'luma',id:'none',label:'none'},
    text:JSON.stringify({v:1,at:NOW,counted:'earlier',accounts}),bytes:1,sha:'sha256:usage',span:null}}])
  return w
}

// What today's meter would hold, made by today's own Metrics.
function today(rows,{id='owner'}={}){
  const data={}
  const metrics=new Metrics({data,identity:()=>({id}),devices:()=>[],save(){}})
  for(const {chat,at=NOW-2*day,model='Ollama · small',provider='ollama',local=true,input=10,output=4,cost=0} of rows){
    const real=Date.now
    Date.now=()=>at
    try{
      const entry=metrics.entry('mac',chat,'Chat')
      metrics.record(entry,{requests:1},undefined)
      metrics.record(entry,{calls:1,input,output,cost,measured:1,external:Number(!local)},
        {provider,display:model.split(' · ')[0],model,local,execution:{model:model.split(' · ')[1]}})
    }finally{Date.now=real}
  }
  return {accounts:data.usage,view:()=>metrics.view('mac')}
}
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')

const clockIs=t=>t.mock.timers.enable({apis:['Date'],now:NOW})
const sum=list=>list.reduce((total,x)=>add(total,x),null)
function add(a,b){
  if(!a) return structuredClone(b)
  const out={}
  for(const [key,value] of Object.entries(a)) out[key]=typeof value==='number'?value+b[key]:add(value,b[key])
  return out
}
const minus=(a,b)=>add(a,negate(b))
const negate=x=>typeof x==='number'?-x:Object.fromEntries(Object.entries(x).map(([key,value])=>[key,negate(value)]))
function pages(views,view,filter){
  const items=[]
  let cursor=null
  do{
    const page=views.sessions(view,{account,standing:'owner',cursor,...filter})
    items.push(...page.items)
    cursor=page.next
  }while(cursor)
  return items
}

test('1,000 sessions: the pages of 5 and 25 hold each once and in order, also when new rows come between two pages. A cursor of another query is refused',async()=>{
  const w=world(), views=createUsageView({names})
  const list=[]
  for(let i=0;i<1000;i++){
    // Two to a time, so that the order by id counts too.
    if(i%2===0) w.time.now=NOW-day+i*1000
    list.push(w.entries({chat:'chat-'+String(i).padStart(4,'0')}))
    if(i%2===1) await w.write(list.splice(0).flat())
  }
  const order=items=>[...items].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)).map(x=>x.id)
  for(const limit of [5,25]){
    const first=views.sessions(w.view,{account,standing:'owner',limit})
    assert.equal(first.items.length,limit)
    assert.equal(first.total,1000+(limit===25?3:0))
    const items=[...first.items]
    let cursor=first.next, pagesRead=1
    while(cursor){
      if(pagesRead===3 && limit===5){
        w.time.now=NOW-1000
        for(let i=0;i<3;i++) await w.add({chat:'new-'+i})
      }
      const page=views.sessions(w.view,{account,standing:'owner',limit,cursor})
      items.push(...page.items)
      cursor=page.next
      pagesRead++
    }
    const ids=items.map(x=>x.id)
    assert.equal(new Set(ids).size,ids.length)
    assert.deepEqual(ids,order(items))
    assert.equal(ids.length,limit===5?1000:1003)
  }
  assert.equal(views.sessions(w.view,{account,standing:'owner'}).items.length,5)
  assert.equal(views.sessions(w.view,{account,standing:'owner',limit:900}).items.length,25)
  const {next}=views.sessions(w.view,{account,standing:'owner'})
  for(const other of [{query:'chat'},{machine:'m-0'},{provider:'openai'},{cursor:'nonsense'}])
    assert.throws(()=>views.sessions(w.view,{account,standing:'owner',cursor:next,...other}),{code:'invalid_input'})
  assert.throws(()=>views.sessions(w.view,{account:'acct-2',standing:'member',cursor:next}),{code:'invalid_input'})
})

test('a search finds an old session outside the first page, one of the imported part, and one by machine, provider and model',async()=>{
  const w=world(), views=createUsageView({names})
  w.time.now=NOW-5*day
  await w.add({chat:'chat-old'})
  await w.add({chat:'chat-lap',host:'m-2',provider:'anthropic',model:'sonnet-test'})
  w.time.now=NOW-1000
  for(let i=0;i<8;i++) await w.add()
  titles[uuid(1)]='Ledger of the lighthouse'
  await w.imported(today([{chat:uuid(1),at:NOW-9*day,model:'LM Studio · granite',provider:'lmstudio'}]).accounts)
  const found=(query,filter={})=>pages(views,w.view,{query,...filter}).map(x=>x.id)
  assert.ok(!views.sessions(w.view,{account,standing:'owner'}).items.some(x=>x.chat==='chat-old'))
  assert.deepEqual(found('harbour SURVEY'),['chat-old:m-0:openai'])
  assert.deepEqual(found('lighthouse'),[uuid(1)+':mac:lmstudio:earlier'])
  assert.deepEqual(found('granite'),[uuid(1)+':mac:lmstudio:earlier'])
  assert.deepEqual(found('laptop'),['chat-lap:m-2:anthropic'])
  assert.deepEqual(found('anthropic'),['chat-lap:m-2:anthropic'])
  assert.deepEqual(found('sonnet-test laptop'),['chat-lap:m-2:anthropic'])
  assert.deepEqual(found('',{machine:'m-2'}),['chat-lap:m-2:anthropic'])
  assert.equal(found('',{provider:'lmstudio'}).length,1)
  const [old]=views.sessions(w.view,{account,standing:'owner',query:'lighthouse'}).items
  assert.equal(old.earlier,true)
  assert.equal(old.title,'Ledger of the lighthouse')
  assert.equal(old.model,'granite')
})

test('the sum of the machines, of the days less their earlier and of the sessions with earlier false equals total less earlier, with and without an imported block, with a retry, a provider run and a paired machine each counted once',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  w.time.now=NOW-3*day
  await w.add({chat:'c1',run:'run_a'})
  await w.add({chat:'c1',run:'run_a',opened:false,kind:'retry'})
  w.time.now=NOW-day
  await w.add({chat:'c1',run:'run_a',opened:false,kind:'provider',host:'m-2',provider:'codex',cost:reported(700)})
  await w.add({chat:'c2',host:'m-2',provider:'ollama',type:'local',cost:estimate(0)})
  // The same row once more counts once.
  const again=w.entries({chat:'c3'})
  await w.write([...again,again.at(-1)])
  const check=()=>{
    const all=views.overview(w.view,{account,standing:'owner'})
    const engine=all.earlier?minus(all.total,all.earlier):all.total
    assert.equal(all.days.length,30)
    assert.deepEqual(sum(all.machines.flatMap(m=>m.providers.map(p=>p.total))),engine)
    assert.deepEqual(sum(all.days.map(d=>d.earlier?minus(d.total,d.earlier):d.total)),engine)
    assert.deepEqual(sum(pages(views,w.view,{}).filter(s=>!s.earlier).map(s=>s.total)),engine)
    assert.equal(engine.calls,5)
    assert.equal(engine.input,500)
    assert.equal(engine.cacheRead,100)
    assert.equal(engine.reasoning,25)
    assert.equal(engine.runs,3)
    assert.deepEqual(engine.cost,{USD:3700})
    return all
  }
  const bare=check()
  assert.equal(bare.earlier,null)
  assert.equal(bare.days.at(-1).day,'2026-06-15')
  assert.deepEqual(bare.machines.map(m=>[m.id,m.name,m.providers.map(p=>p.provider)]),
    [['m-0','Desk',['openai']],['m-2','Laptop',['codex','ollama']]])
  await w.imported(today([{chat:uuid(1),at:NOW-2*day,local:false,cost:0.25},{chat:uuid(2),at:NOW-day}]).accounts)
  const both=check()
  assert.equal(both.earlier.calls,2)
  assert.equal(both.earlier.input,20)
  assert.equal(both.earlier.runs,2)
  assert.deepEqual(both.earlier.cost,{USD:250000})
  assert.equal(sum(both.days.filter(d=>d.earlier).map(d=>d.earlier)).calls,2)
  assert.equal(pages(views,w.view,{}).filter(s=>s.earlier).length,2)
})

test('unknown stays unknown and unpriced is counted, never 0 cost',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  const unknown={input:'unknown',cacheRead:'unknown',cacheWrite:'unknown',output:'unknown',reasoning:'unknown',source:'unknown'}
  await w.add({chat:'c1',use:unknown,cost:'unpriced'})
  await w.add({chat:'c1'})
  const {total}=views.overview(w.view,{account,standing:'owner'})
  assert.equal(total.calls,2)
  assert.equal(total.input,100)
  assert.equal(total.unknown,1)
  assert.equal(total.unpriced,1)
  assert.deepEqual(total.cost,{USD:1000})
  const lone=world()
  await lone.add({chat:'c1',use:unknown,cost:'unpriced'})
  const drill=createUsageView({names}).session(lone.view,{account,standing:'owner',id:'c1:m-0:openai'})
  assert.match(runReceipt({usage:drill}),/Tokens unknown · Cost unknown/)
  const shown=createUsageView({names}).today(lone.view,today([]).view())
  assert.equal(shown.total.unpriced,1)
  assert.equal(shown.total.missingUsage,1)
  assert.equal(money(shown.total),'Unknown')
})

test('session(...) drawn by sessionWork of web/usage-report.js gives the same numbers as the rows',async t=>{
  const w=world(), views=createUsageView({names})
  await w.add({chat:'c1',run:'run_a',effort:'high'})
  w.time.now+=1000
  await w.add({chat:'c1',run:'run_a',opened:false,effort:'high'})
  w.time.now+=1000
  await w.add({chat:'c1',run:'run_b',model:'other-model'})
  await w.add({chat:'c1',host:'m-2',provider:'codex',kind:'provider'})
  const row=views.session(w.view,{account,standing:'owner',id:'c1:m-0:openai'})
  assert.equal(row.id,'c1')
  const node=()=>({children:[],textContent:'',append(...list){this.children.push(...list)}})
  globalThis.document={createElement:node}
  t.after(()=>delete globalThis.document)
  let drawn
  sessionWork({open:true,addEventListener(){},removeEventListener(){},querySelector:()=>({after:list=>{drawn=list}})},row)
  const text=x=>[x.textContent,...x.children.map(text)].join(' ')
  const cards=drawn.children.map(text)
  assert.equal(cards.length,2)
  assert.match(cards[0],/Luma.*OpenAI · Model other-model.*1 call · .*100 input · 50 output · 20 cached · 10 cache writes/)
  assert.match(cards[1],/OpenAI · Model gpt-test.*2 calls · .*200 input · 100 output · 40 cached · 20 cache writes/)
  assert.match(cards[1],/300 tokens · ~\$0\.002/)
  assert.match(cards[1],/Effort high/)
  assert.match(workSummary(row),/Luma · Desk · OpenAI/)
  assert.equal(row.calls,3)
  assert.equal(row.input,300)
  assert.equal(row.requests,2)
  assert.ok(Math.abs(row.cost-0.003)<1e-12)
  assert.throws(()=>views.session(w.view,{account,standing:'owner',id:'c9:m-0:openai'}),{code:'not_found'})
  await w.imported(today([{chat:uuid(1),model:'Ollama · small'}]).accounts)
  const earlier=views.session(w.view,{account,standing:'owner',id:uuid(1)+':mac:ollama:earlier'})
  assert.equal(earlier.input,10)
  assert.equal(earlier.sender,undefined)
  assert.equal(earlier.work[0].input,10)
})

test('today(...) keeps every field and bound of today\'s object and does not count the imported part twice',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  const rows=Array.from({length:260},(_,i)=>({chat:uuid(i),at:NOW-(i%40)*day-1000,model:'Ollama · m'+i%20}))
  const meter=today(rows)
  await w.imported(meter.accounts)
  const before=meter.view(), kept=structuredClone(before)
  assert.deepEqual(views.today(w.view,before),kept)
  for(let i=0;i<10;i++) await w.add({chat:uuid(259),model:'engine-'+i})
  await w.add({chat:'engine-only'})
  await w.add({chat:'member-chat',requester:member,standing:'member'})
  const shown=views.today(w.view,before)
  assert.deepEqual(before,kept,'the meter\'s own object is not changed')
  assert.deepEqual(Object.keys(shown),Object.keys(kept))
  assert.equal(shown.total.calls,kept.total.calls+11)
  assert.equal(shown.total.input,kept.total.input+1100)
  assert.equal(shown.total.requests,kept.total.requests+11)
  assert.equal(shown.total.models.length,16)
  assert.equal(shown.total.models.reduce((n,m)=>n+m.calls,0),shown.total.calls)
  assert.equal(shown.sessions.length,250)
  assert.deepEqual(shown.sessions.map(row=>row.updatedAt),shown.sessions.map(row=>row.updatedAt).sort().reverse())
  const touched=shown.sessions.find(row=>row.id===uuid(259))
  assert.equal(touched.calls,11)
  assert.ok(touched.models.length<=4)
  assert.ok(touched.work.length<=8)
  assert.equal(touched.work.reduce((n,item)=>n+(item.calls||0),0),11)
  assert.ok(shown.sessions.some(row=>row.id==='engine-only'))
  assert.ok(!shown.sessions.some(row=>row.id==='member-chat'))
  assert.equal(shown.timeline.today,'2026-06-15')
  assert.ok(shown.timeline.days.length<=30)
  const at=data=>data.timeline.days.find(d=>d.date==='2026-06-15').calls
  assert.equal(at(shown),at(kept)+11)
  assert.equal(shown.currency,'USD')
})

test('a member gets own rows alone, and a connection\'s rows stand under its actor',async()=>{
  const w=world(), views=createUsageView({names})
  await w.write([{epoch:1,workspace:'ws-1',account,requester:ref(),run:null,step:null,operation:null,type:'connection',record:{v:1,id:'conn_a',
    account,confirmedBy:account,constellation:'c-1',door:'local',device:'none',label:'desk-agent',reportedName:'synthetic',scopes:[],
    registryRevision:1,grantRevision:1,limits:{},switches:{version:1,reasoning_start:'press',task_and_workflow_start:'press',
      device_action:'press',own_note_save:'press',web_address:'press'},approved:{by:account,at:1,surface:'app'},lastUse:1,
    base:'active',holds:[]}}])
  await w.add({chat:'mine'})
  await w.add({chat:'theirs',requester:member,standing:'member'})
  await w.add({chat:'agent',requester:connected})
  const theirs=views.sessions(w.view,{account:'acct-2',standing:'member'})
  assert.deepEqual(theirs.items.map(x=>x.chat),['theirs'])
  assert.equal(views.overview(w.view,{account:'acct-2',standing:'member'}).total.calls,1)
  assert.throws(()=>views.session(w.view,{account:'acct-2',standing:'member',id:'mine:m-0:openai'}),{code:'not_found'})
  assert.equal(views.overview(w.view,{account,standing:'owner'}).total.calls,2)
  assert.equal(views.session(w.view,{account,standing:'owner',id:'agent:m-0:openai'}).work[0].actor,'desk-agent')
})

test('two reads with no new row read the journal once',async()=>{
  const w=world(), views=createUsageView({names})
  await w.add({chat:'c1'})
  let lookups=0
  const counting=name=>(...args)=>{ lookups++; return w.view[name](...args) }
  const view={...w.view,...Object.fromEntries(['run','call','launch','operation','connection'].map(name=>[name,counting(name)]))}
  views.sessions(view,{account,standing:'owner'})
  const once=lookups
  assert.ok(once>0)
  views.overview(view,{account,standing:'owner'})
  views.sessions(view,{account,standing:'owner'})
  assert.equal(lookups,once)
  await w.add({chat:'c2'})
  assert.equal(views.sessions(view,{account,standing:'owner'}).total,2)
  assert.ok(lookups>once)
  await w.imported(today([{chat:uuid(1)}]).accounts)
  assert.equal(views.sessions(view,{account,standing:'owner'}).total,3)
})

test('rows with a reported and with an estimated cost: cost is the sum of both, reported counts the first kind apart, and today(...) and session(...) give reportedCosts and reportedUSD',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  await w.add({chat:'c1',cost:estimate(1000)})
  await w.add({chat:'c1',provider:'openai',cost:reported(2500)})
  const {total}=views.overview(w.view,{account,standing:'owner'})
  assert.deepEqual(total.cost,{USD:3500})
  assert.deepEqual(total.reported,{calls:1,USD:2500})
  for(const usage of [views.session(w.view,{account,standing:'owner',id:'c1:m-0:openai'}),views.today(w.view,today([]).view()).total]){
    assert.equal(usage.reportedCosts,1)
    assert.ok(Math.abs(usage.reportedUSD-0.0025)<1e-12)
    assert.ok(Math.abs(usage.cost-0.0035)<1e-12)
    assert.equal(usage.external,2)
  }
})

test('the owner\'s imported usage shows in overview, sessions and session whatever account ID the engine has, and a member sees accounts of the own ID alone, also one whose ID is owner',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  const old=rows=>Object.values(today(rows).accounts)[0]
  await w.imported({owner:old([{chat:uuid(1)},{chat:uuid(2)}]),'acct-2':old([{chat:uuid(3)}])})
  const seen=who=>({calls:views.overview(w.view,who).total.calls,chats:views.sessions(w.view,who).items.map(x=>x.chat).sort()})
  // The engine's ID for the owner is acct-1, which the block does not know.
  const owner={account,standing:'owner'}
  assert.deepEqual(seen(owner),{calls:2,chats:[uuid(1),uuid(2)]})
  assert.equal(views.session(w.view,{...owner,id:uuid(1)+':mac:ollama:earlier'}).input,10)
  assert.deepEqual(seen({account:'acct-2',standing:'member'}),{calls:1,chats:[uuid(3)]})
  const other={account:'owner',standing:'member'}
  assert.deepEqual(seen(other),{calls:0,chats:[]})
  assert.throws(()=>views.session(w.view,{...other,id:uuid(1)+':mac:ollama:earlier'}),{code:'not_found'})
})

test('an imported session of the machine mac is found by the machine ID of the host and shows it, and keeps its ID. Before attach it shows as mac',async()=>{
  const w=world()
  let host=null
  const views=createUsageView({names,own:()=>host})
  const who={account,standing:'owner'}
  const [stored]=Object.values(today([{chat:uuid(1)}]).accounts)
  stored.sessions[0].work[0].target='mac'
  await w.imported({owner:stored})
  const id=uuid(1)+':mac:ollama:earlier'
  const found=filter=>views.sessions(w.view,{...who,...filter}).items.map(x=>[x.id,x.machine])
  assert.deepEqual(found(),[[id,'mac']])
  assert.equal(views.session(w.view,{...who,id}).work[0].host,'mac')
  host='m-0'
  assert.deepEqual(found(),[[id,'m-0']])
  assert.deepEqual(found({machine:'m-0'}),[[id,'m-0']])
  assert.deepEqual(found({machine:'mac'}),[])
  assert.deepEqual(found({query:'desk'}),[[id,'m-0']])
  const [work]=views.session(w.view,{...who,id}).work
  assert.equal(work.host,'Desk')
  assert.equal(work.target,'Desk')
})

test('today(...): the numbers of actors add up to total, with a turn, a provider run, a child run and two connections, over an object with actors, with none and with [], and each actor is a word that web/usage-report.js knows',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  const connection=(id,label)=>w.write([{epoch:1,workspace:'ws-1',account,requester:ref(),run:null,step:null,operation:null,
    type:'connection',record:{v:1,id,account,confirmedBy:account,constellation:'c-1',door:'local',device:'none',label,
      reportedName:'synthetic',scopes:[],registryRevision:1,grantRevision:1,limits:{},switches:{version:1,reasoning_start:'press',
        task_and_workflow_start:'press',device_action:'press',own_note_save:'press',web_address:'press'},
      approved:{by:account,at:1,surface:'app'},lastUse:1,base:'active',holds:[]}}])
  await connection('conn_a','desk-agent')
  await connection('conn_b','lap-agent')
  await w.add({chat:'turn',run:'run_parent'})
  await w.add({chat:'machine',kind:'provider',host:'m-2',provider:'codex'})
  await w.add({chat:'child',parent:'run_parent'})
  await w.add({chat:'agent-a',requester:connected})
  await w.add({chat:'agent-b',requester:ref({kind:'connection',id:'conn_b',grant:1,origin:{connection:'conn_b',grant:1}})})
  const meter=today([{chat:uuid(1)}])
  const none=meter.view()
  delete none.actors
  for(const before of [meter.view(),none,{...meter.view(),actors:[]}]){
    const kept=structuredClone(before)
    const shown=views.today(w.view,before)
    assert.deepEqual(before,kept)
    for(const item of shown.actors) assert.ok(['luma','machine','delegated','other','earlier'].includes(item.actor),item.actor)
    assert.equal(new Set(shown.actors.map(item=>item.actor)).size,shown.actors.length)
    for(const [key,value] of Object.entries(shown.total))
      if(typeof value==='number' && key!=='model')
        assert.ok(Math.abs(shown.actors.reduce((n,item)=>n+(item[key]||0),0)-value)<1e-9,key)
    const calls=Object.fromEntries(shown.actors.map(item=>[item.actor,item.calls]))
    // The meter's own old chat may stand under one of these words already.
    const added=name=>(calls[name]??0)-(before.actors?.find(item=>item.actor===name)?.calls??0)
    assert.deepEqual(['luma','machine','delegated','other'].map(added),[1,1,1,2])
    const actorsOfWork=id=>shown.sessions.find(row=>row.id===id).work.map(item=>item.actor)
    assert.deepEqual(actorsOfWork('child'),['delegated'])
    assert.deepEqual(actorsOfWork('agent-b'),['lap-agent'])
  }
})

test('today(...): a new session is here where here(requester) says so for one of its rows, and is not without that function. One that stands in the object keeps its own',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  const phone=ref({kind:'device',id:'phone-1'})
  await w.add({chat:'both',run:'run_a'})
  await w.add({chat:'both',requester:phone})
  await w.add({chat:'elsewhere'})
  await w.add({chat:uuid(1)})
  const here=requester=>requester.id==='phone-1'
  const meter=today([{chat:uuid(1)}])
  const flags=shown=>Object.fromEntries(shown.sessions.map(row=>[row.id,row.here]))
  assert.deepEqual(flags(views.today(w.view,meter.view(),{here})),{both:true,elsewhere:false,[uuid(1)]:true})
  assert.deepEqual(flags(views.today(w.view,meter.view())),{both:false,elsewhere:false,[uuid(1)]:true})
  const away=meter.view()
  away.sessions[0].here=false
  assert.equal(flags(views.today(w.view,away,{here:()=>true}))[uuid(1)],false)
})

test('over a view that has activitySeq, two reads with no new row copy the activity list once',async()=>{
  const w=world(), views=createUsageView({names})
  await w.add({chat:'c1'})
  let copies=0
  const view={...w.view,
    activity:()=>{ copies++; return w.view.activity() },
    activitySeq:kind=>w.view.activity().filter(entry=>entry.kind===kind).at(-1)?.seq??0}
  views.sessions(view,{account,standing:'owner'})
  views.overview(view,{account,standing:'owner'})
  assert.equal(copies,1)
  await w.add({chat:'c2'})
  assert.equal(views.sessions(view,{account,standing:'owner'}).total,2)
  assert.equal(copies,2)
  await w.imported({owner:Object.values(today([{chat:uuid(1)}]).accounts)[0]})
  assert.equal(views.sessions(view,{account,standing:'owner'}).total,3)
})

test('a session that is not here has no parentChatId in its work, and one that is here has it',async t=>{
  clockIs(t)
  const w=world(), views=createUsageView({names})
  const phone=ref({kind:'device',id:'phone-1'})
  await w.add({chat:'parent',run:'run_parent'})
  await w.add({chat:'away',parent:'run_parent'})
  // The row that makes this one here comes after the child's.
  await w.add({chat:'mine',run:'run_child',parent:'run_parent'})
  await w.add({chat:'mine',requester:phone})
  await w.add({chat:uuid(1),parent:'run_parent'})
  const meter=today([{chat:uuid(1)}])
  const shown=views.today(w.view,meter.view(),{here:requester=>requester.id==='phone-1'})
  const parents=(data,id)=>data.sessions.find(row=>row.id===id).work.map(item=>item.parentChatId).filter(Boolean)
  assert.deepEqual(parents(shown,'away'),[])
  assert.ok(shown.sessions.find(row=>row.id==='away').work.every(item=>!('parentChatId' in item)))
  assert.deepEqual(parents(shown,'mine'),['parent'])
  // The meter's own session is here, and keeps the field for the row added to it.
  assert.deepEqual(parents(shown,uuid(1)),['parent'])
  const gone=meter.view()
  gone.sessions[0].here=false
  assert.deepEqual(parents(views.today(w.view,gone),uuid(1)),[])
  assert.equal(views.session(w.view,{account,standing:'owner',id:'away:m-0:openai'}).work[0].parentChatId,'parent')
})

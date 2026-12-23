// Contract 5.10, THE PROVIDER'S OWN READING. All values are invented.
import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough,Writable} from 'node:stream'
import {codexReader,createLimitsReader} from '../hub/usage-limits.js'

const START=Date.parse('2026-01-05T10:00:00.000Z')
const clockAt=(now=START)=>({now:()=>now,add(ms){now+=ms}})
const machine=()=>({own:true,online:true,host:true})
const empty=(id,provider)=>({machine:id,provider,at:null,state:'unavailable',account:null,plan:null,
  windows:[],missing:['plan','limits','activity']})
const codexView={label:'Codex usage',url:'https://chatgpt.com/codex/settings/usage'}

const window=(usedPercent,windowDurationMins,resetsAt)=>({usedPercent,windowDurationMins,resetsAt,canary:'canary-window'})
const bucket=(limitId,limitName,primary,secondary=null)=>({limitId,limitName,primary,secondary,planType:'pro',canary:'canary-bucket'})
const answers=(accountId='account-invented-1')=>({
  initialize:{result:{userAgent:'canary-agent'}},
  'account/rateLimits/read':{result:{rateLimits:bucket('codex',null,window(25,300,1767630000)),canary:'canary-top',
    rateLimitsByLimitId:{
      codex:bucket('codex',null,window(25,300,1767630000),window(40,10080,1768000000)),
      made_up:bucket('made_up','Zebra window',window(5,60,1767620000))}}},
  'account/usage/read':{result:{summary:{lifetimeTokens:987654321},dailyUsageBuckets:[{startDate:'2026-01-04',tokens:11}]}},
  'account/read':{result:{account:{type:'chatgpt',email:'canary@example.com',planType:'canary-plan'},
    userId:'canary-user',workspaceRouting:{chatgptAccountId:accountId,backendOrigin:'canary-origin'}}}
})

// A fake app server behind a start that is handed in.
function fake(replies=answers()){
  const seen={starts:[],requests:[]}
  const start=(file,args,options)=>{
    seen.starts.push({file,args,options})
    const child=new EventEmitter()
    let closed=false
    const close=()=>{
      if(closed) return
      closed=true
      setImmediate(()=>{child.emit('exit',0);child.emit('close',0)})
    }
    child.stdout=new PassThrough()
    child.stdin=new Writable({
      write(chunk,encoding,done){
        for(const line of String(chunk).split('\n').filter(Boolean)){
          const {id,method,params}=JSON.parse(line)
          seen.requests.push({method,params})
          if(replies==='exit'){close();break}
          if(id!=null && replies[method]) child.stdout.write(JSON.stringify({id,...replies[method]})+'\n')
        }
        done()
      },
      final(done){close();done()}
    })
    child.stdin.on('close',close)
    child.kill=close
    return child
  }
  const find=async()=>({file:'/invented/codex',home:'/invented/home',script:null})
  return {seen,start,find,reader:codexReader({find,start})}
}

const reading=async(replies,options={})=>{
  const server=fake(replies),clock=options.clock??clockAt()
  const limits=createLimitsReader({readers:{codex:server.reader,machine},clock,on:true})
  await limits.refresh('machine-a','codex')
  return {server,limits,clock,value:limits.read('machine-a','codex')}
}

test('off, which is the default: no process is started and every pair reads unavailable',async()=>{
  const server=fake()
  const limits=createLimitsReader({readers:{codex:server.reader,machine},clock:clockAt()})
  for(const provider of ['codex','claude','ollama']){
    await limits.refresh('machine-a',provider)
    const {view,...rest}=limits.read('machine-a',provider)
    assert.deepEqual(rest,empty('machine-a',provider))
  }
  assert.equal(server.seen.starts.length,0)
})

test('on in the test alone, over a fake app server through a start that is handed in: the requests are initialize, rateLimits/read and usage/read and no turn. Rolling, weekly and model windows come out with label, scope, percent and reset',async()=>{
  const {server,value}=await reading()
  // account/read is the fourth request, by main's answer to question 157-1.
  assert.deepEqual(server.seen.requests.map(request=>request.method),
    ['initialize','initialized','account/rateLimits/read','account/usage/read','account/read'])
  assert.deepEqual(server.seen.requests.at(-1).params,{refreshToken:false})
  assert.equal(server.seen.starts.length,1)
  assert.equal(server.seen.starts[0].args[0],'app-server')
  assert.equal(value.state,'reported')
  assert.equal(value.at,'2026-01-05T10:00:00.000Z')
  assert.equal(value.plan,'pro')
  assert.deepEqual(value.missing,[])
  const rest={used:null,limit:null,unit:null}
  assert.deepEqual(value.windows,[
    {id:'codex:primary',label:'codex · 5 h',scope:'account',model:null,usedPercent:25,...rest,resetsAt:new Date(1767630000000).toISOString()},
    {id:'codex:secondary',label:'codex · 7 d',scope:'account',model:null,usedPercent:40,...rest,resetsAt:new Date(1768000000000).toISOString()},
    {id:'made_up:primary',label:'Zebra window · 1 h',scope:'model',model:'Zebra window',usedPercent:5,...rest,resetsAt:new Date(1767620000000).toISOString()}])
})

test('a limit in units comes out with used, limit and unit',async()=>{
  const replies=answers()
  replies['account/rateLimits/read']={result:{rateLimits:{limitId:'codex',planType:'team',
    individualLimit:{unit:'credits',used:'12',limit:'50',remainingPercent:76,resetsAt:1767630000}}}}
  const {value}=await reading(replies)
  assert.deepEqual(value.windows,[{id:'codex:individual',label:'codex',scope:'account',model:null,usedPercent:24,
    used:12,limit:50,unit:'credits',resetsAt:new Date(1767630000000).toISOString()}])
})

test('one missing metric is in missing and hides none of the others',async()=>{
  const refused={error:{code:-32600,message:'canary-error'}}
  const usage=await reading({...answers(),'account/usage/read':refused})
  assert.deepEqual(usage.value.missing,['activity'])
  assert.equal(usage.value.windows.length,3)
  assert.equal(usage.value.plan,'pro')
  const limits=await reading({...answers(),'account/rateLimits/read':refused})
  assert.deepEqual(limits.value.missing,['plan','limits'])
  assert.equal(limits.value.state,'reported')
})

test('two machines with one account have the same account digest and a third another. The account ID is in no answer',async()=>{
  const servers={a:fake(),b:fake(),c:fake(answers('account-invented-2'))}
  const limits=createLimitsReader({readers:{codex:id=>servers[id].reader(id),machine},clock:clockAt(),on:true})
  for(const id of ['a','b','c']) await limits.refresh(id,'codex')
  const [a,b,c]=['a','b','c'].map(id=>limits.read(id,'codex'))
  assert.match(a.account,/^[0-9a-f]{24}$/)
  assert.equal(a.account,b.account)
  assert.notEqual(a.account,c.account)
  assert.doesNotMatch(JSON.stringify([a,b,c]),/account-invented/)
})

test('the account of a reading is the digest of the ID that account/read gives, and nothing else of that answer is kept',async()=>{
  const server=fake()
  const raw=await server.reader('machine-a')
  assert.deepEqual(Object.keys(raw).sort(),['account','missing','plan','windows'])
  assert.match(raw.account,/^[0-9a-f]{24}$/)
  assert.equal(raw.plan,'pro')
  assert.doesNotMatch(JSON.stringify(raw),/canary|account-invented/)
})

test('where account/read is refused or gives no ID, account is null and the windows are read as before',async()=>{
  for(const reply of [{error:{code:-32601}},{result:{account:null}},{result:{workspaceRouting:null}}]){
    const {value}=await reading({...answers(),'account/read':reply})
    assert.equal(value.account,null)
    assert.equal(value.windows.length,3)
    assert.deepEqual(value.missing,[])
  }
})

test('stale after 15 minutes and offline keep the last windows and their time',async()=>{
  const server=fake(),clock=clockAt()
  let online=true
  const limits=createLimitsReader({readers:{codex:server.reader,machine:()=>({own:true,online,host:true})},clock,on:true})
  await limits.refresh('machine-a','codex')
  const first=limits.read('machine-a','codex')
  clock.add(15*60000)
  assert.equal(limits.read('machine-a','codex').state,'reported')
  clock.add(1)
  assert.deepEqual(limits.read('machine-a','codex'),{...first,state:'stale'})
  online=false
  await limits.refresh('machine-a','codex')
  assert.deepEqual(limits.read('machine-a','codex'),{...first,state:'offline'})
  assert.equal(server.seen.starts.length,1)
})

test('refresh asks at most once in 60 s for a pair and never rejects',async()=>{
  const clock=clockAt()
  let asked=0
  const limits=createLimitsReader({readers:{codex:async()=>{asked++;throw Error('invented')},machine},clock,on:true})
  await Promise.all([limits.refresh('machine-a','codex'),limits.refresh('machine-a','codex')])
  clock.add(59999)
  await limits.refresh('machine-a','codex')
  assert.equal(asked,1)
  clock.add(1)
  await limits.refresh('machine-a','codex')
  assert.equal(asked,2)
  const {view,...rest}=limits.read('machine-a','codex')
  assert.deepEqual(rest,empty('machine-a','codex'))
})

test('a member gets not_owner. Unknown fields of the answer are dropped, by canary',async()=>{
  const server=fake()
  for(const info of [{own:false,online:true,host:false},null]){
    const limits=createLimitsReader({readers:{codex:server.reader,machine:()=>info},clock:clockAt(),on:true})
    await limits.refresh('machine-m','codex')
    assert.deepEqual(limits.read('machine-m','codex'),{ok:false,code:'not_owner'})
  }
  assert.equal(server.seen.starts.length,0)
  const {value}=await reading()
  assert.doesNotMatch(JSON.stringify(value),/canary|987654321/)
})

test("claude: unavailable with the provider's own view on offer",async()=>{
  const limits=createLimitsReader({readers:{machine},clock:clockAt(),on:true})
  await limits.refresh('machine-a','claude')
  assert.deepEqual(limits.read('machine-a','claude'),
    {...empty('machine-a','claude'),view:{label:'Claude usage',url:'https://claude.ai/settings/usage'}})
  assert.deepEqual(limits.read('machine-a','codex').view,codexView)
})

test("a paired machine of the owner's reads unavailable and no reader is asked, and the host's machine is read",async()=>{
  const server=fake()
  const limits=createLimitsReader({readers:{codex:server.reader,
    machine:id=>({own:true,online:true,host:id==='machine-a'})},clock:clockAt(),on:true})
  await limits.refresh('machine-p','codex')
  const {view,...paired}=limits.read('machine-p','codex')
  assert.deepEqual(paired,empty('machine-p','codex'))
  assert.equal(server.seen.starts.length,0)
  await limits.refresh('machine-a','codex')
  assert.equal(limits.read('machine-a','codex').state,'reported')
  assert.equal(server.seen.starts.length,1)
})

const refused={error:{code:-32600}}
const silent={
  'the program exits without an answer':'exit',
  'both methods are refused':{...answers(),'account/rateLimits/read':refused,'account/usage/read':refused}
}
for(const [how,replies] of Object.entries(silent)){
  test(how+' on the first reading: it reads unavailable with no time',async()=>{
    const {server,value}=await reading(replies)
    assert.equal(server.seen.starts.length,1)
    const {view,...rest}=value
    assert.deepEqual(rest,empty('machine-a','codex'))
  })

  test(how+' after a good reading: the last windows and their time stay and grow stale',async()=>{
    const clock=clockAt()
    let server=fake()
    const limits=createLimitsReader({readers:{codex:id=>server.reader(id),machine},clock,on:true})
    await limits.refresh('machine-a','codex')
    const good=limits.read('machine-a','codex')
    server=fake(replies)
    clock.add(61000)
    await limits.refresh('machine-a','codex')
    assert.equal(server.seen.starts.length,1)
    assert.deepEqual(limits.read('machine-a','codex'),good)
    clock.add(15*60000)
    assert.deepEqual(limits.read('machine-a','codex'),{...good,state:'stale'})
  })
}

test('codexReader with find or start left out throws at once, and a reading starts nothing but through start',async()=>{
  const {find,start,seen,reader}=fake()
  for(const handed of [undefined,{},{find},{start}]) assert.throws(()=>codexReader(handed),TypeError)
  await reader('machine-a')
  assert.deepEqual(seen.starts.map(started=>started.file),['/invented/codex'])
})

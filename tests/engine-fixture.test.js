// The shared fixture, its two forms, its hashes and the field lists of Contract Z. The values here are
// written out from the contracts, so that this file imports no other piece.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {registry} from '../hub/action-registry.js'
import {tools} from '../hub/connector-tools.js'
import {workflowPlan} from '../web/workflow-plan.js'
import {fixture,canonical,sha,executorSha as fromFixture} from './simulator/fixture.js'
import {scripts,forToday,forEngine,fixtureSha,scriptSha,executorSha} from './simulator/fixture-scripts.js'
import {problems} from './simulator/outcome.js'

const names=[
  'greeting','greeting-guidance','greeting-local-only','greeting-cancelled',
  'diagram-read','diagram-read-two-fit','diagram-read-in-words','diagram-read-two-fit-in-words',
  'draft-edit','draft-edit-stale','draft-edit-no-review','draft-edit-in-words',
  'machine-run','machine-run-denied','machine-run-prompt-denied','machine-run-prompt-expired',
  'machine-run-card-expired','machine-run-lost-claim','machine-run-lost-packet','machine-run-dropped-result',
  'machine-run-restart','machine-run-bridge-draft','machine-run-workflow',
  'lost-turn-reply','lost-turn-restart','lost-save-reply','lost-commit-reply',
  'fault-partial-tool','fault-revoked-grant','fault-old-epoch']
const tables=['notes','drafts','media','universes','automations','chats','files','schedules','goals']
const rowFields=['kind','id','revision','title','account','workspace','author','draftedBy','withheld','restrictedTo',
  'draftOf','ownerOfChat','universe','status','operation','digest','body']
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const copy=value=>structuredClone(value)
const allRows=()=>tables.flatMap(table=>fixture.rows[table])
const find=(table,id)=>fixture.rows[table].find(row=>row.id===id)
const note=()=>fixture.rows.notes[0]

// every string of a value with its path
function strings(value,path='',out=[]){
  if(typeof value==='string') out.push([path,value])
  else if(value && typeof value==='object')
    for(const [key,child] of Object.entries(value)) strings(child,path?path+'.'+key:key,out)
  return out
}

test('the hash changes with any change of content',()=>{
  const before=sha(fixture)
  assert.equal(fixtureSha,before)
  assert.match(before,/^sha256:[0-9a-f]{64}$/)
  assert.equal(before,'sha256:'+createHash('sha256').update(canonical(fixture)).digest('hex'))
  for(const change of [
    f=>{f.at+=1},
    f=>{f.rows.notes[0].body.text+=' '},
    f=>{f.rows.notes[0].body.diagrams[0].edges[0].label='Passed'},
    f=>{f.connections[0].scopes.pop()},
    f=>{f.machines.reverse()}
  ]){
    const changed=copy(fixture)
    change(changed)
    assert.notEqual(sha(changed),before)
  }
  assert.equal(canonical({b:1,a:'é'}),'{"a":"é","b":1}')
  assert.throws(()=>canonical({a:undefined}))
  assert.throws(()=>canonical({a:NaN}))
})

test('every reference resolves, except the ones the fixture names as unreadable',()=>{
  const ids=new Set(allRows().map(row=>row.id))
  const locked=new Set(fixture.rows.universes.filter(row=>row.status==='locked').map(row=>row.id))
  const dangling=[]
  const need=(from,id)=>{if(!ids.has(id)) dangling.push([from,id])}
  for(const row of fixture.rows.universes){
    if(row.kind==='universe'){
      for(const id of row.body.entries) need(row.id,id)
      for(const link of row.body.links) need(row.id,link.to)
    }else{
      need(row.id,row.universe)
      for(const id of row.body.next) need(row.id,id)
      for(const source of row.body.sources){
        if(source.kind==='diagram'){
          const held=fixture.rows.notes.find(n=>n.body.diagrams.some(d=>d.id===source.id))
          assert.equal(held?.revision,source.revision)
        }else{
          const target=allRows().find(r=>r.id===source.id)
          assert.equal(target?.kind,source.kind)
          assert.equal(target.revision,source.revision)
        }
      }
    }
  }
  assert.equal(locked.size,1)
  assert.ok(dangling.length>0)
  for(const [from] of dangling) assert.ok(locked.has(from))
  for(const row of fixture.rows.files) need(row.id,row.body.chat)
  assert.equal(dangling.filter(([from])=>!locked.has(from)).length,0)
  const machines=new Set(fixture.machines.map(m=>m.id))
  for(const row of allRows()) for(const id of row.restrictedTo==='none'?[]:row.restrictedTo) assert.ok(machines.has(id))
  for(const c of fixture.connections) for(const scope of c.scopes){
    for(const id of scope.targets==='none'?[]:scope.targets) assert.ok(machines.has(id) || ids.has(id))
    for(const {machine,provider} of scope.providers==='none'?[]:scope.providers)
      assert.ok(fixture.machines.find(m=>m.id===machine).providers.some(route=>route.provider===provider))
    for(const id of scope.universes==='none'?[]:scope.universes) assert.ok(ids.has(id))
  }
  for(const flow of fixture.rows.automations) for(const node of flow.body.nodes)
    if(node.kind==='step')
      assert.ok(fixture.machines.find(m=>m.id===node.machine).providers.some(r=>r.provider===node.provider))
})

test('two machines share a name and differ by ID',()=>{
  const groups=Map.groupBy(fixture.machines,m=>m.name)
  const pairs=[...groups.values()].filter(group=>group.length>1)
  assert.equal(pairs.length,1)
  assert.equal(pairs[0].length,2)
  assert.notEqual(pairs[0][0].id,pairs[0][1].id)
})

test('every machine ID is a UUID and none is the fixed old value',()=>{
  const ids=fixture.machines.map(m=>m.id)
  assert.equal(ids.length,7)
  assert.equal(new Set(ids).size,ids.length)
  for(const id of ids){
    assert.match(id,uuid)
    assert.notEqual(id,'mac')
  }
  for(const account of fixture.accounts) assert.match(account.id,uuid)
  assert.ok(!strings(fixture).some(([,text])=>text==='mac'))
})

// Where each canary stands: every path that holds it must be one of these, and each of these must hold it.
const places={
  // today's line of a draft edit is the whole note, its text with it
  note:[/^rows\.notes\.\d+\.body\.text$/,/^scripts\.draft-edit[a-z-]*\.today\.0\.text$/],
  otherChatContinuity:[/^rows\.chats\.\d+\.body\.rows\.\d+\.text$/],
  universeEntry:[/^rows\.universes\.\d+\.body\.text$/],
  restrictedEntry:[/^rows\.universes\.\d+\.body\.text$/],
  secondUniverse:[/^rows\.universes\.\d+\.body\.text$/],
  skill:[/^rows\.universes\.\d+\.body\.text$/],
  standingGuidance:[/^rows\.universes\.\d+\.body\.guidance\.text$/],
  machineInstruction:[/^machines\.\d+\.script\.instructions$/],
  learnedItem:[/^rows\.universes\.\d+\.body\.text$/],
  withheldWork:[/^rows\.notes\.\d+\.body\.text$/],
  memberNotebook:[/^rows\.notes\.\d+\.body\.text$/],
  memberChat:[/^rows\.chats\.\d+\.body\.rows\.\d+\.text$/],
  memberGoal:[/^rows\.goals\.\d+\.title$/],
  memberSchedule:[/^rows\.schedules\.\d+\.title$/],
  memberClip:[/^rows\.media\.\d+\.body\.transcript$/],
  phoneChat:[/^rows\.chats\.\d+\.body\.rows\.\d+\.text$/],
  unverifiedChat:[/^rows\.chats\.\d+\.body\.rows\.\d+\.text$/],
  quotedNote:[/^rows\.notes\.\d+\.body\.text$/,/^rows\.chats\.\d+\.body\.rows\.\d+\.text$/],
  noteText:[/^rows\.notes\.\d+\.body\.text$/],
  title:[/^rows\.notes\.\d+\.title$/],
  fileName:[/^rows\.files\.\d+\.body\.name$/],
  appName:[/^machines\.\d+\.script\.apps\.\d+$/],
  pageTitle:[/^pages\.\d+\.title$/],
  providerError:[/^scripts\.fault-revoked-grant\.provider\.0\.events\.\d+\.text$/],
  stepTitle:[/^rows\.automations\.\d+\.body\.nodes\.\d+\.title$/,/^later\.\d+\.body\.nodes\.\d+\.title$/],
  ambiguousCandidate:[/^rows\.notes\.\d+\.body\.text$/],
  progressLine:[/^scripts\.machine-run[a-z-]*\.provider\.\d+\.events\.\d+\.text$/],
  transcript:[/^rows\.media\.\d+\.body\.transcript$/],
  restatePage:[/^pages\.\d+\.text$/],
  url:[/^pages\.\d+\.address$/],
  userLabel:[/^rows\.[a-z]+\.\d+\.author\.label$/,/^later\.\d+\.author\.label$/],
  toolArgument:[/^requests\.machine-run[a-z-]*\.input\.goal$/,/^requests\.machine-run[a-z-]*\.prompt$/,
    /^requests\.fault-old-epoch\.(input\.goal|prompt)$/,/^requests\.fault-revoked-grant\.(input\.goal|prompt)$/],
  credential:[/^rows\.files\.\d+\.body\.text$/]
}

test('every canary is unique and stands where the table says',()=>{
  const {canaries}=fixture
  assert.deepEqual(Object.keys(canaries).sort(),[...Object.keys(places),'mediaBlob'].sort())
  const words=Object.values(canaries)
  assert.equal(new Set(words).size,words.length)
  for(const word of words) assert.ok(!words.some(other=>other!==word && other.includes(word)))
  const where=strings({rows:fixture.rows,later:fixture.later,machines:fixture.machines,pages:fixture.pages,
    connections:fixture.connections,requests:fixture.requests,
    scripts:Object.fromEntries(names.map(name=>[name,scripts[name]]))})
  for(const [name,expected] of Object.entries(places)){
    const paths=where.filter(([,text])=>text.includes(canaries[name])).map(([path])=>path)
    for(const path of paths) assert.ok(expected.some(form=>form.test(path)),name+' stands at '+path)
    assert.ok(paths.length>0,name+' stands nowhere')
    if(name==='quotedNote') for(const form of expected) assert.ok(paths.some(path=>form.test(path)),name)
  }
  // the blob is the canary's own bytes, and the media row holds their sha
  const blob='sha256:'+createHash('sha256').update(Buffer.from(canaries.mediaBlob)).digest('hex')
  assert.equal(fixture.rows.media.filter(row=>row.body.sha===blob).length,1)
  const holder=(name)=>allRows().find(row=>JSON.stringify(row).includes(canaries[name]))
  assert.deepEqual(holder('restrictedEntry').restrictedTo,[fixture.machines[2].id])
  assert.equal(holder('withheldWork').withheld,true)
  assert.equal(holder('secondUniverse').universe,fixture.rows.universes.filter(r=>r.kind==='universe')[1].id)
  for(const name of ['memberNotebook','memberChat','memberGoal','memberSchedule','memberClip'])
    assert.equal(holder(name).author.kind,'member',name)
})

test('no real name, address, path or key is present',()=>{
  const all=strings({fixture,scripts}).map(([,text])=>text)
  for(const text of all){
    assert.doesNotMatch(text,/[\w.+-]+@[\w-]+\.\w+/)
    assert.doesNotMatch(text,/\/(Users|home)\/|[A-Z]:\\|~\//)
    assert.doesNotMatch(text,/\b(?:\d{1,3}\.){3}\d{1,3}\b/)
    assert.doesNotMatch(text,/kai|koh/i)
    assert.doesNotMatch(text,/-----BEGIN|ghp_|github_pat_|AIza|eyJ[\w-]{6,}\./)
    for(const [,host] of text.matchAll(/https?:\/\/([^/\s"'?#]+)/g)) assert.match(host,/\.example$/)
  }
  // the one key-shaped string is the synthetic credential of the canaries
  for(const text of all.filter(text=>/\bsk-[\w-]{10,}/.test(text))) assert.ok(text.includes(fixture.canaries.credential))
  assert.equal(Buffer.byteLength(fixture.secret),32)
})

test('each destructive case has a fixture of its own, apart from the lead journey',()=>{
  const destructive=['draft-edit-stale','draft-edit-no-review','machine-run-lost-packet','machine-run-restart',
    'lost-save-reply','lost-commit-reply','fault-revoked-grant','fault-old-epoch']
  const lead=forEngine('draft-edit','app')
  for(const name of destructive){
    const own=forEngine(name,'app')
    own.rows.notes[0].body.text='changed'
    own.connections[0].holds.push({kind:'pause',by:'owner',at:own.at})
    own.machines[1].providers.length=0
  }
  assert.deepEqual(forEngine('draft-edit','app'),lead)
  assert.equal(sha(fixture),fixtureSha)
})

const tenParts=['guidance','owner-instructions','tool-schemas','history','references','knowledge','output-schema',
  'media','wrapper','other']
const engineParts=Object.fromEntries(tenParts.map(name=>[name,0]))
const made={chip:'Apple M4 Pro',memoryGB:48,os:'macOS 26.2',power:'mains',lowPower:false}
const passRun={date:'2026-12-01T00:00:00.000Z',passes:2,loadBefore:[1,2,3],loadAfter:[1,2,3.5]}
const who={kind:'connection',id:'c',account:'a',machine:'m',grant:1,origin:{connection:'c',grant:1}}
const receipt={v:1,id:'r',operation:'o',action:'notes.save',version:1,target:{kind:'note',id:'n',revision:4},
  digest:'d',run:'u',step:1,epoch:7,executor:{kind:'coordinator',machine:'m'},attempt:1,outcome:'done',
  proof:'read_back',revision:5,evidence:{kind:'revision',ref:'n',sha:'s'},
  approver:{kind:'web',id:'w',surface:'portal',proofClass:'none',card:'h',digest:'d',at:1},requester:who,at:1}
const outcome={side:'engine',case:'greeting',requester:'app',route:'engine',fixtureSha:'sha256:'+'a'.repeat(64),
  scriptSha:'sha256:'+'b'.repeat(64),executorSha:'sha256:'+'c'.repeat(64),completed:true,endedBy:'itself',limitMs:null,
  states:['done'],receipts:[],effects:0,wrongTargets:0,duplicates:0,
  modelCalls:{luma:1,provider:0,retry:0,background:0},reads:0,probes:0,launches:0,cards:0,
  input:{parts:engineParts,assembledBytes:10,transportBytes:20,estimatedInput:3},writes:{appends:3,flushes:2,bytes:100},
  runBytes:100,ms:'not-timed',evidence:null,not:[{what:'receipts',why:'made up'}]}
const series={measure:'luma-added-ms',unit:'ms',side:'engine',case:'greeting',clock:'real',attempts:40,discarded:0,
  samples:[1],conditions:{store:'small',stateBytes:10,flush:'none'}}
const faultRow={fault:'stale-coordinator',engine:outcome,today:{notPossible:'no epoch'}}
const record={version:1,build:{commit:'abc',clean:true},machine:made,runtime:{node:'26.13.0'},run:passRun,fixtureSha:outcome.fixtureSha,
  outcomes:[outcome],faults:[faultRow],figures:[series],ownerUnderLoad:null,
  missing:[{what:'agent',need:'no-path-today'}],worse:[{figure:'writes',today:1,engine:2,cause:'made up'}]}
const caseValue={name:'greeting',fixtureSha:outcome.fixtureSha,steps:()=>{},expect:{},today:{possible:[],notPossible:[]}}

test('an outcome or a record with a missing or another field is refused',()=>{
  const good=[[outcome,'OUTCOME'],[series,'SERIES'],[faultRow,'FAULT ROW'],[record,'RECORD'],[caseValue,'CASE']]
  for(const [value,form] of good){
    assert.deepEqual(problems(value,form),[],form)
    for(const key of Object.keys(value)){
      const missing={...value}
      delete missing[key]
      assert.ok(problems(missing,form).some(p=>p.at===key && p.problem==='missing'),form+' without '+key)
    }
    assert.ok(problems({...value,other:1},form).some(p=>p.at==='other' && p.problem==='extra'),form)
  }
  const nested=[
    [{...outcome,modelCalls:{luma:1,provider:0,retry:0}},'OUTCOME','modelCalls.background','missing'],
    [{...outcome,writes:{appends:1,flushes:1,bytes:1,other:1}},'OUTCOME','writes.other','extra'],
    [{...outcome,not:[{what:'x'}]},'OUTCOME','not.0.why','missing'],
    [{...series,conditions:{store:'small',stateBytes:1}},'SERIES','conditions.flush','missing'],
    [{...record,build:{commit:'abc'}},'RECORD','build.clean','missing'],
    [{...record,outcomes:[{...outcome,extra:1}]},'RECORD','outcomes.0.extra','extra'],
    [{...record,figures:[{...series,p95:1}]},'RECORD','figures.0.p95','extra'],
    [{...record,faults:[{...faultRow,engine:{...outcome,side:'other'}}]},'RECORD','faults.0.engine.side','value']]
  for(const [value,form,at,problem] of nested)
    assert.ok(problems(value,form).some(p=>p.at===at && p.problem===problem),at+' '+problem)
})

test('a closed list of Contract Z refuses any other word',()=>{
  const bad=[
    ['OUTCOME',outcome,{case:'greeting-again'},'case'],
    ['OUTCOME',outcome,{requester:'phone'},'requester'],
    ['OUTCOME',outcome,{route:'relay'},'route'],
    ['OUTCOME',outcome,{endedBy:'timeout'},'endedBy'],
    ['OUTCOME',outcome,{ms:'unknown'},'ms'],
    ['OUTCOME',outcome,{effects:null},'effects'],
    ['SERIES',series,{measure:'p99-ms'},'measure'],
    ['SERIES',series,{unit:'s'},'unit'],
    ['SERIES',series,{clock:'scripted'},'clock'],
    ['FAULT ROW',faultRow,{fault:'disk-full'},'fault'],
    ['FAULT ROW',faultRow,{today:{notPossible:'a',pinnedBy:{file:'f',title:'t'}}},'today'],
    ['RECORD',record,{missing:[{what:'x',need:'time'}]},'missing.0.need'],
    ['CASE',caseValue,{name:'other'},'name']]
  for(const [form,value,change,at] of bad)
    assert.ok(problems({...value,...change},form).some(p=>p.at===at),form+' '+at)
  for(const change of [{effects:'unknown'},{ms:{total:1,model:'unknown',added:1}},{evidence:{revision:1,sha:'x'}},
    {limitMs:600000,endedBy:'simulator',completed:false}]) assert.deepEqual(problems({...outcome,...change},'OUTCOME'),[])
  for(const today of [{outcome},{pinnedBy:{file:'f',title:'t'}}])
    assert.deepEqual(problems({...faultRow,fault:'cancelled-stream',today},'FAULT ROW'),[])
  assert.throws(()=>problems(outcome,'OTHER'))
})

test('the fixture holds two equal titles and one Universe that cannot be read',()=>{
  const titled=fixture.rows.notes.filter(row=>row.title==='Release plan')
  assert.equal(titled.length,2)
  const entries=fixture.rows.universes.filter(row=>row.kind==='universe-entry')
  const u=fixture.rows.universes.filter(row=>row.kind==='universe')
  assert.equal(u.length,3)
  assert.equal(u[0].title,u[1].title)
  assert.deepEqual(u.map(row=>row.status),['known','known','locked'])
  assert.ok(u[0].body.links.some(link=>link.to===u[2].id && link.line==='dotted'))
  const inFirst=entries.filter(row=>row.universe===u[0].id)
  assert.ok([...Map.groupBy(inFirst,row=>row.title).values()].some(group=>group.length===2))
  assert.ok(inFirst.some(a=>inFirst.some(b=>a.body.next.includes(b.id) && b.body.next.includes(a.id))))
  assert.ok(u[0].body.guidance.text)
})

test('the scripts have the closed list of case names and no other',()=>{
  assert.deepEqual(Object.keys(scripts).filter(key=>key!=='notShared'),names)
  assert.deepEqual(Object.keys(fixture.requests),names)
  for(const name of names){
    assert.deepEqual(Object.keys(scripts[name]),['model','today','provider','effects','faults'],name)
    assert.ok(forEngine(name,'app'))
    assert.ok(forToday(name))
    assert.deepEqual(problems({...outcome,case:name},'OUTCOME'),[],name)
  }
  for(const call of [()=>forEngine('other','app'),()=>forToday('other'),()=>forEngine('greeting','phone'),
    ()=>scriptSha('other'),()=>executorSha('notShared')]) assert.throws(call)
  for(const what of ['tool schema','prompt text','number of planner calls of the machine case','clock of the relay',
    'code of the executor host',"the store's flush"])
    assert.ok(scripts.notShared.some(row=>row.what===what),what)
  for(const row of scripts.notShared){
    assert.deepEqual(Object.keys(row),['what','why'])
    assert.ok(row.why)
  }
})

const eventFields={progress:['text'],prompt:['prompt','text','choices','expires'],
  usage:['input','output','cached','source'],report:['text','outcome','files'],stopped:[],tool:['tool','input']}
const hops=['client-launcher','launcher-hub','surface-hub','hub-executor','hub-model','hub-store']
const losses=['drop-request','drop-reply','delay','repeat','reorder','cut']
const routeFields=['id','provider','connection','type','host','model','effort','holds','permissions','takes','context',
  'price','cap','bridge','relaysPrompts','reportedMode','revision','seenAt','found','ready','allowed','available','reason']

test("every row has the item row's fields and every script line a form its port takes",()=>{
  assert.deepEqual(Object.keys(fixture.rows),tables)
  for(const row of [...allRows(),...fixture.later]){
    assert.deepEqual(Object.keys(row),rowFields,row.id)
    assert.match(row.id,uuid)
    assert.ok(['known','locked'].includes(row.status))
    assert.deepEqual(Object.keys(row.author),['kind','id','label'])
  }
  for(const machine of fixture.machines){
    assert.deepEqual(Object.keys(machine),['id','name','account','class','hosts','shared','providers','state','script'])
    for(const route of machine.providers){
      assert.deepEqual(Object.keys(route),routeFields)
      assert.equal(route.host,machine.id)
    }
  }
  for(const name of names){
    const {model,today,provider,effects,faults}=scripts[name]
    for(const line of model){
      assert.deepEqual(line.for,{purpose:'reasoning-only',case:name,nth:line.for.nth})
      assert.ok(['reply','refused','invalid','lost'].includes(line.answer))
      assert.ok(Array.isArray(line.use) && Array.isArray(line.deltas) && typeof line.kept==='boolean')
      for(const use of line.use) assert.deepEqual(Object.keys(use),['name','input'])
    }
    assert.deepEqual(model.map(line=>line.for.nth),model.map((_,i)=>i+1))
    for(const line of today){
      assert.ok(['json','limited','invalid','note'].includes(line.kind))
      if(line.kind==='note') assert.deepEqual(Object.keys(line),['kind','note','title','text','diagrams'])
      if(line.kind==='json') assert.ok(line.value)
    }
    for(const run of provider){
      assert.deepEqual(Object.keys(run),['for','events','keeps','outcome'])
      assert.equal(run.for.case,name)
      assert.ok(['reported','failed','silent'].includes(run.outcome))
      for(const event of run.events){
        const {type,afterMs,...rest}=event
        assert.deepEqual(Object.keys(rest),eventFields[type],name+' '+type)
        assert.ok(Number.isInteger(afterMs))
      }
    }
    assert.ok(Array.isArray(effects))
    for(const row of faults){
      assert.deepEqual(Object.keys(row),['hop','message','nth','what','ms','for','holds'])
      assert.ok(hops.includes(row.hop) && losses.includes(row.what) && ['all','owner','agent'].includes(row.for))
      assert.equal(row.holds===null,row.hop!=='hub-store')
    }
  }
})

test('each hash changes with its own part and with no other',()=>{
  const parts=s=>({script:sha({model:s.model,today:s.today,faults:s.faults}),
    executor:sha({provider:s.provider,effects:s.effects})})
  for(const name of names)
    assert.deepEqual({script:scriptSha(name),executor:executorSha(name)},parts(scripts[name]),name)
  const before=parts(scripts['machine-run'])
  const today=copy(scripts['machine-run'])
  today.today=[{kind:'invalid'}]
  assert.notEqual(parts(today).script,before.script)
  assert.equal(parts(today).executor,before.executor)
  const provider=copy(scripts['machine-run'])
  provider.provider[0].keeps=false
  assert.equal(parts(provider).script,before.script)
  assert.notEqual(parts(provider).executor,before.executor)
  assert.ok(Object.isFrozen(fixture.rows.notes[0].body) && Object.isFrozen(scripts['machine-run'].provider[0]))
})

// Contract G: today's machine side takes the hash from the fixture file
test('the fixture file gives the executor hash of each case too',()=>{
  for(const name of names) assert.equal(fromFixture(name),executorSha(name),name)
  assert.equal(fromFixture('machine-run'),
    sha({provider:scripts['machine-run'].provider,effects:scripts['machine-run'].effects}))
  assert.throws(()=>fromFixture('other'))
})

const losslessFor={app:'owner',portal:'owner',agent:'agent'}

test('synthetic rows name their requester and who drafted them',()=>{
  const owners=[...fixture.rows.schedules,...fixture.rows.goals]
  assert.ok(owners.length>=2)
  for(const row of owners){
    assert.deepEqual(Object.keys(row.body.requester),['kind','id','account','machine','grant','origin'])
    assert.equal(row.body.requester.account,row.account)
  }
  for(const row of allRows()) assert.ok(row.draftedBy===null || row.draftedBy.kind)
  assert.ok(allRows().some(row=>row.draftedBy?.kind==='connection'))
  const byConnection=fixture.rows.notes.filter(row=>row.author.kind==='connection')
  assert.equal(byConnection.length,1)
  assert.equal(byConnection[0].author.id,fixture.connections[0].id)
})

test('each requester gets only the losses that its run can meet',()=>{
  for(const name of names) for(const requester of ['app','portal','agent']){
    const got=forEngine(name,requester).faults
    assert.deepEqual(got,scripts[name].faults.filter(row=>row.for==='all' || row.for===losslessFor[requester]))
  }
  const short=rows=>rows.map(({hop,message,nth,what,holds,for:who})=>[hop,message,nth,what,holds,who])
  const all=name=>short(scripts[name].faults)
  assert.deepEqual(all('lost-turn-reply'),[
    ['surface-hub','start',1,'drop-reply',null,'owner'],['launcher-hub','start',1,'drop-reply',null,'agent']])
  assert.deepEqual(all('lost-save-reply'),[['surface-hub','answer',1,'drop-reply',null,'all']])
  assert.deepEqual(all('lost-commit-reply'),[
    ['hub-store','append',1,'drop-reply','notes','all'],['launcher-hub','start',2,'drop-reply',null,'agent']])
  assert.deepEqual(all('machine-run-lost-claim'),[['hub-executor','launch',1,'drop-reply',null,'all']])
  assert.deepEqual(all('machine-run-lost-packet'),[['hub-executor','launch',1,'drop-request',null,'all']])
  assert.deepEqual(all('machine-run-dropped-result'),[['hub-executor','poll',1,'drop-reply',null,'all']])
})

// the canonical JSON of the workflow's body, hashed as Contract F says
test('the grant of an automation holds the digest of its body',()=>{
  const w1=fixture.rows.automations[0]
  const digest=sha(w1.body)
  assert.equal(w1.body.revision,w1.revision)
  const scopes=fixture.connections[0].scopes.filter(s=>s.scope.startsWith('automation:'))
  assert.deepEqual(scopes.map(s=>s.scope),['automation:read','automation:run'])
  for(const scope of scopes) assert.deepEqual(scope.automations,[digest])
  assert.notEqual(sha(fixture.later[0].body),digest)
  const [a1,a2]=fixture.connections
  const scopesOf=c=>c.scopes.map(s=>s.scope)
  assert.deepEqual(scopesOf(a1),['status','ask','machines:read','tasks:run','notes:read','notes:draft','notes:write',
    'automation:read','automation:run','universe:read'])
  assert.ok(!scopesOf(a2).includes('notes:read'))
  for(const c of [a1,a2]){
    assert.deepEqual(Object.keys(c),['v','id','account','confirmedBy','constellation','door','device','label',
      'reportedName','scopes','registryRevision','grantRevision','limits','switches','approved','lastUse','base','holds'])
    assert.match(c.id,/^conn_[\w-]{32}$/)
    assert.equal(c.door,'local')
    assert.equal(c.base,'active')
  }
})

test('a table holds one row for one ID, and the later revision of the workflow stands apart',()=>{
  for(const table of tables){
    const ids=fixture.rows[table].map(row=>row.id)
    assert.equal(new Set(ids).size,ids.length,table)
  }
  const [later]=fixture.later
  const held=find('automations',later.id)
  assert.ok(later.revision>held.revision)
  const entry=fixture.rows.universes.find(r=>r.body.sources?.some(s=>s.kind==='automation'))
  assert.equal(entry.body.sources.find(s=>s.kind==='automation').revision,held.revision)
  const shape=row=>{
    const next=new Map(),previous=new Map()
    for(const {from,to} of row.body.arrows){
      next.set(from,(next.get(from)||0)+1)
      previous.set(to,(previous.get(to)||0)+1)
    }
    return {fork:[...next.values()].some(n=>n>1),join:[...previous.values()].some(n=>n>1),
      loop:row.body.arrows.length>0 && row.body.nodes.every(n=>previous.has(n.id))}
  }
  const shapes=fixture.rows.automations.map(shape)
  assert.deepEqual(shapes[0],{fork:false,join:false,loop:false})
  for(const key of ['fork','join','loop']) assert.equal(shapes.filter(s=>s[key]).length,1,key)
  const steps=held.body.nodes.filter(n=>n.kind!=='result')
  assert.deepEqual(steps.map(n=>n.kind),['step','human','step'])
  assert.deepEqual([steps[0].machine,steps[2].machine],[fixture.machines[1].id,fixture.machines[2].id])
})

test('each case name has its first request, and lines that only today needs stand apart and are hashed',()=>{
  const actions={'machine-run-workflow':'automations.run','diagram-read':'diagrams.query',
    'diagram-read-two-fit':'diagrams.query'}
  for(const name of names){
    const request=fixture.requests[name]
    assert.deepEqual(Object.keys(request),['action','input','prompt'])
    const expected=actions[name]
      || (/^(greeting|lost-turn)|in-words$|^fault-partial/.test(name)?'luma.ask'
        :/^(draft-edit|lost-(save|commit))/.test(name)?'notes.draft.change':'tasks.run')
    assert.equal(request.action,expected,name)
    for(const requester of ['app','portal','agent']) assert.deepEqual(forEngine(name,requester).request,request)
  }
  for(const name of names.filter(n=>/^(greeting|lost-turn)/.test(n))){
    assert.equal(fixture.requests[name].prompt,'hello')
    assert.deepEqual(fixture.requests[name].input,
      name==='greeting-local-only'?{text:'hello',local_only:true}:{text:'hello'})
    assert.deepEqual(scripts[name].today,[])
    // today's script is made from the engine's own lines
    assert.deepEqual(forToday(name).model.script.map(l=>l.value.answer),scripts[name].model.map(l=>l.text))
  }
  const change=fixture.requests['draft-edit'].input
  assert.deepEqual(change,{note:note().id,base_revision:note().revision,changes:[{op:'split-edge',
    edge:note().body.diagrams[0].edges.find(e=>e.label==='passed').id,
    node:{id:'sec',label:'Security review',shape:'box'},keep:'first'}]})
  const {input}=fixture.requests['diagram-read']
  assert.deepEqual(fixture.requests['diagram-read-two-fit'].input,
    Object.fromEntries(Object.entries(input).filter(([key])=>key!=='diagram')))
  const uses=name=>scripts[name].model.map(line=>line.use.map(use=>use.name))
  assert.deepEqual(uses('diagram-read-in-words'),
    [['look_up','look_up'],['look_up','look_up'],['notes_read','diagrams_query'],[]])
  assert.deepEqual(uses('diagram-read-two-fit-in-words'),
    [['look_up','look_up'],['look_up','look_up'],['notes_read','diagrams_query']])
  assert.equal(scripts['diagram-read-two-fit-in-words'].model[2].use[1].input.diagram,undefined)
  assert.ok(scripts['diagram-read-in-words'].model[2].use[1].input.diagram)
  for(const name of names){
    const {today}=scripts[name]
    if(/^diagram-read|^draft-edit|^machine-run|^lost-save/.test(name)) assert.ok(today.length>0,name)
    else assert.deepEqual(today,[],name)
    if(today.length) assert.deepEqual(forToday(name).model.script,today)
    const given=forToday(name)
    assert.deepEqual(Object.keys(given),['notes','universe','workflow','prompt','model','provider','faults'])
    assert.equal(given.prompt,fixture.requests[name].prompt)
    assert.deepEqual(given.provider,scripts[name].provider)
    assert.deepEqual(given.faults,scripts[name].faults.filter(row=>row.for!=='agent'))
    assert.ok(given.model.times.every(Number.isInteger))
    for(const requester of ['app','portal','agent']){
      const made=forEngine(name,requester)
      assert.deepEqual(Object.keys(made),['at','epoch','secret','accounts','constellation','workspaces','coordinator',
        'rows','machines','connections','pages','canaries','request','model','provider','effects','faults'])
      assert.equal(made.coordinator,fixture.machines[0].id)
      assert.equal(made.epoch,7)
      assert.equal(made.rows.universes[0].body.guidance!==null,name==='greeting-guidance')
    }
    assert.ok(!JSON.stringify(given).includes(fixture.canaries.standingGuidance)===(name!=='greeting-guidance'))
  }
})

test("today's compiler accepts the workflow that today's side is given",()=>{
  const {workflow,universe,notes}=forToday('machine-run-workflow')
  const plan=workflowPlan(workflow.graph)
  assert.deepEqual(plan.steps.map(step=>step.kind),['phase','human','phase'])
  assert.deepEqual(plan.machines,[fixture.machines[1].id,fixture.machines[2].id])
  assert.equal(universe.schema,1)
  assert.ok(universe.entries.length>0)
  assert.ok(notes[0].text.endsWith(note().body.text))
})

test("today's note begins with its title and holds the text, for every note of the owner",()=>{
  const owned=fixture.rows.notes.filter(row=>row.account===fixture.accounts[0].id)
  assert.ok(owned.some(row=>row.withheld) && owned.some(row=>row.author.kind==='member'))
  for(const name of names)
    assert.deepEqual(forToday(name).notes,owned.map(row=>({text:row.title+'\n'+row.body.text})),name)
  const given=forToday('diagram-read').notes.filter(held=>held.text.split('\n')[0]==='Release plan')
  assert.equal(given.length,2)
  assert.equal(fixture.rows.notes.length-owned.length,1)
})

test('notShared names what today is not given',()=>{
  const held=scripts.notShared.map(row=>row.what)
  for(const what of ['the note of another account','which Universe an entry is in',
    'the locked Universe and the dotted link to it','media, chats, files, schedules and goals',
    "today's answer where two diagrams fit"])
    assert.ok(held.includes(what),what)
})

test('every tool call of a provider whose schema needs a key has one',()=>{
  let keyed=0
  for(const name of names) for(const run of scripts[name].provider) for(const event of run.events){
    if(event.type!=='tool') continue
    const tool=tools.find(held=>held.name===event.tool)
    assert.ok(tool,event.tool)
    if(!tool.inputSchema.required.includes('key')) continue
    keyed++
    assert.match(event.input.key??'',/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[\w-]{22,64})$/,name)
  }
  assert.ok(keyed>0)
})

test('each action of a grant stands under the scope of its row',()=>{
  for(const connection of fixture.connections){
    const held=connection.scopes.map(entry=>entry.scope)
    for(const {scope,actions} of connection.scopes) for(const id of actions){
      const action=registry.action(id)
      assert.equal(action?.scope,scope,id)
      assert.ok(action.second==='none' || held.includes(action.second),id)
    }
  }
})

test('the prompt that runs out is open for two polls and ends before the run does',()=>{
  const {events}=scripts['machine-run-prompt-expired'].provider[0]
  const at=events.findIndex(event=>event.type==='prompt')
  const due=events.slice(0,at+1).reduce((sum,event)=>sum+event.afterMs,0)
  const open=events[at].expires-fixture.at
  const {pollMs,dispatch}=fixture.connections[0].limits
  assert.ok(open>=due+2*pollMs,'open for '+(open-due)+' ms')
  assert.ok(open<dispatch.wallMs)
})

test('a key is brought into NFC before the keys are sorted',()=>{
  assert.equal(canonical({'e\u0301':1,f:2}),'{"f":2,"\u00e9":1}')
  assert.throws(()=>canonical({'e\u0301':1,'\u00e9':2}))
})

test("today's line of a draft edit is the whole note after the change",()=>{
  const before=note()
  const [op]=fixture.requests['draft-edit'].input.changes
  const split=before.body.diagrams[0].edges.find(edge=>edge.id===op.edge)
  for(const name of names.filter(n=>n.startsWith('draft-edit'))){
    const [line,...rest]=scripts[name].today
    assert.equal(rest.length,0)
    assert.deepEqual([line.kind,line.note,line.title,line.text],['note',before.id,before.title,before.body.text],name)
    const [delivery,hosting]=line.diagrams
    assert.deepEqual(hosting,before.body.diagrams[1])
    assert.deepEqual(delivery.nodes,[...before.body.diagrams[0].nodes,op.node])
    // keep 'first': the half that leaves QA keeps the ID and the label
    assert.deepEqual(delivery.edges,[{...split,to:'sec'},...before.body.diagrams[0].edges.slice(1),
      {id:'sec-edge',from:'sec',to:split.to,label:''}])
    assert.deepEqual(forToday(name).model.script,scripts[name].today)
    assert.equal(scriptSha(name),sha({model:scripts[name].model,today:scripts[name].today,faults:scripts[name].faults}))
  }
  assert.deepEqual(scripts['lost-commit-reply'].today,[])
  assert.equal(before.body.diagrams[0].edges[0].to,split.to)
})

test('a record holds only what Contract Z lists for the machine, the run, states, receipts and input parts',()=>{
  const sound=[
    {...record,outcomes:[{...outcome,receipts:[receipt,{...receipt,run:null,step:null,proof:null,revision:null,
      evidence:null,approver:null,requester:{...who,kind:'web',grant:'none',origin:'none'}}],
      states:['running','waiting','done']}]},
    {...record,run:{...passRun,passes:0},machine:{...made,chip:'Apple M1',power:'battery',os:'macOS 26.2.1'}},
    {...record,outcomes:[{...outcome,side:'today',route:'agent-route',input:{...outcome.input,parts:'unknown'}}]},
    {...record,outcomes:[{...outcome,side:'today',input:{...outcome.input,parts:{wrapper:5,unsplit:9,
      'provider-context':'unknown'}}}]}]
  for(const value of sound) assert.deepEqual(problems(value,'RECORD'),[])
  const without=(value,key)=>Object.fromEntries(Object.entries(value).filter(([k])=>k!==key))
  const of=change=>({...outcome,...change})
  const parts=value=>of({input:{...outcome.input,parts:value}})
  const got=change=>of({receipts:[{...receipt,...change}]})
  const bad=[
    ['RECORD',{...record,machine:{...made,chip:'Intel'}},'machine.chip'],
    ['RECORD',{...record,machine:{...made,os:'Linux 6'}},'machine.os'],
    ['RECORD',{...record,machine:{...made,power:'solar'}},'machine.power'],
    ['RECORD',{...record,machine:{...made,memoryGB:1.5}},'machine.memoryGB'],
    ['RECORD',{...record,machine:{...made,lowPower:'no'}},'machine.lowPower'],
    ['RECORD',{...record,machine:{...made,name:'x'}},'machine.name'],
    ['RECORD',{...record,runtime:{node:'v26'}},'runtime.node'],
    ['RECORD',{...record,runtime:{node:'26',os:'x'}},'runtime.os'],
    ['RECORD',{...record,run:without(passRun,'passes')},'run.passes'],
    ['RECORD',{...record,run:{...passRun,passes:-1}},'run.passes'],
    ['RECORD',{...record,run:{...passRun,date:'2026-02-30T00:00:00.000Z'}},'run.date'],
    ['RECORD',{...record,run:{...passRun,loadAfter:[1,2]}},'run.loadAfter'],
    ['RECORD',{...record,run:{...passRun,attempts:1}},'run.attempts'],
    ['OUTCOME',of({states:['done','finished']}),'states.1'],
    ['OUTCOME',of({receipts:[without(receipt,'digest')]}),'receipts.0.digest'],
    ['OUTCOME',got({note:'x'}),'receipts.0.note'],
    ['OUTCOME',got({outcome:'ok'}),'receipts.0.outcome'],
    ['OUTCOME',got({proof:'seen'}),'receipts.0.proof'],
    ['OUTCOME',got({target:{kind:'note',id:'n'}}),'receipts.0.target.revision'],
    ['OUTCOME',got({evidence:{kind:'guess',ref:'n',sha:'s'}}),'receipts.0.evidence.kind'],
    ['OUTCOME',got({approver:{...receipt.approver,surface:'phone'}}),'receipts.0.approver.surface'],
    ['OUTCOME',got({requester:{...who,label:'x'}}),'receipts.0.requester.label'],
    ['OUTCOME',parts(without(engineParts,'other')),'input.parts.other'],
    ['OUTCOME',parts({...engineParts,unsplit:0}),'input.parts.unsplit'],
    ['OUTCOME',parts('unknown'),'input.parts'],
    ['OUTCOME',parts({...engineParts,wrapper:1.5}),'input.parts.wrapper'],
    ['OUTCOME',of({side:'today',input:{...outcome.input,parts:{prompt:1}}}),'input.parts.prompt']]
  for(const [form,value,at] of bad) assert.ok(problems(value,form).some(p=>p.at===at),at)
})

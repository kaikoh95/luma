// Every usage value here is made up and lies in a new temporary folder. Today's hub runs in a child.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openJournal } from '../hub/engine-journal.js'
import { openStore } from '../hub/engine-store.js'
import * as usage from '../hub/import-usage.js'
import { Metrics } from '../hub/metrics.js'
import { proveMigration, writeFolder } from '../hub/migration-proof.js'
import { createUsageView } from '../hub/usage-view.js'
import { readToday } from '../hub/workspace-import.js'
import { createStore } from './simulator/store.js'
import { reader, todayOf } from './simulator/today-folder.js'

const here=dirname(dirname(fileURLToPath(import.meta.url)))
const chosen=reader(process.env, here)
console.log(chosen.says)
const today=todayOf(chosen.checkout)
const {Metrics:Previous}=await import(pathToFileURL(join(chosen.checkout, 'hub', 'metrics.js')).href)

const DAY=86400000, NOW=Date.parse('2026-06-15T12:00:00Z')
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12, '0')
const MEMBER=uuid(900001), HOST=uuid(900002), PHONE=uuid(900003), WORKSPACE=uuid(900004)
const counters=['requests','calls','input','output','cost','failed','ms','measured','cached','cacheWrite','external',
  'unpriced','missingUsage','unavailable','reportedCosts','reportedUSD']

const accountOf=sender=>sender===PHONE?MEMBER:'owner'
const meterOver=(Meter, data)=>new Meter({data, identity:self=>({id:accountOf(self)}), devices:()=>[], save(){}})

// What today's meter holds after these turns, made by today's own Metrics with the clock set to each one.
function counted(t, turns){
  const data={}, metrics=meterOver(Metrics, data)
  t.mock.timers.enable({apis:['Date'], now:NOW})
  for(const x of turns){
    const {chat, sender='mac', at=NOW-DAY, model='small', provider='ollama', host, input=10, output=4, cost=0, parent}=x
    t.mock.timers.setTime(at)
    const entry=metrics.entry(sender, chat, 'Chat', {turn:{parentChatId:parent, chatSelection:host?{host}:undefined}})
    metrics.record(entry, {requests:1})
    metrics.record(entry, {calls:1, input, output, cost, measured:1, external:Number(!!cost)},
      {provider, display:'Ollama', model:'Ollama · '+model, local:!cost, execution:{model}})
  }
  t.mock.timers.reset()
  return structuredClone(data.usage??{})
}

// Two accounts, 250 sessions, 30 days, 16 models and 8 work groups.
function whole(t){
  const turns=[]
  for(let i=0;i<250;i++) turns.push({chat:uuid(i), at:NOW-(29-(i%30))*DAY+i, model:'m'+(i%20), cost:i%3?0:0.001})
  for(let i=0;i<12;i++) turns.push({chat:uuid(249), at:NOW-1000+i, model:'m'+i, parent:uuid(i)})
  for(let i=0;i<250;i++) turns.push({chat:uuid(1000+i), sender:PHONE, at:NOW-(29-(i%30))*DAY+i, model:'m'+(i%17)})
  turns.sort((a, b)=>a.at-b.at)
  return counted(t, turns)
}

async function scratch(t){
  const root=await mkdtemp(join(tmpdir(), 'luma-usage-'))
  t.after(()=>rm(root, {recursive:true, force:true}))
  return root
}
// A folder that today's hub made itself, with this value under usage.
async function folder(t, value){
  const root=await scratch(t), from=join(root, 'today')
  await mkdir(from)
  await (await today(from)).prune()
  const path=join(from, 'luma.json'), data=JSON.parse(await readFile(path, 'utf8'))
  data.usage=value
  await writeFile(path, JSON.stringify(data))
  return {root, from}
}
const stored=async dir=>JSON.parse(await readFile(join(dir, 'luma.json'), 'utf8')).usage
// Read alone, every other key of the folder is of no class. What this importer names are rows of texts.
const read=async from=>{
  const out=await readToday({dir:from, importers:[usage]})
  return {...out, unresolved:out.unresolved.filter(entry=>entry.code!=='no_class')}
}

// Import into a store, closed and opened again: the rows that stand there.
async function throughStore(t, root, rows){
  const store=openStore({file:join(root, 'engine.db'), key:randomBytes(32), id:randomUUID(), machine:HOST,
    program:'import-usage-test'})
  await store.open()
  await store.fill({log:[], items:rows.map(({table, id, text})=>({table, id, text}))})
  await store.close()
  await store.open()
  const {items}=await store.snapshot()
  await store.close()
  return items
}

test('two accounts, 250 sessions, 30 days, 16 models and 8 work groups: every number and name equal field by field after import, store, close, open and write', async t=>{
  const value=whole(t)
  assert.equal(Object.keys(value).length, 2)
  assert.equal(value.owner.sessions.length, 250)
  assert.equal(value.owner.timeline.days.length, 30)
  assert.equal(value.owner.total.models.length, 16)
  assert.equal(Math.max(...value.owner.sessions.map(row=>row.work.length)), 8)
  const {root, from}=await folder(t, value)
  const source=await read(from)
  assert.deepEqual(source.unresolved, [])
  const out=usage.write({rows:await throughStore(t, root, source.rows), files:[]})
  assert.deepEqual(out.data, {usage:value})
  assert.deepEqual([out.files, out.unresolved, out.asis], [[], [], undefined])
})

test('proveMigration with this importer alone is ok, and today\'s Metrics loads what it wrote', async t=>{
  const value=whole(t)
  const {root, from}=await folder(t, value)
  const result=await proveMigration({importers:[usage], from, scratch:join(root, 'proof'), today})
  assert.deepEqual(result.proofs.filter(proof=>!proof.ok), [])
  assert.equal(result.ok, true)
  const loaded=await stored(join(root, 'proof', 'back'))
  for(const self of ['mac', PHONE])
    assert.deepEqual(meterOver(Previous, {usage:loaded}).view(self), meterOver(Previous, {usage:value}).view(self))
})

test('a second import gives the same row and changes nothing', async t=>{
  const value=whole(t)
  const {from}=await folder(t, value)
  const bytes=await readFile(join(from, 'luma.json'))
  const first=await read(from), second=await read(from)
  assert.equal(first.rows.length, 1)
  assert.deepEqual([first.rows[0].table, first.rows[0].id], ['texts', 'text_usage'])
  assert.deepEqual(second.rows, first.rows)
  assert.deepEqual(await readFile(join(from, 'luma.json')), bytes)
  assert.deepEqual(usage.change({rows:first.rows}), {changes:[], edited:null, added:null, removed:null})
})

// The journal of step 2 over a store in memory, with the imported row in it.
const states=['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves=Object.fromEntries(states.map(state=>[state, states.filter(next=>next!==state)]))
function world(){
  const time={now:NOW}
  const clock={now:()=>time.now, sleep:async()=>{}}
  const journal=openJournal({store:createStore({clock}), clock, moves, versions:[1, 0]})
  const w={time, view:journal.view}
  w.write=(entries, changes=[])=>journal.transact(()=>({entries, changes}), {flush:true})
  w.imported=rows=>w.write([], rows.map(row=>({table:row.table, id:row.id, value:JSON.parse(row.text)})))
  return w
}

test('the view of s5c-usage shows total, sessions, days and models equal to today\'s own view, and marks each as counted by the earlier version', async t=>{
  const value=whole(t)
  const {from}=await folder(t, value)
  const w=world()
  await w.imported((await read(from)).rows)
  const views=createUsageView({names:{machine:id=>id, chat:()=>null}})
  t.mock.timers.enable({apis:['Date'], now:NOW})
  const same=(shown, old)=>{
    assert.deepEqual([shown.calls, shown.input, shown.output, shown.cacheRead, shown.cacheWrite, shown.cost.USD,
      shown.runs, shown.unpriced, shown.unknown],
    [old.calls, old.input, old.output, old.cached, old.cacheWrite, Math.round(old.cost*1e6), old.requests,
      old.unpriced, old.missingUsage])
  }
  for(const [self, account, standing] of [['mac', uuid(1), 'owner'], [PHONE, MEMBER, 'member']]){
    const who={account, standing}, mine=meterOver(Metrics, {usage:value}).view(self)
    const overview=views.overview(w.view, who)
    same(overview.total, mine.total)
    assert.deepEqual(overview.earlier, overview.total)
    for(const day of overview.days){
      const old=mine.timeline.days.find(row=>row.date===day.day)
      assert.ok(old, day.day)
      same(day.total, old)
      assert.deepEqual(day.earlier, day.total)
    }
    const items=[]
    let cursor=null
    do{
      const page=views.sessions(w.view, {...who, cursor, limit:25})
      items.push(...page.items)
      cursor=page.next
    }while(cursor)
    assert.equal(items.length, mine.sessions.length)
    for(const item of items){
      assert.equal(item.earlier, true)
      const drawn=views.session(w.view, {...who, id:item.id})
      const old=mine.sessions.find(row=>row.id===drawn.id)
      same(item.total, old)
      assert.deepEqual(drawn.models, old.models)
    }
  }
})

test('a broken value stands in unresolved and the rest comes in', async t=>{
  const value=counted(t, [{chat:uuid(1)}, {chat:uuid(2)}, {chat:uuid(3), sender:PHONE}])
  const whole=structuredClone(value)
  value.owner.sessions[0].input='many'
  value.owner.sessions.push(7)
  value.owner.timeline.days.push({calls:1})
  value[MEMBER].total=null
  const {from}=await folder(t, value)
  const {rows, unresolved}=await read(from)
  assert.deepEqual(unresolved.map(entry=>[entry.table, entry.id, entry.code, entry.place]).sort((a, b)=>a[3]<b[3]?-1:1),
    ['owner/sessions/0/input', 'owner/sessions/2', 'owner/timeline/days/1', MEMBER+'/total']
      .map(place=>['texts', null, 'invalid_input', 'luma.json/usage/'+place]).sort((a, b)=>a[3]<b[3]?-1:1))
  const {accounts}=JSON.parse(JSON.parse(rows[0].text).text)
  delete whole.owner.sessions[0].input
  delete whole[MEMBER].total
  assert.deepEqual(accounts, whole)
})

// ---------------------------------------------------------------- the way back of what v1 counted
const price={currency:'USD', source:'owner', at:1, input:2000000, cacheRead:500000, cacheWrite:3000000, output:8000000}
const tokens={input:100, cacheRead:20, cacheWrite:10, output:50, reasoning:5, source:'provider'}
const estimate=amount=>({currency:'USD', amount, source:'owner', at:1, basis:'estimate'})
const reported=amount=>({currency:'USD', amount, source:'provider', at:1, basis:'reported'})
const ref=(x={})=>({kind:'coordinator', id:HOST, account:uuid(1), machine:HOST, grant:'none', origin:'none', ...x})

// One run with one call and its usage row.
function entries(n, x){
  const {requester=ref(), standing='owner', chat, use=tokens, cost=estimate(1000)}=x
  const run='run_'+n, call='call_'+n, operation='op_'+run
  const head=(entry, step=0)=>({epoch:1, workspace:WORKSPACE, account:requester.account, requester, run, step, operation, ...entry})
  return [
    head({type:'run.opened', chat, turn:'turn_'+n, kind:'turn', parent:null, contract:1, registry:1, asked:[0],
      deadline:null, automation:null, draftedBy:null}, null),
    head({type:'operation.reserved', action:'luma.ask', version:1, target:{kind:'chat', id:chat, revision:null},
      digest:'d'+n, input:'text_in_'+n, chat, origin:'none', keySha:'k'+n, minted:false, separateFrom:null, deadline:null,
      base:null, commit:null, admission:{via:'app', connection:'none', grant:'none', epoch:1, registry:1, switches:null,
        standing, constellation:'c-1', review:false, at:5}}, null),
    head({type:'call.intended', call, purpose:'turn', route:{connection:'conn_p', provider:'openai', type:'api',
      model:'gpt-test', effort:null, host:HOST, revision:'r1'}, parts:{request:1}, transportBytes:1,
      restrictedTo:'none', caps:{calls:1, outputBytes:1, wallMs:1}, attempt:1, price}),
    head({type:'call.settled', call, outcome:'answered', kept:false, usage:use, reply:null, partial:false}),
    head({type:'activity', kind:'usage', row:{requester, run, call, kind:'turn', ...use, price:cost}})
  ]
}

test('back: the old value and 20 rows of the engine in two accounts, one call twice, written into the folder and loaded by Metrics of the code of main (LUMA_PREVIOUS_CHECKOUT): each total is the old one plus the rows, 251 sessions fold as there, the same arguments give the same answer, and a row with an unknown count is named', async t=>{
  const turns=[]
  for(let i=0;i<245;i++) turns.push({chat:uuid(i), at:NOW-3*DAY+i})
  for(let i=0;i<3;i++) turns.push({chat:uuid(1000+i), sender:PHONE, at:NOW-3*DAY+i})
  const old=counted(t, turns), kept=structuredClone(old)

  const w=world()
  const phone=ref({kind:'device', id:PHONE, account:MEMBER, machine:HOST})
  const drawn=[]
  // 16 rows of the owner: 10 go on in old chats, 6 open new ones. 4 rows of the member.
  for(let i=0;i<16;i++) drawn.push(entries(i, {chat:uuid(i<10?i:2000+i),
    cost:i===0?reported(700):i===1?'unpriced':estimate(1000),
    use:i===2?{...tokens, output:'unknown', source:'unknown'}:tokens}))
  for(let i=16;i<20;i++) drawn.push(entries(i, {chat:uuid(i<18?1000:3000+i), requester:phone, standing:'member'}))
  for(const [i, list] of drawn.entries()){
    w.time.now=NOW-DAY+i*1000
    await w.write(list)
  }
  await w.write([drawn[5].at(-1)])

  const answer=usage.back(old, w.view)
  assert.deepEqual(old, kept, 'the stored value is not changed')
  assert.deepEqual(usage.back(old, w.view), answer)
  assert.deepEqual(answer.unresolved,
    [{table:'texts', id:'call_2', place:'luma.json/usage/owner', code:'unsupported'}])

  const {from}=await folder(t, answer.usage)
  const loaded=await today(from)
  const state=structuredClone(loaded.state.usage)
  await loaded.prune()
  assert.deepEqual(state, answer.usage)

  const more={
    owner:{requests:16, calls:16, input:1600, output:750, cost:(700+13*1000+1000)/1e6, cached:320, cacheWrite:160,
      unpriced:1, missingUsage:1, reportedCosts:1, reportedUSD:0.0007, external:16, measured:15, failed:0},
    [MEMBER]:{requests:4, calls:4, input:400, output:200, cost:0.004, cached:80, cacheWrite:40, unpriced:0,
      missingUsage:0, reportedCosts:0, reportedUSD:0, external:4, measured:4, failed:0}
  }
  t.mock.timers.enable({apis:['Date'], now:NOW})
  for(const [account, self] of [['owner', 'mac'], [MEMBER, PHONE]]){
    const before=meterOver(Previous, {usage:old}).view(self)
    const after=meterOver(Previous, {usage:state}).view(self)
    for(const [key, added] of Object.entries(more[account])){
      const want=before.total[key]+added
      assert.ok(Math.abs(after.total[key]-want)<1e-9, account+' '+key+' '+after.total[key]+' '+want)
    }
    const sum=(list, key)=>list.reduce((n, item)=>n+(item[key]||0), 0)
    for(const key of counters.filter(key=>key!=='requests')){
      assert.ok(Math.abs(sum(state[account].total.models, key)-after.total[key])<1e-9, 'models '+key)
    }
    assert.ok(Math.abs(sum(after.actors, 'input')-after.total.input)<1e-9)
    assert.equal(sum(after.timeline.days, 'calls'), sum(before.timeline.days, 'calls')+more[account].calls)
  }
  assert.equal(state.owner.sessions.length, 250)
  assert.equal(new Set(state.owner.sessions.map(row=>row.id)).size, 250)
  // The newest stand first, and the oldest of the 251 has gone.
  assert.equal(state.owner.sessions[0].id, uuid(2015))
  assert.ok(!state.owner.sessions.some(row=>row.id===uuid(10)))
  const on=state.owner.sessions.find(row=>row.id===uuid(0))
  assert.equal(on.calls, 2)
  assert.equal(on.input, 110)
  assert.equal(on.work.reduce((n, item)=>n+(item.calls||0), 0), 2)
  assert.equal(on.work[0].host, 'mac')
  assert.equal(state[MEMBER].sessions.length, 5)
})

test('a usage value with one broken part, and one that is broken as a whole: each is named at or below luma.json/usage, the key goes back as it stood, and all four proofs pass', async t=>{
  const part=counted(t, [{chat:uuid(1)}, {chat:uuid(2)}])
  part.owner.sessions[1].calls=-1
  for(const [name, value, place] of [['part', part, 'luma.json/usage/owner/sessions/1/calls'],
    ['whole', 'broken', 'luma.json/usage'], ['list', [1, 2], 'luma.json/usage']]){
    const {root, from}=await folder(t, value)
    const source=await read(from)
    assert.deepEqual(source.unresolved.map(entry=>entry.place), [place], name)
    assert.equal(source.rows.length, name==='part'?1:0, name)
    const out=usage.write({rows:source.rows, files:source.files})
    assert.deepEqual([out.asis, out.data], [['usage'], {}], name)
    const result=await proveMigration({importers:[usage], from, scratch:join(root, 'proof'), today})
    assert.deepEqual(result.proofs.filter(proof=>!proof.ok), [], name)
    await writeFolder({from, to:join(root, 'back'), rows:source.rows, files:[], importers:[usage]})
    assert.deepEqual(await stored(join(root, 'back')), value, name)
  }
})

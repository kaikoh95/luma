import assert from 'node:assert/strict'
import { test } from 'node:test'
import { consentSha, exactCall, grantOf, holdOf, holdsOf, withinCeiling } from '../hub/automation-holds.js'
import { sha } from '../hub/engine-identity.js'

// Plain data copied from Contracts 5.8, 5.18 and J. The view holds only what holds reads.
const SELF='11111111-1111-4111-8111-111111111111'
const PHONE='22222222-2222-4222-8222-222222222222'
const OTHER='33333333-3333-4333-8333-333333333333'
const viewOf=({rows={}, texts={}, settings={}, connections={}, held={}, runs={}}={})=>({
  row:(table,id)=>structuredClone(rows[table]?.[id]??null),
  text:id=>texts[id]===undefined ? null : {id, text:JSON.stringify(texts[id])},
  setting:name=>structuredClone(settings[name]??null),
  connection:id=>connections[id]??null,
  lastHeld:id=>held[id]??null,
  run:id=>runs[id]??null
})

const choices=settings=>({v:1, machine:SELF, settings, taken:{}, ids:{}, old:null})
const pin={machine:SELF, provider:'codex', model:null, effort:null, mode:null}
const SETTINGS={
  'providers.consent.11111111-1111-4111-8111-111111111111.codex':{at:1, name:'Codex', to:'a'},
  'providers.consent.11111111-1111-4111-8111-111111111111.claude':{at:1, name:'Claude', to:'b'},
  'providers.program.11111111-1111-4111-8111-111111111111.codex':{model:null, effort:null, modes:{default:'read', goals:'write'}}
}
const OFFERED=['files.list','files.read']
const template={action:'luma.ask', input:{text:'synthetic', references:[], machine:'mac'}, pin:null, budget:null}
const worldOf=(settings=SETTINGS, extra={})=>viewOf({texts:{text_choices:choices(settings)}, settings:{'route.feature.automations.schedule':pin}, ...extra})
const reviewed=(at=10, line='first', holds=[], automation=null)=>({by:'owner', at, line, holds, automation})
const consent=grant=>({by:'owner', at:1, grant, today:null})
const TIMING={cadence:'daily', firstAt:'2030-01-01T00:00:00.000Z', timeZone:'UTC', minutes:null}
// Consent is for what the row holds when it is made. A test that changes the row afterwards ends it.
const schedule=(body={}, row={})=>{
  const made={kind:'schedule', id:'sched_1', revision:1, draftedBy:null, status:'known', ...row,
    body:{requester:{kind:'coordinator', id:SELF, origin:'none'}, automation:null, timing:TIMING, template, reviewed:reviewed(),
      consent:consent(grantOf(worldOf(), template, OFFERED)), ceiling:null, exact:null, status:'active', ...body}}
  if(made.body.consent) made.body.consent={...made.body.consent, sha:consentSha(made)}
  return made
}
const hold=(view,row,offered=OFFERED)=>holdOf(view, row, {now:20, offered})

test('a pause and a resume with nothing between: held until a review. A review, then a second pause: held again', () => {
  const row=schedule({}, {draftedBy:{kind:'connection', id:'conn_a'}})
  const at=held=>worldOf(SETTINGS, {connections:{conn_a:{id:'conn_a', base:'active'}}, held})
  assert.equal(hold(at({}), row), null)
  assert.equal(hold(at({conn_a:15}), row), 'connection_paused')
  row.body.reviewed=reviewed(16, 'first', ['connection_paused'])
  assert.equal(hold(at({conn_a:15}), row), null)
  assert.equal(hold(at({conn_a:17}), row), 'connection_paused')
})

test('a tool added, a consent for another provider, another mode and a changed default provider each give consent. The same settings in another order do not. Of an imported row the grant of the marks counts', () => {
  const row=schedule()
  assert.equal(hold(worldOf(), row), null)
  assert.equal(hold(worldOf(), row, [...OFFERED,'files.write']), 'consent')
  assert.equal(hold(worldOf(), row, null), null)
  const gemini='providers.consent.11111111-1111-4111-8111-111111111111.gemini-cli'
  assert.equal(hold(worldOf({...SETTINGS, [gemini]:{at:1, name:'Gemini', to:'c'}}), row), 'consent')
  const program='providers.program.11111111-1111-4111-8111-111111111111.codex'
  assert.equal(hold(worldOf({...SETTINGS, [program]:{model:null, effort:null, modes:{default:'write', goals:'write'}}}), row), 'consent')
  const other=worldOf(SETTINGS, {settings:{'route.feature.automations.schedule':{...pin, provider:'claude'}}})
  assert.equal(hold(other, row), 'consent')
  assert.equal(hold(worldOf({...SETTINGS, 'providers.on':false}), row), 'consent')
  const reordered=Object.fromEntries(Object.entries(SETTINGS).reverse())
  reordered[program]={modes:{goals:'write', default:'read'}, effort:null, model:null}
  assert.equal(hold(worldOf(reordered), row, [...OFFERED].reverse()), null)

  const imported=schedule({consent:consent(null)})
  assert.equal(hold(worldOf(), imported), 'consent')
  const marked=offered=>worldOf(SETTINGS, {texts:{text_choices:choices(SETTINGS),
    timing_sched_1:{grant:grantOf(worldOf(), template, offered)}}})
  assert.equal(hold(marked(OFFERED), imported), null)
  assert.equal(hold(marked(['files.list']), imported), 'consent')
  assert.equal(hold(worldOf(), schedule({consent:null})), 'consent')
  assert.equal(hold(worldOf(), schedule({consent:null, template:{action:'classic', today:{}}})), null)
})

test('a setting restored with a new line holds each schedule and goal, and a review with that line lifts it', () => {
  const restored=worldOf(SETTINGS, {settings:{'route.feature.automations.schedule':pin, restored:{line:'transfer_2'}}})
  const goal={kind:'goal', id:'goal_1', revision:1, draftedBy:null, status:'known',
    body:{requester:{kind:'coordinator', id:SELF, origin:'none'}, automation:null, reviewed:null}}
  for(const row of [schedule(), schedule({reviewed:null}), goal]) assert.equal(hold(restored, row), 'restored')
  assert.equal(hold(worldOf(), goal), null)
  assert.equal(hold(restored, schedule({reviewed:reviewed(10, 'transfer_2')})), null)
  assert.equal(hold(restored, {...goal, body:{...goal.body, reviewed:reviewed(10, 'transfer_2')}}), null)
})

test('holdOf: the connection ended, was paused, the machine was removed, the workflow changed or was deleted, and the review of exactly that lifts it', () => {
  const lifted=(view,row,word,at=30,automation=null)=>{
    const before=row.body.reviewed
    assert.equal(hold(view,row), word)
    row.body.reviewed=reviewed(at, 'first', [word], automation)
    assert.equal(hold(view,row), null)
    row.body.reviewed=before
  }
  const drafted=()=>schedule({}, {draftedBy:{kind:'connection', id:'conn_a'}})
  for(const [base,word] of [['ended','connection_ended'],['active','connection_paused']])
    lifted(worldOf(SETTINGS, {connections:{conn_a:{id:'conn_a', base}}, held:{conn_a:15}}), drafted(), word)

  const flow={id:'flow_1', revision:2, draftedBy:{kind:'connection', id:'conn_a'}, status:'known', body:{name:'synthetic'}}
  const ref={id:'flow_1', revision:2, digest:sha(flow.body)}
  const flows=row=>worldOf(SETTINGS, {rows:{automations:{flow_1:row}}, connections:{conn_a:{id:'conn_a', base:'active'}}, held:{conn_a:15}})
  lifted(flows(flow), schedule({automation:ref}), 'connection_paused')
  const goal=body=>({kind:'goal', id:'goal_1', revision:1, draftedBy:null, status:'known',
    body:{requester:{kind:'connection', id:'conn_a', origin:'none'}, automation:null, reviewed:reviewed(), ...body}})
  lifted(worldOf(SETTINGS, {held:{conn_a:15}, connections:{conn_a:{id:'conn_a', base:'active'}}}), goal({}), 'connection_paused')

  const removed=worldOf(SETTINGS, {settings:{'route.feature.automations.schedule':pin, ['machine_removed.'+PHONE]:{at:25}}})
  const onPhone={...template, input:{...template.input, machine:PHONE}}
  lifted(removed, schedule({template:onPhone, consent:consent(grantOf(worldOf(), onPhone, OFFERED))}), 'machine_removed', 25)
  const owned=goal({requester:{kind:'coordinator', id:SELF, origin:'none'}, machine:PHONE})
  lifted(removed, owned, 'machine_removed')
  owned.body.reviewed=reviewed(24)
  assert.equal(hold(removed,owned), 'machine_removed')

  const changed={...flow, revision:3, draftedBy:null, body:{name:'synthetic, changed'}}
  const plain=worldOf(SETTINGS, {rows:{automations:{flow_1:changed}}})
  const follower=schedule({automation:ref})
  const seen={revision:3, digest:sha(changed.body)}
  lifted(plain, follower, 'automation_changed', 30, seen)
  follower.body.reviewed=reviewed(30, 'first', ['automation_changed'], seen)
  const again=worldOf(SETTINGS, {rows:{automations:{flow_1:{...changed, revision:4}}}})
  assert.equal(hold(again,follower), 'automation_changed')

  for(const rows of [{}, {automations:{flow_1:{...changed, status:'deleted'}}}])
    lifted(worldOf(SETTINGS, {rows}), schedule({automation:ref}), 'automation_deleted')
})

test('consent is for the timing, template, automation and pin that stand: another one is held', () => {
  for(const [field,value] of [['timing',{...TIMING, cadence:'weekly'}], ['template',{...template, budget:{calls:1}}]]){
    const row=schedule()
    row.body[field]=value
    assert.equal(hold(worldOf(), row), 'consent')
  }
})

// A schedule that two connections drafted, one its row and one its workflow, on a phone, with each word that is asked
// for standing. reviewed is at 10: the holds are at 15 and the mark at 17.
const FLOW={id:'flow_1', revision:2, status:'known', body:{name:'synthetic'}}
const onPhone={...template, input:{...template.input, machine:PHONE}}
const standing=words=>{
  const has=word=>words.includes(word)
  const by=id=>({kind:'connection', id})
  const connections={}, held={}
  const connect=(id,word)=>{ if(has(word)){ connections[id]={id, base:word==='connection_ended' ? 'ended' : 'active'}; held[id]=15 } }
  connect('conn_end','connection_ended')
  connect('conn_pause','connection_paused')
  const flow={...FLOW, draftedBy:by('conn_pause'),
    ...(has('automation_changed') ? {revision:3, body:{name:'synthetic, changed'}} : {}),
    ...(has('automation_deleted') ? {status:'deleted'} : {})}
  const view=worldOf(SETTINGS, {rows:{automations:{flow_1:flow}}, connections, held,
    settings:{'route.feature.automations.schedule':pin, ...(has('machine_removed') ? {['machine_removed.'+PHONE]:{at:17}} : {})}})
  const row=schedule({template:onPhone, consent:consent(grantOf(worldOf(), onPhone, OFFERED)),
    automation:{id:'flow_1', revision:2, digest:sha(FLOW.body)}}, {draftedBy:by('conn_end')})
  return {view, row, flow}
}
// What op review writes when it names one word.
const naming=(word,flow,at=20)=>reviewed(at, 'first', [word],
  word==='automation_changed' ? {revision:flow.revision, digest:sha(flow.body)} : null)
const WORDS=['connection_ended','connection_paused','machine_removed','automation_changed','automation_deleted']

test('a review lifts only the hold that it names: a second hold behind it is still given, for each two of connection_ended, connection_paused, machine_removed, automation_changed and automation_deleted', () => {
  let pairs=0
  for(const [i,first] of WORDS.entries()) for(const second of WORDS.slice(i+1)){
    // A workflow that is deleted is not also changed: no row has both.
    if(first==='automation_changed' && second==='automation_deleted') continue
    pairs++
    for(const [named,left] of [[first,second],[second,first]]){
      const {view,row,flow}=standing([first,second])
      row.body.reviewed=naming(named,flow)
      assert.equal(hold(view,row), left, named+' was reviewed beside '+left)
    }
  }
  assert.equal(pairs, 9)
})

test('with holds empty, as create and import write it, every connection hold and every removal of before its time is lifted, and one of after it is not', () => {
  const {view,row}=standing(['connection_ended','connection_paused','machine_removed'])
  row.body.reviewed=reviewed(20)
  assert.equal(hold(view,row), null)
  // A review at the time of a hold is not later than it. One at the time of a mark is not before it.
  for(const [at,left] of [[15,'connection_ended'], [16,'machine_removed'], [17,null]]){
    row.body.reviewed=reviewed(at)
    assert.equal(hold(view,row), left, 'reviewed at '+at)
  }
})

test('holdsOf gives every hold that stands, in the order of the words, and holdOf is its first or null', () => {
  const all=(view,row)=>holdsOf(view, row, {now:30, offered:OFFERED})
  const {view,row}=standing(['connection_ended','connection_paused','machine_removed','automation_changed'])
  row.body.reviewed=reviewed(10, 'other')
  row.body.consent=null
  const words=['restored','connection_ended','connection_paused','machine_removed','automation_changed','consent']
  assert.deepEqual(all(view,row), words)
  assert.equal(hold(view,row), 'restored')

  const gone=standing(['automation_deleted'])
  assert.deepEqual(all(gone.view,gone.row), ['automation_deleted'])
  const twice=standing(['connection_paused'])
  twice.row.draftedBy={kind:'connection', id:'conn_pause'}
  assert.deepEqual(all(twice.view,twice.row), ['connection_paused'])
  assert.deepEqual(all(worldOf(), schedule()), [])
  assert.equal(hold(worldOf(), schedule()), null)
})

const run=(about, extra={})=>({about, parent:null, kind:'schedule', ...extra})
const ABOUT={kind:'schedule', id:'sched_1'}
const ceiling=(extra={})=>({actions:['files.list','notes.draft.new','devices.run.timer','devices.run.volume'],
  device:PHONE, task:{provider:'codex'}, left:[], ...extra})
const under=(body={}, row={})=>viewOf({
  rows:{schedules:{sched_1:schedule({ceiling:ceiling(), ...body}, row)}},
  runs:{run_1:run(ABOUT), run_2:run(null, {parent:'run_1', kind:'child'}), run_3:run(null, {parent:'run_2', kind:'child'}),
    run_4:run(null), run_5:run({kind:'goal', id:'goal_1'})}})
const within=(view,id,action,input={})=>withinCeiling(view, id, {action, input, machine:SELF})

test('withinCeiling: an action of the list and none beside it, tasks.run only on the coordinator and with the program of task, a run below by its parent, a tombstone, and true for every run without such a schedule', () => {
  const view=under()
  assert.equal(within(view,'run_1','files.list'), true)
  assert.equal(within(view,'run_1','files.write'), false)
  assert.equal(within(view,'run_1','tasks.run',{machine:SELF, provider:'codex'}), true)
  assert.equal(within(view,'run_1','tasks.run',{machine:'mac', provider:'codex'}), true)
  assert.equal(within(view,'run_1','tasks.run',{machine:PHONE, provider:'codex'}), false)
  assert.equal(within(view,'run_1','tasks.run',{machine:SELF, provider:'claude'}), false)
  assert.equal(within(under({ceiling:ceiling({task:null})}),'run_1','tasks.run',{machine:SELF, provider:'codex'}), false)
  assert.equal(within(view,'run_3','files.list'), true)
  assert.equal(within(view,'run_3','files.write'), false)
  assert.equal(within(under({}, {status:'deleted'}),'run_1','files.write'), false)
  for(const id of ['run_4','run_5','run_none']) assert.equal(within(view,id,'files.write'), true)
  assert.equal(within(under({ceiling:null}),'run_1','files.write'), true)
  assert.equal(withinCeiling(view, view.run('run_1'), {action:'files.write', input:{}, machine:SELF}), false)
})

test("withinCeiling: a device action on the machine of device alone, 'mac' as the coordinator's own ID, none with device null, none on another machine after an edit of the schedule, and never devices.run.session", () => {
  const view=under()
  assert.equal(within(view,'run_1','devices.run.timer',{machine:PHONE}), true)
  assert.equal(within(view,'run_1','devices.run.timer',{machine:OTHER}), false)
  assert.equal(within(view,'run_1','devices.run.session',{machine:PHONE}), false)
  assert.equal(within(view,'run_1','notes.draft.new'), true)
  for(const [device,machine] of [['mac',SELF],[SELF,'mac']])
    assert.equal(within(under({ceiling:ceiling({device})}),'run_1','devices.run.timer',{machine}), true)
  assert.equal(within(under({ceiling:ceiling({device:null})}),'run_1','devices.run.timer',{machine:PHONE}), false)
  const edited=under({template:{...template, input:{...template.input, machine:OTHER}}})
  assert.equal(within(edited,'run_1','devices.run.timer',{machine:OTHER}), false)
})

test('exactCall: the seven actions on the device and the note on the coordinator alone, null for clipboard, reminder, shortcut, ask_ai, for a reference, for a child run and for every row with exact null', () => {
  const view=under({exact:{device:PHONE}})
  const call=(over={}, on=view, id='run_1')=>exactCall(on, id,
    {action:'devices.run.timer', input:{machine:PHONE}, origin:'step', machine:SELF, ...over})
  for(const name of ['timer','launch','volume','window','maps','open_url','browse'])
    assert.deepEqual(call({action:'devices.run.'+name}), {machine:PHONE, words:'synthetic'})
  for(const name of ['clipboard','reminder','shortcut','ask_ai','session'])
    assert.equal(call({action:'devices.run.'+name}), null)
  assert.equal(call({input:{machine:OTHER}}), null)
  assert.equal(call({origin:'bridge'}), null)
  assert.equal(call({action:'notes.draft.new', input:{}}), null)
  assert.deepEqual(call({action:'notes.draft.new', input:{}}, under({exact:{device:'mac'}})), {machine:SELF, words:'synthetic'})
  assert.deepEqual(call({input:{machine:'mac'}}, under({exact:{device:SELF}})), {machine:SELF, words:'synthetic'})
  const referring={...template, input:{...template.input, references:[{kind:'note', id:'note-1'}]}}
  assert.equal(call({}, under({exact:{device:PHONE}, template:referring})), null)
  assert.equal(call({}, under({exact:{device:PHONE}, template:{action:'automations.run', input:{}}})), null)
  assert.equal(call({}, view, 'run_2'), null)
  assert.equal(call({}, under({exact:null})), null)
})

// Contract 5.8, THE IMPORTED CHOICES: each choice of today resolves to the same provider, model, effort and mode in
// the new code, and goes back. Every profile is made up and lies in a new temporary folder. Today's functions are
// those of LUMA_PREVIOUS_CHECKOUT, a folder with the code of main, else those of this checkout.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as providers from '../hub/import-providers.js'
import { openJournal } from '../hub/engine-journal.js'
import { levels } from '../hub/engine-levels.js'
import { createRoutes } from '../hub/engine-routes.js'
import { proveMigration, writeFolder } from '../hub/migration-proof.js'
import { createCatalogue } from '../hub/provider-catalogue.js'
import { choiceOf, choose, explain, features as levelsOfFeature, takeOver } from '../hub/provider-choices.js'
import { canonical } from '../hub/engine-identity.js'
import { readBundle, writeBundle } from '../hub/workspace-bundle.js'
import { readToday, writeToday } from '../hub/workspace-import.js'
import { createStore } from './simulator/store.js'
import { reader, todayOf } from './simulator/today-folder.js'
import { agentSettings, chatRoute, dataFor, features, forms, isProgram, makeProfile, nameOf, preferences, variant }
  from './simulator/profile-providers.js'

const here=dirname(dirname(fileURLToPath(import.meta.url)))
const chosen=reader(process.env, here)
console.log(chosen.says)
const main=path=>import(pathToFileURL(join(chosen.checkout, 'hub', path)).href)
const {localModels}=await main('intelligence.js')
const {AgentRuntime}=await main('agent.js')
const {activeOptions}=await main('cli-preferences.js')
const {noteWriter}=await main('note-writing.js')
const {FeatureRoutes}=await main('feature-routes.js')
const todayFolder=todayOf(chosen.checkout)

const own='00000000-0000-4000-8000-000000000001'
const other='00000000-0000-4000-8000-000000000002'
const NOW=1_000_000
const hex=(value, length=24)=>createHash('sha256').update(value).digest('hex').slice(0, length)

// ---------------------------------------------------------------- today

// The saved connections as today's store holds them: no key is opened by anything read here.
const saved=(more={})=>({openai:{model:'synthetic-api', endpoint:undefined, sealed:'made-up',
  discovery:{scope:'made-up-scope', models:['synthetic-api', variant]}}, ...more})

function todayWorld (data, store=saved()) {
  const hub={data:structuredClone(data), file:join(tmpdir(), 'luma-none', 'luma.json'), thinking:false,
    identity:()=>({id:'owner'}), clipOwner:()=>self, devices:()=>[{id:'mac', name:'Desk', platform:'macos'}], save(){},
    think:null}
  const self={accountId:'owner'}
  hub.ai=localModels(hub, async()=>({}), {store:{all:()=>store, method:'file'}})
  hub.think=hub.ai.engine()
  hub.agent=new AgentRuntime(hub, {}, {scanWorkers:async()=>[], scanCLI:async()=>[], tools:{catalog:[]},
    browser:{detect:()=>false}})
  return hub
}

// The ID that the forms name for the second model of a connection is made by today's code from the list.
function variantId (hub) {
  return hub.ai.agentVariants('saved:openai')[0].id
}
const withVariant=(data, id)=>JSON.parse(JSON.stringify(data).replaceAll('saved:openai:0123456789abcdef01234567', id))

const providerOf=model=>model.provider==='geminiCLI' ? 'gemini-cli' : model.provider

// What today runs for a feature: which ID, and with which model, effort and mode.
function todayChoice (hub, feature) {
  const data=hub.data
  let id
  if(feature==='chat') id=data.chatRoute?.id ?? 'current'
  else if(feature==='notes') id=data.noteWriterPreference?.provider ?? (hub.agent.settings().enabled
    ? hub.agent.settings().provider : 'current')
  else id=hub.agent.settings().enabled ? hub.agent.settings().provider : 'current'
  const model=hub.agent.model(id)
  if(!isProgram(id)) return {provider:providerOf(model), model:model.model ?? null, effort:null, mode:null}
  const options=activeOptions(data.workerPreferences?.[id], feature)
  return {provider:providerOf(model), model:options?.model || null, effort:options?.effort || null,
    mode:options?.permissions?.default ?? null}
}

// ---------------------------------------------------------------- the new code

const all=['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves={running:all.filter(s=>s!=='running'), waiting:['running','denied','stopped','blocked','unavailable','failed'],
  reported:['done','unknown'], blocked:['running','denied','stopped','failed'], unavailable:['running','stopped'],
  unknown:['done','reported','failed','stopped','blocked'], done:[], denied:[], stopped:[], failed:[]}

async function folder (t, data, options) {
  const root=await mkdtemp(join(tmpdir(), 'luma-import-providers-'))
  t.after(()=>rm(root, {recursive:true, force:true}))
  const from=join(root, 'today')
  await makeProfile(from, data, options)
  return {root, from}
}
const imported=from=>readToday({dir:from, machine:own, account:'owner', importers:[providers]})
const choicesOf=rows=>JSON.parse(JSON.parse(rows.find(row=>row.id==='text_choices').text).text)

const connections=id=>[{provider:'openai', id:'openai', model:'synthetic-api', models:[variant], rates:null,
  to:'to-openai', variants:id ? {[id]:variant} : {}, seen:true}]

const state=(provider, more={})=>({found:true, ready:true, holds:true, reason:null,
  models:[preferences[provider].model].filter(Boolean), efforts:['low','high'],
  modes:['plan','auto','dontAsk','acceptEdits','read-only','workspace-write','default'].map(id=>({id, label:id})),
  revision:'r1', ...more})
const found=()=>({
  programs:{claude:state('claude'), codex:state('codex'), 'gemini-cli':state('gemini')}, clients:[],
  servers:['ollama','lmstudio','llamacpp'].map(id=>({id, detected:true, count:1})),
  models:[{id:'local:synthetic-local', service:'ollama'}, {id:'local:hf.co/user/model:Q4', service:'ollama'},
    {id:'lmstudio:synthetic-studio', service:'lmstudio'}, {id:'llamacpp:synthetic-cpp', service:'llamacpp'},
    {id:'apple', service:'apple'}],
  connections:connections()
})

// The real journal and catalogue, taken over once.
async function newWorld (rows, {variantOf, gone=false}={}) {
  let now=NOW
  const clock={now:()=>++now, sleep:async()=>{}, every:()=>()=>{}}
  const journal=openJournal({store:createStore({clock}), clock, moves, versions:[1,0]})
  const head=entry=>({epoch:1, workspace:'ws-1', account:'acct-1', run:null, step:null, operation:null,
    requester:{kind:'coordinator', id:own, account:'acct-1', machine:own, grant:'none', origin:'none'}, ...entry})
  const apply=make=>journal.transact(view=>{
    const made=make(view)
    if(!made || made.ok===false) return {entries:[], changes:[], value:made}
    return {entries:made.entries.map(head), changes:made.changes, value:made}
  }, {flush:true})
  await apply(()=>({entries:[], changes:rows.map(row=>({table:row.table, id:row.id, value:JSON.parse(row.text)}))}))
  const links=connections(variantOf)
  if(gone) links.length=0
  const catalogue=createCatalogue({clock, today:{devices:()=>[], actions:()=>[], inventory:()=>null},
    scan:async()=>({...found(), connections:links})})
  catalogue.attach({own, name:'Desk', view:journal.view, append:async()=>{}, connections:links})
  await catalogue.refresh(own)
  const taken=await apply(view=>takeOver(view, {machine:own, connections:links, now:NOW}))
  const world={journal, catalogue, apply, taken, view:journal.view,
    set:(name, value)=>apply(view=>choose(view, {name, value},
      {routes:catalogue.routes(null), bound:catalogue.bound, now:NOW})),
    rows:()=>[{table:'texts', id:'text_choices', text:JSON.stringify(journal.view.text('text_choices'))}],
    choices:()=>JSON.parse(journal.view.text('text_choices').text),
    pin:(feature, purpose='reasoning-only')=>{
      const action=levelsOfFeature.find(f=>f.feature===feature).action
      const held=levels(journal.view, {action, chat:null, automation:null, machine:null, purpose})
      return held.saved ?? held.feature ?? held.role ?? held.machineOverride
    },
    chooses:(feature, purpose='reasoning-only')=>{
      const action=levelsOfFeature.find(f=>f.feature===feature).action
      return createRoutes().choose({catalogue:catalogue.routes(null),
        ...levels(journal.view, {action, chat:null, automation:null, machine:null, purpose}), purpose,
        rights:{providers:'all'}, dataClass:'usual', size:{bytes:100, images:0, audio:0}, budget:{money:null}})
    }}
  return world
}

// One fixture, as today reads it and as the new code does after takeOver.
async function both (t, id, feature, more={}) {
  let data=dataFor(id, feature, more)
  let hub=todayWorld(data)
  const variantOf=variantId(hub)
  if(id.startsWith('saved:openai:')){
    data=withVariant(data, variantOf)
    hub=todayWorld(data)
  }
  const {from}=await folder(t, data)
  const got=await imported(from)
  const world=await newWorld(got.rows, {variantOf})
  return {data, hub, world, got, from, today:todayChoice(hub, feature)}
}

const four=(route, pin)=>({provider:route.provider, model:route.model==='undisclosed' || route.provider==='apple'
  ? null : route.model, effort:route.effort ?? null, mode:pin.mode})

// ---------------------------------------------------------------- the listed tests

test('one fixture for each of the ID forms of Contract 5.8, times chat, notes, goals, schedules and desktop: after takeOver provider, model, effort and mode by today\'s functions equal those of levels and choose of the new code, with bound of the catalogue. For a note writer that is external choose refuses until the yes, as today asks before each writing', async t => {
  for(const id of forms) for(const feature of features){
    const label=id+' × '+feature
    const external=feature==='notes' && !(id==='apple' || id.startsWith('local:') || id.startsWith('lmstudio:') ||
      id.startsWith('llamacpp:'))
    const {world, today}=await both(t, id, feature)
    const pin=world.pin(feature)
    assert.ok(pin, label+': a pin')
    const route=world.chooses(feature)
    const asks=external && id!=='current'
    if(asks){
      assert.equal(route.ok, false, label)
      assert.equal(route.reason, 'policy', label)
      assert.equal((await world.set('route.feature.notes.draft', pin)).code, 'consent_needed', label)
      const to=world.catalogue.bound(own, pin.provider)
      assert.equal((await world.set(`providers.consent.${own}.${pin.provider}`, {name:'Made up', to})).ok, true, label)
    }
    const now=world.chooses(feature)
    assert.equal(now.ok, true, label+': '+now.reason)
    assert.deepEqual(four(now.route, pin), today, label)
    // The note writer is the only one that reads its own pin here, so choose takes every other one as it stands.
    const name=feature==='notes' ? 'route.feature.notes.draft' : 'route.role.reasoning-only'
    if(!world.view.setting(name)) continue
    assert.equal((await world.set(name, world.view.setting(name))).ok, true, label)
  }
})

test('agent off, consent given and not given, a permission for one feature alone, a saved model that is gone: the same, and the gone one is kept and explained', async t => {
  // Off: the Planner is that of 'current', and today answers with the same.
  const off=await both(t, 'codex', 'chat', {agentSettings:agentSettings('codex', {enabled:false})})
  assert.equal(off.world.view.setting('providers.on'), false)
  assert.deepEqual(off.world.view.setting('route.role.reasoning-only'), off.world.view.setting('route.feature.luma.ask'))
  assert.equal(off.world.chooses('chat').ok, true)

  const given=await both(t, 'worker:codex', 'goals')
  assert.ok(given.world.view.setting(`providers.consent.${own}.codex`)?.to)
  assert.equal(given.world.chooses('goals').ok, true)
  const not=await both(t, 'worker:codex', 'goals', {agentSettings:agentSettings('worker:codex', {workerConsent:false})})
  assert.equal(not.world.view.setting(`providers.consent.${own}.codex`), null)
  assert.equal(not.world.chooses('goals').reason, 'policy')

  // The preferences of codex have a mode for schedules alone.
  const one=await both(t, 'worker:codex', 'schedules')
  assert.equal(one.world.pin('schedules').mode, 'workspace-write')
  assert.equal(one.world.pin('goals').mode, 'read-only')
  assert.deepEqual(four(one.world.chooses('schedules').route, one.world.pin('schedules')), one.today)

  const {from}=await folder(t, dataFor('saved:openai:'+'f'.repeat(24), 'chat'))
  const gone=await newWorld((await imported(from)).rows)
  const pin=gone.pin('chat')
  assert.equal(pin.model, 'saved:openai:'+'f'.repeat(24))
  const told=explain(gone.view, pin, gone.catalogue.routes(null), ()=>'Desk')
  assert.equal(told.available, false)
  assert.equal(told.reason, 'This model is no longer offered on Desk. Choose another.')
  assert.equal(gone.chooses('chat').ok, false)
})

// Everything a person can have set, in one profile.
const whole=(more={})=>({
  profile:{name:'Sample Owner', intelligence:true, aiProvider:'openai', aiModel:'synthetic-api', ollama:'synthetic-local'},
  accounts:[{id:'owner', role:'owner', name:'Sample Owner'}], devices:[], notes:[], jobs:[],
  agentSettings:agentSettings('worker:codex'), chatRoute:chatRoute('claude'),
  workerPreferences:{'worker:codex':structuredClone(preferences.codex), claude:structuredClone(preferences.claude)},
  noteWriterPreference:{provider:'local:synthetic-local', name:nameOf('local:synthetic-local'), external:false},
  featureRoutes:{custom:[
    {id:'made-up-skill', kind:'skill', name:'Made up skill', via:'Luma', origin:'custom', enabled:true,
      detail:('Line one, "quoted"\r\nand 中文,'.repeat(80)).slice(0, 1500).trim()},
    {id:'made-up-row', kind:'connector', name:'Made up row', via:'Elsewhere', origin:'custom', enabled:false, detail:''}
  ], enabled:['installed-'+hex('made-up')]},
  ...more
})
const five=data=>Object.fromEntries(providers.keys.map(key=>[key, data[key]]))
const profileFour=data=>Object.fromEntries(providers.parts.profile.map(key=>[key, data.profile[key]]))

// Import, takeOver, the changes, and the folder that today's code reads.
async function back (t, data, change=async()=>{}) {
  const {root, from}=await folder(t, data)
  const got=await imported(from)
  const world=await newWorld(got.rows)
  await change(world)
  const to=join(root, 'back')
  const {unresolved}=await writeFolder({from, to, rows:world.rows(), files:[], importers:[providers]})
  return {from, to, world, unresolved, got, data:JSON.parse(await readFile(join(to, 'luma.json'), 'utf8'))}
}

test('proveMigration with this importer is ok. Import, takeOver, write gives the old keys byte for byte. Import, takeOver, one choose, write: today\'s code reads the edited choice, every other one is as it was, and one it cannot hold is named', async t => {
  const data=whole()
  const {root, from}=await folder(t, data)
  const proof=await proveMigration({importers:[providers], from, scratch:join(root, 'scratch'), today:todayFolder})
  assert.deepEqual(proof.proofs.map(p=>[p.name, p.places]), [['read-back',[]], ['way-back',[]], ['after-writes',[]],
    ['unresolved',[]]])
  assert.equal(proof.ok, true)

  const same=await back(t, data)
  assert.equal(canonical(five(same.data)), canonical(five(data)))
  assert.equal(canonical(profileFour(same.data)), canonical(profileFour(data)))
  assert.deepEqual(same.unresolved, [])

  const edited=await back(t, data, async world=>{
    const pin={...world.view.setting('route.feature.luma.ask'), effort:'low', mode:'plan'}
    assert.equal((await world.set('route.feature.luma.ask', pin)).ok, true)
  })
  assert.deepEqual(edited.unresolved, [])
  const hub=todayWorld(edited.data)
  assert.deepEqual(todayChoice(hub, 'chat'), {provider:'claude', model:'synthetic-claude', effort:'low', mode:'plan'})
  for(const feature of ['notes','goals','schedules','desktop'])
    assert.deepEqual(todayChoice(hub, feature), todayChoice(todayWorld(data), feature), feature)
  assert.equal(canonical(edited.data.agentSettings), canonical(data.agentSettings))
  assert.equal(canonical(edited.data.featureRoutes), canonical(data.featureRoutes))

  // Today holds no choice of one chat and no Planner on a paired machine.
  const lost=await back(t, data, async world=>{
    const pin=world.view.setting('route.feature.luma.ask')
    assert.equal((await world.set('route.chat.made-up-chat', pin)).ok, true)
  })
  assert.deepEqual(lost.unresolved, [{table:'texts', id:'route.chat.made-up-chat', place:'route.chat.made-up-chat',
    code:'no_old_form'}])
  assert.equal(canonical(five(lost.data)), canonical(five(data)))
})

test('the sealed file has the same hash before and after, and a second import changes nothing', async t => {
  const secrets={version:1, id:'00000000-0000-4000-8000-00000000000f', method:'file', connections:saved()}
  const {root, from}=await folder(t, whole(), {secrets})
  const file=join(from, 'secrets', 'ai-connections.json')
  const before=hex(await readFile(file), 64)
  const first=await imported(from)
  const second=await imported(from)
  assert.deepEqual(second, first)
  const world=await newWorld(first.rows)
  assert.equal(await world.apply(view=>takeOver(view, {machine:own, connections:connections(), now:NOW})), null)
  await writeFolder({from, to:join(root, 'back'), rows:world.rows(), files:[], importers:[providers]})
  assert.equal(hex(await readFile(file), 64), before)
  assert.equal(hex(await readFile(join(root, 'back', 'secrets', 'ai-connections.json')), 64), before)
})

// Every file that the import of a workspace writes.
async function contents (dir) {
  const found=[]
  for(const entry of await readdir(dir, {recursive:true, withFileTypes:true}))
    if(entry.isFile()) found.push(await readFile(join(entry.parentPath, entry.name)))
  return Buffer.concat(found)
}

test('canaries in a key, an address and a path are in no row, no entry, no bundle and no log', async t => {
  const canaries=['CANARYKEY', 'canary.invalid', 'CANARYPATH']
  const data=whole()
  data.agentSettings.endpoint='https://canary.invalid/v1'
  data.chatRoute.path='C:\\CANARYPATH\\program'
  data.profile.aiModel='key=CANARYKEY'
  const secrets={version:1, id:'00000000-0000-4000-8000-00000000000f', method:'file',
    connections:{openai:{model:'synthetic-api', endpoint:'https://canary.invalid/CANARYPATH', sealed:'CANARYKEY'}}}
  const {root, from}=await folder(t, data, {secrets})
  const logged=[]
  for(const way of ['log','info','warn','error','debug']) t.mock.method(console, way, (...said)=>logged.push(said.join(' ')))
  const got=await imported(from)
  const world=await newWorld(got.rows)
  const {deviceKeys, newKey}=await import('../web/workspace-crypto.js')
  const {publicKey, privateKey}=await deviceKeys(), key=await newKey(), dir=join(root, 'bundle')
  await writeBundle({dir, head:{workspace:'none', account:'owner', keyVersion:1, purpose:'import'}, rows:got.rows,
    files:got.files, unresolved:got.unresolved, key, recipients:[publicKey], inventory:{epoch:null, machine:own, seq:0}})
  const bundle=await readBundle({dir, publicKey, privateKey})
  const seen=[JSON.stringify([got.rows, got.unresolved]), JSON.stringify(world.taken),
    JSON.stringify(world.choices()), JSON.stringify([bundle.rows(), bundle.inventory]), logged.join('\n')]
  for(const canary of canaries) for(const text of seen) assert.ok(!text.includes(canary), canary)
})

test('consent comes over for the API provider of an enabled agentSettings, of chatRoute and of profile.aiProvider, and for a program with its yes. For a saved connection that is not in use, for the note writer and for a switched-off agent it does not', async t => {
  const profile={name:'Sample Owner', intelligence:true}
  const bare={profile, accounts:[], devices:[], notes:[]}
  const consented=async data=>{
    const {from}=await folder(t, data)
    const world=await newWorld((await imported(from)).rows)
    return Object.keys(world.choices().settings).filter(name=>name.startsWith('providers.consent.'))
      .map(name=>name.split('.').at(-1)).sort()
  }
  const external={...profile, aiProvider:'openai', aiModel:'synthetic-api'}
  assert.deepEqual(await consented({...bare, agentSettings:agentSettings('saved:openai')}), ['openai'])
  assert.deepEqual(await consented({...bare, chatRoute:chatRoute('saved:openai')}), ['openai'])
  assert.deepEqual(await consented({...bare, profile:external}), ['openai'])
  assert.deepEqual(await consented({...bare, profile:{...external, intelligence:false}}), [])
  assert.deepEqual(await consented({...bare, agentSettings:agentSettings('worker:claude')}), ['claude'])
  assert.deepEqual(await consented({...bare, chatRoute:chatRoute('gemini')}), ['gemini-cli'])
  assert.deepEqual(await consented({...bare, noteWriterPreference:{provider:'saved:openai', name:'Made up', external:true}}), [])
  assert.deepEqual(await consented({...bare, agentSettings:agentSettings('saved:openai', {enabled:false})}), [])
  assert.deepEqual(await consented({...bare, agentSettings:agentSettings('worker:claude', {enabled:false})}), [])
  const {from}=await folder(t, {...bare, chatRoute:chatRoute('claude')})
  assert.equal(choicesOf((await imported(from)).rows).settings['providers.consent.mac.claude'].to, null)
})

test('a profile with a name and an unknown field keeps both after an edited model goes back through writeFolder', async t => {
  const data=whole()
  data.profile.madeUp={kept:true}
  const gone=await back(t, data, async world=>{
    const pin={...world.view.setting('route.feature.luma.ask'), model:null, effort:null, mode:null}
    assert.equal((await world.set('route.feature.luma.ask', pin)).ok, true)
    await world.set('providers.on', false)
  })
  assert.equal(gone.data.profile.name, 'Sample Owner')
  assert.deepEqual(gone.data.profile.madeUp, {kept:true})
  assert.equal(gone.data.profile.aiModel, 'synthetic-api')
})

test('a Luma skill of 1,500 characters with commas, quotes, line breaks and Chinese text and a custom row that is switched off are equal after the way back. A field that was not carried still stands in its key', async t => {
  const data=whole()
  data.agentSettings.endpoint='https://made-up.invalid/v1'
  const same=await back(t, data)
  assert.deepEqual(same.data.featureRoutes, data.featureRoutes)
  assert.equal(same.data.agentSettings.endpoint, 'https://made-up.invalid/v1')
  const hub={data:same.data}
  assert.deepEqual(new FeatureRoutes(hub).rows, new FeatureRoutes({data}).rows)
})

test('agent off, intelligence off and nothing selected: providers.on is false, and through the catalogue only what today would answer is allowed', async t => {
  const data={profile:{name:'Sample Owner', intelligence:false}, accounts:[], devices:[], notes:[],
    agentSettings:agentSettings('worker:codex', {enabled:false})}
  const {from}=await folder(t, data)
  const world=await newWorld((await imported(from)).rows)
  assert.equal(world.view.setting('providers.on'), false)
  assert.equal(world.pin('chat'), null)
  assert.deepEqual(world.catalogue.routes(null).filter(route=>route.allowed==='yes'), [])
  const hub=todayWorld(data)
  assert.equal(hub.ai.enabled(), false)
})

test('a chosen local:hf.co/user/model:Q4 comes over as a pin on ollama with that model, reads as offered while Ollama lists it, and goes back as the same ID', async t => {
  const id='local:hf.co/user/model:Q4'
  const gone=await back(t, dataFor(id, 'chat'))
  const pin=gone.world.view.setting('route.feature.luma.ask')
  assert.deepEqual([pin.provider, pin.model], ['ollama', 'hf.co/user/model:Q4'])
  assert.equal(explain(gone.world.view, pin, gone.world.catalogue.routes(null)).available, true)
  assert.equal(gone.data.chatRoute.id, id)
  const again=await back(t, dataFor(id, 'chat'), async world=>{
    await world.set('providers.on', false)
    await world.set('providers.on', true)
  })
  assert.equal(again.data.chatRoute.id, id)
})

test('a field that looks like an address, one in chatRoute and one of the four of profile, is named at luma.json/<key>/<field> without its value, and all four proofs pass', async t => {
  const data=whole()
  data.chatRoute.endpoint='https://made-up.invalid/chat'
  data.profile.aiModel='https://made-up.invalid/model'
  const {root, from}=await folder(t, data)
  const got=await imported(from)
  assert.deepEqual(got.unresolved.filter(entry=>entry.code==='not_carried'), [
    {table:'texts', id:null, place:'luma.json/chatRoute/endpoint', code:'not_carried'},
    {table:'texts', id:null, place:'luma.json/profile/aiModel', code:'not_carried'}])
  assert.ok(!JSON.stringify([got.rows, got.unresolved]).includes('made-up.invalid'))
  const proof=await proveMigration({importers:[providers], from, scratch:join(root, 'scratch'), today:todayFolder})
  assert.deepEqual(proof.proofs.map(p=>[p.name, p.places]), [['read-back',[]], ['way-back',[]], ['after-writes',[]],
    ['unresolved',[]]])
  assert.deepEqual(writeToday({rows:got.rows, importers:[providers]}).asis.sort(), ['chatRoute', 'profile'])
})

// ---------------------------------------------------------------- what main decided beyond the contract's sentences

test('the agent\'s current is the profile\'s own model also where a chatRoute stands, and chatRoute decides the chat alone', async t => {
  const data={...dataFor('current', 'goals'), chatRoute:chatRoute('local:synthetic-local')}
  const {from}=await folder(t, data)
  const world=await newWorld((await imported(from)).rows)
  assert.equal(world.pin('goals').provider, 'openai')
  assert.equal(world.pin('chat').provider, 'ollama')
  assert.equal(world.chooses('goals').route.model, todayChoice(todayWorld(data), 'goals').model)
  const {from:none}=await folder(t, dataFor('current', 'goals'))
  const alone=await newWorld((await imported(none)).rows)
  assert.equal(alone.view.setting('route.feature.luma.ask'), null)
})

test('an enabled agent whose program is no worker carries its consent, and one with enabled false or none does not', async t => {
  for(const [enabled, there] of [[true, true], [false, false], [undefined, false]]){
    const data=dataFor('claude', 'goals')
    data.agentSettings.enabled=enabled
    const {from}=await folder(t, data)
    const {settings}=choicesOf((await imported(from)).rows)
    assert.equal('providers.consent.mac.claude' in settings, there, String(enabled))
  }
})

test('an enabled worker with its yes is the machine agent too, and without either none is written', async t => {
  const run=async more=>{
    const {from}=await folder(t, {...dataFor('worker:codex', 'goals'), agentSettings:agentSettings('worker:codex', more)})
    return choicesOf((await imported(from)).rows).settings
  }
  const yes=await run({})
  assert.deepEqual(yes['route.role.machine-run'], yes['route.role.reasoning-only'])
  assert.equal((await run({enabled:false}))['route.role.machine-run'], undefined)
  assert.equal((await run({workerConsent:false}))['route.role.machine-run'], undefined)
})

test('a consent that is taken back in the new code is off in today\'s form too', async t => {
  const gone=await back(t, whole(), async world=>{
    await world.set(`providers.consent.${own}.codex`, null)
    await world.set(`providers.consent.${own}.claude`, null)
  })
  assert.equal(gone.data.agentSettings.enabled, false)
  assert.equal(gone.data.chatRoute, undefined)
})

test('a new Planner is today\'s chat too where the chat had no choice of its own', async t => {
  const data={...dataFor('current', 'goals'), agentSettings:agentSettings('current')}
  const gone=await back(t, data, async world=>{
    assert.equal((await world.set('route.role.reasoning-only',
      {machine:own, provider:'ollama', model:'synthetic-local', effort:null, mode:null})).ok, true)
  })
  assert.deepEqual(gone.unresolved, [])
  const hub=todayWorld(gone.data)
  for(const feature of features) assert.equal(todayChoice(hub, feature).model, 'synthetic-local', feature)
})

test('a new mode of the Planner leaves the mode of a feature with its own choice as it was', async t => {
  const data={...dataFor('claude', 'goals'), chatRoute:chatRoute('claude'),
    workerPreferences:{claude:{model:'synthetic-claude', effort:'high', permissions:{default:'plan'}}}}
  const gone=await back(t, data, async world=>{
    const pin={...world.view.setting('route.role.reasoning-only'), mode:'auto'}
    assert.equal((await world.set('route.role.reasoning-only', pin)).ok, true)
  })
  assert.deepEqual(gone.unresolved, [])
  const hub=todayWorld(gone.data)
  assert.equal(todayChoice(hub, 'goals').mode, 'auto')
  assert.equal(todayChoice(hub, 'chat').mode, 'plan')
})

test('a choice for a program on a paired machine is named and changes nothing of this one', async t => {
  const data=whole()
  const gone=await back(t, data, async world=>{
    await world.apply(view=>{
      const choices=JSON.parse(view.text('text_choices').text)
      choices.settings[`providers.program.${other}.claude`]={model:null, effort:'low', modes:{}}
      const text=canonical(choices)
      return {ok:true, entries:[], changes:[{table:'texts', id:'text_choices',
        value:{...view.text('text_choices'), text, bytes:Buffer.byteLength(text), sha:'sha256:'+hex(text, 64)}}]}
    })
  })
  assert.deepEqual(gone.unresolved.map(entry=>[entry.id, entry.code]), [[`providers.program.${other}.claude`, 'no_old_form']])
  assert.equal(canonical(gone.data.workerPreferences), canonical(data.workerPreferences))
})

// ---------------------------------------------------------------- the findings of verdict 0453

// A profile on a local model, with the agent on another provider.
const onLocal=(more={}, settings={})=>({profile:{name:'Sample Owner', intelligence:true, ollama:'synthetic-local'},
  accounts:[], devices:[], notes:[], jobs:[], agentSettings:agentSettings('worker:codex', settings), ...more})
const namedIn=result=>result.unresolved.map(entry=>[entry.id, entry.code])
const switchOn=async world=>assert.equal((await world.set('providers.on', true)).ok, true)

test('a note writer that is set to current is the profile\'s own model beside an agent on another provider, and goes back as current', async t => {
  const writer={provider:'current', name:'Ollama · synthetic-local', external:false}
  const data=onLocal({noteWriterPreference:writer})
  const same=await back(t, data)
  const pin=same.world.view.setting('route.feature.notes.draft')
  assert.deepEqual([pin?.provider, pin?.model], ['ollama', 'synthetic-local'])
  assert.equal(same.world.chooses('notes').route.provider, 'ollama')
  assert.deepEqual(same.data.noteWriterPreference, writer)
  assert.deepEqual(same.unresolved, [])

  const on=await back(t, onLocal({noteWriterPreference:writer}, {enabled:false}), switchOn)
  assert.deepEqual(on.data.noteWriterPreference, writer)
  assert.deepEqual(on.unresolved, [])
})

test('intelligence switched on in v1 gives today\'s agent what the Planner says, and never a provider whose consent v1 does not hold', async t => {
  const gone=await back(t, onLocal({}, {enabled:false}), switchOn)
  assert.equal(gone.world.view.setting(`providers.consent.${own}.codex`), null)
  assert.equal(gone.data.agentSettings.enabled, true)
  assert.equal(gone.data.agentSettings.provider, 'local:synthetic-local')
  assert.equal(gone.data.agentSettings.workerConsent, undefined)
  assert.deepEqual(gone.unresolved, [])
  const hub=todayWorld(gone.data)
  for(const feature of ['goals','schedules','desktop']) assert.equal(todayChoice(hub, feature).provider, 'ollama', feature)

  // The Planner is an API connection that nobody said yes to.
  const data={...onLocal({}, {enabled:false}), profile:{name:'Sample Owner', intelligence:false, aiProvider:'openai',
    aiModel:'synthetic-api'}}
  const none=await back(t, data, switchOn)
  assert.equal(none.data.agentSettings.enabled, false)
  assert.equal(none.data.profile.intelligence, false)
  assert.deepEqual(namedIn(none), [['providers.on', 'no_old_form']])
})

test('a machine agent that today\'s one field no longer holds is named, also where it was not changed', async t => {
  const gone=await back(t, onLocal(), async world=>{
    assert.equal((await world.set('route.role.reasoning-only',
      {machine:own, provider:'ollama', model:'synthetic-local', effort:null, mode:null})).ok, true)
  })
  assert.equal(gone.world.view.setting('route.role.machine-run').provider, 'codex')
  assert.equal(gone.data.agentSettings.provider, 'local:synthetic-local')
  assert.deepEqual(namedIn(gone), [['route.role.machine-run', 'no_old_form']])
})

test('a program whose yes was given and taken back in v1 does not go back as the chat\'s route or the note writer, and each is named', async t => {
  for(const [setting, key] of [['route.feature.luma.ask', 'chatRoute'], ['route.feature.notes.draft', 'noteWriterPreference']]){
    const consent=`providers.consent.${own}.claude`
    const gone=await back(t, onLocal(), async world=>{
      const yes={name:'Made up', to:world.catalogue.bound(own, 'claude')}
      for(const [name, value] of [[consent, yes],
        [setting, {machine:own, provider:'claude', model:null, effort:null, mode:null}], [consent, null]])
        assert.equal((await world.set(name, value)).ok, true, name)
    })
    assert.equal(gone.data[key], undefined, key)
    assert.deepEqual(namedIn(gone), [[setting, 'no_old_form']], key)
  }
})

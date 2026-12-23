import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import { createRoutes } from '../hub/engine-routes.js'
import { choiceOf, choose, explain, features, takeOver } from '../hub/provider-choices.js'
import { createStore } from './simulator/store.js'

// Plain data copied from Contracts N, S, E and 5.8: this piece imports no other new file of its wave.
const all=['done','running','waiting','reported','blocked','denied','unavailable','stopped','failed','unknown']
const moves={running:all.filter(s=>s!=='running'), waiting:['running','denied','stopped','blocked','unavailable','failed'],
  reported:['done','unknown'], blocked:['running','denied','stopped','failed'], unavailable:['running','stopped'],
  unknown:['done','reported','failed','stopped','blocked'], done:[], denied:[], stopped:[], failed:[]}

const own='00000000-0000-4000-8000-000000000001'
const other='00000000-0000-4000-8000-000000000002'
const third='00000000-0000-4000-8000-000000000003'
const NOW=1_000_000
const hex24=value=>createHash('sha256').update(value).digest('hex').slice(0,24)
const programBound=provider=>hex24(JSON.stringify(['program',provider]))
const apiBound=(machine,provider)=>hex24(JSON.stringify([machine,provider,'synthetic']))

const route=(host,provider,type,model,more={})=>({id:'route_'+hex24([host,provider,model].join()), provider, connection:'conn_'+provider,
  type, host, model, effort:null, holds:type==='cli'?['reasoning-only','machine-run']:['reasoning-only'], permissions:['default'],
  takes:{images:false,audio:false,tools:true,schema:true}, context:32768, price:'unpriced', cap:'metered', bridge:false,
  relaysPrompts:false, reportedMode:null, revision:'r1', seenAt:1, found:'yes', ready:'yes', allowed:'yes', available:'yes',
  reason:null, ...more})
const program={efforts:['low','high'], permissions:['default','plan']}
const machineRoutes=host=>[
  route(host,'ollama','local','synthetic-local'),
  route(host,'openai','api','synthetic-api'),
  route(host,'codex','cli','undisclosed',program),
  route(host,'codex','cli','synthetic-codex',program),
  route(host,'claude','cli','undisclosed',program)
]
const routes=[...machineRoutes(own),...machineRoutes(other)]
const boundOf=list=>(machine,provider)=>{
  const found=list.find(r=>r.host===machine && r.provider===provider)
  if(!found) return null
  return found.type==='cli' ? programBound(provider) : apiBound(machine,provider)
}
const world={routes, bound:boundOf(routes), now:NOW}

const owner={kind:'coordinator', id:own, account:'acct-1', machine:own, grant:'none', origin:'none'}
const head=entry=>({epoch:1, workspace:'ws-1', account:'acct-1', requester:owner, run:null, step:null, operation:null, ...entry})

// The real journal over the simulated store, so that what choose and takeOver answer is what it takes.
function fresh(){
  let now=NOW
  const clock={now:()=>++now, sleep:async()=>{}}
  const store=createStore({clock})
  const journal=openJournal({store, clock, moves, versions:[1,0]})
  const written=[]
  const apply=make=>journal.transact(view=>{
    const made=make(view)
    if(!made || made.ok===false) return {entries:[], changes:[], value:made}
    written.push(...made.entries)
    return {entries:made.entries.map(head), changes:made.changes, value:made}
  },{flush:true})
  return {
    journal, written,
    view:journal.view,
    set:(name,value,using=world)=>apply(view=>choose(view,{name,value},using)),
    take:input=>apply(view=>takeOver(view,input)),
    apply,
    choices:()=>JSON.parse(journal.view.text('text_choices').text)
  }
}
const pin=(machine,provider,model=null,effort=null,mode=null)=>({machine,provider,model,effort,mode})
const consent=(at,machine,provider)=>at.set(`providers.consent.${machine}.${provider}`,
  {name:'Synthetic '+provider, to:world.bound(machine,provider)})
const consented=async()=>{
  const at=fresh()
  for(const machine of [own,other]) for(const provider of ['openai','codex','claude']) assert.equal((await consent(at,machine,provider)).ok,true)
  return at
}

// levels of Contract E, written from its text: saved, feature, role, machine override.
function levels(view,{action,chat,automation,machine,purpose}){
  const read=name=>view.setting(name) ?? null
  return {
    saved:automation!=null ? read('route.automation.'+automation) : chat!=null ? read('route.chat.'+chat) : null,
    feature:read('route.feature.'+action),
    role:read('route.role.'+purpose),
    machineOverride:machine!=null ? read('route.machine.'+machine) : null
  }
}

test('each of the four levels over those after it, and the same pin as levels of Contract E would hand to choose, for a view with 40 settings', ()=>{
  const actions={chat:'luma.ask', notes:'notes.draft', goals:'automations.run', schedules:'automations.schedule', desktop:'desktop.task'}
  assert.deepEqual(features.map(f=>[f.feature,f.action]), Object.entries(actions))
  assert.ok(Object.isFrozen(features) && features.every(Object.isFrozen))

  const settings=new Map()
  const names=[
    ...Array.from({length:14},(_,i)=>'route.chat.chat_'+i),
    ...Array.from({length:14},(_,i)=>'route.automation.auto_'+i),
    ...Object.values(actions).map(action=>'route.feature.'+action),
    'route.role.reasoning-only','route.role.machine-run',
    ...[own,other,third].map(machine=>'route.machine.'+machine),
    'providers.on','providers.imported'
  ]
  assert.equal(names.length,40)
  names.forEach((name,i)=>settings.set(name, name.startsWith('route.') ? pin(own,'codex','model-'+i)
    : name==='providers.on' ? true : {at:1}))
  const view={setting:name=>settings.get(name)}

  const chosen=createRoutes()
  const catalogue=names.map((name,i)=>route(own,'codex','cli','model-'+i))
  const order=['saved','feature','role','machineOverride']
  for(const [feature,action] of Object.entries(actions)) for(const chat of [null,'chat_3','chat_none'])
    for(const automation of [null,'auto_5','auto_none']) for(const purpose of ['reasoning-only','machine-run'])
      for(const machine of [null,other]){
        const found=levels(view,{action,chat,automation,machine,purpose})
        // Take levels away from the front, so that each one is seen over those after it.
        for(let gone=0;gone<=order.length;gone++){
          const hidden=new Set(order.slice(0,gone).map(level=>found[level]?.model).filter(Boolean))
          const thinned={setting:name=>hidden.has(view.setting(name)?.model) ? undefined : view.setting(name)}
          const rest=levels(thinned,{action,chat,automation,machine,purpose})
          const answer=choiceOf(thinned,{feature,chat,automation,machine,purpose})
          const level=order.find(name=>rest[name]!=null) ?? null
          assert.deepEqual(answer,{pin:level && rest[level], level})
          const request={catalogue, explicit:null, ...rest, purpose, rights:{providers:'all'}, dataClass:'usual',
            size:{bytes:10,images:0,audio:0}, budget:{money:null}}
          const took=chosen.choose(request)
          if(level) assert.equal(took.route.model, answer.pin.model)
        }
      }
})

test('a pin with an unsupported effort or mode, an api or cli pin without consent on the own machine and on another and an unknown name are refused with their codes, and nothing is written', async()=>{
  const at=fresh()
  const refused=async(name,value,code)=>{
    assert.deepEqual(await at.set(name,value),{ok:false,code})
  }
  for(const machine of [own,other]){
    await refused('route.role.reasoning-only', pin(machine,'openai','synthetic-api'), 'consent_needed')
    await refused('route.chat.chat_1', pin(machine,'codex'), 'consent_needed')
    await refused('route.role.machine-run', pin(machine,'claude',null,'low'), 'consent_needed')
    await refused('route.role.machine-run', pin(machine,'codex',null,'xhigh'), 'not_offered')
    await refused('route.role.machine-run', pin(machine,'codex',null,null,'auto'), 'not_offered')
    await refused('route.role.reasoning-only', pin(machine,'ollama',null,'low'), 'not_offered')
  }
  await refused('route.role.reasoning-only', pin(own,'openai','gone'), 'not_offered')
  await refused('route.role.reasoning-only', pin(third,'ollama'), 'not_offered')
  await refused(`providers.program.${own}.codex`, {model:null, effort:null, modes:{default:'auto'}}, 'not_offered')
  for(const name of ['route.role.planner','route.feature.notes.save','route.elsewhere.x','providers.other','providers.imported',
    'providers.catalogue.'+own,'providers.consent.mac.codex','providers.program.'+own+'.openai','route.machine.mac'])
    await refused(name, null, 'invalid_input')
  await refused('route.role.reasoning-only', {...pin(own,'ollama'), extra:1}, 'invalid_input')
  await refused('route.role.reasoning-only', {machine:own, provider:'ollama', model:null}, 'invalid_input')
  await refused('route.role.reasoning-only', {route:'route_x', revision:'r1', effort:null, mode:null}, 'invalid_input')
  await refused('route.role.reasoning-only', undefined, 'invalid_input')
  await refused('providers.on', 'yes', 'invalid_input')
  assert.deepEqual(at.written,[])
  assert.equal(at.view.text('text_choices'),null)

  // With the consent the same pin is written, and a local one needs none.
  assert.equal((await at.set('route.role.reasoning-only', pin(own,'ollama'))).ok,true)
  await consent(at,other,'codex')
  assert.equal((await at.set('route.role.machine-run', pin(other,'codex',null,'high','plan'))).ok,true)
  assert.deepEqual(at.view.setting('route.role.machine-run'), pin(other,'codex',null,'high','plan'))
})

test('a new catalogue with more machines changes no choice', async()=>{
  const at=await consented()
  await at.set('route.role.reasoning-only', pin(own,'openai','synthetic-api'))
  await at.set('route.role.machine-run', pin(other,'codex'))
  const before=at.view.text('text_choices').text
  const longer=[...machineRoutes(third),...routes]
  const state=()=>['reasoning-only','machine-run'].map(purpose=>choiceOf(at.view,{feature:'chat',chat:'chat_1',automation:null,machine:null,purpose}))
  const [planner,agents]=state()
  assert.equal(explain(at.view, planner.pin, longer).route.host, own)
  assert.equal(explain(at.view, agents.pin, longer).route.host, other)
  assert.notDeepEqual(planner.pin, agents.pin)
  // A choice made over the longer list writes its own name and no other.
  const made=await at.set('route.chat.chat_9', pin(own,'ollama'), {routes:longer, bound:boundOf(longer), now:NOW})
  assert.deepEqual(made.entries.map(e=>e.name), ['route.chat.chat_9'])
  const settings={...at.choices().settings}
  delete settings['route.chat.chat_9']
  assert.deepEqual(settings, JSON.parse(before).settings)
})

test('a changed program default moves the pins that followed it and leaves one that was set apart', async()=>{
  const at=await consented()
  const name=`providers.program.${own}.codex`
  await at.set(name, {model:null, effort:'low', modes:{default:'default'}})
  await at.set('route.role.machine-run', pin(own,'codex',null,'low','default'))
  await at.set('route.chat.chat_1', pin(own,'codex',null,'low','default'))
  await at.set('route.chat.chat_2', pin(own,'codex',null,'high','default'))
  await at.set('route.role.reasoning-only', pin(other,'codex',null,'low','default'))

  const made=await at.set(name, {model:'synthetic-codex', effort:'high', modes:{default:'default', chat:'plan'}})
  assert.equal(made.ok,true)
  assert.deepEqual(made.entries.map(e=>e.name).sort(), [name,'route.chat.chat_1','route.role.machine-run'])
  assert.equal(made.changes.length,1)
  assert.deepEqual(at.view.setting('route.role.machine-run'), pin(own,'codex','synthetic-codex','high','default'))
  assert.deepEqual(at.view.setting('route.chat.chat_1'), pin(own,'codex','synthetic-codex','high','plan'))
  assert.deepEqual(at.view.setting('route.chat.chat_2'), pin(own,'codex',null,'high','default'))
  assert.deepEqual(at.view.setting('route.role.reasoning-only'), pin(other,'codex',null,'low','default'))
  assert.deepEqual(at.choices().settings['route.chat.chat_1'], at.view.setting('route.chat.chat_1'))

  // Taking the default away is a change of the default too.
  await at.set(name, null)
  assert.deepEqual(at.view.setting('route.chat.chat_1'), pin(own,'codex'))
  assert.deepEqual(at.view.setting('route.chat.chat_2'), pin(own,'codex',null,'high','default'))
})

test('a pin whose route is gone stays and is explained. No other route is named', async()=>{
  const at=await consented()
  const chosen=pin(other,'codex','synthetic-codex')
  await at.set('route.role.machine-run', chosen)
  const left=routes.filter(r=>!(r.host===other && r.model==='synthetic-codex'))
  const nameOf=id=>id===other ? 'Studio' : null
  assert.deepEqual(explain(at.view, chosen, left, nameOf),
    {available:false, reason:'This model is no longer offered on Studio. Choose another.', route:null})
  assert.equal(explain(at.view, chosen, left).reason, 'This model is no longer offered on that machine. Choose another.')
  assert.deepEqual(at.view.setting('route.role.machine-run'), chosen)

  const found=explain(at.view, chosen, routes, nameOf)
  assert.equal(found.available,true)
  assert.equal(found.reason,null)
  assert.equal(found.route.model,'synthetic-codex')
  assert.deepEqual(explain(at.view, null, routes), {available:true, reason:null, route:null})
  // There, but not usable: the route's own sentence, or one of ours.
  const off=routes.map(r=>r.host===other && r.provider==='codex' ? {...r, available:'no', reason:'offline'} : r)
  assert.deepEqual([explain(at.view,chosen,off).available, explain(at.view,chosen,off).reason], [false,'offline'])
  for(const field of ['allowed','ready']){
    const shut=routes.map(r=>({...r, [field]:'no'}))
    const said=explain(at.view, chosen, shut)
    assert.equal(said.available,false)
    assert.ok(said.reason.length>0)
  }
  // A mode that the program no longer offers.
  const moded=pin(own,'codex',null,null,'plan')
  const fewer=routes.map(r=>({...r, permissions:['default']}))
  assert.equal(explain(at.view, moded, fewer).available,false)
  assert.equal(explain(at.view, moded, fewer).route,null)
})

test('after each of 30 random choices text_choices holds exactly the settings that stand', async()=>{
  const at=await consented()
  let seed=7
  const pick=list=>{ seed=(seed*48271)%2147483647; return list[seed%list.length] }
  const names=['providers.on','route.chat.chat_1','route.chat.chat_2','route.automation.auto_1','route.feature.notes.draft',
    'route.role.reasoning-only','route.role.machine-run','route.machine.'+other,`providers.program.${own}.codex`,
    `providers.consent.${own}.claude`,'providers.shown']
  const value=name=>{
    if(pick([0,1,2,3])===0) return null
    if(name==='providers.on') return pick([true,false])
    if(name.startsWith('providers.program.')) return {model:pick([null,'synthetic-codex']), effort:pick([null,'low','high']), modes:pick([{},{default:'plan'}])}
    if(name.startsWith('providers.consent.')) return {name:'Synthetic', to:programBound('claude')}
    if(name==='providers.shown') return {custom:[{id:'custom-1', kind:'connector', name:'Tracker', via:'Codex', detail:pick(['a','b']), origin:'custom', enabled:pick([true,false])}], enabled:[]}
    return pick([pin(own,'ollama'), pin(own,'codex',null,'low'), pin(other,'openai','synthetic-api'), pin(own,'codex','synthetic-codex')])
  }
  const seen=new Set(at.written.map(e=>e.name))
  const shown={}
  for(let i=0;i<30;i++){
    const name=pick(names), next=value(name)
    const made=await at.set(name,next)
    assert.equal(made.ok,true,name+' '+JSON.stringify(next)+' '+made.code)
    made.entries.forEach(e=>seen.add(e.name))
    if(name==='providers.shown') shown.value=next
    const standing={}
    for(const each of seen){
      const set=each==='providers.shown' ? shown.value : at.view.setting(each)
      if(set!=null) standing[each]=set
    }
    assert.deepEqual(at.choices().settings, standing)
    const row=at.view.text('text_choices')
    assert.equal(row.bytes, Buffer.byteLength(row.text))
    assert.equal(row.sha, 'sha256:'+createHash('sha256').update(Buffer.from(row.text)).digest('hex'))
    assert.deepEqual(row.author, {kind:'luma', id:'none', label:'none'})
  }
})

const hexId='0123456789abcdef01234567'
const connections=[
  {provider:'openai', model:'synthetic-api', to:apiBound(own,'openai'), variants:{['saved:openai:'+hexId]:'synthetic-variant'}},
  {provider:'anthropic', model:'synthetic-sonnet', to:apiBound(own,'anthropic'), variants:{}}
]
// What the import of another piece leaves: one row of text, and no setting yet.
const imported=settings=>{
  const text=JSON.stringify({v:1, machine:null, settings, taken:{}, ids:{
    'saved:anthropic':['anthropic',null], ['saved:openai:'+hexId]:['openai',{old:'saved:openai:'+hexId}], apple:['apple',null]
  }, old:{agentSettings:{enabled:true}, chatRoute:null}})
  return {ok:true, entries:[], changes:[{table:'texts', id:'text_choices', value:{id:'text_choices',
    author:{kind:'luma', id:'none', label:'none'}, text, bytes:Buffer.byteLength(text),
    sha:'sha256:'+createHash('sha256').update(Buffer.from(text)).digest('hex')}}]}
}

test('takeOver with no row makes an empty one with the machine, and with no catalogue it resolves saved:<p> and saved:<p>:<24 hex> from connections and fills to of each consent. It writes once: a second call gives null, and mac is nowhere left', async()=>{
  const empty=fresh()
  const first=await empty.take({machine:own, connections:[], now:NOW})
  assert.deepEqual(first.entries, [{type:'setting', name:'providers.imported', value:{at:NOW}}])
  assert.deepEqual(empty.choices(), {v:1, machine:own, settings:{}, taken:{}, ids:{}, old:null})
  assert.equal(await empty.take({machine:own, connections:[], now:NOW}), null)

  const at=fresh()
  await at.apply(()=>imported({
    'providers.on':true,
    'route.role.reasoning-only':pin('mac','anthropic'),
    'route.role.machine-run':pin('mac','codex'),
    'route.feature.luma.ask':pin('mac','openai',{old:'saved:openai:'+hexId}),
    'route.feature.notes.draft':pin('mac','openai',{old:'saved:openai:'+'f'.repeat(24)}),
    'route.machine.mac':pin('mac','ollama','synthetic-local'),
    'providers.consent.mac.openai':{at:5, name:'Synthetic openai', to:null},
    'providers.consent.mac.claude':{at:5, name:'Synthetic claude', to:null},
    'providers.consent.mac.gemini':{at:5, name:'Synthetic gemini', to:null},
    'providers.program.mac.codex':{model:null, effort:'low', modes:{}},
    'providers.shown':{custom:[], enabled:['installed-'+hexId]}
  }))
  const made=await at.take({machine:own, connections, now:NOW})
  const read=name=>at.view.setting(name)
  assert.deepEqual(read('route.role.reasoning-only'), pin(own,'anthropic','synthetic-sonnet'))
  assert.deepEqual(read('route.role.machine-run'), pin(own,'codex'))
  assert.deepEqual(read('route.feature.luma.ask'), pin(own,'openai','synthetic-variant'))
  // An ID that does not fit keeps its text as the model, and shows as not offered.
  assert.deepEqual(read('route.feature.notes.draft'), pin(own,'openai','saved:openai:'+'f'.repeat(24)))
  assert.deepEqual(read('route.machine.'+own), pin(own,'ollama','synthetic-local'))
  assert.deepEqual(read(`providers.consent.${own}.openai`), {at:5, name:'Synthetic openai', to:apiBound(own,'openai')})
  assert.deepEqual(read(`providers.consent.${own}.claude`), {at:5, name:'Synthetic claude', to:programBound('claude')})
  assert.ok(read(`providers.consent.${own}.gemini`)==null)
  assert.deepEqual(read(`providers.program.${own}.codex`), {model:null, effort:'low', modes:{}})
  assert.deepEqual(Object.keys(read('providers.shown')), ['sha'])
  assert.deepEqual(read('providers.imported'), {at:NOW})

  const row=at.choices()
  assert.equal(row.machine, own)
  assert.deepEqual(row.ids, {'saved:anthropic':['anthropic','synthetic-sonnet'], ['saved:openai:'+hexId]:['openai','synthetic-variant'], apple:['apple',null]})
  assert.deepEqual(row.old, {agentSettings:{enabled:true}, chatRoute:null})
  assert.deepEqual(row.settings['providers.shown'], {custom:[], enabled:['installed-'+hexId]})
  const names=Object.keys(row.settings).sort()
  assert.deepEqual(names, made.entries.map(e=>e.name).filter(n=>n!=='providers.imported').sort())
  assert.deepEqual(Object.keys(row.taken).sort(), names)
  assert.equal(row.taken['providers.on'], hex24('true'))
  assert.doesNotMatch(JSON.stringify([made.entries, row.settings, row.machine]), /[."]mac["."]/)
  assert.equal(await at.take({machine:own, connections, now:NOW}), null)
})

test('a consent with an old to is stale_revision and writes nothing. machine, taken and ids are the same after 30 choices', async()=>{
  const at=fresh()
  await at.apply(()=>imported({'providers.on':true, 'route.role.reasoning-only':pin('mac','anthropic')}))
  await at.take({machine:own, connections, now:NOW})
  const count=at.written.length, before=at.view.text('text_choices').text
  const name=`providers.consent.${own}.openai`
  assert.deepEqual(await at.set(name,{name:'Synthetic', to:'0'.repeat(24)}), {ok:false, code:'stale_revision'})
  // A pair that the catalogue does not know has no present to.
  assert.deepEqual(await at.set(`providers.consent.${third}.openai`,{name:'Synthetic', to:apiBound(third,'openai')}), {ok:false, code:'stale_revision'})
  assert.equal(at.written.length, count)
  assert.equal(at.view.text('text_choices').text, before)

  // A consent stands only while its to is the present one.
  await consent(at,own,'openai')
  assert.deepEqual(at.view.setting(name), {at:NOW, name:'Synthetic openai', to:apiBound(own,'openai')})
  const moved={routes, bound:()=>'1'.repeat(24), now:NOW}
  assert.deepEqual(await at.set('route.chat.chat_1', pin(own,'openai'), moved), {ok:false, code:'consent_needed'})

  const {machine,taken,ids,old}=JSON.parse(before)
  for(let i=0;i<30;i++) assert.equal((await at.set('route.chat.chat_'+i, i%3 ? pin(own,'ollama') : null)).ok, true)
  const after=at.choices()
  assert.deepEqual([after.machine, after.taken, after.ids, after.old], [machine,taken,ids,old])
})

test("providers.shown with a detail of 1,500 characters, commas, quotes, line breaks and Chinese text: no character of it is in an entry, and text_choices has it whole", async()=>{
  const at=fresh()
  const piece='Sorted, "quoted", and\nbroken 中文说明，\'single\'.\r\n\t'
  const detail=('X'+piece.repeat(40)).slice(0,1499)+'界'
  assert.equal(detail.length,1500)
  const skill={id:'custom-1', kind:'skill', name:'Weekly review', via:'Luma', detail, origin:'custom', enabled:false}
  const value={custom:[skill], enabled:[]}
  const made=await at.set('providers.shown', value)
  assert.equal(made.ok,true,made.code)
  assert.equal(made.entries.length,1)
  assert.deepEqual(Object.keys(made.entries[0].value), ['sha'])
  assert.match(made.entries[0].value.sha, /^sha256:[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(made.entries), /quoted|broken|中|文|界|Weekly/)
  assert.deepEqual(at.choices().settings['providers.shown'], value)

  const refused=async custom=>assert.deepEqual(await at.set('providers.shown',{custom, enabled:[]}), {ok:false, code:'invalid_input'})
  await refused([{...skill, detail:detail+'x'}])
  await refused([{...skill, kind:'connector'}])
  await refused([{...skill, via:'Codex'}])
  await refused([{...skill, detail:''}])
  await refused([{...skill, name:'bad,name'}])
  await refused([{...skill, origin:'installed'}])
  await refused([skill, {...skill, id:'custom-2'}])
  await refused([{...skill, extra:1}])
  const enabled=Array.from({length:25},(_,i)=>'installed-'+hex24(String(i)))
  assert.deepEqual(await at.set('providers.shown',{custom:[], enabled}), {ok:false, code:'invalid_input'})

  assert.equal((await at.set('providers.shown', null)).ok,true)
  assert.equal(at.choices().settings['providers.shown'], undefined)
})

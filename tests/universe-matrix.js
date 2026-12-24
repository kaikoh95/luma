// Who may read what, as main has it today. All data here is synthetic.
//
// Today's answer is the filter by members of hub/universe.js:292 and then selectUniverse, taken from the folder
// that `made` names: LUMA_PREVIOUS_CHECKOUT (the code of origin/main), else this checkout. No answer is typed.
//
// documents  one for each source of a user: {user, origin, state, graph}. graph is the graph as today's client
//            writes it, its further Universes in graph.universes.
// readers    who asks: {id, user, machine|null, connection, revoked}. A connection has no machine.
// cases      one for each reader, entry and way: {key, names, reader, user, origin, state, graph, entry:{id,title},
//            way, requests:[{via, text}], today:true|false|{error:<status>}}. graph is the one Universe that holds
//            the entry, and user, origin and state are those of its document. A case is yes where one of its
//            requests brings the entry. via is the entry that a request mentions to get there, or null.
// compare    async (newEligible(case without today and names) -> boolean) -> {wider:[case], narrower:[case]}.
//            An error of main counts as no.
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {reader as checkoutOf} from './simulator/today-folder.js'

export const made=checkoutOf(process.env, fileURLToPath(new URL('..', import.meta.url)))
const {selectUniverse}=await import(pathToFileURL(join(made.checkout, 'hub', 'universe.js')))

// 'mac' is how today's documents and requests name the coordinator.
export const MACHINES={coordinator:'mac',
  laptop:'11111111-1111-4111-8111-111111111111', tower:'22222222-2222-4222-8222-222222222222'}
export const WAYS=['no mention', 'a mention', 'along an arrow', 'along related', 'by its theme']

const uuid=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12, '0')
let last=0
const next=()=>uuid(++last)
const make=(title, fields={})=>({id:next(), title, text:'Synthetic text of '+title+'.', kind:'Note', tags:[],
  themes:[], use:'reference', apply:'mention', scope:'', related:[], ...fields})
const theme=title=>({id:next(), title})
const arrow=(from, to)=>({from, to, kind:'arrow'})
const lesson=(title, text)=>make(title, {text, apply:'relevant',
  learning:{action:'Added', date:'2026-01-01T00:00:00.000Z', turn:next(), evidence:'Synthetic outcome.'}})

// Ada's first Universe: every way of being found.
function first(){
  const soil=theme('Soil'), water=theme('Watering'), cover=theme('Covers')
  const plan=make('Planting plan', {apply:'relevant'})
  const bed=make('Raised beds', {apply:'relevant'})
  const night=make('Night check', {apply:'relevant'})
  const seed=make('Seed list')
  const rule=make('House rule', {use:'instruction'})
  const butt=make('Water butt')
  const frost=make('Frost cloth', {themes:[cover.id]})
  const hose=make('Hose reel', {themes:[water.id]})
  plan.related=[butt.id]
  const bulbs=make('Bulb order')
  const tray=make('Printer tray')
  const ladder=make('Ladder', {apply:'relevant'})
  const entries=[plan, bed, night, seed, rule, butt, frost, hose, bulbs, tray, ladder,
    make('Release steps', {use:'instruction', apply:'always', scope:'deploy'}),
    make('Tone of voice', {use:'instruction', apply:'always', global:true}),
    make('Unused habit', {use:'instruction', apply:'always'}),
    make('Winter jobs', {apply:'relevant', scope:'winter, frost'}),
    make('Tower only', {apply:'relevant', machine:MACHINES.tower}),
    make('Mac only', {apply:'relevant', machine:MACHINES.coordinator}),
    make('Both themes', {apply:'relevant', themes:[soil.id, water.id], tags:['loam']}),
    make('Soil test', {apply:'relevant', themes:[soil.id]})]
  return {entries, themes:[soil, water, cover], edges:[
    arrow(seed.id, plan.id), arrow(rule.id, plan.id), arrow('theme:'+cover.id, bed.id),
    arrow(bulbs.id, 'intelligence'), arrow('theme:'+water.id, 'intelligence'),
    arrow(tray.id, 'machine:'+MACHINES.laptop), arrow(butt.id, night.id),
    {from:ladder.id, to:'machine:'+MACHINES.tower, kind:'line'}]}
}

// Two of Ada's Universes have one name. One is held to two of the three machines.
function held(){
  const soil=theme('Soil')
  return {id:next(), name:'Garden', members:[MACHINES.coordinator, MACHINES.laptop], edges:[], themes:[soil], entries:[
    make('Compost heap', {apply:'relevant', themes:[soil.id]}),
    lesson('Watering the ferns', 'Water the ferns every week.'),
    make('Shed key', {apply:'relevant', machine:MACHINES.tower})]}
}
function open(){
  const soil=theme('Soil')
  return {id:next(), name:'Garden', edges:[], themes:[soil], entries:[
    make('Compost heap', {apply:'relevant', themes:[soil.id]}),
    lesson('Watering the ferns', 'Water the ferns every day, never weekly.')]}
}
const nobody=()=>({id:next(), name:'Attic', members:[], edges:[], themes:[],
  entries:[make('Old boxes', {apply:'relevant'})]})
const single=(title, fields)=>({entries:[make(title, fields)], themes:[], edges:[]})

export const documents=[
  {user:'ada', origin:'local', state:'open', graph:{...first(), universes:[held(), open(), nobody()]}},
  {user:'ada', origin:'linked', state:'locked', graph:single('Sealed recipe', {apply:'relevant'})},
  {user:'ben', origin:'local', state:'open', graph:{...single('Bike repairs', {apply:'relevant'}),
    universes:[{id:next(), name:'Garden', ...single('Compost heap', {apply:'relevant'})}]}}
]

const person=(user, label, machine, extra)=>({id:user+'-'+label, user, machine, connection:false, revoked:false, ...extra})
export const readers=[
  person('ada', 'mac', MACHINES.coordinator), person('ada', 'laptop', MACHINES.laptop),
  person('ada', 'tower', MACHINES.tower), person('ada', 'connection', null, {connection:true}),
  person('ada', 'revoked', null, {connection:true, revoked:true}), person('ben', 'mac', MACHINES.coordinator)
]

// The entries whose request mentions another one, to reach `entry` along `way`.
function downstream(graph, entry, way){
  const own=entry.themes.map(id=>'theme:'+id)
  const after=from=>(graph.edges||[]).filter(edge=>edge.kind==='arrow' && from.includes(edge.from))
    .flatMap(edge=>graph.entries.filter(item=>item.id===edge.to || item.themes.some(id=>edge.to==='theme:'+id)))
  const naming=from=>graph.entries.filter(item=>item.related.some(id=>from.includes(id)))
  const found=way==='along an arrow'?after([entry.id])
    :way==='along related'?naming([entry.id])
    :way==='by its theme'?[...after(own), ...naming(own)]
    :[]
  return [...new Set(found)].filter(item=>item!==entry)
}

// Every request names the title and the scope words of the entry.
function requestsFor(graph, entry, way){
  const words=[entry.title, entry.scope].filter(Boolean).join(' ')
  const mention=id=>words+' @Universe['+id+']'
  if(way==='a mention') return [{via:null, text:mention(entry.id)}]
  const via=downstream(graph, entry, way)
  return via.length?via.map(item=>({via:item.id, text:mention(item.id)})):[{via:null, text:words}]
}

function todayOf(asker, document, graph, entry, text){
  // No source of another user, of a revoked grant or behind a lock is ever opened for the request.
  if(asker.revoked || asker.user!==document.user || document.state!=='open') return false
  // The filter by members, the one line of today repeated here: hub/universe.js:292.
  if(graph.members && !graph.members.includes(asker.machine)) return false
  try{
    const {explicit, always, relevant}=selectUniverse(graph, text, [], asker.machine)
    return [...explicit, ...always, ...relevant].some(item=>item.id===entry.id)
  }catch(error){
    if(!error.status) throw error
    return {error:error.status}
  }
}

function namesOf(asker, document, graph, entry){
  const shared=entry.themes.length>1 || graph.entries.some(item=>item!==entry && item.themes.some(id=>entry.themes.includes(id)))
  return [
    asker.user!==document.user && 'two users',
    graph.name==='Garden' && 'two Universes of one name',
    !asker.connection && (entry.machine || graph.members) && 'three machines',
    shared && 'shared themes',
    document.state==='locked' && 'a locked source',
    asker.revoked && 'a revoked grant',
    entry.learning && graph.name==='Garden' && 'two lessons that contradict each other'
  ].filter(Boolean)
}

export const cases=readers.flatMap(asker=>documents.flatMap(document=>
  [document.graph, ...(document.graph.universes||[])].flatMap(graph=>graph.entries.flatMap(entry=>WAYS.map(way=>{
    const requests=requestsFor(graph, entry, way)
    const answers=requests.map(request=>todayOf(asker, document, graph, entry, request.text))
    return {key:asker.id+'/'+entry.id+'/'+way, names:namesOf(asker, document, graph, entry), reader:asker,
      user:document.user, origin:document.origin, state:document.state, graph,
      entry:{id:entry.id, title:entry.title}, way, requests,
      today:answers.includes(true)?true:answers.find(answer=>answer!==false)??false}
  })))))

export async function compare(newEligible){
  const wider=[], narrower=[]
  for(const item of cases){
    const {today, names, ...asked}=item
    const now=await newEligible(asked)
    if(now && today!==true) wider.push(item)
    else if(!now && today===true) narrower.push(item)
  }
  return {wider, narrower}
}

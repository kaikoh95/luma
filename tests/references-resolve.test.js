import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createReferences,doorEntries} from '../hub/references.js'
import {parse,format} from '../web/references.js'
import {createIsolation} from '../hub/engine-isolation.js'
import {canonical} from '../hub/engine-identity.js'
import {item as todayItem} from '../hub/note-item.js'

const owner={kind:'coordinator',id:'machine-1',account:{id:'owner',standing:'owner'},constellation:'c-1',workspace:'ws-1',
  machine:'machine-1',grant:'none',origin:'none',author:{kind:'owner',id:'owner',label:'none'}}
const row=(kind,id,title,body,more={})=>({kind,id,revision:1,title,account:'owner',workspace:'ws-1',
  author:{kind:'owner',id:'owner',label:'none'},draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',
  ownerOfChat:'none',universe:'none',status:'known',operation:null,digest:null,body,...more})
const note=(id,title,text,more={},body={})=>row('note',id,title,{text,diagrams:[],published:null,...body},more)
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')

// A view over rows, and a stand-in for products of Contract 5.4: at answers the body it kept for a revision.
function world(rows,earlier={}){
  const tables={note:'notes',draft:'drafts',media:'media',universe:'universes','universe-entry':'universes',
    automation:'automations',chat:'chats',file:'files',schedule:'schedules',goal:'goals'}
  const view={rows:table=>rows.filter(r=>tables[r.kind]===table),
    row:(table,id)=>rows.find(r=>tables[r.kind]===table && r.id===id)??null}
  const products={
    item:(v,{kind,id})=>kind==='diagram'?v.rows('notes').find(r=>r.body.diagrams.some(d=>d.id===id))??null
      :v.row(tables[kind],id),
    at:(v,{kind,id,revision})=>{
      const present=v.row(tables[kind],id)
      if(!present) return null
      if(present.revision===revision) return present
      const body=earlier[id]?.[revision]
      return body?{...present,revision,body}:null
    }}
  const access={rights:()=>({scopes:new Set(),targets:new Map(),universes:'all',automations:'all'})}
  const references=createReferences({products,isolation:createIsolation({access}),readers:['machine-1']})
  return {view,products,access,references,
    resolve:(reference,who=owner)=>references.resolve(view,who,reference),
    search:(input,who=owner)=>references.search(view,who,input)}
}
const old=text=>parse(text)[0].reference
const ref=(kind,id,more={})=>({v:1,kind,workspace:'ws-1',id,universe:null,revision:null,sub:null,label:'x',...more})

test('old and new form of one note, one version of a note and one Universe entry resolve to the same HIT',()=>{
  const first={text:'Atlas\nfirst text',createdAt:'2026-01-01',updatedAt:'2026-01-01'}
  const version=todayItem('notes',{id:'n-1',...first}).version
  const present={text:'Atlas\nsecond text',createdAt:'2026-01-01',updatedAt:'2026-01-02'}
  const w=world([note('n-1','Atlas',present.text,{revision:2},present),
    row('universe','u-1','Projects',{entries:[uuid(1)],links:[]}),
    row('universe-entry',uuid(1),'Release plan',{text:'The plan',sources:[],next:[]},{universe:'u-1'})],
  {'n-1':{1:{diagrams:[],published:null,...first}}})
  const newNote=w.resolve(parse(format(ref('note','n-1')))[0].reference)
  assert.equal(newNote.state,'ok')
  const byName=w.resolve(old('@Note[Atlas]'))
  assert.deepEqual(byName.candidates,[newNote.item])
  const pinned=w.resolve(ref('note','n-1',{revision:1}))
  const byVersion=w.resolve(old('@Note[Atlas;v='+version+']'))
  assert.equal(pinned.state,'older')
  assert.equal(byVersion.state,'older')
  assert.deepEqual(byVersion.item,pinned.item)
  assert.deepEqual(w.resolve(ref('note','n-1',{revision:'version:'+version})).item,pinned.item)
  const current=todayItem('notes',{id:'n-1',...present}).version
  assert.deepEqual(w.resolve(old('@Note[Atlas;v='+current+']')),newNote)
  assert.equal(w.resolve(old('@Note[Atlas;v='+'z'.repeat(43)+']')).state,'not_found')
  const entry=w.resolve(ref('universe-entry',uuid(1)))
  const oldEntry=w.resolve(old('@Universe['+uuid(1)+';Release%20plan;Projects]'))
  assert.deepEqual(oldEntry,entry)
  assert.equal(entry.item.universe,'Projects')
})

test('a version that an import kept is found by body.was',()=>{
  const was='w'.repeat(43)
  const w=world([note('n-1','Atlas','Atlas',{}, {was})])
  assert.equal(w.resolve(old('@Note[Atlas;v='+was+']')).state,'ok')
})

test('two drafts of one title: ambiguous with both. One draft of that title: ambiguous with one. A renamed one is not_found by its old name and found by its ID',()=>{
  const two=world([note('n-1','Plan','a',{},{draft:true}),note('n-2','Plan','b',{},{draft:true})])
  const both=two.resolve(old('@Note[Plan]'))
  assert.equal(both.state,'ambiguous')
  assert.equal(both.item,null)
  assert.deepEqual(both.candidates.map(c=>c.reference.id),['n-1','n-2'])
  const one=world([note('n-1','Plan','a',{},{draft:true})]).resolve(old('@Note[Plan]'))
  assert.deepEqual([one.state,one.candidates.length],['ambiguous',1])
  const renamed=world([note('n-1','Roadmap','a')])
  assert.equal(renamed.resolve(old('@Note[Plan]')).state,'not_found')
  assert.equal(renamed.resolve(ref('note','n-1',{label:'Plan'})).item.title,'Roadmap')
  // Cut as today's marker cuts it: one line, brackets replaced, 46 characters.
  const long=world([note('n-1','[Draft]  '+'x'.repeat(60),'a')])
  assert.equal(long.resolve(old('@Note[(Draft) '+'x'.repeat(38)+']')).state,'ambiguous')
})

test('a Universe entry of one ID in two Universes is ambiguous, each with its Universe',()=>{
  const entry=of=>row('universe-entry',uuid(1),'Release plan',{text:of,sources:[],next:[]},{universe:of})
  const w=world([row('universe','u-1','Projects',{entries:[],links:[]}),row('universe','u-2','Home',{entries:[],links:[]}),
    entry('u-1'),entry('u-2')])
  const found=w.resolve(old('@Universe['+uuid(1)+']'))
  assert.equal(found.state,'ambiguous')
  assert.deepEqual(found.candidates.map(c=>c.universe),['Projects','Home'])
  const picked=w.resolve(found.candidates[1].reference)
  assert.deepEqual([picked.state,picked.item.universe],['ok','Home'])
})

test('a pinned revision gives the text of that revision with newest beside it, also after two more edits, and the title of the present row after a rename. A revision that no row keeps is not_found',()=>{
  const body=text=>({text,diagrams:[],published:null})
  const w=world([note('n-1','Renamed','three',{revision:4},{})],{'n-1':{2:body('one')}})
  const found=w.resolve(ref('note','n-1',{revision:2}))
  assert.equal(found.state,'older')
  assert.equal(found.body.text,'one')
  assert.equal(found.item.bytes,Buffer.byteLength(canonical(body('one'))))
  assert.deepEqual([found.item.reference.revision,found.item.newest,found.item.title],[2,4,'Renamed'])
  for(const revision of [1,3,9]){
    const none=w.resolve(ref('note','n-1',{revision}))
    assert.deepEqual(none,{state:'not_found',item:null,candidates:[]},'revision '+revision)
  }
  const present=w.resolve(ref('note','n-1'))
  assert.deepEqual([present.state,present.body.text,present.item.reference.revision],['ok','three',4])
})

test('a diagram resolves to the note that holds it',()=>{
  const w=world([note('n-1','Release plan','text',{},{diagrams:[{id:'d-1',title:'Delivery'}]})])
  const found=w.resolve(ref('diagram','d-1'))
  assert.deepEqual([found.state,found.item.title,found.item.note,found.item.reference.id],['ok','Delivery','n-1','d-1'])
  assert.equal(w.resolve(old('@Diagram[Release plan · Diagram 1]')).candidates[0].reference.id,'d-1')
})

test('a foreign, a restricted, a deleted and a missing item give one and the same answer',()=>{
  const w=world([
    note('foreign','A','a',{account:'other'}),
    note('restricted','B','b',{restrictedTo:['machine-2']}),
    note('deleted','C','c',{status:'deleted'}),
    note('locked','D','d',{status:'locked'}),
    note('elsewhere','E','e',{workspace:'ws-2'})])
  const answers=['foreign','restricted','deleted','locked','elsewhere','missing'].map(id=>w.resolve(ref('note',id)))
  for(const answer of answers) assert.deepEqual(answer,{state:'not_found',item:null,candidates:[]})
  assert.deepEqual(w.resolve(old('@Note[A]')),answers[0])
  assert.deepEqual(w.search({query:'aaa bbb ccc'}).items,[])
  for(const kind of ['machine','tool','beam']) assert.deepEqual(w.resolve(ref(kind,'m-1')),answers[0])
})

test('search gives pages of at most 25 with marks for version, archive state and Universe',()=>{
  const rows=Array.from({length:30},(_,i)=>note('n-'+String(i).padStart(2,'0'),'Harbour '+i,'first line\nthe harbour report '+i,
    {revision:2},i===3?{archived:true,published:{revision:1,sha:'s'}}:{}))
  rows.push(row('universe','u-1','Projects',{entries:[],links:[]}),
    row('universe-entry',uuid(1),'Harbour entry',{text:'harbour',sources:[],next:[]},{universe:'u-1'}),
    note('z-1','Harbour both','harbour report'))
  const w=world(rows)
  const first=w.search({query:'harbour report'})
  assert.equal(first.items.length,25)
  assert.equal(first.cursor,'r1.25')
  const second=w.search({query:'harbour report',cursor:first.cursor})
  assert.equal(second.items.length,7)
  assert.equal(second.cursor,null)
  const all=[...first.items,...second.items]
  assert.equal(new Set(all.map(h=>h.reference.id)).size,32)
  const marked=all.find(h=>h.reference.id==='n-03')
  assert.deepEqual([marked.archived,marked.published,marked.newest,marked.universe],[true,true,2,null])
  assert.equal(marked.line,'the harbour report 3')
  assert.equal(all.at(-1).reference.id,uuid(1))
  assert.equal(all.at(-1).universe,'Projects')
  assert.equal(w.search({query:'harbour',limit:2}).items.length,2)
  assert.deepEqual(w.search({query:'harbour',kinds:['universe-entry']}).items.map(h=>h.reference.id),[uuid(1)])
  assert.deepEqual(w.search({query:'harbour',kinds:['universe-entry'],universes:['u-2']}).items,[])
  assert.deepEqual(w.search({query:'of'}),{items:[],cursor:null})
  assert.throws(()=>w.search({query:'harbour',cursor:'p1.3'}),{code:'invalid_input'})
  assert.equal(w.search({query:'Harbour 7'}).items.find(h=>h.reference.id==='n-07').line,'the harbour report 7')
})

test('doorEntries() is made before there is a host, and its run answers with a stand-in of host and products',async()=>{
  const entries=doorEntries()
  assert.deepEqual(Object.keys(entries),['references.resolve','references.search'])
  for(const entry of Object.values(entries))
    assert.deepEqual([entry.read,entry.long,entry.through,entry.lane({})],[true,false,null,null])
  const w=world([note('n-1','Harbour','harbour text')])
  const given={view:w.view,products:w.products,requester:owner,
    host:{machine:'machine-1',parts:{isolation:createIsolation({access:w.access})}}}
  const resolved=await entries['references.resolve'].run({...given,input:{reference:ref('note','n-1')}})
  assert.equal(resolved.state,'ok')
  const searched=await entries['references.search'].run({...given,input:{query:'harbour'}})
  assert.equal(searched.items.length,1)
  for(const input of [null,{},{reference:{kind:'note'}},{reference:ref('note','n-1'),more:1}])
    await assert.rejects(async()=>entries['references.resolve'].run({...given,input}),{code:'invalid_input',status:400})
  for(const input of [{},{query:1},{query:'x',kinds:'note'},{query:'x',account:'a'}])
    await assert.rejects(async()=>entries['references.search'].run({...given,input}),{code:'invalid_input',status:400})
})

test('machine, tool and beam answer through more, with the host as one more argument',async()=>{
  const seen=[]
  const more={machine:{resolve:(...args)=>{seen.push(args);return {state:'ok',item:null,candidates:[]}},
    search:(...args)=>{seen.push(args);return {items:[{reference:ref('machine','m-1')}],cursor:null}}}}
  const w=world([])
  const given={view:w.view,products:w.products,requester:owner,
    host:{machine:'machine-1',parts:{isolation:createIsolation({access:w.access})}}}
  const entries=doorEntries({more})
  assert.equal((await entries['references.resolve'].run({...given,input:{reference:ref('machine','m-1')}})).state,'ok')
  assert.equal(seen[0].length,4)
  assert.equal(seen[0][3],given.host)
  const found=await entries['references.search'].run({...given,input:{query:'desk'}})
  assert.equal(found.items.length,1)
  assert.equal(seen[1][3],given.host)
})

test('a note whose name begins with @ is found by its own marker and no other note is',()=>{
  const w=world([note('n-1','@Sam plan','a'),note('n-2','Sam plan','b')])
  assert.deepEqual(w.resolve(old('@Note[@Sam plan]')).candidates.map(c=>c.reference.id),['n-1'])
})

test('a note without a title, as the import brings it, resolves by ID and by version and is found by its text',()=>{
  const was='w'.repeat(43)
  const w=world([note('n-1',null,'Atlas\nharbour',{},{files:[],was})])
  const found=w.resolve(ref('note','n-1'))
  assert.deepEqual([found.state,found.item.title,found.item.reference.label],['ok',null,null])
  assert.deepEqual(w.resolve(old('@Note[Atlas;v='+was+']')).item,found.item)
  assert.deepEqual(w.search({query:'harbour'}).items.map(h=>h.reference.id),['n-1'])
  assert.deepEqual(w.search({query:'null'}).items,[])
})

test('the door entry references.resolve gives the body only where body is true, and for ok and older alone',async()=>{
  const w=world([note('n-1','Plan','two',{revision:2})],{'n-1':{1:{text:'one',diagrams:[],published:null}}})
  const given={view:w.view,products:w.products,requester:owner,
    host:{machine:'machine-1',parts:{isolation:createIsolation({access:w.access})}}}
  const run=input=>doorEntries()['references.resolve'].run({...given,input})
  for(const revision of [null,1]){
    const reference=ref('note','n-1',{revision})
    assert.equal((await run({reference,body:true})).body.text,revision?'one':'two')
    for(const input of [{reference},{reference,body:false}]) assert.equal(Object.hasOwn(await run(input),'body'),false)
  }
  for(const reference of [ref('note','none'),old('@Note[Plan]')])
    assert.equal(Object.hasOwn(await run({reference,body:true}),'body'),false)
  for(const body of [1,'true',null])
    await assert.rejects(async()=>run({reference:ref('note','n-1'),body}),{code:'invalid_input',status:400})
})

test('a reference with workspace null resolves like one that names the workspace of the requester, and one that names another is not_found',()=>{
  const w=world([note('n-1','Plan','a'),note('n-2','Plan','b',{workspace:'ws-2'})])
  const card=ref('note','n-1',{workspace:null,label:null})
  assert.deepEqual(w.resolve(card),w.resolve(ref('note','n-1')))
  assert.equal(w.resolve(card).state,'ok')
  const none={state:'not_found',item:null,candidates:[]}
  assert.deepEqual(w.resolve(ref('note','n-2',{workspace:null})),none)
  assert.deepEqual(w.resolve(ref('note','n-1',{workspace:'ws-2'})),none)
  assert.deepEqual(w.resolve(old('@Note[Plan]')).candidates.map(c=>c.reference.id),['n-1'])
})

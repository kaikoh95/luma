// The product port over the item rows. The view is the real journal's, seeded with the shared fixture.
import assert from 'node:assert/strict'
import test from 'node:test'
import {contractVersion,limits,moves} from '../hub/engine-contract.js'
import {patchDigest,sha} from '../hub/engine-identity.js'
import {openJournal} from '../hub/engine-journal.js'
import {fixture} from './simulator/fixture.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {answered,createWorld} from './simulator/world.js'
import {app} from './simulator/surfaces.js'
import {products} from './simulator/products.js'
import {createStore} from './simulator/store.js'

const now=fixture.at+1000
const clock={now:()=>now,sleep:async()=>{}}
const all=()=>true
const note=fixture.rows.notes[0]
const [delivery,hosting]=note.body.diagrams
const owner=fixture.accounts[0].id
const person={kind:'owner',id:owner,label:'none'}
const agent={kind:'connection',id:fixture.connections[0].id,label:'none'}
const u1=fixture.rows.universes[0].id
const sealed=fixture.rows.universes[2].id
const entry=fixture.rows.universes.find(row=>row.kind==='universe-entry' && row.title==='Release plan')
const byTitle=title=>fixture.rows.notes.find(row=>row.title===title)

async function world(){
  const journal=openJournal({store:createStore({clock}),clock,moves,versions:[contractVersion,contractVersion-1]})
  const write=changes=>journal.transact(()=>({entries:[],changes,value:null}),{flush:true})
  await write(Object.entries(fixture.rows).flatMap(([table,rows])=>
    rows.map(row=>({table,id:row.id,value:structuredClone(row)}))))
  return {view:journal.view,write,port:products({clock})}
}
const held=(view,id=note.id)=>view.row('notes',id)

let made=0
const operation=()=>'op_'+String(++made).padStart(32,'0')
function command(action,target,input,by='coordinator'){
  const id=operation()
  return {operation:id,action,target,digest:'digest-'+made,input,workspace:fixture.workspaces[0].id,
    actor:{kind:by,id:by==='connection'?fixture.connections[0].id:fixture.machines[0].id,account:owner}}
}
const noteTarget=(row,revision=row.revision)=>({kind:'note',id:row.id,revision})
const draftChange=(changes,{revision=note.revision,content,by}={})=>command('notes.draft.change',
  {kind:'note',id:note.id,revision},{note:note.id,base_revision:revision,changes,...(content===undefined?{}:{content})},by)
const split=(over={})=>({op:'split-edge',edge:delivery.edges[0].id,node:{id:'sec',label:'Security review',shape:'box'},
  keep:'first',...over})

async function stage({view,write,port},request,author=person){
  const item=request.action==='notes.draft.change'?port.item(view,{kind:'note',id:note.id}):null
  const answer=port.change(view,{command:request,item,author})
  assert.equal(answer.ok,true,answer.code)
  await write(answer.changes)
  return view.row('drafts','draft_'+request.operation.slice(3))
}
async function save({view,write,port},draft,revision=draft.body.base){
  const target={kind:'note',id:draft.body.note,revision}
  const request=command('notes.save',target,{draft:draft.id})
  const answer=port.change(view,{command:request,item:draft,author:draft.author})
  if(answer.ok) await write(answer.changes)
  return {request,answer}
}
const read=({view,port},action,input,{allowed=all,choice=null}={})=>
  port.read(view,{action,input,target:{kind:'none',id:'none',revision:null},requester:null,choice,allowed})
const ask=(w,input,options)=>read(w,'diagrams.query',{note:note.id,...input},options)
const way=answer=>answer.data[0].value.edges.map(edge=>edge.id)

test('a search that fits two notes returns both',async()=>{
  const w=await world()
  const answer=read(w,'notes.search',{text:'Release plan'})
  assert.equal(answer.ok,true)
  const plans=answer.data.filter(item=>item.value.title==='Release plan')
  assert.deepEqual(plans.map(item=>item.source.id),[note.id,fixture.rows.notes[1].id])
  assert.deepEqual(answer.data.slice(0,2),plans)
})

test('a hit has its title, the line of its match and its sources',async()=>{
  const w=await world()
  const [hit]=read(w,'notes.search',{text:'travel'}).data
  const travel=byTitle('Travel list')
  assert.equal(hit.kind,'note')
  assert.deepEqual(hit.source,{kind:'note',id:travel.id,revision:1,sha:sha(travel.body)})
  assert.deepEqual(hit.value,{title:'Travel list',line:null,sources:[]})

  await w.write([{table:'notes',id:travel.id,value:{...structuredClone(travel),
    body:{...travel.body,text:'x'.repeat(400)+'\nsecond line'}}}])
  assert.equal(read(w,'notes.search',{text:'travel'}).data[0].value.line,null)
  assert.equal(read(w,'notes.search',{text:'second'}).data[0].value.line,'second line')
  assert.equal(read(w,'notes.search',{text:'xxx'}).data[0].value.line,'x'.repeat(160))

  const found=read(w,'universe.search',{text:'next release'}).data.find(item=>item.source.id===entry.id)
  assert.equal(found.kind,'universe-entry')
  assert.equal(found.value.title,'Release plan')
  assert.deepEqual(found.value.sources,entry.body.sources)
  // a short word is no word, and a word fits inside a longer one
  assert.deepEqual(read(w,'notes.search',{text:'of a'}).data,[])
  assert.equal(read(w,'notes.search',{text:'TRAV'}).data.length,1)
})

// A note whose beginning and end are private, and whose match stands in the middle: by lines, and on one long line.
const before='Private beginning. '.repeat(12), after=' Private end.'.repeat(12)
const middle='The quillfern checklist waits for review.'
const hidden={
  lines:'Private beginning.\nPrivate too.\n'+middle+'\nPrivate end.',
  long:before+middle+after
}
const ledger=text=>({...structuredClone(note),id:'0e000000-0000-4000-8000-000000000099',title:'Ledger',revision:1,
  body:{text,diagrams:[],published:null}})

test('a search shows the match and not the text around it',async()=>{
  const w=await world()
  for(const [form,text] of Object.entries(hidden)){
    await w.write([{table:'notes',id:ledger(text).id,value:ledger(text)}])
    const [hit]=read(w,'notes.search',{text:'quillfern'}).data
    const {line}=hit.value
    assert.ok(line.includes('quillfern'),form)
    assert.ok(line.length<=160 && !/[\r\n]/.test(line),form+': one line of at most 160 characters')
    assert.ok(text.includes(line),form+': nothing from outside the text')
    // cut at word ends
    const at=text.indexOf(line)
    assert.ok((at===0 || /\s/.test(text[at-1])) && (at+line.length===text.length || /\s/.test(text[at+line.length])),
      form+' cuts a word: '+line)
  }
  // by lines, nothing of another line comes with it
  await w.write([{table:'notes',id:ledger(hidden.lines).id,value:ledger(hidden.lines)}])
  assert.equal(read(w,'notes.search',{text:'quillfern'}).data[0].value.line,middle)
  // one word longer than the excerpt is cut where it must be, around the match
  const solid='Private beginning'+'x'.repeat(1500)+'quillfern'+'x'.repeat(650)+'Private end'
  await w.write([{table:'notes',id:ledger(solid).id,value:ledger(solid)}])
  const {line}=read(w,'notes.search',{text:'quillfern'}).data[0].value
  assert.ok(line.includes('quillfern') && line.length===160 && !line.includes('Private'),line)
  // a match in the title alone shows no text
  const [titled]=read(w,'notes.search',{text:'ledger'}).data
  assert.deepEqual(titled.value,{title:'Ledger',line:null,sources:[]})

  const held={...structuredClone(entry),body:{...entry.body,text:hidden.lines}}
  await w.write([{table:'universes',id:entry.id,value:held}])
  const found=read(w,'universe.search',{text:'quillfern'}).data.find(item=>item.source.id===entry.id)
  assert.equal(found.value.line,middle)
  assert.equal(read(w,'universe.search',{text:'release'}).data.find(item=>item.source.id===entry.id).value.line,null)
})

test('what look_up sends the model of an owner\'s turn holds the match and neither end',async()=>{
  const built=structuredClone(forEngine('diagram-read-in-words','app'))
  built.rows.notes.push(ledger(hidden.lines.replace('Private beginning.','opening-canary')
    .replace('Private end.','closing-canary')))
  const [first]=built.model
  const line=(nth,extra)=>({...first,for:{...first.for,nth},...extra})
  built.model=[
    line(1,{use:[{name:'look_up',input:{kind:'context',query:'quillfern'}}],text:''}),
    line(2,{use:[],text:'Found it.'})]
  const made=await createWorld({fixture:built})
  try{
    const asked=await answered(made.clock,app({contract:made.contract,stamp:made.stamp,clock:made.clock})
      .ask({text:'Where is the quillfern checklist?'}))
    assert.equal(asked.state,'done')
    assert.equal(made.models.has('checklist waits for review'),true)
    for(const word of ['opening-canary','closing-canary']) assert.equal(made.models.has(word),false,word)
  }finally{ await made.close() }
})

test('a typed query finds the successful branch and lists candidates when two fit',async()=>{
  const w=await world()
  const path={diagram:'delivery',query:'path',node:'QA',to:'Release',label:'passed'}
  const answer=ask(w,path)
  assert.deepEqual(way(answer),['d_qa_release'])
  assert.deepEqual(way(ask(w,{diagram:'delivery',query:'after',node:delivery.nodes[1].id,label:'failed'})),['d_qa_build'])

  const {diagram,...anywhere}=path
  const input={note:note.id,...anywhere}
  const precheck=choice=>w.port.precheck(w.view,{row:{id:'diagrams.query'},input,target:noteTarget(note),
    requester:null,choice})
  const two=precheck(null)
  assert.equal(two.code,'ambiguous')
  assert.equal(two.place,'query')
  assert.deepEqual(two.candidates.map(item=>item.source.id),['d_qa_release','h_qa_release'])
  assert.deepEqual(two.candidates[0].value,{diagram:{id:'delivery',title:'Delivery'},
    from:{id:'d_qa',label:'QA'},to:{id:'d_release',label:'Release'},label:'passed'})
  assert.equal(two.candidates[0].kind,'edge')
  assert.equal(two.candidates[0].source.sha,sha(note.body))
  assert.deepEqual(ask(w,anywhere),{ok:false,code:'ambiguous'})

  assert.deepEqual(precheck('h_qa_release'),{ok:true})
  assert.deepEqual(way(ask(w,anywhere,{choice:'h_qa_release'})),['h_qa_release'])
  assert.equal(precheck('h_qa_canary').code,'stale_revision')

  const branches=ask(w,{diagram:'hosting',query:'after',node:'QA',label:'passed'})
  assert.equal(branches.code,'ambiguous')
})

test('a typed query returns handles, title, revision and what was left out',async()=>{
  const w=await world()
  const answer=ask(w,{diagram:'delivery',query:'branches',node:'QA'})
  assert.equal(answer.data.length,1)
  const [item]=answer.data
  assert.equal(item.kind,'diagram')
  assert.deepEqual(item.source,{kind:'note',id:note.id,revision:note.revision,sha:sha(note.body)})
  assert.deepEqual(item.value,{diagram:{id:'delivery',title:'Delivery'},
    nodes:[delivery.nodes[1],delivery.nodes[2],delivery.nodes[0]],edges:delivery.edges})
  assert.deepEqual([item.partial,item.omitted,answer.omitted,answer.cursor],[false,0,0,null])
  assert.deepEqual(answer.evidence,{kind:'revision',ref:note.id,sha:sha(note.body)})

  // with no diagram named every diagram of the note is searched
  assert.deepEqual(ask(w,{query:'before',node:'Release'}).data.map(found=>found.value.diagram.id),['delivery','hosting'])
  assert.equal(ask(w,{query:'after',node:'Nothing'}).code,'not_found')
  assert.equal(ask(w,{query:'after',node:'QA',revision:3}).code,'stale_revision')
  assert.equal(ask(w,{query:'after',node:'QA'},{allowed:()=>false}).code,'not_found')

  const notes=read(w,'notes.read',{note:note.id})
  assert.deepEqual(notes.data[0].value,{title:'Release plan',text:note.body.text,
    diagrams:[{id:'delivery',title:'Delivery'},{id:'hosting',title:'Hosting'}]})
})

test('a typed query keeps a visited set and stops at its bounds',async()=>{
  const w=await world()
  const chain=(count,extra=[])=>{
    const nodes=Array.from({length:count},(_,i)=>({id:'n'+i,label:'Step '+i,shape:'box'}))
    const edges=nodes.slice(1).map((node,i)=>({id:'e'+i,from:'n'+i,to:node.id,label:''}))
    return {id:'chain',title:'Chain',nodes,edges:[...edges,...extra],lines:[{from:'n0',to:'n'+(count-1)}],layout:{}}
  }
  const put=diagram=>w.write([{table:'notes',id:note.id,
    value:{...structuredClone(note),body:{...note.body,diagrams:[diagram]}}}])

  await put(chain(3,[{id:'back',from:'n2',to:'n0',label:''}]))
  const loop=ask(w,{query:'reachable',node:'n0'})
  assert.deepEqual(loop.data[0].value.nodes.map(node=>node.id),['n0','n1','n2'])
  assert.deepEqual(way(loop),['e0','e1','back'])
  assert.deepEqual(way(ask(w,{query:'path',node:'n0',to:'n2'})),['e0','e1'])

  await put(chain(500))
  const long=ask(w,{query:'reachable',node:'n0'})
  const [item]=long.data
  assert.equal(item.partial,true)
  assert.ok(item.value.nodes.length<500)
  assert.equal(item.value.nodes.length+item.value.edges.length+item.omitted,500+499)
  assert.ok(JSON.stringify(long.data).length<=limits.page)
  // a line is a drawing and no way
  assert.equal(ask(w,{query:'path',node:'n499',to:'n0'}).code,'not_found')

  // forty steps of two arrows each are a million million ways
  const ladder=chain(41)
  ladder.edges.push(...ladder.edges.map(edge=>({...edge,id:'x'+edge.id})))
  await put(ladder)
  const started=Date.now()
  assert.equal(ask(w,{query:'path',node:'n0',to:'n40'}).code,'ambiguous')
  assert.ok(Date.now()-started<5000)
})

test('the insert splits one edge and leaves the rest byte for byte',async()=>{
  const w=await world()
  const before=JSON.stringify(held(w.view).body)
  const draft=await stage(w,draftChange([split()]))
  assert.equal(JSON.stringify(held(w.view).body),before)
  const {answer}=await save(w,draft)
  assert.equal(answer.ok,true,answer.code)

  const expected=JSON.parse(before)
  const target=expected.diagrams[0]
  target.nodes.push({id:'sec',label:'Security review',shape:'box'})
  target.edges[0].to='sec'
  target.edges.push({id:'sec-edge',from:'sec',to:'d_release',label:''})
  assert.equal(JSON.stringify(held(w.view).body),JSON.stringify(expected))
  assert.equal(held(w.view).revision,note.revision+1)

  const second=await world()
  await save(second,await stage(second,draftChange([split({keep:'second'})])))
  const edges=held(second.view).body.diagrams[0].edges
  assert.deepEqual([edges[0],edges.at(-1)],[
    {id:'d_qa_release',from:'sec',to:'d_release',label:'passed'},{id:'sec-edge',from:'d_qa',to:'sec',label:''}])

  for(const bad of [split({node:{id:'d_qa',label:'Again',shape:'box'}}),
    split({node:{id:'h_qa',label:'Again',shape:'box'}}),split({edge:'none'})]){
    const refused=w.port.change(w.view,{command:draftChange([bad],{revision:held(w.view).revision}),
      item:held(w.view),author:person})
    assert.equal(refused.code,'invalid_input')
  }
})

test('a change answers at once and writes nothing itself',async()=>{
  const w=await world()
  const before=JSON.stringify(w.view.rows('notes'))
  const request=draftChange([split()])
  const answer=w.port.change(w.view,{command:request,item:held(w.view),author:person})
  assert.equal(typeof answer.then,'undefined')
  assert.equal(answer.ok,true)
  assert.equal(JSON.stringify(w.view.rows('notes')),before)
  assert.deepEqual(w.view.rows('drafts'),[])
  assert.equal(answer.revision,null)
  assert.deepEqual(answer.data,[])
})

test('a new draft for a note, a new note and a stored draft each have their own row',async()=>{
  const w=await world()
  const request=draftChange([split()],{by:'connection'})
  const changed=await stage(w,request,agent)
  const patch={title:null,content:null,changes:[split()]}
  assert.equal(changed.kind,'draft')
  assert.equal(changed.draftOf,fixture.connections[0].id)
  assert.deepEqual(changed.body,{note:note.id,base:note.revision,...patch,patchDigest:patchDigest(patch),
    expires:now+limits.drafts.days*86400000})

  const fresh=await stage(w,command('notes.draft.new',{kind:'note',id:'new',revision:null},
    {title:'Retro',content:'What went well.'}))
  assert.equal(fresh.title,'Retro')
  assert.equal(fresh.draftOf,'none')
  assert.deepEqual([fresh.body.note,fresh.body.base],['new',null])

  const before=w.view.rows('notes').length
  const {answer}=await save(w,fresh)
  assert.equal(answer.ok,true,answer.code)
  assert.equal(w.view.rows('notes').length,before+1)
  const saved=held(w.view,answer.evidence.ref)
  assert.deepEqual([saved.title,saved.revision,saved.body.text],['Retro',1,'What went well.'])
  assert.equal(w.view.row('drafts',fresh.id),null)
  assert.ok(w.view.row('drafts',changed.id))
})

test('a row carries its operation and is read back',async()=>{
  const w=await world()
  const request=draftChange([split()])
  const draft=await stage(w,request)
  assert.deepEqual([draft.operation,draft.digest,draft.author],[request.operation,request.digest,person])
  assert.deepEqual(w.port.readBack(w.view,{operation:request.operation,target:request.target}),
    {revision:null,sha:draft.body.patchDigest})

  const {request:commit}=await save(w,draft)
  const row=held(w.view)
  assert.deepEqual([row.operation,row.digest],[commit.operation,commit.digest])
  assert.deepEqual(w.port.readBack(w.view,{operation:commit.operation,target:commit.target}),
    {revision:row.revision,sha:sha(row.body)})
  assert.deepEqual(w.port.find(w.view,commit.operation),
    {target:{kind:'note',id:note.id,revision:row.revision},revision:row.revision,sha:sha(row.body),digest:commit.digest})
  assert.equal(w.port.find(w.view,operation()),null)
  assert.equal(w.port.readBack(w.view,{operation:operation(),target:commit.target}),null)
})

test('a stale base is a conflict and overwrites nothing',async()=>{
  const w=await world()
  const old=draftChange([split()],{revision:note.revision-1})
  assert.equal(w.port.change(w.view,{command:old,item:held(w.view),author:person}).code,'stale_revision')
  assert.equal(w.port.precheck(w.view,{row:{id:'notes.draft.change'},input:old.input,target:old.target,
    requester:null,choice:null}).code,'stale_revision')

  const first=await stage(w,draftChange([split()]))
  const second=await stage(w,draftChange([{op:'set-label',node:'d_qa',label:'Tests'}]))
  await save(w,first)
  const after=JSON.stringify(held(w.view))
  const {answer}=await save(w,second,held(w.view).revision)
  assert.equal(answer.code,'stale_revision')
  assert.equal(JSON.stringify(held(w.view)),after)
  assert.ok(w.view.row('drafts',second.id))
  assert.equal(w.port.precheck(w.view,{row:{id:'notes.save'},input:{draft:second.id},
    target:{kind:'draft',id:second.id,revision:null},requester:null,choice:null}).code,'stale_revision')
})

test('a patch applies whole or not at all and undoes as one',async()=>{
  const w=await world()
  const before=JSON.stringify(held(w.view).body)
  const changes=[split(),{op:'set-label',node:'sec',label:'Audit'}]
  const broken=draftChange([...changes,{op:'set-label',node:'none',label:'x'}],{content:'New text.'})
  const refused=w.port.change(w.view,{command:broken,item:held(w.view),author:person})
  assert.deepEqual(refused,{ok:false,code:'invalid_input'})

  const {request:commit}=await save(w,await stage(w,draftChange(changes,{content:'New text.'})))
  const saved=held(w.view)
  assert.equal(saved.body.text,'New text.')
  assert.equal(saved.body.diagrams[0].nodes.at(-1).label,'Audit')

  const undo=command('notes.undo',noteTarget(saved),{note:note.id,revision:saved.revision,operation:commit.operation})
  const answer=w.port.change(w.view,{command:undo,item:saved,author:person})
  assert.equal(answer.ok,true,answer.code)
  await w.write(answer.changes)
  assert.equal(JSON.stringify(held(w.view).body),before)
  assert.equal(held(w.view).revision,note.revision+2)
  assert.equal(w.port.change(w.view,{command:undo,item:held(w.view),author:person}).code,'stale_revision')
})

test('a link to a Universe that may not be read is taken out and not counted',async()=>{
  const w=await world()
  const readable=fixture.rows.universes.find(row=>row.title==='Deploy notes').id
  const pointing={...structuredClone(entry),body:{...structuredClone(entry.body),
    sources:[...entry.body.sources,{kind:'universe',id:sealed,revision:1}],next:[readable,'e0750000-0000-4000-8000-000000000009']}}
  await w.write([{table:'universes',id:entry.id,value:pointing}])
  const allowed=item=>item.status!=='locked'
  const answer=read(w,'universe.read',{universe:u1,entry:entry.id},{allowed})
  assert.equal(answer.ok,true)
  assert.deepEqual(answer.data[0].value,{title:'Release plan',text:entry.body.text,
    sources:entry.body.sources,next:[readable]})
  assert.deepEqual([answer.omitted,answer.data[0].omitted,answer.data[0].partial],[0,0,false])
  const hit=read(w,'universe.search',{text:'next release'},{allowed}).data.find(item=>item.source.id===entry.id)
  assert.deepEqual(hit.value.sources,entry.body.sources)
  assert.equal(read(w,'universe.read',{universe:sealed,entry:entry.id},{allowed}).code,'not_found')
})

test('replace-text takes what stands from one passage to the end of another',async()=>{
  const w=await world()
  await w.write([{table:'notes',id:note.id,
    value:{...structuredClone(note),body:{...note.body,text:'one two three two four'}}}])
  const apply=(from,to)=>w.port.change(w.view,{
    command:draftChange([{op:'replace-text',from,to,text:'X'}]),item:held(w.view),author:person})
  const textAfter=async(from,to)=>{
    const made=await world()
    await made.write([{table:'notes',id:note.id,value:structuredClone(held(w.view))}])
    await save(made,await stage(made,draftChange([{op:'replace-text',from,to,text:'X'}])))
    return held(made.view).body.text
  }
  assert.equal(await textAfter('one','two'),'X three two four')
  assert.equal(await textAfter('three','three'),'one two X two four')
  // the first `to` at or after the start of `from`
  assert.equal(await textAfter('three two','two'),'one two X four')
  for(const [from,to,at] of [['two','four','from'],['five','four','from'],['','four','from'],['one','','to'],
    ['three','one','to']]) assert.deepEqual(apply(from,to),{ok:false,code:'invalid_input',at},from+'/'+to)
})

test('workflows, chats and recordings are listed and read, and files are not',async()=>{
  const w=await world()
  const {rows}=fixture
  const byId=list=>list.map(row=>row.id).sort()
  const source=row=>({kind:row.kind,id:row.id,revision:row.revision,sha:sha(row.body)})

  const listed=read(w,'automations.list',{})
  assert.deepEqual(listed.data.map(item=>item.source.id),byId([...rows.automations,...rows.schedules,...rows.goals]))
  const flow=rows.automations[0]
  const found=listed.data.find(item=>item.source.id===flow.id)
  assert.deepEqual([found.kind,found.source,found.value],['automation',source(flow),{title:flow.title}])
  assert.deepEqual(read(w,'automations.read',{automation:flow.id}).data.map(item=>[item.kind,item.value]),
    [['automation',{title:flow.title,nodes:flow.body.nodes,arrows:flow.body.arrows}]])
  assert.equal(read(w,'automations.read',{automation:flow.id,revision:2}).code,'stale_revision')

  const chats=read(w,'chats.list.own',{limit:2},{allowed:row=>row.ownerOfChat==='none'})
  assert.deepEqual(chats.data.map(item=>item.source.id),byId(rows.chats.filter(row=>row.ownerOfChat==='none')))
  const chat=rows.chats[0]
  const first=read(w,'chats.read.owner',{chat:chat.id,limit:1})
  assert.deepEqual(first.data.map(item=>[item.kind,item.author,item.at,item.value]),
    [['chat',chat.body.rows[0].author,chat.body.rows[0].at,{text:chat.body.rows[0].text}]])
  assert.deepEqual([first.omitted,first.cursor],[1,'p1.1'])
  assert.deepEqual(read(w,'chats.read.own',{chat:chat.id,cursor:first.cursor}).data.map(item=>item.value.text),
    [chat.body.rows[1].text])
  assert.deepEqual(read(w,'chats.read.own',{chat:chat.id,cursor:'2'}),{ok:false,code:'invalid_input',at:'cursor'})

  const clip=rows.media[0]
  assert.deepEqual(read(w,'media.read',{media:clip.id,from:4,to:12}).data.map(item=>[item.kind,item.value]),
    [['media',{title:clip.title,type:clip.body.type,text:clip.body.transcript.slice(4,12)}]])
  assert.equal(read(w,'media.read',{media:clip.id},{allowed:()=>false}).code,'not_found')

  for(const action of ['files.list','files.read','files.search','files.verify'])
    assert.deepEqual(read(w,action,{chat:chat.id}),{ok:false,code:'unsupported'})
})

test('undo takes back only the commit that made the revision of that note',async()=>{
  const w=await world()
  const rename=async label=>save(w,await stage(w,draftChange([{op:'set-label',node:'d_qa',label}],
    {revision:held(w.view).revision})))
  const {request:first}=await rename('One')
  await rename('Two')
  const other=byTitle('Ship date')
  const {answer:drafted}=await (async()=>{
    const target={kind:'note',id:other.id,revision:other.revision}
    const request=command('notes.draft.change',target,
      {note:other.id,base_revision:other.revision,content:'Ship later.'})
    return {answer:w.port.change(w.view,{command:request,item:held(w.view,other.id),author:person})}
  })()
  await w.write(drafted.changes)
  const {request:elsewhere}=await save(w,w.view.row('drafts',drafted.changes[0].id))

  const before=JSON.stringify(held(w.view))
  for(const commit of [first,elsewhere]){
    const saved=held(w.view)
    const undo=command('notes.undo',noteTarget(saved),{note:note.id,revision:saved.revision,operation:commit.operation})
    assert.deepEqual(w.port.change(w.view,{command:undo,item:saved,author:person}),{ok:false,code:'stale_revision'})
  }
  assert.equal(JSON.stringify(held(w.view)),before)
})

test('a diagram answer is measured as it is returned, at the edge of a page',async()=>{
  const w=await world()
  const answer=async pad=>{
    const nodes=[{id:'a',label:'x'.repeat(pad),shape:'box'},{id:'b',label:'',shape:'box'}]
    await w.write([{table:'notes',id:note.id,value:{...structuredClone(note),
      body:{...note.body,diagrams:[{id:'wide',title:'Wide',nodes,edges:[],lines:[],layout:{}}]}}}])
    return ask(w,{query:'find'}).data
  }
  const room=limits.page-JSON.stringify(await answer(0)).length
  const full=await answer(room)
  assert.deepEqual([JSON.stringify(full).length,full[0].partial],[limits.page,false])
  const over=await answer(room+1)
  assert.ok(JSON.stringify(over).length<=limits.page)
  assert.deepEqual([over[0].partial,over[0].omitted],[true,1])
})

// Arrows as [from, to] pairs, drawn in the order given. Each pair of a ladder is drawn twice.
const drawn=pairs=>{
  const ids=[...new Set(pairs.flat())]
  return {id:'maze',title:'Maze',nodes:ids.map(id=>({id,label:id,shape:'box'})),
    edges:pairs.map(([from,to],i)=>({id:'m'+i,from,to,label:''})),lines:[],layout:{}}
}
const ladder=(name,steps)=>Array.from({length:steps},(_,i)=>[name+i,name+(i+1)]).flatMap(pair=>[pair,pair])
const putMaze=(w,pairs)=>w.write([{table:'notes',id:note.id,
  value:{...structuredClone(note),body:{...note.body,diagrams:[drawn(pairs)]}}}])
const maze=(w,choice=null)=>({
  read:()=>ask(w,{query:'path',node:'start',to:'end'},{choice}),
  precheck:()=>w.port.precheck(w.view,{row:{id:'diagrams.query'},
    input:{note:note.id,query:'path',node:'start',to:'end'},target:noteTarget(note),requester:null,choice})
})

test('a path search costs a dead end nothing and says when it was cut',async()=>{
  const w=await world()
  // fourteen doubled arrows that lead nowhere, drawn before the one direct arrow
  await putMaze(w,[['start','d0'],...ladder('d',14),['start','end']])
  const direct=maze(w).read()
  assert.deepEqual([way(direct).length,direct.data[0].partial],[1,false])

  // the same arrows, but they lead back to a node that the way has passed: it can reach the end, the walk cannot
  const trap=[['b','t0'],...ladder('t',14),['t14','b']]
  await putMaze(w,[['start','b'],['b','end'],...trap])
  const cut=maze(w).read()
  assert.deepEqual([cut.data[0].partial,cut.data[0].value.edges.length],[true,2])
  await putMaze(w,[['start','b'],...trap,['b','end']])
  assert.deepEqual(maze(w).read(),{ok:false,code:'limit_reached'})
  // precheck lets the read say it
  assert.deepEqual(maze(w).precheck(),{ok:true})

  // a hundred ways are kept: candidates of a cut search say so, and a choice past the cut is not called stale
  await putMaze(w,[['start','l0'],...ladder('l',8),['l8','end'],['start','end']])
  const two=maze(w).precheck()
  assert.equal(two.code,'ambiguous')
  assert.ok(two.candidates.every(item=>item.partial))
  const last=drawn([['start','l0'],...ladder('l',8),['l8','end'],['start','end']]).edges.at(-1).id
  assert.deepEqual(maze(w,last).read(),{ok:false,code:'limit_reached'})
  assert.deepEqual(maze(w,last).precheck(),{ok:true})
  const chosen=maze(w,two.candidates[0].source.id).read()
  assert.equal(chosen.data[0].partial,true)
})

test('a new ID is compared with the IDs of the diagrams too',async()=>{
  const w=await world()
  for(const id of ['delivery','hosting']){
    const answer=w.port.change(w.view,{command:draftChange([split({node:{id,label:'Again',shape:'box'}})]),
      item:held(w.view),author:person})
    assert.deepEqual(answer,{ok:false,code:'invalid_input'},id)
  }
})

test('precheck names the field that a query lacks',async()=>{
  const w=await world()
  const precheck=query=>w.port.precheck(w.view,{row:{id:'diagrams.query'},input:{note:note.id,...query},
    target:noteTarget(note),requester:null,choice:null})
  const lacks=at=>({ok:false,code:'invalid_input',place:null,candidates:[],at})
  for(const query of ['after','before','branches','reachable','path'])
    assert.deepEqual(precheck({query,to:'Release'}),lacks('node'),query)
  assert.deepEqual(precheck({query:'path'}),lacks('node'))
  assert.deepEqual(precheck({query:'path',node:'QA'}),lacks('to'))
  assert.deepEqual(precheck({query:'find'}),{ok:true})
  assert.equal(precheck({query:'after',node:'Nothing'}).at,null)
})

test('an entry is restricted by its own row and by that of its Universe',async()=>{
  const w=await world()
  const [first,second,third]=[2,3,4].map(n=>fixture.machines[n-1].id)
  const universe=fixture.rows.universes[0]
  const restrict=(row,restrictedTo)=>w.write([{table:'universes',id:row.id,value:{...structuredClone(row),restrictedTo}}])
  const both=async()=>[
    read(w,'universe.read',{universe:u1,entry:entry.id}).data[0].restrictedTo,
    read(w,'universe.search',{text:'next release'}).data.find(item=>item.source.id===entry.id).restrictedTo]

  assert.deepEqual(await both(),['none','none'])
  await restrict(universe,[first,second])
  assert.deepEqual(await both(),[[first,second],[first,second]])
  await restrict(entry,[second,third])
  assert.deepEqual(await both(),[[second],[second]])
  await restrict(universe,'none')
  assert.deepEqual(await both(),[[second,third],[second,third]])
  // no machine is in both: nobody may read it
  await restrict(universe,[first])
  assert.deepEqual(await both(),[[],[]])
  // the Universe's own hit keeps its row's
  assert.deepEqual(read(w,'universe.search',{text:'projects'}).data.find(item=>item.source.id===u1).restrictedTo,[first])
})

test('a reader is told who drafted a row, and else who wrote it',async()=>{
  const w=await world()
  const request=command('notes.draft.new',{kind:'note',id:'new',revision:null},
    {title:'Retro',content:'What went well.'},'connection')
  const draft=await stage(w,request,agent)
  const answer=w.port.change(w.view,{command:command('notes.save',{kind:'note',id:'new',revision:null},
    {draft:draft.id}),item:draft,author:person})
  await w.write(answer.changes)
  const row=held(w.view,answer.evidence.ref)
  assert.deepEqual([row.author,row.draftedBy],[person,agent])

  const readBy=id=>read(w,'notes.read',{note:id}).data[0].author
  assert.deepEqual(readBy(row.id),agent)
  assert.deepEqual(read(w,'notes.search',{text:'retro'}).data[0].author,agent)
  assert.deepEqual(readBy(byTitle('Travel list').id),byTitle('Travel list').author)
  assert.deepEqual(readBy(note.id),note.author)
})

test('a note that a connection changed keeps saying so after the owner saves it again',async()=>{
  const w=await world()
  const change=async(label,by,author)=>{
    const draft=await stage(w,draftChange([{op:'set-label',node:'d_qa',label}],{revision:held(w.view).revision,by}),author)
    await save(w,draft)
  }
  await change('By the agent','connection',agent)
  assert.deepEqual([held(w.view).author,held(w.view).draftedBy],[agent,agent])
  await change('By the owner','coordinator',person)
  assert.deepEqual([held(w.view).author,held(w.view).draftedBy],[person,agent])
  assert.deepEqual(read(w,'notes.read',{note:note.id}).data[0].author,agent)
})

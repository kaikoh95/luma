// hub/products-notes.js, the notes, drafts and media of step 4 behind the product port (Contract 5.11, 5, and 5.12).
// All data is synthetic and lies in a new temporary folder.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {toolRows} from '../hub/action-registry.js'
import {PATCH,rows as noteRows} from '../hub/action-rows-notes.js'
import {contractVersion,limits,moves} from '../hub/engine-contract.js'
import {patchDigest,sha} from '../hub/engine-identity.js'
import {createIsolation} from '../hub/engine-isolation.js'
import {openJournal} from '../hub/engine-journal.js'
import {createProducts} from '../hub/engine-products.js'
import * as importNotes from '../hub/import-notes.js'
import {todayNote} from '../hub/import-notes.js'
import {notesKind} from '../hub/products-notes.js'
import {readToday} from '../hub/workspace-import.js'
import {pack} from '../hub/workspace-texts.js'
import {createWorkspace} from '../hub/workspace.js'
import {indexBlocks,stored} from '../web/note-blocks.js'
import {canonical,deviceKeys} from '../web/workspace-crypto.js'
import {clock as scripted} from './simulator/clock.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {products as simulatorProducts} from './simulator/products.js'
import {createStore} from './simulator/store.js'
import {app} from './simulator/surfaces.js'
import {answered,createWorld} from './simulator/world.js'

const account='acct-1', workspace='ws-1'
const person={kind:'owner',id:account,label:'none'}
const agent={kind:'connection',id:'conn_1',label:'atlas'}
const all=()=>true

let ids=0
const blocksOf=text=>stored(indexBlocks(text,{newId:()=>'b'+(++ids),revision:1}))
const noteRow=(id,title,text,over={})=>({kind:'note',id,revision:1,title,account,workspace,
  author:{kind:'owner',id:'none',label:'none'},draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',
  ownerOfChat:'none',universe:'none',status:'known',operation:null,digest:null,
  body:{text,blocks:blocksOf(text),diagrams:[],published:null,files:[],pinned:false,draft:false,
    createdAt:'2026-12-01T00:00:00.000Z',updatedAt:'2026-12-01T00:00:00.000Z',...over.body},
  ...Object.fromEntries(Object.entries(over).filter(([name])=>name!=='body'))})
const mediaRow=(id,transcript,over={})=>({kind:'media',id,revision:1,title:'Stand-up.webm',account,workspace,
  author:{kind:'owner',id:'none',label:'none'},draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',
  ownerOfChat:'none',universe:'none',status:'known',operation:null,digest:null,
  body:{type:'audio/webm',transcript,sha:'sha256:x',name:'Stand-up.webm',kind:'audio',size:13,raw:'a'.repeat(64),
    pieces:1,note:'n1',anchor:null,sound:true,duration:42,was:null,
    speech:{source:'engine',engine:null,language:null,key:null,state:'ready',segments:[],sha:'x',proposal:null},...over}})

async function world(rows=[]){
  const clock=scripted({at:1000}), store=createStore({clock})
  const journal=openJournal({store,clock,moves,versions:[contractVersion,contractVersion-1]})
  const write=changes=>journal.transact(()=>({changes}))
  await write(rows.map(row=>({table:row.kind==='media'?'media':row.kind==='draft'?'drafts':'notes',id:row.id,
    value:structuredClone(row)})))
  const port=createProducts({clock,kinds:[notesKind({clock})]})
  const keys={current:()=>({version:1,key:new Uint8Array(32).fill(1)}),at:()=>new Uint8Array(32).fill(1),
    next:async()=>keys.current()}
  let made=0
  const ws=createWorkspace({journal,clock,newId:()=>'new-'+(++made),workspace,account,keys})
  // A save of the engine goes through recorded, as in the host.
  return {clock,journal,view:journal.view,write,port,engine:ws.recorded(port),ws}
}

let ops=0
const operation=()=>'op_'+String(++ops).padStart(32,'0')
const command=(action,input,target,by='coordinator')=>({operation:operation(),action,target,digest:'digest-'+ops,
  input,workspace,actor:{kind:by,id:by==='connection'?agent.id:'none',account}})
const noteAt=(w,id='n1')=>w.view.row('notes',id)
const target=row=>({kind:'note',id:row.id,revision:row.revision})

async function draft(w,{note='n1',changes,content,by,author=person,base}={}){
  const row=noteAt(w,note), revision=base??row.revision
  const request=command('notes.draft.change',{note,base_revision:revision,
    ...(changes?{changes}:{}),...(content===undefined?{}:{content})},{kind:'note',id:note,revision},by)
  const answer=w.engine.change(w.view,{command:request,item:row,author})
  if(answer.ok) await w.write(answer.changes)
  return {request,answer,row:answer.ok?w.view.row('drafts','draft_'+request.operation.slice(3)):null}
}
async function save(w,draftRow){
  const note=draftRow.body.note
  const request=command('notes.save',{draft:draftRow.id},
    {kind:'note',id:note,revision:draftRow.body.base},draftRow.draftOf==='none'?'coordinator':'connection')
  const answer=w.engine.change(w.view,{command:request,item:draftRow,author:draftRow.author})
  if(answer.ok) await w.write(answer.changes)
  return {request,answer}
}
const read=(w,action,input,allowed=all)=>
  w.port.read(w.view,{action,input,target:{kind:'none',id:'none',revision:null},requester:null,choice:null,allowed})
const precheck=(w,action,input,at)=>
  w.port.precheck(w.view,{row:{id:action},input,target:at,requester:null,choice:null})
const append=text=>({op:'append',text})
const replace=(from,to,text)=>({op:'replace-text',from,to,text})

let devices=0
async function deviceEdit(w,fields,on,id='n1'){
  const device='phone'
  if(!devices++ || !w.view.row('replicas',device))
    await w.ws.enrol({device,publicKey:(await deviceKeys()).publicKey,via:'direct'})
  const answer=await w.ws.submit({device,account,workspace},
    {operation:'edit-'+devices,kind:'note',id,base:null,change:{op:'edit',fields},on,line:'first'})
  assert.equal(answer.outcome,'applied',JSON.stringify(answer))
}

test('the products checks of the simulator that name notes, drafts and media pass over this file with a store of step 4',
  async t=>{
  const long='Private beginning.\nThe quillfern checklist waits for review.\nPrivate end.'
  const seed=()=>[noteRow('n1','Release plan','The release goes out after QA.'),
    noteRow('n2','Release plan','Another plan.'),noteRow('n3','Ledger',long),
    mediaRow('m1','The stand-up was short.')]

  await t.test('a search that fits two notes returns both',async()=>{
    const answer=read(await world(seed()),'notes.search',{text:'Release plan'})
    assert.deepEqual(answer.data.slice(0,2).map(item=>item.source.id),['n1','n2'])
  })
  await t.test('a hit has its title, the line of its match and its sources, and no text around the match',async()=>{
    const w=await world(seed())
    const [hit]=read(w,'notes.search',{text:'quillfern'}).data
    assert.equal(hit.kind,'note')
    assert.deepEqual(hit.source,{kind:'note',id:'n3',revision:1,sha:sha(noteAt(w,'n3').body)})
    assert.deepEqual(hit.value,{title:'Ledger',line:'The quillfern checklist waits for review.',sources:[]})
    assert.equal(read(w,'notes.search',{text:'ledger'}).data[0].value.line,null)
    assert.deepEqual(read(w,'notes.search',{text:'of a'}).data,[])
  })
  await t.test('a change answers at once and writes nothing itself',async()=>{
    const w=await world(seed())
    const before=JSON.stringify(w.view.rows('notes'))
    const answer=w.port.change(w.view,{command:command('notes.draft.change',
      {note:'n1',base_revision:1,changes:[append('More.')]},target(noteAt(w))),item:noteAt(w),author:person})
    assert.equal(typeof answer.then,'undefined')
    assert.deepEqual([answer.ok,answer.revision,answer.data],[true,null,[]])
    assert.equal(JSON.stringify(w.view.rows('notes')),before)
    assert.deepEqual(w.view.rows('drafts'),[])
  })
  await t.test('a new draft for a note, a new note and a stored draft each have their own row',async()=>{
    const w=await world(seed())
    const changes=[append('More.')]
    const {row:changed}=await draft(w,{changes,by:'connection',author:agent})
    assert.deepEqual([changed.kind,changed.draftOf],['draft',agent.id])
    assert.deepEqual(changed.body,{note:'n1',base:1,title:null,content:null,changes,
      patchDigest:patchDigest({note:'n1',base_revision:1,changes}),expires:1000+limits.drafts.days*86400000})
    const request=command('notes.draft.new',{title:'Retro',content:'What went well.'},{kind:'note',id:'new',revision:null})
    await w.write(w.port.change(w.view,{command:request,item:null,author:person}).changes)
    const fresh=w.view.row('drafts','draft_'+request.operation.slice(3))
    assert.deepEqual([fresh.title,fresh.draftOf,fresh.body.note,fresh.body.base],['Retro','none','new',null])
    const before=w.view.rows('notes').length
    const {answer}=await save(w,fresh)
    assert.equal(answer.ok,true,answer.code)
    assert.equal(w.view.rows('notes').length,before+1)
    const saved=noteAt(w,answer.evidence.ref)
    assert.deepEqual([saved.title,saved.revision,saved.body.text,saved.body.files,saved.body.draft],
      ['Retro',1,'What went well.',[],false])
    assert.equal(saved.body.blocks.length,1)
    assert.equal(w.view.row('drafts',fresh.id),null)
    assert.ok(w.view.row('drafts',changed.id))
  })
  await t.test('a row carries its operation and is read back',async()=>{
    const w=await world(seed())
    const {request,row}=await draft(w,{changes:[append('More.')]})
    assert.deepEqual([row.operation,row.digest,row.author],[request.operation,request.digest,person])
    assert.deepEqual(w.port.readBack(w.view,{operation:request.operation,target:request.target}),
      {revision:null,sha:row.body.patchDigest})
    const {request:commit}=await save(w,row)
    const saved=noteAt(w)
    assert.deepEqual([saved.operation,saved.digest],[commit.operation,commit.digest])
    assert.deepEqual(w.port.find(w.view,commit.operation),
      {target:{kind:'note',id:'n1',revision:2},revision:2,sha:sha(saved.body),digest:commit.digest})
    assert.equal(w.port.find(w.view,operation()),null)
    assert.equal(w.port.readBack(w.view,{operation:operation(),target:commit.target}),null)
  })
  await t.test('a stale base is a conflict and overwrites nothing',async()=>{
    const w=await world(seed())
    assert.equal((await draft(w,{changes:[append('x')],base:7})).answer.code,'stale_revision')
    const {row:first}=await draft(w,{changes:[append('One.')]})
    const {row:second}=await draft(w,{changes:[append('Two.')]})
    await save(w,first)
    const after=JSON.stringify(noteAt(w))
    assert.equal((await save(w,second)).answer.code,'stale_revision')
    assert.equal(JSON.stringify(noteAt(w)),after)
    assert.ok(w.view.row('drafts',second.id))
    assert.equal(precheck(w,'notes.save',{draft:second.id},{kind:'draft',id:second.id,revision:null}).code,'stale_revision')
    await w.clock.advance(limits.drafts.days*86400000+1)
    assert.equal(precheck(w,'notes.save',{draft:second.id},{kind:'draft',id:second.id,revision:null}).code,'expired')
  })
  await t.test('a patch applies whole or not at all, and content the note cannot hold is listed',async()=>{
    const w=await world(seed())
    const broken=await draft(w,{changes:[append('More.'),replace('nowhere','nowhere','x')]})
    assert.deepEqual(broken.answer,{ok:false,code:'invalid_input',at:'from'})
    assert.equal(w.view.rows('drafts').length,0)
    assert.deepEqual((await draft(w,{content:'a\u0000b'})).answer,{ok:false,code:'invalid_input',at:'content'})
    assert.deepEqual((await draft(w,{changes:[append('ok'),append('\u0007')]})).answer,
      {ok:false,code:'invalid_input',at:'changes.1.text'})
    assert.deepEqual((await draft(w,{content:'x'.repeat(480001)})).answer,{ok:false,code:'invalid_input',at:'content'})
    assert.equal((await draft(w,{changes:[{op:'set-label',node:'a',label:'b'}]})).answer.code,'unsupported')
    // tabs and line ends are text
    assert.equal((await draft(w,{content:'a\tb\r\nc'})).answer.ok,true)
  })
  await t.test('replace-text takes what stands from one passage to the end of another',async()=>{
    for(const [from,to,text] of [['one','two','X three two four'],['three two','two','one two X four']]){
      const w=await world([noteRow('n1','T','one two three two four')])
      const {row}=await draft(w,{changes:[replace(from,to,'X')]})
      await save(w,row)
      assert.equal(noteAt(w).body.text,text)
    }
  })
  await t.test('a recording is read by range',async()=>{
    const w=await world(seed())
    const [item]=read(w,'media.read',{media:'m1',from:4,to:12}).data
    assert.deepEqual([item.kind,item.value.title,item.value.type,item.value.text],
      ['media','Stand-up.webm','audio/webm','stand-up'])
    assert.equal(read(w,'media.read',{media:'m1'},()=>false).code,'not_found')
  })
  await t.test('undo takes back only the commit that made the revision of that note',async()=>{
    const w=await world(seed())
    const {row:a}=await draft(w,{changes:[append('One.')]})
    const {request:first}=await save(w,a)
    const {row:b}=await draft(w,{changes:[append('Two.')]})
    await save(w,b)
    const saved=noteAt(w)
    const undo=command('notes.undo',{note:'n1',revision:saved.revision,operation:first.operation},target(saved))
    assert.deepEqual(w.port.change(w.view,{command:undo,item:saved,author:person}),{ok:false,code:'stale_revision'})
  })
  await t.test('a reader is told who drafted a row, and a connection\'s note keeps saying so',async()=>{
    const w=await world(seed())
    const {row}=await draft(w,{changes:[append('By the agent.')],by:'connection',author:agent})
    await save(w,row)
    assert.deepEqual([noteAt(w).author,noteAt(w).draftedBy],[agent,agent])
    const {row:mine}=await draft(w,{changes:[append('By the owner.')]})
    await save(w,mine)
    assert.deepEqual([noteAt(w).author,noteAt(w).draftedBy],[person,agent])
    assert.deepEqual(read(w,'notes.read',{note:'n1'}).data[0].author,agent)
    assert.deepEqual(read(w,'notes.search',{text:'release'}).data[0].author,agent)
  })
})

test('search over 1,000 notes gives ID, title and revision. Two notes of one name: ambiguous',async()=>{
  const rows=Array.from({length:1000},(_,i)=>noteRow('n'+String(i).padStart(4,'0'),'Entry '+i,'common words '+i))
  rows.push(noteRow('p1','Quillfern','first',{revision:3}),noteRow('p2','Quillfern','second'),
    noteRow('p3',null,'# Heading of an old note\nBody of it.'),noteRow('p4',null,'',{status:'deleted'}))
  const w=await world(rows)
  const two=read(w,'notes.search',{text:'quillfern'})
  assert.deepEqual(two.data.map(item=>[item.source.id,item.value.title,item.source.revision]),
    [['p1','Quillfern',3],['p2','Quillfern',1]])
  // today's notes have no title and are named as their markers are
  assert.deepEqual(read(w,'notes.search',{text:'heading'}).data.map(item=>item.value.title),['# Heading of an old note'])
  const found=new Set()
  let cursor, first
  do{
    const page=read(w,'notes.search',{text:'common',...(cursor?{cursor}:{})})
    assert.ok(JSON.stringify(page.data).length<=limits.page)
    first??=page
    for(const item of page.data) found.add(item.source.id)
    cursor=page.cursor
  }while(cursor)
  assert.equal(found.size,1000)
  assert.equal(first.omitted,1000-first.data.length)
  assert.deepEqual(read(w,'notes.search',{text:'common',cursor:'2'}),{ok:false,code:'invalid_input',at:'cursor'})
})

test('read by revision and by range, also a range cut in an emoji, with omitted counted',async()=>{
  const text='ab\u{1F600}cd'
  const w=await world([noteRow('n1','T',text)])
  const one=input=>read(w,'notes.read',{note:'n1',...input}).data[0]
  assert.deepEqual([one({}).value.text,one({}).omitted,one({}).partial],[text,0,false])
  assert.deepEqual([one({from:3,to:5}).value.text,one({from:3,to:5}).omitted],['\u{1F600}c',text.length-3])
  assert.deepEqual([one({from:0,to:3}).value.text,one({from:0,to:3}).omitted,one({from:0,to:3}).partial],
    ['ab',text.length-2,true])
  const {row}=await draft(w,{content:'Now different.'})
  await save(w,row)
  const old=one({revision:1})
  assert.deepEqual([old.value.text,old.source.revision],[text,1])
  assert.equal(one({}).value.text,'Now different.')
  assert.deepEqual(precheck(w,'notes.read',{note:'n1',revision:1},{kind:'note',id:'n1',revision:1}),{ok:true})
  assert.equal(precheck(w,'notes.read',{note:'n1',revision:9},{kind:'note',id:'n1',revision:9}).code,'stale_revision')
  assert.equal(read(w,'notes.read',{note:'n1',revision:9}).code,'stale_revision')
  // a long note is cut to a page and says how much is left out
  const long=await world([noteRow('n1','T','y'.repeat(50000))])
  const cut=read(long,'notes.read',{note:'n1'}).data[0]
  assert.ok(JSON.stringify([cut]).length<=limits.page)
  assert.deepEqual([cut.partial,cut.value.text.length+cut.omitted],[true,50000])
})

const paragraph=name=>name+' '+'word '.repeat(50)+'\n\n'

test('draft and save: untouched blocks keep ID and revision. A changed base: stale_revision, the draft stays and nothing is saved',
  async()=>{
  const text=paragraph('first')+paragraph('second')+paragraph('third')
  const w=await world([noteRow('n1','T',text)])
  const before=noteAt(w).body.blocks
  assert.equal(before.length,3)
  const {row}=await draft(w,{changes:[replace('second','second','SECOND')]})
  await save(w,row)
  const after=noteAt(w).body.blocks
  assert.deepEqual([after[0],after[2]],[before[0],before[2]])
  assert.deepEqual([after[1][0],after[1][1]],[before[1][0],2])
  assert.equal(noteAt(w).revision,2)

  const {row:late}=await draft(w,{changes:[append('Late.')]})
  await deviceEdit(w,{title:'Renamed'},{title:'T'})
  const stands=JSON.stringify(noteAt(w))
  assert.equal((await save(w,late)).answer.code,'stale_revision')
  assert.equal(JSON.stringify(noteAt(w)),stands)
  assert.ok(w.view.row('drafts',late.id))
})

test('append on a note that changed elsewhere is stale too',async()=>{
  const w=await world([noteRow('n1','T','one')])
  const {row}=await draft(w,{changes:[append('two')]})
  await deviceEdit(w,{text:'one, edited on the phone'},{text:'one'})
  assert.equal((await save(w,row)).answer.code,'stale_revision')
  assert.equal(noteAt(w).body.text,'one, edited on the phone')
  assert.equal((await draft(w,{changes:[append('two')],base:1})).answer.code,'stale_revision')
})

test('a save by a connection makes a published note a draft and leaves its published copy',async()=>{
  const w=await world([noteRow('n1','T','Published text.')])
  const {row}=await draft(w,{changes:[append('By the agent.')],by:'connection',author:agent})
  await save(w,row)
  const {body}=noteAt(w)
  assert.equal(body.draft,true)
  assert.deepEqual([body.published.revision,body.published.sha],[1,sha(Buffer.from('Published text.'))])
  assert.match(body.published.held,/^text_/)
  assert.equal(JSON.parse(w.view.text(body.published.held).text).text,'Published text.')
  // a second save leaves the published copy as it stands
  const {row:again}=await draft(w,{changes:[append('More.')],by:'connection',author:agent})
  await save(w,again)
  assert.deepEqual(noteAt(w).body.published,body.published)
  // an owner's save marks nothing
  const own=await world([noteRow('n1','T','Mine.')])
  await save(own,(await draft(own,{changes:[append('More.')]})).row)
  assert.deepEqual([noteAt(own).body.draft,noteAt(own).body.published],[false,null])
})

test('what a connection had a provider write is a connection\'s save too',async()=>{
  const w=await world([noteRow('n1','T','Published text.')])
  const writer={kind:'provider',id:'codex',label:'none'}
  await save(w,(await draft(w,{changes:[append('By its run.')],by:'connection',author:writer})).row)
  const {body,draftedBy,author}=noteAt(w)
  assert.equal(body.draft,true)
  assert.equal(JSON.parse(w.view.text(body.published.held).text).text,'Published text.')
  assert.deepEqual([author,draftedBy],[writer,{...agent,label:'none'}])
})

test('undo puts back the body before, and readBack gives the revision of the operation after a later edit',async()=>{
  const w=await world([noteRow('n1','T','one')])
  const before=noteAt(w).body
  const {request:commit}=await save(w,(await draft(w,{changes:[append('two')]})).row)
  const saved=noteAt(w)
  const undo=command('notes.undo',{note:'n1',revision:2,operation:commit.operation},target(saved))
  const answer=w.engine.change(w.view,{command:undo,item:saved,author:person})
  assert.equal(answer.ok,true,answer.code)
  await w.write(answer.changes)
  assert.deepEqual(noteAt(w).body.text,before.text)
  assert.deepEqual(noteAt(w).body.blocks,before.blocks)
  assert.equal(noteAt(w).revision,3)
  assert.deepEqual(w.port.readBack(w.view,{operation:commit.operation,target:commit.target}),
    {revision:2,sha:sha(saved.body)})
  assert.deepEqual(w.port.find(w.view,commit.operation),
    {target:{kind:'note',id:'n1',revision:2},revision:2,sha:sha(saved.body),digest:commit.digest})
  await deviceEdit(w,{text:'later'},{text:'one'})
  assert.equal(w.port.readBack(w.view,{operation:commit.operation,target:commit.target}).revision,2)
})

// The rows that the finish of an upload writes (hub/workspace-uploads.js): the note gains the file and a revision,
// keeps its operation and no earlier text, and the edit is that of the recording.
async function joinFile(w,id='n1'){
  const note=noteAt(w,id)
  await w.write([{table:'media',id:'m9',value:mediaRow('m9',null,{note:id})},
    {table:'notes',id,value:{...note,revision:note.revision+1,body:{...note.body,files:[...note.body.files,'m9']}}},
    {table:'edits',id:'upload-9',value:{id:'upload-9',n:99,workspace,account,device:'phone',kind:'media',item:'m9',
      base:null,digest:'d',outcome:'applied',revision:1,held:null,at:1}}])
}
const savedThenFile=async()=>{
  const w=await world([noteRow('n1','T','one')])
  const {request:commit}=await save(w,(await draft(w,{changes:[append('two')]})).row)
  await joinFile(w)
  return {w,commit}
}

test('undo after a file joined the note is stale_revision and the file stays',async()=>{
  const {w,commit}=await savedThenFile()
  const now=noteAt(w)
  assert.equal(now.revision,3)
  const undo=command('notes.undo',{note:'n1',revision:3,operation:commit.operation},target(now))
  assert.deepEqual(w.engine.change(w.view,{command:undo,item:now,author:person}),{ok:false,code:'stale_revision'})
  assert.deepEqual(noteAt(w).body.files,['m9'])
})

test('after a file joined the note readBack and find give the revision of the save',async()=>{
  const {w,commit}=await savedThenFile()
  assert.equal(w.port.readBack(w.view,{operation:commit.operation,target:commit.target}).revision,2)
  const found=w.port.find(w.view,commit.operation)
  assert.deepEqual([found.revision,found.target],[2,{kind:'note',id:'n1',revision:2}])
  // The finish of an upload keeps no earlier text, so the sha is that of the present body until it does.
  assert.equal(found.sha,sha(noteAt(w).body))
})

test('a read without a range gives as much of the text as fits the page',async()=>{
  for(const [name,line] of [['quotes and line ends','"a"\n'],['json','  "name": "value",\n'],
    ['task list','- [ ] call Ana\n'],['one-word lines','item\n']]){
    const text=line.repeat(Math.ceil(120000/line.length))
    const w=await world([noteRow('n1','T',text),mediaRow('m1',text)])
    for(const item of [read(w,'notes.read',{note:'n1'}).data[0],read(w,'media.read',{media:'m1'}).data[0]]){
      const size=JSON.stringify([item]).length
      assert.ok(size<=limits.page && size>limits.page-10,name+': '+size)
      assert.ok(text.startsWith(item.value.text),name)
      assert.deepEqual([item.partial,item.value.text.length+item.omitted],[true,text.length],name)
    }
  }
})

test('media.read: text by range and what was consumed, and no byte of sound',async()=>{
  const w=await world([mediaRow('m1','ab\u{1F600}cd'),mediaRow('m2',null,{speech:null}),
    mediaRow('m3','Old words.',{speech:undefined})])
  assert.ok(!('speech' in JSON.parse(JSON.stringify(w.view.row('media','m3').body))))
  const one=input=>read(w,'media.read',input).data[0]
  const all5=one({media:'m1'})
  assert.deepEqual(all5.value,{title:'Stand-up.webm',type:'audio/webm',text:'ab\u{1F600}cd',name:'Stand-up.webm',
    duration:42,consumed:'transcript'})
  const cut=one({media:'m1',from:3,to:5})
  assert.deepEqual([cut.value.text,cut.omitted,cut.partial],['\u{1F600}c',3,true])
  // What is said follows what is handed over, with or without a speech key.
  assert.deepEqual([one({media:'m3'}).value.text,one({media:'m3'}).value.consumed],['Old words.','transcript'])
  assert.deepEqual([one({media:'m3',from:0,to:3}).value.text,one({media:'m3',from:0,to:3}).value.consumed],
    ['Old','transcript'])
  const none=one({media:'m2'})
  assert.deepEqual([none.value.consumed,none.value.text,none.omitted],['none','',0])
  const empty=one({media:'m1',from:2,to:2})
  assert.deepEqual([empty.value.consumed,empty.value.text],['none',''])
  for(const word of ['a'.repeat(64),'sha256:x','pieces','raw'])
    assert.ok(!JSON.stringify(read(w,'media.read',{media:'m1'})).includes(word),word)
})

test('a withheld note is found by no requester with an origin connection',async()=>{
  const w=await world([noteRow('n1','Held work','quillfern',{withheld:true}),
    noteRow('n2','Open work','quillfern'),noteRow('n3','Member','quillfern',{author:{kind:'member',id:'m',label:'none'}}),
    mediaRow('m1','quillfern',{note:'n1'})])
  await w.write([{table:'media',id:'m1',value:{...mediaRow('m1','quillfern'),withheld:true}}])
  // Rights that hold every note and recording, so that only the row decides.
  const isolation=createIsolation({access:{rights:()=>({scopes:new Set(['notes:read','media:read']),
    targets:new Map([['notes:read','all'],['media:read','all']]),universes:'all'})}})
  const requester=origin=>({kind:'run',id:'r1',account:{id:account,standing:'owner'},constellation:'c',
    workspace,machine:'m0',grant:'none',origin,author:person})
  const allowed=origin=>item=>isolation.mayRead(w.view,requester(origin),item,[],'notes:read')===true
  const own=allowed('none'), stranger=allowed({connection:agent.id,grant:1})
  assert.deepEqual(read(w,'notes.search',{text:'quillfern'},own).data.map(item=>item.source.id),['n1','n2'])
  assert.deepEqual(read(w,'notes.search',{text:'quillfern'},stranger).data.map(item=>item.source.id),['n2'])
  for(const [action,input] of [['notes.read',{note:'n1'}],['media.read',{media:'m1'}]]){
    assert.equal(read(w,action,input,own).ok,true,action)
    assert.equal(read(w,action,input,stranger).code,'not_found',action)
  }
  assert.equal(read(w,'notes.read',{note:'n3'}).code,'not_found')
})

test('the products of the simulator answer unsupported for the op append',async()=>{
  const w=await world([noteRow('n1','T','one')])
  const simulator=simulatorProducts({clock:w.clock})
  const answer=simulator.change(w.view,{command:command('notes.draft.change',
    {note:'n1',base_revision:1,changes:[append('two')]},target(noteAt(w))),item:noteAt(w),author:person})
  assert.deepEqual(answer,{ok:false,code:'unsupported'})
})

test('freeText of each row names every field with words',()=>{
  // The fields whose value is a model's or a person's words and bears an effect.
  const words={'notes.draft.new':['title','content'],'notes.draft.change':['content','changes']}
  for(const row of noteRows) if(row.effect!=='read')
    assert.deepEqual(row.freeText,words[row.id]??[],row.id)
  assert.deepEqual(PATCH.append,['text'])
  const change=toolRows.find(row=>row.id==='notes.draft.change')
  assert.ok(change.input.properties.changes.items.properties.op.enum.includes('append'))
  assert.equal(change.version,2)
})

async function engineWorld(){
  const world=await createWorld({fixture:forEngine('greeting','app'),modules:{'tests/simulator/products.js':
    {products:({clock})=>createProducts({clock,kinds:[notesKind({clock})]})}}})
  const owner=app({contract:world.contract,stamp:world.stamp,clock:world.clock})
  return {world,owner,view:()=>world.parts.journal.view}
}

test('a draft of a new note and one of a change, staged through notesKind: the sha that the gate pins, patch.digest of the card and patchDigest of the row are one, and the press saves it',
  async()=>{
  const {world,owner,view}=await engineWorld()
  try{
    const note=view().rows('notes')[0]
    for(const [action,input] of [
      ['notes.draft.new',{title:'Retro',content:'What went well.'}],
      ['notes.draft.change',{note:note.id,base_revision:note.revision,changes:[append('Appended.')]}]
    ]){
      const asked=await answered(world.clock,owner.command({action,input,review:true}))
      assert.equal(asked.waiting?.for,'save',JSON.stringify(asked))
      const [shown]=await owner.waiting()
      const [row]=view().rows('drafts')
      const pinned=view().handoff(shown.handoff).pinned.find(pin=>pin.kind==='draft')
      assert.equal(row.body.patchDigest,patchDigest(input))
      assert.equal(pinned.sha,row.body.patchDigest)
      assert.equal(shown.card.patch.digest,row.body.patchDigest)
      const pressed=await answered(world.clock,owner.press({handoff:shown.handoff,decision:'save'}))
      assert.notEqual(pressed.code,'card_changed')
      assert.equal(view().rows('drafts').length,0,JSON.stringify(pressed))
    }
    assert.equal(view().row('notes',note.id).body.text,note.body.text+'\n\nAppended.')
    assert.ok(view().rows('notes').some(row=>row.title==='Retro' && row.body.text==='What went well.'))
  }finally{ await world.close() }
})

const hex=bytes=>createHash('sha256').update(bytes).digest('hex')

test('a save by a connection on a published note with a file: the published copy goes back into today\'s form with its file and its transcript',
  async t=>{
  const dir=await mkdtemp(join(tmpdir(),'luma-products-notes-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await mkdir(join(dir,'attachments','notes'),{recursive:true})
  const sound=Buffer.from('made-up sound'), heard=Buffer.from('The made-up stand-up.')
  const id={note:'a07e0000-0000-4000-8000-000000000001',sound:'f11e0000-0000-4000-8000-000000000001',
    heard:'f11e0000-0000-4000-8000-000000000002'}
  await writeFile(join(dir,'attachments','notes',id.sound),sound)
  await writeFile(join(dir,'attachments','notes',id.heard),heard)
  const today={id:id.note,text:'Stand-up\nWhat was said.',createdAt:'2026-11-01T10:00:00.000Z',
    updatedAt:'2026-11-02T10:00:00.000Z',attachments:[{id:id.sound,name:'stand-up.webm',kind:'audio',mime:'audio/webm',
      size:sound.length,fingerprint:hex(sound),sound:true,duration:42,transcript:{id:id.heard,size:heard.length}}]}
  await writeFile(join(dir,'luma.json'),JSON.stringify({notes:[today]}))
  const {rows}=await readToday({dir,account,machine:'a11ce000-0000-4000-8000-000000000001',workspace,
    importers:[importNotes]})
  const w=await world()
  await w.write(rows.map(({table,id,text})=>({table,id,value:JSON.parse(text)})))
  const {row}=await draft(w,{note:id.note,changes:[append('By the agent.')],by:'connection',author:agent})
  await save(w,row)
  const note=todayNote(noteAt(w,id.note),w.view.rows('media'),w.view.rows('texts'))
  assert.equal(note.draft,true)
  assert.equal(note.text,today.text+'\n\nBy the agent.')
  assert.deepEqual(note.published,today)
})

test('at gives an earlier revision of a note whose text is kept as a span, and never the span itself',async()=>{
  const first=noteRow('n1','T','A long opening line that stays.\n'.repeat(20)+'old end')
  const w=await world([first])
  const second={...structuredClone(first),revision:2,operation:'edit-s',
    body:{...first.body,text:first.body.text.replace('old end','new end')}}
  second.body.blocks=blocksOf(second.body.text)
  const kept=pack(w.view,{id:'n1',operation:'edit-s',before:first,after:second})
  assert.ok(kept.span && kept.text===null,'the fixture keeps a span')
  await w.write([{table:'notes',id:'n1',value:second},{table:'texts',id:kept.id,value:kept},
    {table:'edits',id:'edit-s',value:{id:'edit-s',n:1,workspace,account,device:'none',kind:'note',item:'n1',base:1,
      digest:'d',outcome:'applied',revision:2,held:null,at:1}}])
  const found=w.port.at(w.view,{kind:'note',id:'n1',revision:1})
  assert.equal(found.revision,1)
  assert.equal(canonical(found.body),canonical(first.body))
  assert.equal(found.title,'T')
  assert.equal(w.port.at(w.view,{kind:'note',id:'n1',revision:2}).body.text,second.body.text)
  assert.equal(w.port.at(w.view,{kind:'note',id:'n1',revision:7}),null)
  assert.equal(read(w,'notes.read',{note:'n1',revision:1}).data[0].value.text,first.body.text)
})

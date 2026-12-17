import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,randomUUID} from 'node:crypto'
import {Hub} from '../hub/core.js'
import {handleOrganizer} from '../hub/organizer.js'
import {noteLines,noteRows,noteSearch,noteTags,noteTagSpans} from '../web/note-lines.js'
import {fixture} from './cloud-fixture.js'

const createdAt='2026-01-01T00:00:00.000Z'
const note=(id,text,pinned=false)=>({id:String(id),text,createdAt,...(pinned?{pinned:true}:{})})
const mutation=({id,version},op,values={})=>({kind:'notes',id,version,op,...values})
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('base64url')
function memory(notes=[]){
  const hub={data:{notes,timers:[],profile:{private:'unrelated profile'}},writes:0,
    identity:id=>({id:id==='mac'?'owner':'member'}),save(){this.writes++}}
  const call=(data,self='mac')=>handleOrganizer(hub,self,data)
  return {hub,call,list:(extra={})=>call({op:'list',...extra})}
}

test('checklist lines retain original offsets across CRLF, CR, LF, Unicode and indented fences',()=>{
  const raw='🪴 Plan\r\n\t-  [ ]  café  \r[ ] 定稿\n  *\t[X]\tDone\n\x60\x60\x60\x60js\n[ ] skip\n\x60\x60\x60\n[ ] skip\n  \x60\x60\x60\x60\x60  \r\n'+
    ' ~~~ md\n- [ ] skip\n\x60\x60\x60\n~~~~ extra\n[ ] skip\n~~~~\n[x] Last\r\n'
  const rows=[...noteRows(raw)]
  assert.equal(rows.length,17)
  assert.equal(rows.at(-1).raw,'')
  assert.deepEqual(rows.filter(r=>r.fenced).map(r=>r.line),[4,5,6,7,8,9,10,11,12,13,14])
  for(const {raw:line,offset,task} of rows){
    assert.equal(raw.slice(offset,offset+line.length),line)
    if(task) assert.equal(raw[task.index].toLowerCase(),task.checked?'x':' ')
  }
  assert.deepEqual(noteLines(raw),[
    {line:1,checked:false,text:'café'},{line:2,checked:false,text:'定稿'},
    {line:3,checked:true,text:'Done'},{line:15,checked:true,text:'Last'}])
  assert.deepEqual(noteLines('[ ]\n- [ ]\t \n+ [ ] task\n1. [ ] task\n[] task\n-[ ] task\n[ ]task\n[✓] task\nprefix [ ] task\n~~~\n[ ] fenced'),[])
})

test('Unicode search combines literal substrings with whole tags, never regex or long-tag prefixes',()=>{
  const text='Café · PILOT #Équipe #e\u0301quipe (#設計) #year-2 #workshop X#No  [A-Z]+'
  assert.deepEqual(noteTags(text),['#Équipe','#設計','#year-2','#workshop'])
  const line='#First 🌱#二 / #Fírst\r\n(#e\u0301quipe)'
  const spans=noteTagSpans(line)
  assert.deepEqual(spans.map(s=>s.tag),['#First','#二','#Fírst','#e\u0301quipe'])
  for(const {tag,offset} of spans) assert.equal(line.slice(offset,offset+tag.length),tag)
  for(const q of ['','café','#Equipe pilot café #設計','[a-z]+','#year-2','  #e\u0301quipe  '])
    assert.equal(noteSearch(q)(text),true,q)
  for(const q of ['#work','#year','#No','pilot other','.*', '#Équipe #missing'])
    assert.equal(noteSearch(q)(text),false,q)
  const long='#'+'a'.repeat(4999)
  assert.deepEqual(noteTags(long),[])
  assert.deepEqual(noteTagSpans(long),[])
  assert.equal(noteSearch(long.slice(0,120))(long),false)
  assert.equal(noteSearch(long.slice(0,120))(long.slice(0,120)),true)
})

test('filtered page totals stay distinct from global item counts and preserve stable order',()=>{
  const rows=Array.from({length:24},(_,i)=>note(i,'#alpha '+i+'\n[ ] todo\n[ ] another',i%2===1))
  rows.push(note(24,'#other\n[ ] extra',true),note(25,'#alpha\n[x] done'),note(26,'#alpha\n~~~\n[ ] ignored'))
  const {list,call}=memory(rows)
  const selected={noteQuery:'  #Alpha  ',noteFilter:'tasks'}
  const first=list(selected)
  assert.equal(first.libraryV1,true)
  assert.deepEqual([first.noteCount,first.totalNotes,first.pinnedCount,first.openTaskCount],[27,24,13,49])
  assert.equal(first.noteQuery,'#Alpha')
  assert.equal(first.noteFilter,'tasks')
  assert.equal(first.pageSize,10)
  const ids=page=>page.notes.map(r=>Number(r.id))
  assert.deepEqual(ids(first),[1,3,5,7,9,11,13,15,17,19])
  assert.deepEqual(ids(list({...selected,notePage:1})),[21,23,0,2,4,6,8,10,12,14])
  assert.deepEqual(ids(list({...selected,notePage:100})),[16,18,20,22])
  assert.equal(list({...selected,noteFilter:'pinned'}).totalNotes,12)
  const none=list({noteQuery:'missing',notePage:99})
  assert.deepEqual([none.notes,none.notePage,none.totalNotes,none.noteCount],[[],0,0,27])
  assert.deepEqual(rows.map(r=>Number(r.id)),Array.from({length:27},(_,i)=>i))
  const created=call({...selected,kind:'notes',op:'create',text:'New #alpha\n[ ] first'})
  assert.equal(created.notePage,1)
  assert.equal(created.notes[2].text,'New #alpha\n[ ] first')
  const other=call({...selected,kind:'notes',op:'create',text:'outside search',notePage:2})
  assert.equal(other.notePage,2)
  assert.equal(other.totalNotes,25)
})

test('versioned changes modify one checkbox only, preserve pins and clamp empty pages',()=>{
  const original='🪴 Plans\r\n \t- [X]  one  \r* [ ]  two\t\n'
  const {list,call,hub}=memory([note(1,original),...Array.from({length:10},(_,i)=>note(i+2,'[ ] end',true))])
  const last=list({notePage:1}).notes[0]
  const pending=call(mutation(last,'toggle',{line:1,checked:false,notePage:1})).notes[0]
  assert.equal(pending.text,original.replace('[X]','[ ]'))
  assert.ok(pending.updatedAt)
  const pinned=call(mutation(pending,'pin',{pinned:true})).notes[0]
  assert.equal(pinned.pinned,true)
  assert.notEqual(pinned.version,pending.version)
  assert.equal(pinned.updatedAt,pending.updatedAt)
  const edit=call(mutation(pinned,'edit',{text:'[ ] only'})).notes[0]
  assert.equal(edit.pinned,true)
  const filtered=call(mutation(edit,'toggle',{checked:true,line:0,noteFilter:'tasks',notePage:1}))
  assert.deepEqual([filtered.totalNotes,filtered.notePage,filtered.openTaskCount],[10,0,10])
  assert.equal(hub.data.notes[0].text,'[x] only')
  const current=call({op:'draft',id:last.id}).note
  assert.equal(current.pinned,true)
  const unpinned=call(mutation(current,'pin',{pinned:false,noteFilter:'pinned',notePage:1}))
  assert.deepEqual([unpinned.totalNotes,unpinned.notePage,unpinned.pinnedCount],[10,0,10])
  assert.equal('pinned' in hub.data.notes[0],false)
})

test('invalid filters, stale versions, code and non-owner changes fail before any mutation',()=>{
  const {list,call,hub}=memory([note(1,'Heading\n~~~\n[ ] code\n~~~\n[ ] valid')])
  const item=list().notes[0]
  const toggle=mutation(item,'toggle',{line:4,checked:true}),pin=mutation(item,'pin',{pinned:true})
  for(const bad of [{noteFilter:null},{noteFilter:'owner'},{noteQuery:1},{noteQuery:'x'.repeat(121)},
    {noteQuery:'\ud800'},{timerPage:-1},{kind:'timers'},{pinned:'true'},{pinned:1}]){
    assert.throws(()=>call({...pin,...bad}),{status:400})
  }
  for(const bad of [{line:-1},{line:'4'},{line:4.5},{line:0},{line:2},{line:9},{checked:'true'},{kind:'timers'}])
    assert.throws(()=>call({...toggle,...bad}),{status:400})
  for(const data of [toggle,pin,{op:'list',noteQuery:'code'},{op:'draft',id:item.id}])
    assert.throws(()=>call({...data,accountId:'owner'},'guest'),{status:403})
  for(const bad of [{...toggle,checked:false},{...pin,pinned:false},{...toggle,version:undefined}])
    assert.throws(()=>call(bad),{status:409})
  assert.equal(hub.writes,0)
  call(pin)
  for(const action of [pin,toggle,mutation(item,'edit',{text:'Old'}),mutation(item,'remove')])
    assert.throws(()=>call(action),{status:409})
  assert.equal(hub.writes,1)
})

test('old clients keep the unpinned version and independent timer behavior',()=>{
  const entry=note(1,'Old'),{list,call,hub}=memory([{...entry,hidden:'private field'}])
  const legacy=list()
  assert.equal(legacy.notes[0].version,digest(entry))
  assert.equal('pinned' in legacy.notes[0],false)
  assert.doesNotMatch(JSON.stringify(legacy),/private field|unrelated profile/)
  const current=call({kind:'notes',op:'edit',id:'1',text:'New',version:digest(entry)}).notes[0]
  assert.equal(current.text,'New')
  const snapshot=call({kind:'timers',op:'create',seconds:20,noteFilter:'pinned'})
  assert.deepEqual(snapshot.notes,[])
  assert.equal(snapshot.noteCount,1)
  const {version,...timer}=snapshot.timers[0]
  assert.equal(version,digest(timer))
  const restarted=call({kind:'timers',id:timer.id,version,op:'edit',seconds:40}).timers[0]
  assert.notEqual(restarted.id,timer.id)
  call({kind:'timers',id:restarted.id,version:restarted.version,op:'remove'})
  assert.deepEqual(hub.data.timers,[])
})

test('drafts preserve one private publication, survive retries and publish only the exact saved version',()=>{
  const {call,list,hub}=memory([note('one','Original')])
  const previous=list().notes[0]
  const published={op:'published',kind:'notes',id:previous.id}
  assert.equal(list().publishV1,true)
  assert.equal(call({op:'draft'}).publishV1,true)
  assert.deepEqual(call(published).note,previous)
  const change=mutation(previous,'edit',{draft:true,checkpoint:true,text:'First draft'})
  const {saved:first}=call(change)
  assert.deepEqual(call(change).saved,first)
  assert.equal(first.draft,true)
  assert.equal(first.hasPublished,true)
  const {saved:second}=call(mutation(first,'edit',{draft:true,checkpoint:true,text:'Revised'}))
  assert.deepEqual(call(published).note,previous)
  assert.equal(hub.data.notes[0].published.published,undefined)
  assert.deepEqual(call({op:'draft',id:first.id}).note,second)
  assert.deepEqual(list({noteFilter:'drafts',noteQuery:'Revised'}).notes,[second])
  assert.equal(list({noteQuery:'Original'}).totalNotes,0)
  assert.doesNotMatch(JSON.stringify(list()),/Original/)
  assert.throws(()=>call(mutation(first,'publish')),{status:409})
  const publish=mutation(second,'publish')
  const save=hub.save
  hub.save=()=>{throw Error('Full disk')}
  assert.throws(()=>call(publish),/Full disk/)
  hub.save=save
  assert.deepEqual(list().notes,[second])
  assert.deepEqual(call(published).note,previous)
  const {saved:current}=call(publish)
  assert.equal(current.draft,undefined)
  assert.equal(current.text,'Revised')
  assert.notEqual(current.version,second.version)
  assert.throws(()=>call(publish),{status:409})
  assert.deepEqual(call(published).note,current)
  assert.equal(list().draftCount,0)
  assert.equal(hub.data.notes[0].published,undefined)
  const staged={op:'create',kind:'notes',checkpoint:true,draft:true,text:'',draftId:randomUUID()}
  const {saved:empty}=call(staged)
  assert.deepEqual(call(staged).saved,empty)
  assert.equal(empty.hasPublished,false)
  assert.equal(call({...published,id:empty.id}).note,null)
  assert.equal(list().draftCount,1)
  assert.deepEqual(list({noteFilter:'drafts'}).notes,[empty])
  assert.throws(()=>call({...staged,draft:false}),{status:400})
})

async function portalClient(){
  globalThis.location={origin:'https://fixture.test'}
  try{return await import('../site/public/workspace-pools.js')}
  finally{delete globalThis.location}
}

test('encrypted owner portal and local edits compete on the same version and survive a restart',async t=>{
  const {exchange}=await portalClient()
  const f=await fixture()
  t.after(f.close)
  const web=await f.pair('owner','web')
  const member=await f.pair(f.hub.manage({op:'create',name:'Guest'}).account.id,'web')
  const request=async(data,user=web)=>(await exchange(user.peer,'organizer',data,undefined,f.send)).data
  const local=data=>handleOrganizer(f.hub,'mac',data)
  const item=local({kind:'notes',op:'create',text:'Private memo\n[ ] Release #violet'}).notes[0]
  const query={op:'list',noteFilter:'tasks',noteQuery:'release #VIOLET'}
  await assert.rejects(request({...query,accountId:'owner'},member),{status:403})
  assert.deepEqual((await request(query)).notes,JSON.parse(JSON.stringify([item])))
  const proof={op:'draft',id:item.id,version:item.version,checkLine:1}
  assert.deepEqual(await request(proof),{note:{id:item.id,version:item.version},openLine:1})
  await assert.rejects(request({...proof,accountId:'owner'},member),{status:403})
  const pin=mutation(item,'pin',{pinned:true})
  const racing=request(mutation(item,'toggle',{line:1,checked:true}))
  const pinned=local(pin).notes[0]
  await assert.rejects(racing,{status:409})
  await assert.rejects(request(proof),{status:409})
  const checked=(await request(mutation(pinned,'toggle',{line:1,checked:true}))).notes[0]
  assert.deepEqual(local({op:'draft',id:item.id}).note,checked)
  await assert.rejects(request({...proof,version:checked.version}),{status:409})
  assert.equal((await request(query)).totalNotes,0)
  assert.doesNotMatch(JSON.stringify(f.wire),/Private memo|#VIOLET/)
  assert.deepEqual(handleOrganizer(new Hub(f.dir),'mac',{op:'list'}).notes,[checked])
  f.hub.edit({kind:'notes',id:item.id})
  await assert.rejects(request(mutation(checked,'pin',{pinned:false})),{status:404})
})

test('long drafts round trip without truncation and the library searches the full text',async t=>{
  const {exchange}=await portalClient()
  const f=await fixture()
  t.after(f.close)
  const web=await f.pair('owner','web')
  const request=async data=>(await exchange(web.peer,'organizer',data,undefined,f.send)).data
  const text='文'.repeat(35000)+'\nUnique long note footer'
  const draftId=crypto.randomUUID()
  const {saved}=await request({op:'create',kind:'notes',text,draftId,checkpoint:true,draft:true})
  assert.equal(saved.text.length,text.length)
  const {notes}=await request({op:'list',noteQuery:'unique long note footer'})
  assert.equal(notes[0].excerpt,true)
  assert.equal(notes[0].version,saved.version)
  assert.equal((await request({op:'draft',id:draftId})).note.text===text,true)
  const {saved:published}=await request({op:'publish',kind:'notes',id:draftId,version:saved.version})
  assert.equal(published.text===text,true)
  assert.equal(handleOrganizer(new Hub(f.dir),'mac',{op:'published',id:draftId}).note.text===text,true)
})

test('planning a task checks the exact open line and never returns note text or writes',()=>{
  const source=note('one','🪴 Private heading\r\n- [ ] Review map\r\n[x] Sent\n~~~\n[ ] Example\n~~~')
  const {call,hub,list}=memory([source])
  const {id,version}=list().notes[0]
  const input={op:'draft',id,version,checkLine:1}
  assert.deepEqual(call(input),{note:{id,version},openLine:1})
  assert.throws(()=>call(input,'member'),{status:403})
  for(const checkLine of [0,4,5,6,-1,'1',null,true,1.01,Number.MAX_SAFE_INTEGER]){
    assert.throws(()=>call({...input,checkLine}),{status:400})
  }
  assert.throws(()=>call({...input,id:undefined}),{status:400})
  assert.throws(()=>call({...input,version:undefined}),{status:409})
  assert.throws(()=>call({...input,checkLine:2}),{status:409})
  source.text=source.text.replace('Review','Revise')
  assert.throws(()=>call(input),{status:409})
  const updated=list().notes[0]
  source.pinned=true
  assert.throws(()=>call({...input,version:updated.version}),{status:409})
  hub.data.notes=[]
  assert.throws(()=>call(input),{status:404})
  assert.equal(hub.writes,0)
})

test('each paired member has a separate notebook with no access to host timers or AI preferences',async t=>{
  const f=await fixture()
  t.after(f.close)
  const add=name=>f.hub.manage({op:'create',name}).account.id
  const first=add('One'),second=add('Two')
  const a=await f.pair(first,'web'),b=await f.pair(second,'web')
  const {exchange}=await portalClient()
  const send=async(device,data)=>(await exchange(device.peer,'organizer',data,undefined,f.send)).data
  const list={op:'list'},create=text=>({op:'create',kind:'notes',text})
  const host=data=>handleOrganizer(f.hub,'mac',data)
  const hostNote=host(create('host memo')).notes[0]
  host({op:'create',kind:'timers',seconds:500})
  const mine=await send(a,create('first member memo'))
  assert.deepEqual(mine.notes.map(n=>n.text),['first member memo'])
  assert.deepEqual(mine.writing,{enabled:false})
  assert.equal(mine.totalTimers,0)
  assert.equal((await send(b,list)).noteCount,0)
  assert.deepEqual(host(list).notes,[hostNote])
  assert.equal(host(list).totalTimers,1)
  for(const cmd of [{...list,accountId:second},{op:'create',kind:'timers',seconds:60},{op:'selectWriter',provider:'auto'},{op:'insights'}])
    await assert.rejects(send(a,cmd),{status:403})
  await assert.rejects(send(a,mutation(hostNote,'remove')),{status:404})
  await assert.rejects(send(b,{op:'draft',id:mine.notes[0].id}),{status:404})
  const {saved:draft}=await send(a,mutation(mine.notes[0],'edit',{draft:true,checkpoint:true,text:'Member changes'}))
  const read={op:'published',kind:'notes',id:draft.id}
  assert.deepEqual((await send(a,read)).note,mine.notes[0])
  for(const op of [read,mutation(draft,'publish')]){
    await assert.rejects(send(b,op),{status:404})
    await assert.rejects(send(a,{...op,accountId:'owner'}),{status:403})
    assert.throws(()=>host(op),{status:404})
  }
  const {saved:current}=await send(a,mutation(draft,'publish'))
  assert.deepEqual((await send(a,read)).note,current)
  const pinned=(await send(a,mutation(current,'pin',{pinned:true}))).notes[0]
  assert.equal(pinned.pinned,true)
  assert.equal(handleOrganizer(new Hub(f.dir),a.id,list).notes[0].version,pinned.version)
  assert(!JSON.stringify(f.hub.state('mac')).includes('first member memo'))
  assert(!JSON.stringify(f.wire).includes('first member memo'))
  await send(b,create('other member'))
  f.hub.manage({op:'remove',accountId:first})
  assert(!f.hub.data.memberNotes[first])
  assert.equal((await send(b,list)).notes[0].text,'other member')
  assert.deepEqual(host(list).notes,[hostNote])
})

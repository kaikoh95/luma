import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {fromSpan, pack, spanOf, textAt} from '../hub/workspace-texts.js'
import {canonical} from '../web/workspace-crypto.js'

const hex=text=>createHash('sha256').update(JSON.stringify(text)).digest('hex')
const size=value=>Buffer.byteLength(JSON.stringify(value))
const clone=value=>value===null || value===undefined ? value : structuredClone(value)

// The part of the journal's view that these functions read, and a save as submit makes it.
function store(){
  const tables={notes:new Map(), media:new Map(), edits:new Map(), texts:new Map()}
  const view={row:(table,id)=>tables[table].get(id)??null, rows:table=>[...tables[table].values()],
    text:id=>tables.texts.get(id)??null}
  let n=0
  function save(id,body,{status='known', outcome='applied', engine=false}={}){
    const before=view.row('notes',id)
    const operation=(engine ? 'op_' : '')+'o'+(++n)
    const after={id, revision:(before?.revision??0)+1, author:{kind:'owner', id:'none'}, status, body:clone(body)}
    if(before){
      const made=engine
        ? {id:'prev_o'+n, author:before.author, text:JSON.stringify(before.body), span:null,
          sha:'sha256:'+createHash('sha256').update(JSON.stringify(before.body)).digest('hex')}
        : pack(view,{id, operation, before, after})
      tables.texts.set(made.id,clone(made))
    }
    tables.notes.set(id,after)
    tables.edits.set(operation,{id:operation, n, item:id, kind:'note', outcome, revision:after.revision})
    return operation
  }
  // What the finish of an upload does: a new revision with no text before it and no row of edits of the note.
  function attach(id,file){
    const row=view.row('notes',id)
    tables.notes.set(id,{...row, revision:row.revision+1,
      body:{...row.body, files:[...row.body.files,file], updatedAt:'attached-'+(++n)}})
  }
  return {tables, view, save, attach}
}

// A long note with its block index, as reindex leaves it: the edited block gets a new revision and length.
const paragraph=k=>'Paragraph '+k+' '+'synthetic words that fill a block. '.repeat(7)+'\n\n'
function note(count){
  const parts=Array.from({length:count},(_,k)=>paragraph(k))
  const revisions=parts.map(()=>1)
  let save=0
  return {
    edit(k,words){ parts[k]=words+parts[k]; revisions[k]=++save+1 },
    body:(more={})=>({text:parts.join(''), diagrams:[], published:null, files:[], createdAt:'2026-01-01T00:00:00.000Z',
      updatedAt:new Date(Date.UTC(2026,0,1)+save*1000).toISOString(),
      blocks:parts.map((part,k)=>['block-'+String(k).padStart(30,'0'),revisions[k],part.length]), ...more}),
  }
}

test('500 saves of one long note: every earlier text is read back equal, and the store holds less than a tenth of the whole texts',()=>{
  const s=store(), long=note(400), bodies=[long.body()]
  s.save('a',bodies[0])
  for(let i=1;i<=500;i++){
    long.edit((i*137)%400,'w'+i+' ')
    bodies.push(long.body())
    s.save('a',bodies.at(-1))
  }
  for(const [k,body] of bodies.entries()) assert.deepStrictEqual(textAt(s.view,{id:'a', revision:k+1}),{body, revision:k+1})
  const whole=bodies.slice(0,-1).reduce((sum,body)=>sum+Buffer.byteLength(canonical(body)),0)
  const kept=s.view.rows('texts').reduce((sum,row)=>sum+size(row),0)
  assert.ok(kept<whole/10,kept+' of '+whole)
  assert.equal(s.view.rows('texts').length,500)
  let spans=0, longest=0
  for(let i=2;i<=501;i++){
    const row=s.view.text('prev_o'+i)
    spans=row.span ? spans+1 : 0
    longest=Math.max(longest,spans)
  }
  assert.equal(longest,31)
})

test('a broken span gives null and never another text. A composed and a decomposed form of one word, and two lone surrogates, do not fit each other',()=>{
  const before='one two three', after='one 2 three'
  const span=spanOf(before,after)
  assert.deepEqual(span,{of:hex(before), start:4, end:7, text:'2', sha:hex(after)})
  assert.equal(fromSpan(before,span),after)
  for(const broken of [{...span, text:'3'}, {...span, start:3}, {...span, end:99}, {...span, start:-1},
    {...span, start:8, end:7}, {...span, start:1.5}, {...span, text:null}, {...span, of:hex('x')}, {...span, sha:hex('x')}, null])
    assert.equal(fromSpan(before,broken),null,JSON.stringify(broken))

  for(const [one,other] of [['caf\u00e9','cafe\u0301'], ['a\ud800','a\udc00'], ['a\ud800','a\ufffd']]){
    assert.equal(fromSpan(other,spanOf(one,one+' x')),null)
    assert.equal(fromSpan(one,spanOf(one,other)),other)
  }

  const long='kept words. '.repeat(100)
  const made=()=>{
    const s=store()
    for(const text of ['A'+long, 'B'+long, 'C'+long]) s.save('a',{text, files:[], blocks:null})
    return s
  }
  assert.equal(textAt(made().view,{id:'a', revision:1}).body.text,'A'+long)
  const damage=[
    row=>({...row, span:{...row.span, start:row.span.start+1, end:row.span.end+1}}),
    row=>({...row, span:{...row.span, end:1e9}}),
    row=>({...row, span:{...row.span, text:'not json'}}),
    row=>({...row, span:{...row.span, text:'[]'}}),
    row=>({...row, span:{...row.span, text:row.span.text.replace('"A"','"Z"')}}),
    row=>({...row, sha:'sha256:'+'0'.repeat(64)}),
    row=>({...row, span:null}),
    ()=>null,
  ]
  for(const [k,change] of damage.entries()){
    const s=made()
    assert.ok(s.view.text('prev_o2').span,'a span to damage')
    const broken=change(s.view.text('prev_o2'))
    if(broken) s.tables.texts.set('prev_o2',broken)
    else s.tables.texts.delete('prev_o2')
    assert.equal(textAt(s.view,{id:'a', revision:1}),null,'damage '+k)
  }
})

test('the walk back passes a revision that an upload made, and texts that the engine kept whole',()=>{
  const s=store(), long=note(20), seen=new Map()
  const at=()=>s.view.row('notes','a')
  const keep=()=>seen.set(at().revision,clone(at().body))
  s.save('a',long.body()); keep()
  long.edit(3,'x '); s.save('a',long.body()); keep()
  long.edit(4,'y '); s.save('a',long.body())
  s.attach('a','file-1')
  const attached=at().revision
  long.edit(5,'z '); s.save('a',long.body({files:['file-1']})); keep()
  long.edit(6,'e '); s.save('a',long.body({files:['file-1']}),{engine:true}); keep()
  long.edit(7,'f '); s.save('a',long.body({files:['file-1'], blocks:null})); keep()
  // A resolve that discards bears the present revision and keeps no text.
  s.tables.edits.set('discard',{id:'discard', n:99, item:'a', kind:'note', outcome:'applied', revision:at().revision})
  for(const [revision,body] of seen) assert.deepStrictEqual(textAt(s.view,{id:'a', revision}),{body, revision})
  // The text just before the upload differs from the upload's revision in its files alone, and was never kept.
  assert.equal(textAt(s.view,{id:'a', revision:attached-1}),null)
  assert.equal(textAt(s.view,{id:'a', revision:at().revision+1}),null)
  assert.equal(textAt(s.view,{id:'b', revision:1}),null)
})

test('a deletion, a short text and a body without a text are kept whole',()=>{
  const s=store(), long='kept words. '.repeat(100)
  s.save('a',{text:long, files:[]})
  s.save('a',{text:long+'more', files:[]})
  const gone=s.save('a',{text:'', files:[]},{status:'deleted'})
  assert.equal(s.view.text('prev_'+gone).span,null)
  assert.equal(s.view.text('prev_'+gone).text,canonical({text:long+'more', files:[]}))
  s.save('b',{text:'ab'})
  assert.equal(s.view.text('prev_'+s.save('b',{text:'cd'})).span,null)
  s.save('c',{transcript:long})
  assert.equal(s.view.text('prev_'+s.save('c',{transcript:long+'x'})).span,null)
})

test('a body that the edit names as published is kept whole under that row',()=>{
  const s=store(), long='kept words. '.repeat(100)
  const before={id:'a', revision:1, author:{kind:'owner', id:'none'}, status:'known', body:{text:long, published:null}}
  const after={...before, revision:2, body:{text:long+'draft', draft:true, published:{revision:1, sha:'sha256:x', held:'prev_o1'}}}
  const row=pack(s.view,{id:'a', operation:'o1', before, after})
  assert.equal(row.span,null)
  assert.equal(row.text,canonical(before.body))
  // A published copy under another row leaves this one a span.
  assert.ok(pack(s.view,{id:'a', operation:'o2', before, after}).span)
})

test('pack reads no more kept texts than the run of spans that it counts',()=>{
  const s=store(), long='kept words. '.repeat(100)
  for(let i=0;i<=200;i++) s.save('a',{text:long+i, files:[]})
  let reads=0
  const counted={...s.view, text:id=>{ reads++; return s.view.text(id) }}
  const row=s.view.row('notes','a')
  pack(counted,{id:'a', operation:'next', before:row, after:{...row, body:{...row.body, text:long+'next'}}})
  assert.ok(reads<=31,reads+' reads')
})

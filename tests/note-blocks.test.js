import test from 'node:test'
import assert from 'node:assert/strict'
import {
  indexBlocks,reindex,stored,open,ranges,anchorAt,positionOf,units,diagrams,patchText,
} from '../web/note-blocks.js'

function seeded(seed){
  let a=seed>>>0
  return n=>{
    a=(a+0x6d2b79f5)>>>0
    let t=Math.imul(a^a>>>15,1|a)
    t=(t+Math.imul(t^t>>>7,61|t))^t
    return ((t^t>>>14)>>>0)%n
  }
}
const ENDS=['\n','\r\n','\r']
const PARTS=[
  r=>'word '.repeat(1+r(80)),r=>'word '.repeat(1+r(20)),()=>'',()=>'',()=>'  ',
  ()=>'# Heading',()=>'```',()=>'```js',()=>'```luma-diagram',()=>'~~~~',
  ()=>'| a | b |',()=>'| --- | :-: |',()=>'| 1 | 2 |',()=>'\ud800',()=>'x\udc00 y',()=>'😀é',
  r=>'z'.repeat(150+r(150)),
]
const fragment=r=>{
  let text=''
  for(let i=r(12);i>0;i--) text+=PARTS[r(PARTS.length)](r)+(r(8)?ENDS[r(3)]:'')
  return text
}
const ids=(letter='b')=>{let n=0;return ()=>letter+(++n)}
const piece=(text,block)=>text.slice(block.start,block.start+block.length)
const long=(letter,size=220)=>letter.repeat(size)+'\n\n'
const insidePair=(text,at)=>at>0 && at<text.length && (
  (text[at-1]==='\r' && text[at]==='\n') || /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(at-1,at+1)))

function contiguous(text,index){
  let at=0
  for(const block of index.blocks){
    assert.equal(block.start,at)
    assert.ok(block.length>0)
    assert.ok(!insidePair(text,at))
    at+=block.length
  }
  assert.equal(at,text.length)
  assert.equal(index.length,text.length)
  assert.equal(index.blocks.map(block=>piece(text,block)).join(''),text)
}

test('for 2,000 seeded texts with CRLF, lone CR, lone surrogates, unclosed fences and tables: the joined blocks are the text, unit for unit',()=>{
  const r=seeded(1)
  for(let i=0;i<2000;i++){
    const text=fragment(r)+(r(3)?fragment(r):'')
    contiguous(text,indexBlocks(text,{newId:ids(),revision:1}))
  }
})

test('an edit in one block leaves ID and revision of every other block. Insert, delete, split, join and swap keep the IDs that the contract says',()=>{
  const newId=ids(),A=long('a'),B=long('b',500),C=long('c')
  const before=A+B+C
  const index=indexBlocks(before,{newId,revision:1})
  const marks=next=>next.blocks.map(block=>[block.id,block.revision])
  assert.deepEqual(marks(index),[['b1',1],['b2',1],['b3',1]])
  const after=text=>{
    const next=reindex(index,before,text,{newId:ids('n'),revision:2})
    contiguous(text,next)
    return marks(next)
  }
  assert.deepEqual(after(A+'typed '+B+C),[['b1',1],['b2',2],['b3',1]])
  assert.deepEqual(after(A+B+long('d')+C),[['b1',1],['b2',1],['n1',2],['b3',1]])
  assert.deepEqual(after(A+C),[['b1',1],['b3',1]])
  assert.deepEqual(after(A+B.slice(0,250)+'\n\n'+B.slice(250)+C),[['b1',1],['b2',2],['n1',2],['b3',1]])
  assert.deepEqual(after(A+B.slice(0,-2)+C),[['b1',1],['b2',2]])
  const swapped=after(A+C+B)
  assert.deepEqual(swapped.map(([id])=>id).sort(),['b1','b2','b3'])
  assert.equal(swapped.filter(([,revision])=>revision===2).length,1)
  assert.deepEqual(swapped[0],['b1',1])
})

test('2,000 seeded edits: reindex gives the same as the stored form opened again, and its lengths add up to the text',()=>{
  const r=seeded(2),newId=ids()
  let text='',index=indexBlocks(text,{newId,revision:0})
  for(let i=1;i<=2000;i++){
    const from=r(text.length+1)
    const to=r(4)?Math.min(text.length,from+r(30)):from+r(text.length-from+1)
    const added=r(3)?fragment(r).slice(0,1+r(400)):r(2)?'':'```\n'
    const after=text.length>6000?text.slice(0,r(500)):text.slice(0,from)+added+text.slice(to)
    const next=reindex(index,text,after,{newId,revision:i})
    contiguous(after,next)
    assert.deepEqual(open(after,stored(next)),next,'edit '+i)
    assert.equal(new Set(next.blocks.map(block=>block.id)).size,next.blocks.length,'edit '+i)
    for(const block of next.blocks){
      const old=index.blocks.find(held=>held.id===block.id)
      if(old && block.revision===old.revision) assert.equal(piece(after,block),piece(text,old),'edit '+i)
    }
    text=after
    index=next
  }
})

test('an anchor keeps its place when text comes before it and is null when its block goes. No offset lies in a surrogate pair or a CRLF',()=>{
  const before=long('a')+long('b')+long('c')
  const index=indexBlocks(before,{newId:ids(),revision:1})
  const at=before.indexOf('b')+10
  const anchor=anchorAt(index,at,'after')
  assert.deepEqual(anchor,{block:'b2',offset:10,side:'after'})
  const more=long('d')+before
  assert.equal(positionOf(reindex(index,before,more,{newId:ids(),revision:2}),anchor),at+long('d').length)
  const less=long('a')+long('c')
  assert.equal(positionOf(reindex(index,before,less,{newId:ids(),revision:2}),anchor),null)
  const edge=long('a').length
  assert.equal(anchorAt(index,edge,'before').block,'b1')
  assert.equal(anchorAt(index,edge,'after').block,'b2')

  const text='a😀\r\né\ud800x'
  for(const unit of ['utf16','codepoint','byte']){
    const size=units(text,text.length,'utf16',unit)
    for(let offset=0;offset<=size;offset++){
      const position=units(text,offset,unit,'utf16')
      assert.ok(!insidePair(text,position),unit+' '+offset)
    }
  }
  assert.equal(units(text,2,'utf16','utf16'),1)
  assert.equal(units(text,4,'utf16','utf16'),3)
  assert.equal(units(text,5,'utf16','codepoint'),4)
  assert.equal(units(text,5,'utf16','byte'),7)
  assert.equal(units(text,3,'byte','utf16'),1)
  assert.equal(units(text,text.length,'utf16','byte'),Buffer.byteLength(text))
})

test('append in CR, LF and CRLF, on an empty note and after an unclosed fence. A patch with one bad op changes nothing',()=>{
  const patch=(text,ops)=>patchText(text,indexBlocks(text,{newId:ids(),revision:1}),ops,{diagram:null})
  const append=text=>patch(text,[{op:'append',text:'new'}])
  for(const end of ENDS){
    assert.equal(append('one'+end+'two').text,'one'+end+'two'+end+end+'new')
    assert.equal(append('one'+end+'two'+end).text,'one'+end+'two'+end+end+'new')
    assert.equal(append('one'+end+end).text,'one'+end+end+'new')
  }
  assert.equal(append('a\r\nb\r\nc\nd').text,'a\r\nb\r\nc\nd\r\n\r\nnew')
  assert.equal(append('').text,'new')
  assert.deepEqual(append('text\n```js\ncode'),{ok:false,code:'invalid_input',at:'text'})
  const text='one two'
  const bad=patch(text,[{op:'replace-text',from:'one',to:'one',text:'1'},{op:'replace-text',from:'gone',to:'two',text:'2'}])
  assert.deepEqual(bad,{ok:false,code:'invalid_input',at:'from'})
})

test('a paragraph of 100,000 characters is one block with ranges, and a text with more than 8,192 blocks is not stored',()=>{
  const paragraph='word 😀 '.repeat(12_500)
  assert.equal(paragraph.length,100_000)
  const index=indexBlocks(paragraph,{newId:ids(),revision:1})
  assert.equal(index.blocks.length,1)
  const inner=ranges(paragraph)
  assert.ok(inner.length>1)
  let at=0
  for(const range of inner){
    assert.equal(range.start,at)
    assert.ok(range.length>0 && range.length<=16_384)
    at+=range.length
    assert.ok(at===paragraph.length || paragraph[at-1]===' ')
  }
  assert.equal(at,paragraph.length)
  for(const solid of ['😀'.repeat(40),'x\r\n'.repeat(40)]){
    for(const size of [2,3,7]){
      const cut=ranges(solid,size)
      assert.equal(cut.map(({start,length})=>solid.slice(start,start+length)).join(''),solid)
      assert.ok(cut.every(({start})=>!insidePair(solid,start)))
    }
  }

  const one='```luma-diagram\n```\n'
  const most=indexBlocks(one.repeat(8192),{newId:ids(),revision:1})
  assert.equal(stored(most).length,8192)
  const text=one.repeat(8193)
  const over=indexBlocks(text,{newId:ids(),revision:1})
  assert.equal(over.blocks.length,8193)
  assert.equal(stored(over),null)
  assert.ok(over.blocks.every(block=>block.id==='at-'+block.start))
  const back=reindex(over,text,one.repeat(2),{newId:ids(),revision:2})
  assert.deepEqual(stored(back).map(([id])=>id),['b1','b2'])
})

test('reindex after one key in 480,000 characters stays under 20 ms at the median, printed and not a gate',t=>{
  const paragraph=('word '.repeat(60)+'\n\n')
  const before=paragraph.repeat(Math.ceil(480_000/paragraph.length)).slice(0,480_000)
  const index=indexBlocks(before,{newId:ids(),revision:1})
  const after=before.slice(0,240_000)+'k'+before.slice(240_000)
  const times=[]
  let next
  for(let i=0;i<51;i++){
    const from=performance.now()
    next=reindex(index,before,after,{newId:ids(),revision:2})
    times.push(performance.now()-from)
  }
  contiguous(after,next)
  assert.equal(next.blocks.filter(block=>block.revision===2).length,1)
  t.diagnostic('median reindex: '+times.sort((a,b)=>a-b)[25].toFixed(2)+' ms')
})

test('blocks are fences, diagrams, tables and paragraphs, and a small one joins the text that it touches',()=>{
  const shape=text=>indexBlocks(text,{newId:ids(),revision:1}).blocks.map(block=>[block.kind,piece(text,block),block.lines])
  const code='```js\n'+'x\n'.repeat(120)+'```\n',small='```\ny\n```\n'
  const table='| a | b |\n| - | - |\n',rows='| --- | --- |\n'
  const bigTable='| a | b |\n'+rows+'| 1 | 2 |\n'.repeat(30)
  const drawing='```luma-diagram\ncanvas 960 600\n```\n'
  assert.deepEqual(shape(code),[['code',code,122]])
  assert.deepEqual(shape(bigTable),[['table',bigTable,32]])
  assert.deepEqual(shape(small),[['code',small,3]])
  // A divider needs three hyphens: this is not a table.
  assert.deepEqual(shape(table),[['text',table,2]])
  assert.deepEqual(shape('intro\n'+small+'after'),[['text','intro\n'+small+'after',5]])
  assert.deepEqual(shape(long('a')+small),[['text',long('a')+small,5]])
  assert.deepEqual(shape(long('a')+code),[['text',long('a'),2],['code',code,122]])
  assert.deepEqual(shape('a\n'+drawing+'b'),[['text','a\n',1],['diagram',drawing,3],['text','b',1]])
  assert.deepEqual(shape(small+drawing),[['code',small,3],['diagram',drawing,3]])
  const open_='```js\n# no heading\n\n'+'z'.repeat(300)
  assert.deepEqual(shape(open_),[['code',open_,4]])
  const headed='a'.repeat(200)+'\n# Next\nmore'
  assert.deepEqual(shape(headed).map(([,text])=>text),['a'.repeat(200)+'\n','# Next\nmore'])
})

test('a diagram block is listed under the ID of its block',()=>{
  const drawing='```luma-diagram\ncanvas 960 600\n```\n'
  const text='a\n'+drawing+'b\n'+drawing+'```luma-diagram\nopen'
  const index=indexBlocks(text,{newId:ids(),revision:1})
  assert.deepEqual(diagrams(text,index),[{id:'b2',title:''},{id:'b4',title:''}])
})

test('replace-text takes the one place of from to the first to, and touched names the changed blocks',()=>{
  const text=long('a')+'one two three two four'
  const index=indexBlocks(text,{newId:ids(),revision:1})
  const patch=(from,to,added='X')=>patchText(text,index,[{op:'replace-text',from,to,text:added}],{diagram:null})
  assert.deepEqual(patch('three two','two'),{ok:true,text:long('a')+'one two X four',touched:['b2']})
  assert.deepEqual(patch('two','two'),{ok:false,code:'invalid_input',at:'from'})
  assert.deepEqual(patch('',''),{ok:false,code:'invalid_input',at:'from'})
  assert.deepEqual(patch('three','one'),{ok:false,code:'invalid_input',at:'to'})
  assert.deepEqual(patch('three',''),{ok:false,code:'invalid_input',at:'to'})
})

test('a diagram op goes to the diagram function and is unsupported without one',()=>{
  const text='label',index=indexBlocks(text,{newId:ids(),revision:1}),op={op:'set-label',node:'A',label:'b'}
  assert.deepEqual(patchText(text,index,[op],{diagram:null}),{ok:false,code:'unsupported',at:'op'})
  const diagram=(given,asked)=>({ok:true,text:given+' '+asked.label})
  assert.deepEqual(patchText(text,index,[op],{diagram}),{ok:true,text:'label b',touched:['b1']})
  assert.deepEqual(patchText(text,index,[{op:'other'}],{diagram}),{ok:false,code:'invalid_input',at:'op'})
})

test('a stored form that does not fit the text is not opened',()=>{
  assert.equal(open('abc',[['b1',1,2]]),null)
  assert.equal(open('abc',[['b1',1,4],['b2',1,-1]]),null)
  assert.equal(open('abc',null),null)
})

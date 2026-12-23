import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {pageOf, join} from '../hub/workspace-pages.js'

const row=(id,box,extra={})=>({table:'notes', id, revision:1, n:1, line:'first', box, ...extra})
const size=rows=>Buffer.byteLength(JSON.stringify(rows))
const order=rows=>[...rows].sort((a,b)=>a.table<b.table ? -1 : a.table>b.table ? 1 : a.id<b.id ? -1 : a.id>b.id ? 1 : 0)
const answer=(page,extra={})=>JSON.parse(JSON.stringify({ok:true, line:'first', next:9, keyVersion:1, ...page, ...extra}))
const first={next:9, after:null}

// All pages of one answer over rows that stand still.
function pagesOf(rows,bytes){
  const pages=[]
  let more=first
  do {
    const page=pageOf(rows,{bytes, more})
    assert.ok(size(page.rows)<=bytes, `a page of ${size(page.rows)} bytes over ${bytes}`)
    pages.push(page)
    more=page.more
    assert.ok(pages.length<10000)
  } while(more)
  return pages
}
function joined(pages){
  const joiner=join()
  const results=pages.map(page=>joiner.add(answer(page)))
  assert.ok(results.slice(0,-1).every(result=>result===null))
  return results.at(-1)
}
const midBox=page=>page.more.at>0

test('1,000 notes and one of 480,000 bytes in pages of 500,000 bytes: no page is larger, and joined they are the rows',()=>{
  const rows=Array.from({length:1000},(_,i)=>row('note_'+String(i).padStart(4,'0'),randomBytes(600).toString('base64url'),{n:i+1}))
  rows.splice(500,0,row('note_0499x',randomBytes(480000).toString('base64url'),{n:1001}))
  const pages=pagesOf([...rows].reverse(),500000)
  assert.ok(pages.length>2)
  assert.ok(pages.slice(0,-1).every(midBox))
  assert.ok(pages.slice(0,-1).every(page=>page.more.next===9))
  assert.deepEqual(joined(pages),order(rows))
})

test('a row that changes between two pages, before, at and after the place: the join has the newest or the next feed brings it, and no box is mixed from two revisions',()=>{
  const old=[row('a','a'.repeat(100)), row('b','b'.repeat(900)), row('c','c'.repeat(100))]
  for(const [id,length] of [['a',100],['b',900],['b',700],['b',1200],['b',5],['c',100],['c',900]]){
    const changed=row(id,'N'.repeat(length),{revision:2, n:10})
    const now=old.map(each=>each.id===id ? changed : each)
    const joiner=join()
    let page=pageOf(old,{bytes:500, more:first})
    assert.deepEqual(page.more.after,['notes','b'])
    assert.ok(midBox(page))
    let result=joiner.add(answer(page))
    for(let count=0; page.more; count++){
      assert.ok(count<100)
      page=pageOf(now,{bytes:500, more:page.more})
      assert.ok(size(page.rows)<=500)
      result=joiner.add(answer(page))
    }
    if(id==='a'){
      assert.deepEqual(result,old)
      assert.ok(changed.n>9)
      assert.deepEqual(joined(pagesOf([changed],500)),[changed])
    } else assert.deepEqual(result,now)
  }
})

test('a missing page and a forged more give nothing to commit',()=>{
  const rows=['a','b','c','d','e'].map(id=>row(id,id.repeat(700)))
  const pages=pagesOf(rows,500)
  assert.ok(pages.length>5)
  for(let lost=0; lost<pages.length-1; lost++){
    const joiner=join()
    for(const [index,page] of pages.entries()) if(index!==lost) assert.equal(joiner.add(answer(page)),null,`lost ${lost}`)
  }
  const {more}=pages[1]
  assert.ok(more.at>0)
  const forged=[
    {...more, at:more.at+1}, {...more, at:more.at-1}, {...more, at:0},
    {...more, after:['notes','d']}, {...more, after:['notes','a']}, {...more, after:'odd'}, {...more, after:null},
    {...more, next:10}
  ]
  for(const wrong of forged){
    const joiner=join()
    for(const page of pages.slice(0,2)) assert.equal(joiner.add(answer(page)),null)
    let page={more:wrong}
    for(let count=0; page.more; count++){
      assert.ok(count<100)
      page=pageOf(rows,{bytes:500, more:count ? page.more : wrong})
      assert.equal(joiner.add(answer(page)),null,JSON.stringify(wrong))
    }
  }
  // These two name no place inside the box, so the row begins again and nothing of it is lost.
  for(const wrong of [{...more, at:100000}, {...more, revision:7}]){
    const joiner=join()
    for(const page of pages.slice(0,2)) joiner.add(answer(page))
    let page={more:wrong}, result=null
    for(let count=0; page.more; count++){
      assert.ok(count<100)
      page=pageOf(rows,{bytes:500, more:page.more})
      result=joiner.add(answer(page))
    }
    assert.deepEqual(result,rows)
  }
})

test('every page size gives the rows back, and every page that can ends inside a box',()=>{
  const rows=[
    row('a','a'.repeat(300)), row('b',null,{revision:0}), row('c',null,{revision:0}), row('d','d'),
    row('e','e'.repeat(2)), row('f','f'.repeat(400)), {table:'held', id:'z', revision:0, n:3, line:'first', box:'h'.repeat(50)},
    {table:'media', id:'a', revision:0, n:2, box:null}
  ]
  for(let bytes=200; bytes<=1400; bytes++){
    const pages=pagesOf(rows,bytes)
    assert.deepEqual(joined(pages),order(rows),`bytes ${bytes}`)
    if(bytes>=600) assert.ok(pages.slice(0,-1).every(midBox),`bytes ${bytes}`)
  }
})

test('a run of rows that cannot be cut does not leave a page ending between rows',()=>{
  const rows=[row('a','a'.repeat(200)), row('b',null), row('c',null), row('d','d'.repeat(200))]
  const full=size(rows.slice(0,3))
  for(let bytes=full-5; bytes<full+80; bytes++){
    const pages=pagesOf(rows,bytes)
    assert.ok(pages.slice(0,-1).every(midBox),`bytes ${bytes}`)
    assert.deepEqual(joined(pages),rows)
  }
})

test('no rows are one empty last page, and a row that no page can hold throws',()=>{
  assert.deepEqual(pageOf([],{bytes:100, more:null}),{rows:[], more:null})
  assert.throws(()=>pageOf([row('a',null)],{bytes:20, more:null}))
  assert.throws(()=>pageOf([row('a','a'.repeat(50))],{bytes:20, more:null}))
})

test('a join is dead after its rows, after a change on the way and after a malformed page',()=>{
  const rows=[row('a','a'.repeat(700))]
  const pages=pagesOf(rows,300)
  const done=join()
  for(const page of pages) done.add(answer(page))
  assert.equal(done.add(answer(pageOf(rows,{bytes:5000, more:null}))),null)
  const broken=[
    null, {}, {rows:[null], more:null}, {rows:[], more:pages[0].more},
    answer(pages[1],{line:'second'}), answer(pages[1],{next:10}), answer(pages[1],{keyVersion:2})
  ]
  for(const wrong of broken){
    const joiner=join()
    joiner.add(answer(pages[0]))
    assert.equal(joiner.add(wrong),null)
    for(const page of pages.slice(1)) assert.equal(joiner.add(answer(page)),null)
  }
  assert.equal(join().add(answer(pages[1])),null)
  assert.equal(join().add(answer({rows:[row('b',null), row('a',null)], more:null})),null)
})

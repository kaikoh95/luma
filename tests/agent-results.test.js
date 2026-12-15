import test from 'node:test'
import assert from 'node:assert/strict'
import {resultPage,noteMatches,noteExcerpt} from '../hub/agent-results.js'

test('complete pages fit a provider observation and exhaust an uneven source with no gaps or repeats',()=>{
  const entries=Array.from({length:463},(_,i)=>i+'::'+'\\"₪🍐'.repeat(2+i%40))
  for(const budget of [1250,5200]){
    const all=[]
    let offset
    do{
      const result=resultPage('items',entries,offset,budget)
      assert.ok(result.text.length<=budget)
      const packet=JSON.parse(result.text)
      assert.equal(packet.offset,all.length)
      assert.equal(packet.total,entries.length)
      assert.ok(packet.items.length)
      all.push(...packet.items)
      offset=packet.nextOffset
      if(offset!==undefined) assert.equal(offset,all.length)
    }while(offset!==undefined)
    assert.deepEqual(all,entries)
  }
})

test('search projections only run for this page and reject invalid or stale offsets',()=>{
  const input=Array.from({length:20000},(_,i)=>i)
  let projected=0
  const page=JSON.parse(resultPage('items',input,903,1250,item=>{
    projected++
    return item.toString()+'x'.repeat(600)
  }).text)
  assert.equal(page.total,20000)
  assert.equal(page.nextOffset,904)
  assert.equal(projected,2)
  for(const off of [null,-1,1.3,'0',{},NaN,Infinity,20000,22101])
    assert.throws(()=>resultPage('items',input,off),{status:400})
  assert.throws(()=>resultPage('items',['a'.repeat(1300)]),{status:422})
  assert.deepEqual(JSON.parse(resultPage('items',[]).text),{items:[],total:0,offset:0})
})

test('a literal note match is visible near the end and excerpts are Unicode safe',()=>{
  const fragment='[a|b].*?({^$})/\\'
  const notes=[{text:'Do not return this text'}, {text:'unrelated '+'İ'.repeat(2400)+'🍐'.repeat(231)+fragment+' end'}]
  const hits=Array.from(noteMatches(notes,fragment.toUpperCase()),noteExcerpt)
  assert.equal(hits.length,1)
  assert.ok(hits[0].includes(fragment))
  assert.ok(hits[0].isWellFormed())
  assert.doesNotMatch(hits[0],/unrelated/)
  assert.ok(hits[0].length<=362)
})

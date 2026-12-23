import test from 'node:test'
import assert from 'node:assert/strict'
import {anchorAt,createRows,mountedOf,offsetsOf,wantsMore,windowOf} from '../web/list-window.js'

const items=Array.from({length:20000},(_,i)=>({id:'item-'+i}))
const keys=items.map(item=>item.id)
const heights=new Map(keys.map((key,i)=>[key,20+(i*37)%90]))

test('20,000 items of unequal height: mounted rows never pass those in view + 2 * overscan + 2, and the first request asks for one page',()=>{
  const offsets=offsetsOf(keys,heights,48),total=offsets[keys.length],view=600,overscan=8
  assert.equal(total,keys.reduce((sum,key)=>sum+heights.get(key),0))
  for(let top=0;top<total;top+=997){
    const range=windowOf(offsets,top,view,overscan)
    let inView=0
    for(let i=0;i<keys.length;i++) if(offsets[i+1]>top && offsets[i]<top+view) inView++
    assert.equal(range.last-range.first+1,inView)
    const rows=mountedOf(range,keys.length,[0,keys.length-1])
    assert.ok(rows.length<=inView+2*overscan+2)
    assert.deepEqual(rows,[...new Set(rows)].sort((a,b)=>a-b))
    assert.ok(rows.includes(0) && rows.includes(keys.length-1))
    for(let i=range.first;i<=range.last;i++) assert.ok(rows.includes(i))
  }
  assert.deepEqual(mountedOf(windowOf(offsetsOf([],heights,48),0,view,overscan),0,[-1]),[])
  // One page is enough while overscan rows are left below the view.
  assert.equal(wantsMore({last:12},50,overscan),false)
  assert.equal(wantsMore({last:42},50,overscan),true)
})

test('the row at the top of the view is named with how far it is scrolled',()=>{
  const offsets=offsetsOf(['a','b','c'],new Map([['b',100]]),40)
  assert.deepEqual(offsets,[0,40,140,180])
  assert.deepEqual(anchorAt(offsets,0),{index:0,offset:0})
  assert.deepEqual(anchorAt(offsets,139),{index:1,offset:99})
  assert.deepEqual(anchorAt(offsets,140),{index:2,offset:0})
})

test('remove(key) leaves no row and no held copy',()=>{
  const rows=createRows(item=>item.id)
  rows.add([{id:'a'},{id:'b',secret:true}])
  rows.add([{id:'b',secret:true},{id:'c'}])
  assert.deepEqual(rows.keys,['a','b','c'])
  rows.remove('b')
  assert.deepEqual(rows.keys,['a','c'])
  assert.deepEqual(rows.keys.map(key=>rows.get(key)),[{id:'a'},{id:'c'}])
  assert.equal(rows.get('b'),undefined)
  assert.equal(rows.index('b'),-1)
  assert.equal(rows.index('c'),1)
  rows.remove('missing')
  assert.equal(rows.size,2)
})

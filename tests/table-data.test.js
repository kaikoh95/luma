import test from 'node:test'
import assert from 'node:assert/strict'
import {parseTable,tableView,columnSummary} from '../web/table-data.js'
import {usageReport} from '../web/usage-report.js'

const csv=text=>parseTable('rows.CSV',text)
const json=text=>parseTable('rows.Json',text)

test('CSV preserves quoted commas, escaped quotes, embedded lines, blank cells and literal expressions',()=>{
  const text='\uFEFF"Name, ID",Note,Total\r\n"A ""1""","a\r\nb",42\r=2+2,<b>x</b>,\r\n,,\r\n'
  assert.deepEqual(csv(text),{columns:['Name, ID','Note','Total'],
    rows:[['A "1"','a\nb','42'],['=2+2','<b>x</b>',''],['','','']]})
  assert.deepEqual(csv('label\n""\n\nend'),{columns:['label'],rows:[[''],[''],['end']]})
  assert.deepEqual(csv('a,b\n'),{columns:['a','b'],rows:[]})
})

test('flat JSON uses matching first-row column order, preserves scalar text and ignores literal colons',()=>{
  const records=[{'a:b':'He said "x:y"\\',n:-10,ok:true},{ok:false,n:null,'a:b':'Café 🍊'}]
  assert.deepEqual(json('\uFEFF'+JSON.stringify(records)),{columns:['a:b','n','ok'],
    rows:[['He said "x:y"\\','-10','true'],['Café 🍊','','false']]})
  assert.deepEqual(columnSummary(json(JSON.stringify(records)),[0,1],1),{count:1,missing:1,sum:-10,min:-10,max:-10})
})

test('non-table text, invalid controls, ambiguous rows, duplicate keys and nested values fall back to original',()=>{
  for(const name of ['raw.txt','raw.csv.old','csv',null]) assert.equal(parseTable(name,'x\n1'),null)
  for(const text of [null,1,'','\n','a,b\n1','a\n1,2','a\n"x','a\nx"','a\n""x','a\n"1" ',
    'a,,b','a, \t','a,a','a,"a"','a\n\u0000','a\n\u202e','x\n\ud800','a'.repeat(97),'prototype','constructor','__proto__']){
    assert.equal(csv(text),null,JSON.stringify(text))
  }
  for(const text of ['','[]','{}','[{}]','[[]]','[null]','["a"]','[{"a":1},]','[{"a":1},{"b":2}]',
    '[{"a":1},{"a":1,"b":2}]','[{"x":[1]}]','[{"x":{}}]','[{"x":1e999}]','[{"x":"\\udc00"}]',
    '[{"x":"\\u0000"}]','[{" ":0}]','[{"__proto__":0}]','[{"x":0,"x":1}]','[{"x":1},{"x":2,"\\u0078":3}]']){
    assert.equal(json(text),null,text)
  }
})

test('bounds count UTF-8 bytes before stripping a BOM and apply to both formats',()=>{
  const limit='a\n'+'é'.repeat(32767)
  assert.equal(csv(limit).rows[0][0].length,32767)
  assert.equal(csv('\uFEFF'+limit),null)
  assert.equal(csv(limit+'!'),null)
  assert.equal(json(JSON.stringify([{id:'🌱'.repeat(16384)}])),null)
  const names=Array.from({length:64},(_,i)=>'c'+i)
  const source=names.join(',')+'\n'+(','.repeat(63)+'\n').repeat(1000)
  assert.equal(csv(source).rows.length,1000)
  assert.equal(csv('a\n'+'1\n'.repeat(1001)),null)
  assert.equal(csv(names.join(',')+',extra'),null)
  const record=Object.fromEntries(names.map(n=>[n,null]))
  assert.equal(json(JSON.stringify([record])).columns.length,64)
  assert.equal(json(JSON.stringify([{...record,extra:0}])),null)
  assert.equal(json(JSON.stringify(Array(1000).fill({v:0}))).rows.length,1000)
  assert.equal(json(JSON.stringify(Array(1001).fill({v:0}))),null)
})

test('views return original indices with accent-insensitive literal search and stable blank-last sorts',()=>{
  const table=csv('Name,Amount\nCafé,10\nCafe,2\nCafè,\nCafe\u0301,+2e0\nX,-1\n, \n.*,.5')
  const original=structuredClone(table)
  assert.deepEqual(tableView(table),[0,1,2,3,4,5,6])
  assert.deepEqual(tableView(table,{query:'CAFÉ',column:1}),[1,3,0,2])
  assert.deepEqual(tableView(table,{column:1}),[4,6,1,3,0,2,5])
  assert.deepEqual(tableView(table,{column:1,descending:true}),[0,1,3,6,4,2,5])
  assert.deepEqual(tableView(table,{query:'e0'}),[3])
  assert.deepEqual(tableView(table,{query:'.*'}),[6])
  assert.deepEqual(tableView(table,{query:'Name'}),[])
  assert.deepEqual(table,original)
  const labels=csv('label\nb\nA\nb\n""\n ')
  assert.deepEqual(tableView(labels,{column:0}),[1,0,2,3,4])
  assert.deepEqual(tableView(labels,{column:0,descending:true}),[0,2,1,3,4])
})

test('summary uses visible numeric cells only, preserving missing values and refusing mixed data',()=>{
  const table=csv('group,value\nA,-2\nB,text\nA,0\nA,+1.5e1\nA, \nA,')
  const indices=tableView(table,{query:'A'})
  assert.deepEqual(columnSummary(table,indices,1),{count:3,missing:2,min:-2,max:15,sum:13})
  for(const subset of [tableView(table),[4,5],[],[-1],[6]]) assert.equal(columnSummary(table,subset,1),null)
  assert.equal(columnSummary(table,[0],2),null)
  for(const v of ['NaN','Infinity','-Infinity','1e9999','0xff','2x','=1+1',' 2 ']){
    assert.equal(columnSummary(csv('value\n'+v),[0],0),null)
  }
})

test('unsafe integers fall back to JSON text and remain exact labels in CSV or quoted JSON',()=>{
  const id='9007199254740993'
  assert.equal(json('[{"id":1},{"id":'+id+'}]'),null)
  assert.equal(json('[{"id":-'+id+'}]'),null)
  for(const table of [json('[{"id":"'+id+'"}]'),csv('id\n'+id)]){
    assert.deepEqual(table.rows,[[id]])
    assert.equal(columnSummary(table,[0],0),null)
  }
  assert.equal(columnSummary(json('[{"id":9007199254740991}]'),[0],0).sum,Number.MAX_SAFE_INTEGER)
})

test('numeric summaries avoid cumulative decimal errors, cancellation loss and unsafe totals',()=>{
  const sum=values=>{
    const table=csv('value\n'+values.join('\n'))
    return columnSummary(table,tableView(table),0)?.sum
  }
  assert.equal(sum([0.1,0.2]),0.3)
  assert.equal(sum([1e15,0.01,-1e15]),0.01)
  assert.equal(sum([Number.MAX_SAFE_INTEGER,2]),undefined)
  assert.equal(sum([5e-324]),Number.MIN_VALUE)
  assert.equal(sum([1e308,1e308]),undefined)
})

test('saved usage CSV preserves untracked and unknown costs separately from zero-cost days',()=>{
  const {name,text}=usageReport({today:'2024-03-01',since:'2024-02-27',days:[
    {date:'2024-02-27',calls:1,external:1,cost:0.1},
    {date:'2024-02-29',calls:1,external:1},
    {date:'2024-03-01',calls:1,external:1,cost:0.2}
  ]},7)
  const table=parseTable(name,text)
  const column=table.columns.indexOf('known_usd')
  const indices=tableView(table,{column})
  assert.deepEqual(indices,[4,3,6,0,1,2,5])
  assert.deepEqual(columnSummary(table,indices,column),{count:3,missing:4,min:0,max:0.2,sum:0.3})
  assert.deepEqual(tableView(table,{query:'unknown'}),[5])
  assert.deepEqual(tableView(table,{query:'untracked'}),[0,1,2])
  assert.deepEqual(tableView(table,{query:'tracked',exact:true}),[3,4,5,6])
  assert.deepEqual(tableView(table,{query:'track',exact:true}),[])
})

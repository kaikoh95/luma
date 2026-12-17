import assert from 'node:assert/strict'
import {test} from 'node:test'
import {parseDiagram,encodeDiagram} from '../web/diagram.js'

const block=rows=>['```luma-diagram','canvas 960 600',...rows,'```'].join('\n')

test('ordinary diagram source preserves original drawings and constellation labels and bends',()=>{
  const legacy=['A box 60 40 180 80 "Start"','B oval 450 100 160 100 "End"',
    'C arrow A -> B "Next"','D line A -- 70,400 "Label"']
  const entities=['human','luma','machine','phase','result','circle'].map((kind,i)=>
    'N'+i+' '+kind+' '+(i*150)+' 200 120 120 '+(kind==='machine'?'linux ':'')+'"Step '+i+'"')
  const extended=[...legacy,...entities,'E arrow A -> N2 via 100,120 "Check"','F line N3 -- 480,40 via 270,0 ""']
  for(const rows of [legacy,extended]){
    const source=block(rows)
    assert.equal(encodeDiagram(parseDiagram(source)),source)
  }
  const shapes=parseDiagram(block(extended))
  assert.equal(shapes.find(o=>o.id==='N2').platform,'linux')
  assert.deepEqual(shapes.find(o=>o.id==='E').via,[100,120])
})

test('machine metadata, circle bounds, connected ends and bend points are validated',()=>{
  for(const row of [
    'B machine 0 0 80 60 unknown "Name"','B human 0 0 80 60 linux "Person"',
    'B circle 0 0 60 61 ""','B arrow A -> Z via 1,1 ""','B arrow A -> 2,2 via A ""',
    'B arrow A -> 2,2 via 961,0 ""','B arrow A -> 2,2 via 960,601 ""','B line A -- 2,2 via 1,1 via 3,3 ""'
  ]) assert.equal(parseDiagram(block(['A box 0 0 50 50 ""',row])),null,row)
})

test('all entities, shapes and connectors round-trip optional instructions independently of labels',()=>{
  const label='Ask "why" instructions "no" \\'
  const instructions='Review "C:\\drafts\\1" first.\nThen share <draft>.\n\\n instructions "test" 🦦'
  const rows=['human','luma','machine','phase','result','box','oval','circle','diamond','text'].map((kind,i)=>
    'A'+i+' '+kind+' '+(i*90)+' 40 80 80'+(kind==='machine'?' macos':''))
  rows.push('B arrow A2 -> A3 via 260,170','C line A1 -- 220,320')
  const source=block([...rows.map(row=>row+' '+JSON.stringify(label)+' instructions '+JSON.stringify(instructions)),
    'D text 120 320 90 60 '+JSON.stringify(label)])
  const shapes=parseDiagram(source)
  assert.equal(shapes.length,rows.length+1)
  for(const o of shapes.slice(0,-1)){
    assert.equal(o.label,label)
    assert.equal(o.instructions,instructions)
  }
  assert.equal(shapes.at(-1).instructions,undefined)
  assert.equal(encodeDiagram(shapes),source)
})

test('instructions reject invalid JSON, unsafe controls, extra fields and oversized content',()=>{
  const row='A box 0 0 50 50 "" instructions '
  const exact=block([row+JSON.stringify('x'.repeat(400))])
  assert.equal(encodeDiagram(parseDiagram(exact)),exact)
  for(const suffix of ['','{}','null','17','"bad\\z"','"unfinished','"yes" instructions "again"','"yes" "again"',
    '"\\u0000"','"\\u2066"','"\\u202e"','"\\r"','"\\ud800"',JSON.stringify('x'.repeat(401))]){
    assert.equal(parseDiagram(block([row+suffix])),null,suffix)
  }
  const huge=block(Array.from({length:20},(_,i)=>'A'+i+' box 0 0 50 50 "" instructions '+JSON.stringify('x'.repeat(400))))
  assert.equal(parseDiagram(huge),null)
})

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

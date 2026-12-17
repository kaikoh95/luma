import test from 'node:test'
import assert from 'node:assert/strict'
import {diagramDocument} from '../web/diagram-export.js'
import {parseDiagram,encodeDiagram} from '../web/diagram.js'

test('standalone diagrams describe directions, unbound points, notes and layout without assuming a workflow',()=>{
  const drawing=[
    {id:'D',kind:'arrow',a:'B',b:'A',via:[103,156],label:'Review',instructions:'Wait for approval'},
    {id:'A',kind:'human',label:'Reviewer',x:100,y:10,w:80,h:60,instructions:'Read\n"Review"'},
    {id:'B',kind:'machine',platform:'linux',label:'Studio',x:250,y:110,w:60,h:90},
    {id:'F',kind:'line',a:[10,10],b:'B',label:'Desk'}
  ]
  const doc=diagramDocument({kind:'diagram',shapes:parseDiagram(encodeDiagram(drawing))})
  assert.equal(doc.version,1)
  assert.equal(doc.steps,undefined)
  assert.equal(doc.nodes[0].instructions,drawing[1].instructions)
  assert.equal(doc.nodes[1].platform,'linux')
  assert.deepEqual(doc.edges,[
    {id:'D',kind:'arrow',directed:true,from:'B',to:'A',bend:{x:103,y:156},label:'Review',instructions:'Wait for approval'},
    {id:'F',kind:'line',directed:false,from:{x:10,y:10},to:'B',label:'Desk',instructions:''}
  ])
})

test('workflow export follows the compiled steps and isolates draft data and device details',()=>{
  const kinds=['human','luma','machine','diamond','human','phase','result']
  const nodes=kinds.map((kind,i)=>({id:'node'+i,kind,x:i*180,y:0,text:''}))
  const edges=nodes.slice(1).map((n,i)=>({id:'link'+i,from:nodes[i].id,to:n.id,label:''}))
  Object.assign(nodes[2],{text:'Work',machineId:'abc',instructions:'Compare with last month.',
    choice:{id:'research',model:'my model',effort:'high',permission:'read'}})
  Object.assign(nodes[3],{text:'Review',instructions:'Check totals.'})
  nodes[4].instructions='Which region?'
  nodes[5].text='Make a chart.'
  edges[2].instructions='Use the data file.'
  edges.push({id:'note',from:'node0',to:'node6',kind:'line',label:'Draft',instructions:'Decoration'})
  const graph={nodes:nodes.toReversed(),edges:edges.toReversed()}
  const doc=diagramDocument({kind:'workflow',graph,name:'Sales',brief:'Prepare a report.',
    devices:[{id:'abc',name:'Studio',account:'excluded',providers:['unselected']}]})
  assert.deepEqual(doc.route,nodes.map(n=>n.id))
  assert.equal(doc.sharedInstructions,'Prepare a report.')
  assert.equal(doc.steps.length,3)
  assert.deepEqual(doc.steps[0],{order:1,node:'node3',action:'run task',
    target:{kind:'machine',name:'Studio',node:'node2'},
    settings:{provider:'research',model:'my model',effort:'high',permissions:'read'},
    machineInstructions:nodes[2].instructions,handoffs:[edges[2].instructions],task:'Check totals.'})
  assert.equal(doc.steps[1].action,'ask human')
  assert.equal(doc.steps[1].settings,undefined)
  assert.equal(doc.steps[2].node,'node5')
  assert.equal(doc.edges[0].handoff,false)
  assert.doesNotMatch(JSON.stringify(doc),/excluded|unselected|abc/)
  graph.edges.pop()
  const draft=diagramDocument({kind:'workflow',graph})
  assert.equal(draft.draft,true)
  assert.ok(draft.issue)
  assert.equal(draft.route,undefined)
  assert.deepEqual(draft.steps,[])
  assert.equal(draft.nodes.length,nodes.length)
})

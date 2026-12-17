import assert from 'node:assert/strict'
import {test} from 'node:test'
import {workflowDrawing,workflowPreview} from '../hub/workflow-drawing.js'
import {workflowPlan} from '../web/workflow-plan.js'
import {parseDiagram} from '../web/diagram.js'

const phase={kind:'phase',text:'Check the figures.'}

test('the opening and closing arrows keep their own labels and instructions',()=>{
  const graph=workflowDrawing([{...phase,label:'Review',handoff:'Use the latest report.'}],[],{
    humanInstructions:'Which team?',lumaInstructions:'Find the report.',resultInstructions:'Summarize.',
    lumaLabel:'Team',lumaHandoff:'Use the exact team name.',
    resultLabel:'Summary',resultHandoff:'Use plain language.'
  })
  const expected=[
    ['N0','N1','Team','Use the exact team name.'],
    ['N1','N2','Review','Use the latest report.'],
    ['N2','N3','Summary','Use plain language.']
  ]
  assert.deepEqual(graph.edges.map(e=>[e.from,e.to,e.label,e.instructions]),expected)
  const preview=parseDiagram(workflowPreview(graph))
  assert.deepEqual(preview.filter(o=>o.kind==='arrow').map(e=>[e.a,e.b,e.label,e.instructions]),expected)
  const {steps}=workflowPlan(graph)
  assert.deepEqual(steps.map(s=>s.text),['Which team?','Find the report.',phase.text,'Summarize.'])
  assert.deepEqual(steps.map(s=>s.labels),[[],...expected.map(e=>e.slice(2))])
})

test('arrows into empty routing nodes or an empty Result reach the working phase once',()=>{
  const graph=workflowDrawing([phase],[],{lumaHandoff:'Check dates.',resultHandoff:'Include citations.'})
  assert.deepEqual(workflowPlan(graph).steps.map(s=>s.labels),[['Check dates.','Include citations.']])
  assert.deepEqual(workflowPlan(workflowDrawing([phase],[])).steps[0].labels,[])
})

test('all generated arrow fields share validation and length limits',()=>{
  for(const key of ['lumaLabel','lumaHandoff','resultLabel','resultHandoff']){
    const max=key.endsWith('Label')?80:400
    assert.doesNotThrow(()=>workflowDrawing([phase],[],{[key]:'a'.repeat(max)}))
    for(const value of ['a'.repeat(max+1),false,'Ask for a password.'])
      assert.throws(()=>workflowDrawing([phase],[],{[key]:value}),{status:400})
  }
})

test('formatting is normalized for the preview only and multiline instructions are readable',()=>{
  const details='First\tpoint\r\nSecond\rThird'
  const graph=workflowDrawing([{...phase,instructions:details,handoff:details}],[])
  const preview=parseDiagram(workflowPreview(graph))
  for(const id of ['N2','E2'])
    assert.equal(preview.find(o=>o.id===id).instructions,'First point\nSecond\nThird')
  assert.equal(graph.nodes[2].instructions,details)
  assert.equal(graph.edges[1].instructions,details)
})

test('maximum-size workflows shorten preview text without dropping objects or altering the saved graph',()=>{
  const label='🌐'.repeat(40),instructions='"\\'.repeat(200)
  const steps=Array.from({length:29},()=>({kind:'circle',text:label,label,instructions,handoff:instructions}))
  const graph=workflowDrawing(steps,[],{
    humanInstructions:instructions,lumaInstructions:instructions,resultInstructions:instructions,
    lumaLabel:label,lumaHandoff:instructions,resultLabel:label,resultHandoff:instructions
  })
  const saved=structuredClone(graph)
  const preview=parseDiagram(workflowPreview(graph))
  assert.equal(preview.length,63)
  assert.deepEqual(preview.map(o=>o.id),[...graph.nodes,...graph.edges].map(o=>o.id))
  assert(preview.every(o=>o.instructions.endsWith('…') && o.label.isWellFormed()))
  assert.deepEqual(graph,saved)
})

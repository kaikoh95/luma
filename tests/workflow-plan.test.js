import assert from 'node:assert/strict'
import {test} from 'node:test'
import {workflowPlan,workflowStep,workflowTarget} from '../web/workflow-plan.js'

const node=(id,kind,text='',extra={})=>({id,kind,text,x:0,y:0,...extra})
const machine=(id,extra)=>node(id,'machine','Computer '+id,{machineId:'device-'+id,...extra})
const arrow=(from,to,extra)=>({id:from+'-'+to,from,to,label:'',...extra})
const path=(...ids)=>ids.slice(1).map((to,i)=>arrow(ids[i],to))
function graph(...work){
  const nodes=[node('start','human'),node('route','luma'),...work,node('end','result')]
  return {nodes,edges:path(...nodes.map(n=>n.id))}
}

test('each instructed shape can be the only task on a machine, with a separate label for readers',()=>{
  for(const kind of ['rectangle','diamond','ellipse','circle','text']){
    const task=node('task',kind,'For readers only',{instructions:' Compare the reports.\nList differences. '})
    const drawing=graph(machine('a'),task)
    const {steps,graph:saved}=workflowPlan(drawing)
    assert.equal(workflowStep(task),true)
    assert.deepEqual(saved,drawing)
    assert.equal(steps.length,1)
    assert.equal(steps[0].id,'task')
    assert.equal(steps[0].machine,'device-a')
    assert.equal(steps[0].text,'Compare the reports.\nList differences.')
    assert.equal(workflowTarget(saved,'task').id,'a')
  }
})

test('instruction-only phases and directed handoffs survive reordering, with each handoff used once',()=>{
  const drawing=graph(machine('a'),node('p','phase','',{instructions:'Draft a summary.'}),
    node('q','phase','Proofread.',{instructions:'Check numbers.'}))
  const handoffs=[['Begin','Use the brief.'],['','Work locally.'],['Draft','Limit to one page.'],
    ['Review','Keep the citations.'],['Return','Use plain text.']]
  drawing.edges.forEach((edge,i)=>{[edge.label,edge.instructions]=handoffs[i]})
  drawing.nodes.reverse()
  drawing.edges.reverse()
  const {route,steps,graph:saved}=workflowPlan(drawing)
  assert.deepEqual(route.map(n=>n.id),['start','route','a','p','q','end'])
  assert.deepEqual(steps.map(s=>[s.id,s.index,s.text]),[['p',3,'Draft a summary.'],['q',4,'Proofread.\nCheck numbers.']])
  assert.deepEqual(steps[0].labels,['Begin','Use the brief.','Work locally.','Draft','Limit to one page.'])
  assert.deepEqual(steps[1].labels,['Review','Keep the citations.','Return','Use plain text.'])
  assert.deepEqual(workflowPlan(saved).steps,steps)
  assert.throws(()=>workflowPlan(graph(node('empty','phase',' ',{instructions:' \n '}))),/describe what it should do/)
})

test('machine defaults follow arrows, with per-step overrides and resets at a new machine, Luma and Result',()=>{
  const choice={id:'desktop',model:'one',effort:'high',permission:'read-only'}
  const override={id:'other',model:'two',effort:'low',permission:'review'}
  const drawing=graph(
    machine('a',{instructions:'Keep local.',choice}),
    node('p','phase','Draft.'),
    node('task','diamond','Review',{instructions:'Check.',choice:override}),
    node('ask','human','Which version?'),
    node('q','phase','Revise.'),
    machine('b'),
    node('r','phase','Format.',{choice:override}),
    node('s','phase','Save.'),
    machine('c',{instructions:'Only summarize.',choice}),
    node('t','phase','Summarize.'),
    node('back','luma','',{choice:override}),
    node('u','phase','Compare.'))
  drawing.nodes.at(-1).instructions='Report.'
  const {steps,machines}=workflowPlan(drawing)
  assert.deepEqual(machines,['device-a','device-b','device-c'])
  assert.deepEqual(steps.filter(s=>s.kind!=='human').map(s=>[s.id,s.machine,s.machineInstructions,s.choice]),[
    ['p','device-a','Keep local.',choice],['task','device-a','Keep local.',override],
    ['q','device-a','Keep local.',choice],['r','device-b',undefined,override],['s','device-b',undefined,undefined],
    ['t','device-c','Only summarize.',choice],['u',undefined,undefined,override],['end',undefined,undefined,undefined]
  ])
  assert.equal(steps.find(s=>s.id==='ask').machineInstructions,undefined)
  assert.equal(workflowTarget(drawing,'q').id,'a')
  assert.equal(workflowTarget(drawing,'u').id,'back')
})

test('explicit opening, Luma and Result instructions run in place without inheriting machine settings',()=>{
  const drawing=graph(machine('a',{instructions:'Local files only.',choice:{id:'local'}}),node('p','phase','Review.'))
  const [human,luma,,,result]=drawing.nodes
  human.instructions='Choose a topic.'
  luma.instructions='Plan the review.'
  result.instructions='Write a summary.'
  drawing.edges.at(-1).instructions='Cite the outline.'
  const {steps}=workflowPlan(drawing)
  assert.deepEqual(steps.map(s=>s.text),['Choose a topic.','Plan the review.','Review.','Write a summary.'])
  const summary=steps.at(-1)
  assert.deepEqual(summary.labels,['Cite the outline.'])
  assert.deepEqual(steps.at(-2).labels,[])
  assert.equal(summary.machine,undefined)
  assert.equal(summary.machineInstructions,undefined)
  assert.equal(summary.choice,undefined)
  result.choice={id:'writer',model:'brief',effort:'low',permission:'review'}
  assert.deepEqual(workflowPlan(drawing).steps.at(-1).choice,result.choice)
})

test('reversing handoffs changes the target and order without moving the nodes',()=>{
  const drawing=graph(machine('a'),node('p','phase','First.'),machine('b'),node('q','phase','Second.'))
  const targets=()=>workflowPlan(drawing).steps.map(s=>[s.id,s.machine])
  assert.deepEqual(targets(),[['p','device-a'],['q','device-b']])
  drawing.edges=path('start','route','b','p','a','q','end')
  assert.deepEqual(targets(),[['p','device-b'],['q','device-a']])
  assert.equal(workflowTarget(drawing,'p').id,'b')
  drawing.edges=path('start','route','a','q','b','p','end')
  assert.deepEqual(targets(),[['q','device-a'],['p','device-b']])
})

test('plain lines and annotations are preserved for readers and excluded from execution',()=>{
  const drawing=graph(machine('a'),node('p','phase','Write.'))
  const expected=workflowPlan(drawing)
  const note=node('note','text','Read this later.')
  drawing.nodes.push(note)
  drawing.edges.push(arrow('end','p',{kind:'line',label:'Backward',instructions:'Drawing only.'}),
    arrow('p','note',{instructions:'Caption.'}),arrow('note','p',{label:'Aside'}))
  const {graph:saved,steps,route}=workflowPlan(drawing)
  assert.equal(workflowStep(note),false)
  assert.deepEqual(saved,drawing)
  assert.deepEqual(steps,expected.steps)
  assert.deepEqual(route,expected.route)
  assert.equal(workflowTarget(drawing,'p').id,'a')
  note.choice={id:'desktop'}
  assert.throws(()=>workflowPlan(drawing),/AI settings/)
})

test('instruction validation applies to nodes and connectors, including non-executable lines',()=>{
  for(const value of [null,22,{},['task'],'x'.repeat(401),'bad\0data','\ud800']){
    const drawing=graph(node('p','phase','Review.'))
    drawing.nodes[2].instructions=value
    assert.throws(()=>workflowPlan(drawing),/400 characters of instructions/)
    delete drawing.nodes[2].instructions
    drawing.edges[1].instructions=value
    assert.throws(()=>workflowPlan(drawing),/400 characters of instructions/)
    drawing.edges[1].kind='line'
    assert.throws(()=>workflowPlan(drawing),/400 characters of instructions/)
  }
  const max='x'.repeat(400)
  const drawing=graph(node('p','phase','',{instructions:max}))
  drawing.edges[1].instructions=max
  assert.deepEqual(workflowPlan(drawing).graph,drawing)
})

test('branches, merges, loops and disconnected instructed shapes cannot run',()=>{
  const drawing=graph(node('p','phase','Review.'))
  const extra=(...more)=>({...drawing,edges:[...drawing.edges,...more]})
  assert.throws(()=>workflowPlan(extra(arrow('route','end'))),/Branches/)
  assert.throws(()=>workflowPlan(extra(arrow('end','p'))),/Branches/)
  drawing.nodes.push(node('a','circle','',{instructions:'Analyze.'}))
  assert.throws(()=>workflowPlan(drawing),/Connect each shape/)
  assert.throws(()=>workflowPlan(extra(arrow('p','a',{kind:'line'}),arrow('a','end',{kind:'line'}))),/Connect each shape/)
  drawing.nodes.push(node('b','rectangle','',{instructions:'Summarize.'}))
  const loop=extra(arrow('a','b'),arrow('b','a'))
  assert.throws(()=>workflowPlan(loop),/loops/)
  assert.equal(workflowTarget(loop,'a'),undefined)
})

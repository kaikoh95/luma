import assert from 'node:assert/strict'
import {test} from 'node:test'
import {definitionOf,drawnFrom} from '../hub/workflow-definition.js'
import {sha} from '../hub/engine-identity.js'
import {workflowPlan} from '../web/workflow-plan.js'
import {drawings,node,machine,arrow,graph} from './simulator/workflow-corpus.js'

const define=(drawn,prompt='')=>definitionOf({id:'auto',revision:3,name:'Weekly',mode:'drawn',prompt,drawn})
const body=(drawn,prompt)=>{
  const result=define(drawn,prompt)
  assert.equal(result.ok,true,result.say)
  return result.body
}
const work=b=>b.nodes.filter(n=>n.kind==='step' || n.kind==='human')

test('for each drawing of the table: kind, text, labels, machine, provider, model, effort, mode and machine instructions of each step are those of workflowPlan, in its order, compared field by field',()=>{
  for(const {name,prompt,drawn} of drawings){
    const {steps,route}=workflowPlan(drawn)
    const made=body(drawn,prompt)
    const got=work(made)
    assert.deepEqual(got.map(n=>n.id),steps.map(s=>s.id),name)
    for(const [i,step] of steps.entries()){
      const n=got[i],where=name+', '+step.id
      // A key that workflowPlan gains and the definition does not name fails here by its name.
      assert.deepEqual(Object.keys(step).filter(k=>!['kind','id','index','machine','text','labels','choice','machineInstructions'].includes(k)),[],where)
      assert.deepEqual(Object.keys(step.choice||{}).filter(k=>!['id','model','effort','permission'].includes(k)),[],where)
      const human=step.kind==='human'
      assert.equal(n.kind,human?'human':'step',where+' kind')
      assert.equal(n.instructions,[...step.labels,step.text].join('\n'),where+' text and labels')
      assert.equal(n.place,step.index,where+' place')
      assert.deepEqual(n.needs,i?[steps[i-1].id]:[],where+' needs')
      const want=human?{machine:null,provider:null,model:null,effort:null,mode:null,machineText:null}:{
        machine:step.machine||'mac',provider:step.choice?.id||null,model:step.choice?.model||null,
        effort:step.choice?.effort||null,mode:step.choice?.permission||null,machineText:step.machineInstructions||null}
      want.device=null // the engine moves a phone there before a run (Contract 5.18, 1)
      for(const [key,value] of Object.entries(want)) assert.equal(n[key],value,where+' '+key)
      if(human) assert.equal(n.title,Array.from(step.text).slice(0,80).join(''),where+' title')
    }
    const end=drawn.nodes.find(n=>n.kind==='result').id+'-end'
    assert.deepEqual(made.arrows,[...steps.map(s=>s.id),end].slice(1).map((to,i)=>({from:steps[i].id,to})),name)
    assert.equal(made.nodes.filter(n=>n.kind==='result').map(n=>n.id).join(),end,name)
    assert.deepEqual(made.nodes.filter(n=>n.kind==='shape').map(n=>[n.id,n.title]),
      drawn.nodes.filter(n=>!steps.some(s=>s.id===n.id)).map(n=>[n.id,n.text]),name)
    assert.deepEqual(made.lines,drawn.edges.filter(e=>e.kind==='line'),name)
    assert.deepEqual(made.route,route.map(({id,kind})=>({id,kind})),name)
    assert.equal(made.shared,prompt||null,name)
    assert.deepEqual([made.id,made.revision,made.mode,made.layout,made.was],['auto',3,'drawn',{},null],name)
  }
})

test('the table has every kind of node with and without text, both edge kinds, trailing labels, two machine nodes, a first question of a person, a phone, and text in the result',()=>{
  const nodes=drawings.flatMap(d=>d.drawn.nodes),edges=drawings.flatMap(d=>d.drawn.edges)
  const said=n=>!!(n.text.trim() || n.instructions?.trim())
  // A machine node always has its name, so it has no form without text.
  for(const kind of ['human','luma','phase','result','text','rectangle','diamond','ellipse','circle']){
    assert(nodes.some(n=>n.kind===kind && said(n)),kind+' with text')
    if(kind!=='phase') assert(nodes.some(n=>n.kind===kind && !said(n)),kind+' without text')
  }
  assert(nodes.some(n=>n.kind==='phase' && !n.text) && nodes.some(n=>n.kind==='phase' && !n.instructions))
  assert(edges.some(e=>e.kind==='line') && edges.some(e=>!e.kind))
  assert(drawings.some(d=>workflowPlan(d.drawn).steps.at(-1).labels.includes('Summary') && !d.drawn.nodes.find(n=>n.kind==='result').text))
  assert(drawings.some(d=>d.drawn.nodes.filter(n=>n.kind==='machine').length>1))
  assert(drawings.some(d=>workflowPlan(d.drawn).steps[0].kind==='human'))
  assert(nodes.some(n=>n.machineId==='device-phone'))
  assert(nodes.some(n=>n.kind==='result' && said(n)))
})

test('a fork, a join, a loop, a detached step, no result: refused with the node IDs and the sentence of today',()=>{
  const base=()=>graph([machine('a'),node('p','phase','One.'),node('q','phase','Two.')])
  const refused=(change,at,label)=>{
    const drawn=base()
    change(drawn)
    let say
    try{workflowPlan(drawn)}catch(error){say=error.message}
    assert(say,label)
    assert.deepEqual(define(drawn),{ok:false,code:'invalid_input',at,say},label)
  }
  refused(d=>d.edges.push(arrow('p','end')),['p','q','end'],'fork')
  refused(d=>d.edges.push(arrow('route','q')),['route','a','q'],'fork from Luma')
  refused(d=>{d.edges=d.edges.filter(e=>e.id!=='q-end');d.edges.push(arrow('route','end'))},['route','a','end'],'fork to the result')
  refused(d=>d.edges.push(arrow('end','q')),['p','end','q'],'join')
  refused(d=>{d.nodes.push(node('x','phase','X.'),node('y','phase','Y.'))
    d.edges.push(arrow('x','y'),arrow('y','x'))},['x','y'],'loop')
  refused(d=>d.edges.push(arrow('end','start')),['start','route','a','p','q','end'],'loop through every step')
  refused(d=>d.nodes.push(node('x','phase','X.')),['x'],'detached step')
  refused(d=>d.nodes.push(node('x','circle','',{instructions:'Analyze.'})),['x'],'detached shape')
  refused(d=>{d.nodes=d.nodes.filter(n=>n.id!=='end');d.edges=d.edges.filter(e=>e.to!=='end')},['q'],'no result')
  refused(d=>{d.nodes[3].instructions=22},['p'],'a node that is not valid')
  refused(d=>{d.edges[1].instructions=22},['route','a'],'an arrow that is not valid')
  refused(d=>{d.nodes.splice(4,0,machine('b'));d.edges=d.edges.filter(e=>e.id!=='a-p')
    d.edges.push(arrow('a','b'),arrow('b','p'))},['b'],'two machines with no step between')
  refused(d=>{d.nodes=d.nodes.filter(n=>n.id!=='route');d.edges=d.edges.filter(e=>e.from!=='route' && e.to!=='route')
    d.edges.push(arrow('start','a'))},['a'],'no Luma after the start')
})

test('drawn comes back word for word, and two calls give one digest',()=>{
  for(const {name,prompt,drawn} of drawings){
    const before=structuredClone(drawn)
    const first=body(drawn,prompt),second=body(structuredClone(before),prompt)
    assert.deepEqual(first.drawn,before,name)
    assert.deepEqual(drawn,before,name)
    assert.equal(sha(first),sha(second),name)
  }
  // What workflowPlan drops is kept too.
  const drawn=structuredClone(drawings[0].drawn)
  drawn.nodes[0].later='kept'
  drawn.zoom=2
  assert.deepEqual(body(drawn).drawn,drawn)
})

test('steps of a draft give a drawing that workflowPlan accepts and that gives the same steps again',()=>{
  const step=(title,machineId,provider,instructions='Do '+title+'.')=>({title,instructions,machine:machineId,provider})
  for(const steps of [
    [step('Read','mac','one')],
    [step('Read','device-a','one'),step('Compare','device-a','two'),step('Write','mac','one'),step('Send','device-b','two')],
    [step('A long title '.repeat(15).trim(),'mac','one'),step('No words','device-a','one','')],
  ]){
    const drawn=drawnFrom(steps)
    assert.deepEqual(workflowPlan(drawn).graph,drawn)
    assert(drawn.nodes.every(n=>n.x===0),'one column')
    const got=work(body(drawn))
    assert.deepEqual(got.map(n=>[n.title,n.instructions,n.machine,n.provider]),
      steps.map(s=>[s.title,s.instructions||s.title,s.machine,s.provider]))
  }
})

test('mode instructions: one step',()=>{
  const result=definitionOf({id:'auto',revision:1,name:'Weekly',mode:'instructions',prompt:'Summarize the week.',drawn:null})
  assert.equal(result.ok,true)
  const made=result.body
  assert.deepEqual(made.nodes.map(n=>[n.kind,n.instructions,n.machine,n.needs]),
    [['step','Summarize the week.','mac',[]],['result','',null,['step']]])
  assert.deepEqual(made.arrows,[{from:'step',to:'result-end'}])
  assert.deepEqual([made.drawn,made.shared,made.route,made.mode,made.lines],[null,null,null,'instructions',[]])
})

test('a person\'s question over 1,000 characters is refused at its node',()=>{
  const drawn=graph([machine('a'),node('ask','human','q'.repeat(400),{instructions:'i'.repeat(400)}),node('p','phase','Go.')])
  drawn.edges[2].instructions='h'.repeat(400)
  const {ok,at,code,say}=define(drawn)
  assert.deepEqual([ok,code,at],[false,'invalid_input',['ask']])
  assert.match(say,/1,000 characters/)
})

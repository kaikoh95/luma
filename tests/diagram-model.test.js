import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {parseDiagram} from '../web/diagram.js'
import {adjacency,ask,project,same,sameDrawing} from '../web/diagram-model.js'
import {block,drawing,drawings,notes,refused} from './simulator/diagram-corpus.js'
import {fixture} from './simulator/fixture.js'
import {products} from './simulator/products.js'

const read=(source,id='d1')=>project(source,{id,revision:1})
const edge=o=>o.kind==='arrow'||o.kind==='line'

// The shapes in the form that the parser of today gives.
const today=projection=>{
  const byId=new Map([...projection.nodes,...projection.edges].map(o=>[o.id,o]))
  const end=({node,point})=>node===null?point:byId.get(node).own
  return projection.order.map(id=>{
    const o=byId.get(id)
    const shape={id:o.own,kind:o.kind,label:o.label}
    if(o.instructions!==null) shape.instructions=o.instructions
    if(edge(o)){
      if(o.via) shape.via=o.via
      return {...shape,a:end(o.from),b:end(o.to)}
    }
    if(o.platform!==null) shape.platform=o.platform
    return {...shape,x:o.x,y:o.y,w:o.w,h:o.h}
  })
}

test('over the corpus the shapes are those of parseDiagram of today, and what it refuses is unsupported with its line',()=>{
  for(const {name,source} of drawings){
    const shapes=parseDiagram(source)
    assert.ok(shapes,name)
    const projection=read(source)
    assert.equal(projection.ok,true,name)
    assert.deepEqual(today(projection),shapes,name)
    assert.equal(projection.source,source,name)
    assert.deepEqual([projection.id,projection.revision,projection.mark,projection.groups,projection.ports],
      ['d1',1,0,[],[]],name)
    for(const o of [...projection.nodes,...projection.edges]) assert.equal(o.id,'d1.'+o.own,name)
    for(const o of projection.nodes) assert.equal(o.shape,o.kind,name)
  }
  for(const {name,source,line} of refused){
    assert.equal(parseDiagram(source),null,name)
    assert.deepEqual(read(source),{ok:false,code:'unsupported',line,source},name)
  }
  for(const {text,blocks} of notes) for(const source of blocks){
    assert.ok(text.includes(source))
    assert.deepEqual(today(read(source)),parseDiagram(source))
  }
  assert.equal(project(drawings[0].source,{id:'d1',revision:7,mark:40}).mark,40)
})

test('a read and a join of the spans give the source byte for byte, with CRLF, odd spacing and escaped quotes',()=>{
  for(const {name,source} of drawings){
    const projection=read(source)
    const byId=new Map([...projection.nodes,...projection.edges].map(o=>[o.id,o]))
    let at=0,joined=''
    for(const id of projection.order){
      const {start,end}=byId.get(id).span
      assert.match(source.slice(at,start),/^(\s*```luma-diagram\r?\ncanvas 960 600)?\r?\n$/,name)
      const row=source.slice(start,end)
      assert.ok(row.startsWith(byId.get(id).own+' ') && !/[\r\n]/.test(row),name)
      joined+=source.slice(at,start)+row
      at=end
    }
    assert.match(source.slice(at),/^\r?\n```\s*$/,name)
    assert.equal(joined+source.slice(at),source,name)
  }
})

test('same compares everything but the geometry, and sameDrawing the geometry too',()=>{
  const rows=['A box 0 0 100 50 "One"','B box 300 0 100 50 "Two"','C arrow A -> B "next"','D line A -- B ""']
  const of=list=>read(block(list))
  const base=of(rows)
  const against=list=>{ const other=of(list); return [same(base,other),sameDrawing(base,other)] }
  assert.deepEqual(against([...rows].reverse()),[true,true])
  assert.equal(same(base,read(block(rows),'d2')),true)
  assert.deepEqual(against([rows[0].replace('0 0','9 9'),...rows.slice(1)]),[true,false])
  assert.deepEqual(against([rows[0],rows[1],'C arrow A -> B via 5,5 "next"',rows[3]]),[true,false])
  assert.deepEqual(against([rows[0],rows[1],rows[2],'D line B -- A ""']),[true,true])
  for(const changed of [
    [rows[0].replace('box','oval'),...rows.slice(1)],
    [rows[0].replace('One','Uno'),...rows.slice(1)],
    [rows[0]+' instructions "x"',...rows.slice(1)],
    [rows[0],rows[1],'C arrow B -> A "next"',rows[3]],
    [rows[0],rows[1],'C arrow A -> 1,1 "next"',rows[3]],
    rows.slice(0,3),[...rows,'E box 0 100 50 50 ""']
  ]) assert.deepEqual(against(changed),[false,false],changed.join('|'))
})

test('the reader imports nothing',()=>{
  const source=readFileSync(new URL('../web/diagram-model.js',import.meta.url),'utf8')
  assert.doesNotMatch(source,/^\s*import\b|\bimport\s*\(|^\s*export\s.*\sfrom\s/m)
})

const named=name=>drawings.find(one=>one.name===name).source
const of=(name,id='d1')=>read(named(name),id)
const nodesOf=answer=>answer.items.map(item=>item.nodes.map(node=>node.id))
const edgesOf=answer=>answer.items.map(item=>item.edges.map(e=>e.id))

test('duplicate labels: find gives all, after is ambiguous with one candidate for each edge',()=>{
  const drawn=[of('duplicate labels')]
  assert.deepEqual(nodesOf(ask(drawn,{query:'find',node:'QA'})),[['d1.A','d1.B']])
  const after=ask(drawn,{query:'after',node:'QA'})
  assert.deepEqual([after.ok,after.code,after.at],[false,'ambiguous',null])
  assert.deepEqual(after.candidates,[
    {id:'d1.E',diagram:{id:'d1',title:''},from:{id:'d1.A',label:'QA'},to:{id:'d1.C',label:'Release'},label:'passed',partial:false},
    {id:'d1.F',diagram:{id:'d1',title:''},from:{id:'d1.B',label:'QA'},to:{id:'d1.D',label:'Build'},label:'failed',partial:false}])
  // a choice picks the node that its arrow touches
  assert.deepEqual(edgesOf(ask(drawn,{query:'after',node:'QA',choice:'d1.F'})),[['d1.F']])
  assert.equal(ask(drawn,{query:'after',node:'QA',choice:'d1.Z'}).code,'stale_revision')
  for(const query of ['branches','reachable']) assert.equal(ask(drawn,{query,node:'QA'}).code,'ambiguous',query)
  // nothing to choose between on the side that is asked: the nodes are listed
  assert.deepEqual(nodesOf(ask(drawn,{query:'before',node:'QA'})),[['d1.A','d1.B']])
  // by ID there is no doubt, and a way is judged by the ways alone
  assert.deepEqual(edgesOf(ask(drawn,{query:'after',node:'d1.B'})),[['d1.F']])
  assert.deepEqual(edgesOf(ask(drawn,{query:'after',node:'B'})),[['d1.F']])
  assert.deepEqual(edgesOf(ask(drawn,{query:'path',node:'QA',to:'Release'})),[['d1.E']])
})

test('a loop, a node with no way out, and an arrow whose end is a point and no node, which is followed from no side',()=>{
  const loop=[of('a loop and a node with no way out')]
  const all=ask(loop,{query:'reachable',node:'Draft'})
  assert.deepEqual(nodesOf(all),[['d1.A','d1.B','d1.C']])
  assert.deepEqual(edgesOf(all),[['d1.D','d1.E','d1.F']])
  assert.deepEqual(edgesOf(ask(loop,{query:'path',node:'Draft',to:'Done'})),[['d1.D','d1.F']])
  assert.equal(ask(loop,{query:'path',node:'Done',to:'Draft'}).code,'not_found')
  const end=ask(loop,{query:'after',node:'Done'})
  assert.deepEqual([nodesOf(end),edgesOf(end)],[[['d1.C']],[[]]])

  const open=of('an arrow to a point and no node')
  const {out,in:into}=adjacency(open)
  assert.deepEqual([out.size,into.size],[0,0])
  for(const query of ['after','before','branches','reachable'])
    assert.deepEqual(edgesOf(ask([open],{query,node:'Start'})),[[]],query)
  assert.deepEqual(edgesOf(ask([open],{query:'find'})),[[]])
})

test('a line between two nodes answers no order, and neither does a position',()=>{
  const line=of('a line between two nodes')
  for(const node of ['Left','Right']) for(const query of ['after','before','reachable'])
    assert.deepEqual(edgesOf(ask([line],{query,node})),[[]],query+' '+node)
  assert.equal(ask([line],{query:'path',node:'Left',to:'Right'}).code,'not_found')
  // the same arrows drawn right to left answer the same
  const moved=read(block(['A box 800 500 100 50 "One"','B box 0 0 100 50 "Two"','C arrow A -> B ""']))
  assert.deepEqual(edgesOf(ask([moved],{query:'after',node:'One'})),[['d1.C']])
  assert.deepEqual(edgesOf(ask([moved],{query:'before',node:'One'})),[[]])
})

test('two drawings with the same IDs: each name is unique, a bare name in both is ambiguous',()=>{
  const both=[of('a release with a failed branch','one'),of('the same IDs as the release','two')]
  const ids=both.flatMap(diagram=>diagram.order)
  assert.equal(new Set(ids).size,ids.length)
  assert.deepEqual(edgesOf(ask(both,{query:'after',node:'two.A'})),[['two.D','two.E']])
  const bare=ask(both,{query:'after',node:'B'})
  assert.equal(bare.code,'ambiguous')
  assert.deepEqual(bare.candidates.map(found=>found.id),['one.D','one.E'])
  assert.deepEqual(edgesOf(ask(both,{query:'after',node:'B',choice:'one.E'})),[['one.D','one.E']])
  assert.deepEqual(nodesOf(ask(both,{query:'find',node:'B'})),[['one.B'],['two.B']])
  // a label that stands once in each drawing is listed for each
  assert.deepEqual(edgesOf(ask(both,{query:'before',node:'Release'})),[['one.D'],['two.E']])
})

test('above the limit: partial, omitted and a cursor. A cursor of another revision: stale_revision',()=>{
  const both=[of('a release with a failed branch','one'),of('the same IDs as the release','two')]
  const question={query:'find'}
  const whole=ask(both,question)
  assert.deepEqual([whole.partial,whole.omitted,whole.cursor],[false,0,null])
  const pages=[]
  for(let cursor,more=true;more;more=cursor!==null){
    const page=ask(both,question,{limit:3,cursor})
    pages.push(page)
    cursor=page.cursor
  }
  assert.deepEqual(pages.map(page=>[page.partial,page.omitted]),[[true,7],[true,4],[true,1],[false,0]])
  for(const key of ['nodes','edges']) assert.deepEqual(
    pages.flatMap(page=>page.items.flatMap(item=>item[key])),whole.items.flatMap(item=>item[key]),key)
  const [{cursor}]=pages
  // it names no content
  assert.doesNotMatch(cursor,/Build|Release|passed/)
  assert.doesNotMatch(ask(both,{query:'find',node:'Release'},{limit:1}).cursor,/Release/)
  const newer=[{...both[0],revision:2},both[1]]
  assert.deepEqual(ask(newer,question,{cursor}),{ok:false,code:'stale_revision',at:null,candidates:[]})
  assert.equal(ask(both,{query:'before',node:'Release'},{cursor}).code,'stale_revision')
  assert.equal(ask([both[0]],question,{cursor}).code,'stale_revision')
  assert.deepEqual(ask(both,question,{cursor:'p1.3'}),{ok:false,code:'invalid_input',at:'cursor',candidates:[]})
  // fifty where no limit is given
  const many=ask([read(drawing(Array.from({length:40},(_,i)=>['A'+i,'Step '+i]),
    Array.from({length:20},(_,i)=>['E'+i,'A'+i,'A'+(i+1)])))],question)
  assert.deepEqual([many.items[0].nodes.length,many.items[0].edges.length,many.omitted],[40,10,10])
})

// Arrows as [from, to] pairs of names, drawn in the order given. Each pair of a ladder is drawn twice.
const maze=pairs=>{
  const names=[...new Set(pairs.flat())]
  const own=name=>'N'+names.indexOf(name)
  return read(drawing(names.map(name=>[own(name),name]),pairs.map(([from,to],i)=>['E'+i,own(from),own(to)])))
}
const ladder=(name,steps)=>Array.from({length:steps},(_,i)=>[name+i,name+(i+1)]).flatMap(pair=>[pair,pair])
const way={query:'path',node:'start',to:'end'}

test('a cut search says limit_reached and never not_found',()=>{
  const trap=[['b','t0'],...ladder('t',14),['t14','b']]
  const found=ask([maze([['start','b'],['b','end'],...trap])],way)
  assert.deepEqual([found.ok,found.partial,found.omitted,found.items[0].edges.length],[true,true,0,2])
  const lost=maze([['start','b'],...trap,['b','end']])
  assert.deepEqual(ask([lost],way),{ok:false,code:'limit_reached',at:null,candidates:[]})
  assert.equal(ask([lost],{...way,choice:'d1.E0'}).code,'limit_reached')
  // fewer steps cut a way that more steps find
  const straight=maze([['start','a'],['a','b'],['b','end']])
  assert.equal(ask([straight],way,{steps:2}).code,'limit_reached')
  assert.equal(ask([straight],way,{steps:3}).ok,true)
  // a hundred ways are kept: candidates of a cut search say so, and a choice past the cut is not called stale
  const pairs=[['start','l0'],...ladder('l',8),['l8','end'],['start','end']]
  const two=ask([maze(pairs)],way)
  assert.equal(two.code,'ambiguous')
  assert.ok(two.candidates.every(candidate=>candidate.partial))
  assert.equal(ask([maze(pairs)],{...way,choice:'d1.E'+(pairs.length-1)}).code,'limit_reached')
  assert.equal(ask([maze(pairs)],{...way,choice:two.candidates[0].id}).partial,true)
})

// The note of the shared fixture, drawn in the grammar. names: the ID in the answer of this module -> that of the fixture.
const owns=(diagram,names,prefix)=>{
  const own=new Map(diagram.nodes.map((node,i)=>[node.id,'N'+i]))
  for(const [id,short] of own) names.set(prefix+'.'+short,id)
  diagram.edges.forEach((e,i)=>names.set(prefix+'.E'+i,e.id))
  return read(drawing(diagram.nodes.map(node=>[own.get(node.id),node.label]),
    diagram.edges.map((e,i)=>['E'+i,own.get(e.from),own.get(e.to),e.label])),prefix)
}
function sides(diagrams){
  const row={...structuredClone(fixture.rows.notes[0]),body:{text:'',diagrams,published:null}}
  const view={row:(table,id)=>table==='notes'&&id===row.id?row:undefined,rows:table=>table==='notes'?[row]:[]}
  const port=products({clock:{now:()=>fixture.at,sleep:async()=>{}}})
  const names=new Map()
  const projections=diagrams.map(diagram=>owns(diagram,names,diagram.id))
  const to=id=>{ assert.ok(names.has(id),id); return names.get(id) }
  const from=id=>[...names].find(([,theirs])=>theirs===id)?.[0]??id
  // the answer of the simulator's product port, without what needs a row: kind, author, time, sha
  const theirs=({diagram,...input},choice)=>{
    const request={input:{note:row.id,diagram,...input},choice,requester:null,allowed:()=>true,
      target:{kind:'note',id:row.id,revision:row.revision},action:'diagrams.query',row:{id:'diagrams.query'}}
    const checked=port.precheck(view,request)
    if(!checked.ok) return {code:checked.code,candidates:checked.candidates.map(item=>({edge:item.source.id,
      diagram:item.value.diagram.id,from:item.value.from,to:item.value.to,label:item.value.label,partial:item.partial}))}
    const answer=port.read(view,request)
    if(!answer.ok) return {code:answer.code,candidates:[]}
    return {partial:answer.data.some(item=>item.partial),items:answer.data.map(({value})=>({diagram:value.diagram.id,
      nodes:value.nodes.map(({id,label,shape})=>({id,label,shape})),edges:value.edges}))}
  }
  const mine=({diagram,node,to:end,...input},choice)=>{
    const asked=projections.filter(one=>diagram===undefined||one.id===diagram)
    const name=value=>value===undefined?undefined:from(value)
    const answer=ask(asked,{...input,node:name(node),to:name(end),choice:choice===null?null:from(choice)},
      {limit:1000,steps:10000})
    if(!answer.ok) return {code:answer.code,candidates:answer.candidates.map(found=>({edge:to(found.id),
      diagram:found.diagram.id,from:{id:to(found.from.id),label:found.from.label},
      to:{id:to(found.to.id),label:found.to.label},label:found.label,partial:found.partial}))}
    return {partial:answer.partial,items:answer.items.map(item=>({diagram:item.diagram.id,
      nodes:item.nodes.map(found=>({...found,id:to(found.id)})),
      edges:item.edges.map(e=>({id:to(e.id),from:to(e.from),to:to(e.to),label:e.label}))}))}
  }
  return (input,choice=null)=>{
    const answer=theirs(input,choice)
    assert.deepEqual(mine(input,choice),answer,JSON.stringify(input)+' '+choice)
    return answer
  }
}
const drawnAs=pairs=>{
  const ids=[...new Set(pairs.flat())]
  return {id:'maze',title:'Maze',nodes:ids.map(id=>({id,label:id,shape:'box'})),
    edges:pairs.map(([from,to],i)=>({id:'m'+i,from,to,label:''})),lines:[],layout:{}}
}

test('every diagram check of the simulator gives the same answer over this module, IDs translated',()=>{
  const check=sides(fixture.rows.notes[0].body.diagrams)
  const path={query:'path',node:'QA',to:'Release',label:'passed'}
  assert.ok(check({diagram:'delivery',...path}).items)
  check({diagram:'delivery',query:'after',node:'d_qa',label:'failed'})
  assert.equal(check(path).code,'ambiguous')
  check(path,'h_qa_release')
  assert.equal(check(path,'h_qa_canary').code,'stale_revision')
  assert.equal(check({diagram:'hosting',query:'after',node:'QA',label:'passed'}).code,'ambiguous')
  check({diagram:'delivery',query:'branches',node:'QA'})
  check({query:'before',node:'Release'})
  assert.equal(check({...path,diagram:'delivery',to:'Nothing'},'d_qa_release').code,'stale_revision')
  assert.equal(check({query:'after',node:'Nothing'}).code,'not_found')
  for(const query of ['after','before','branches','reachable','path'])
    assert.equal(check({query,to:'Release'}).code,'invalid_input',query)
  assert.equal(check({query:'path',node:'QA'}).code,'invalid_input')
  check({query:'find'})
  check({query:'find',node:'QA'})
  check({query:'find',label:'passed'})

  const loop=sides([drawnAs([['n0','n1'],['n1','n2'],['n2','n0']])])
  loop({query:'reachable',node:'n0'})
  loop({query:'path',node:'n0',to:'n2'})

  const direct=sides([drawnAs([['start','d0'],...ladder('d',14),['start','end']])])
  assert.equal(direct(way).partial,false)
  const trap=[['b','t0'],...ladder('t',14),['t14','b']]
  assert.equal(sides([drawnAs([['start','b'],['b','end'],...trap])])(way).partial,true)
  assert.equal(sides([drawnAs([['start','b'],...trap,['b','end']])])(way).code,'limit_reached')
  const pairs=[['start','l0'],...ladder('l',8),['l8','end'],['start','end']]
  const many=sides([drawnAs(pairs)])
  const two=many(way)
  assert.equal(two.code,'ambiguous')
  assert.equal(many(way,'m'+(pairs.length-1)).code,'limit_reached')
  many(way,two.candidates[0].edge)
})

test('a question that lacks a field names it, and an unsupported block answers nothing',()=>{
  const drawn=[of('a release with a failed branch')]
  const lacks=(question,at,options)=>assert.deepEqual(ask(drawn,question,options),
    {ok:false,code:'invalid_input',at,candidates:[]},at)
  lacks({query:'order'},'query')
  lacks({query:'after'},'node')
  lacks({query:'path',node:'QA'},'to')
  lacks({query:'find'},'limit',{limit:0})
  const broken=read(refused[0].source,'no')
  assert.equal(ask([broken],{query:'find'}).code,'not_found')
  assert.equal(ask([broken,...drawn],{query:'find'}).items.length,1)
  const {out}=adjacency(drawn[0])
  assert.equal(adjacency(drawn[0]).out,out)
  assert.deepEqual(out.get('d1.B').map(e=>e.id),['d1.D','d1.E'])
})

test('not_in_step_5: no picture is read as a drawing in v1, and unsupported is the answer',()=>{
  for(const source of ['![A drawn flow](flow.png)','data:image/png;base64,AAAA'])
    assert.deepEqual(read(source),{ok:false,code:'unsupported',line:1,source})
})

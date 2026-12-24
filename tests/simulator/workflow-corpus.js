// Synthetic drawings in the form that today's editor saves, for the definition of the engine.
const node=(id,kind,text='',extra={},i=0)=>({id,kind,text,x:0,y:i*160,...extra})
const machine=(id,extra)=>node(id,'machine','Computer '+id,{machineId:'device-'+id,...extra})
const arrow=(from,to,extra)=>({id:from+'-'+to,from,to,label:'',...extra})
const path=(...ids)=>ids.slice(1).map((to,i)=>arrow(ids[i],to))

// start and route may be replaced; work goes between route and end.
function graph(work,{start=node('start','human'),route=node('route','luma'),end=node('end','result')}={}){
  const nodes=[start,route,...work,end].map((n,i)=>({...n,y:i*160}))
  return {nodes,edges:path(...nodes.map(n=>n.id))}
}

const choice={id:'desktop',model:'one',effort:'high',permission:'read-only'}
const override={id:'other',model:'two',effort:'low',permission:'review'}
const shapes=['text','rectangle','diamond','ellipse','circle']

function handoffs(){
  const drawn=graph([machine('a'),node('p','phase','',{instructions:'Draft a summary.'}),
    node('q','phase','Proofread.',{instructions:'Check numbers.'})])
  const words=[['Begin','Use the brief.'],['','Work locally.'],['Draft','Limit to one page.'],
    ['Review','Keep the citations.'],['Return','Use plain text.']]
  drawn.edges.forEach((edge,i)=>{[edge.label,edge.instructions]=words[i]})
  drawn.edges[1].bend={x:40,y:200}
  return drawn
}

function lines(){
  const drawn=graph([machine('a'),node('p','phase','Write.')])
  drawn.nodes.push(
    ...shapes.map((kind,i)=>node('plain-'+kind,kind,'',{},i)),
    node('note','rectangle','Read this later.',{w:200,h:80}))
  drawn.edges.push(arrow('end','p',{kind:'line',label:'Backward',instructions:'Drawing only.'}),
    arrow('p','note',{instructions:'Caption.'}),arrow('note','plain-circle',{kind:'line'}))
  return drawn
}

export const drawings=[
  {name:'phases with and without text',prompt:'Keep it short.',drawn:graph([
    machine('a'),node('p','phase','Review.'),node('q','phase','',{instructions:'Check.'}),
    node('r','phase','Format.',{instructions:'Use a table.'})])},
  {name:'every shape as a step, with and without text',prompt:'',drawn:graph([
    machine('a'),...shapes.flatMap(kind=>[
      node(kind+'-text',kind,'For readers only',{instructions:'Do the '+kind+' work.'}),
      node(kind+'-bare',kind,'',{instructions:'Do the bare '+kind+' work.'})])])},
  {name:'choices, two machines and Luma again',prompt:'Shared words.',drawn:graph([
    machine('a',{instructions:'Keep local.',choice}),node('p','phase','Draft.'),
    node('task','diamond','Review',{instructions:'Check.',choice:override}),
    node('ask','human','Which version?'),node('q','phase','Revise.'),
    machine('b'),node('r','phase','Format.',{choice:override}),node('s','phase','Save.'),
    node('back','luma','',{choice:override}),node('u','phase','Compare.')],
    {end:node('end','result','Report.',{choice})})},
  {name:'handoffs, labels and bends',prompt:'',drawn:handoffs()},
  {name:'a first question of a person, Luma with text and a result with text',prompt:'',drawn:(()=>{
    const drawn=graph([machine('a'),node('p','phase','Review.')],{
      start:node('start','human','',{instructions:'Choose a topic.'}),
      route:node('route','luma','Plan the review.'),
      end:node('end','result','Summary',{instructions:'Write a summary.'})})
    drawn.edges.at(-1).label='Outline'
    drawn.edges.at(-1).instructions='Cite the outline.'
    return drawn
  })()},
  {name:'labels that trail past a result without text',prompt:'',drawn:(()=>{
    const drawn=graph([machine('a'),node('p','phase','Review.')])
    drawn.edges.at(-1).label='Summary'
    drawn.edges.at(-1).instructions='Use plain language.'
    return drawn
  })()},
  {name:'a phone',prompt:'',drawn:graph([machine('phone',{choice}),node('p','phase','Set a timer.')])},
  {name:'machine instructions before Luma',prompt:'',drawn:graph([node('p','phase','Think.'),machine('a',{instructions:'Only read.'}),
    node('q','phase','Look.')])},
  {name:'lines and shapes that are no steps',prompt:'',drawn:lines()},
]

export {node,machine,arrow,path,graph}

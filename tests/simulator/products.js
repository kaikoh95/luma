// The product port of Contract M over the item rows of Contract J. Everything is synthetic: a block is not parsed,
// nothing is laid out or rebased, and who may read is told through allowed. It writes nothing itself.
import {limits} from '../../hub/engine-contract.js'
import {patchDigest,sha} from '../../hub/engine-identity.js'

// A typed query stops here: what one answer lists, what a way search walks and how many ways it keeps.
const bounds={nodes:100,edges:100,steps:10000,ways:100}
const tables={note:'notes',draft:'drafts',media:'media',universe:'universes','universe-entry':'universes',
  automation:'automations',chat:'chats',file:'files',schedule:'schedules',goal:'goals'}
const day=86400000

const no=(code,more={})=>({ok:false,code,...more})
class Refused extends Error{ constructor(code,at){ super(code); this.code=code; this.at=at } }
const refuse=(code,at)=>{ throw new Refused(code,at) }

export function products({clock}){
  function item(view,{kind,id}){
    if(kind==='diagram')
      return view.rows('notes').find(row=>row.body.diagrams.some(diagram=>diagram.id===id))??null
    const row=Object.hasOwn(tables,kind)?view.row(tables[kind],id):null
    return row?.kind===kind?row:null
  }

  // A reader is told who drafted a row, so that a connection's text is not taken for the owner's after a Save.
  const given=(row,value,{sources=[],partial=false,omitted=0,kind=row.kind,id=row.id}={})=>({kind,
    author:row.draftedBy??row.author,at:clock.now(),value,source:{kind,id,revision:row.revision,sha:sha(row.body)},restrictedTo:row.restrictedTo,
    partial,omitted,sources})

  // ---- diagrams
  const nodesFor=(diagram,name)=>{
    const byId=diagram.nodes.filter(node=>node.id===name)
    return byId.length?byId:diagram.nodes.filter(node=>node.label===name)
  }
  const outOf=diagram=>{
    const map=new Map()
    for(const edge of diagram.edges) map.set(edge.from,[...map.get(edge.from)??[],edge])
    return map
  }

  // The nodes from which one of the ends can be reached, the ends among them.
  function leading(diagram,ends){
    const into=new Map()
    for(const edge of diagram.edges) into.set(edge.to,[...into.get(edge.to)??[],edge.from])
    const found=new Set(ends)
    for(const node of found) for(const from of into.get(node)??[]) found.add(from)
    return found
  }

  // The simple ways from one node to another. The visited set is that of the way walked so far. An arrow into a
  // node that no end can be reached from is not walked. search.cut: a bound left an arrow untried.
  function paths(diagram,starts,ends,label,search){
    const out=outOf(diagram), viable=leading(diagram,ends), found=[]
    const walk=(node,edges,visited)=>{
      for(const edge of out.get(node)??[]){
        if(!viable.has(edge.to) || visited.has(edge.to) || (!edges.length && label!==undefined && edge.label!==label))
          continue
        if(found.length>=bounds.ways || search.steps<=0){ search.cut=true; return }
        search.steps--
        const next=[...edges,edge]
        if(ends.has(edge.to)){ found.push({diagram,edges:next}); continue }
        visited.add(edge.to)
        walk(edge.to,next,visited)
        visited.delete(edge.to)
      }
    }
    for(const start of starts) walk(start.id,[],new Set([start.id]))
    return found
  }

  // Everything that can be reached, breadth first. A node is taken up once.
  function reach(diagram,starts){
    const out=outOf(diagram), visited=new Set(starts.map(node=>node.id)), queue=[...visited], edges=[]
    for(let next=0;next<queue.length;next++){
      for(const edge of out.get(queue[next])??[]){
        edges.push(edge)
        if(!visited.has(edge.to)){ visited.add(edge.to); queue.push(edge.to) }
      }
    }
    return {ids:queue,edges}
  }

  const handles=(diagram,ids,edges)=>{
    const byId=new Map(diagram.nodes.map(node=>[node.id,node]))
    return {diagram,nodes:[...new Set(ids)].map(id=>byId.get(id)).filter(Boolean),edges}
  }

  // One way is wanted: two that fit give a choice between the first edges in which the ways differ.
  // A cut search cannot say that there is no way, so it never answers not_found or stale_revision.
  function oneWay(ways,choice,cut=false){
    const none=code=>refuse(cut?'limit_reached':code)
    if(!ways.length) none(choice===null?'not_found':'stale_revision')
    let fit=ways
    if(choice!==null){
      fit=ways.filter(way=>way.edges.some(edge=>edge.id===choice))
      if(!fit.length) none('stale_revision')
      const order=way=>way.edges.map(edge=>edge.id).join(' ')
      fit=[fit.toSorted((a,b)=>a.edges.length-b.edges.length || (order(a)<order(b)?-1:1))[0]]
    }
    if(fit.length>1){
      let at=0
      while(fit.every(way=>way.edges[at]?.id===fit[0].edges[at]?.id)) at++
      const candidates=new Map(fit.map(way=>[way.edges[at].id,{diagram:way.diagram,edge:way.edges[at]}]))
      return {candidates:[...candidates.values()],cut}
    }
    const [{diagram,edges}]=fit
    return {found:[handles(diagram,[edges[0].from,...edges.map(edge=>edge.to)],edges)],cut}
  }

  function query(note,{diagram:named,query:what,node,to,label},choice){
    const diagrams=note.body.diagrams.filter(diagram=>named===undefined || diagram.id===named)
    if(!diagrams.length) refuse('not_found')
    if(what!=='find' && node===undefined) refuse('invalid_input','node')
    if(what==='path' && to===undefined) refuse('invalid_input','to')
    const starts=diagrams.map(diagram=>({diagram,nodes:node===undefined?[]:nodesFor(diagram,node)}))
    if(node!==undefined && !starts.some(start=>start.nodes.length)) refuse('not_found')
    const here=starts.filter(start=>start.nodes.length)
    const labelled=edge=>label===undefined || edge.label===label

    if(what==='path'){
      const search={steps:bounds.steps,cut:false}
      const ways=here.flatMap(({diagram,nodes})=>
        paths(diagram,nodes,new Set(nodesFor(diagram,to).map(found=>found.id)),label,search))
      return oneWay(ways,choice,search.cut)
    }
    if(what==='after' && label!==undefined){
      return oneWay(here.flatMap(({diagram,nodes})=>diagram.edges
        .filter(edge=>nodes.some(start=>start.id===edge.from) && labelled(edge))
        .map(edge=>({diagram,edges:[edge]}))),choice)
    }
    if(what==='find'){
      return {found:starts.map(({diagram,nodes})=>{
        const edges=label===undefined?(node===undefined?diagram.edges:[]):diagram.edges.filter(labelled)
        const ids=node!==undefined?nodes.map(found=>found.id)
          :label===undefined?diagram.nodes.map(found=>found.id):edges.flatMap(edge=>[edge.from,edge.to])
        return handles(diagram,ids,edges)
      }).filter(found=>found.nodes.length || found.edges.length)}
    }
    return {found:here.map(({diagram,nodes})=>{
      const ids=nodes.map(start=>start.id)
      if(what==='reachable'){
        const all=reach(diagram,nodes)
        return handles(diagram,all.ids,all.edges)
      }
      const [near,far]=what==='before'?['to','from']:['from','to']
      const edges=diagram.edges.filter(edge=>ids.includes(edge[near]) && labelled(edge))
      return handles(diagram,[...ids,...edges.map(edge=>edge[far])],edges)
    })}
  }

  const ends=diagram=>{
    const byId=new Map(diagram.nodes.map(node=>[node.id,{id:node.id,label:node.label}]))
    return edge=>({diagram:{id:diagram.id,title:diagram.title},from:byId.get(edge.from),to:byId.get(edge.to),
      label:edge.label})
  }
  const candidate=(note,cut)=>({diagram,edge})=>
    given(note,ends(diagram)(edge),{kind:'edge',id:edge.id,partial:cut})

  function listed(note,{diagram,nodes,edges},cut=false){
    const value={diagram:{id:diagram.id,title:diagram.title},
      nodes:nodes.slice(0,bounds.nodes).map(({id,label,shape})=>({id,label,shape})),
      edges:edges.slice(0,bounds.edges).map(({id,from,to,label})=>({id,from,to,label}))}
    let omitted=nodes.length-value.nodes.length+edges.length-value.edges.length
    // its source is the note, its kind the diagram
    const made=()=>({...given(note,value,{partial:cut || omitted>0,omitted}),kind:'diagram'})
    // long labels: the answer still keeps inside a page
    while(JSON.stringify([made()]).length>limits.page && (value.nodes.length || value.edges.length)){
      ;(value.edges.length>value.nodes.length?value.edges:value.nodes).pop()
      omitted++
    }
    return made()
  }

  // ---- reads
  // Items from the cursor on, as many as the size and the page allow. What allowed refused is in no count.
  function page(items,cursor,size=Infinity){
    let start=0
    if(cursor!==undefined){
      const form=/^p1\.(\d{1,9})$/.exec(cursor)
      if(!form) return no('invalid_input',{at:'cursor'})
      start=Number(form[1])
    }
    const data=[]
    for(const next of items.slice(start)){
      if(data.length>=size || (data.length && JSON.stringify([...data,next]).length>limits.page)) break
      data.push(next)
    }
    const omitted=Math.max(0,items.length-start-data.length)
    return {data,omitted,cursor:omitted?'p1.'+(start+data.length):null}
  }

  // The text of one ITEM is cut until the page holds it, and the ITEM counts what it lost.
  function whole(made){
    let text=made.value.text, over
    while((over=JSON.stringify([made]).length-limits.page)>0 && text){
      text=text.slice(0,Math.max(0,text.length-over)).replace(/[\ud800-\udbff]$/,'')
      made={...made,value:{...made.value,text},partial:true,omitted:made.omitted+made.value.text.length-text.length}
    }
    return made
  }

  const wordsOf=wanted=>[...new Set(wanted.toLowerCase().match(/[\p{L}\p{N}]+/gu))].filter(word=>[...word].length>=3)

  // What a hit shows of a text: at most 160 characters around its first match, from that one line alone, cut at word
  // ends where the match allows. Null where no line matches, as when the title alone did.
  function excerpt(text,wanted,size=160){
    const words=wordsOf(wanted)
    if(!words.length) return null
    // a word of a query is letters and digits alone, so it needs no escaping
    const pattern=new RegExp(words.join('|'),'iu')
    for(const line of text.split(/\r\n|[\n\r\u2028\u2029]/)){
      const match=pattern.exec(line)
      if(!match) continue
      const after=match.index+match[0].length
      let from=Math.max(0,Math.min(match.index-Math.max(0,Math.floor((size-match[0].length)/2)),line.length-size))
      let to=Math.min(line.length,from+size)
      if(from>0 && /\S/.test(line[from-1])){
        const space=line.slice(from,match.index).search(/\s/)
        if(space>=0) from+=space+1
      }
      if(to<line.length && /\S/.test(line[to])){
        const last=/\s\S*$/.exec(line.slice(after,to))
        if(last) to=after+last.index
      }
      // a cut inside a word can fall between the two halves of one character
      return line.slice(from,to).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g,'').trim()
    }
    return null
  }

  // An item fits with at least one word of three letters or more, also inside a longer word.
  function search(rows,wanted,textOf){
    const words=wordsOf(wanted)
    return rows.map(row=>{
      const held=(row.title+'\n'+textOf(row)).toLowerCase()
      return {row,score:words.filter(word=>held.includes(word)).length}
    }).filter(found=>found.score).sort((a,b)=>b.score-a.score || (a.row.id<b.row.id?-1:1)).map(found=>found.row)
  }

  const open=(view,allowed,ref)=>{
    const row=item(view,ref)
    return row!==null && allowed(row)
  }
  // An entry is bound by its own row and by that of its Universe: both must allow a machine.
  const restricted=(view,row)=>{
    const outer=row.kind==='universe-entry'?item(view,{kind:'universe',id:row.universe})?.restrictedTo??'none':'none'
    if(outer==='none') return row.restrictedTo
    return row.restrictedTo==='none'?outer:row.restrictedTo.filter(machine=>outer.includes(machine))
  }
  const sourcesOf=(view,allowed,row)=>(row.body.sources??[]).filter(source=>open(view,allowed,source))
  const hit=(view,allowed,row,wanted)=>{
    const sources=sourcesOf(view,allowed,row)
    const made=given(row,{title:row.title,line:excerpt(row.body.text??'',wanted),sources},{sources})
    return {...made,restrictedTo:restricted(view,row)}
  }

  const one=(view,allowed,kind,id,revision)=>{
    const row=item(view,{kind,id})
    if(row===null || !allowed(row)) refuse('not_found')
    if(revision!==undefined && revision!==row.revision) refuse('stale_revision')
    return row
  }
  const answer=(paged,row)=>paged.ok===false?paged:{ok:true,...paged,
    evidence:row?{kind:'revision',ref:row.id,sha:sha(row.body)}
      :{kind:'digest',ref:'search',sha:sha(paged.data.map(found=>found.source))}}

  // automations.list and chats.list: the title of each row, in the order of the IDs.
  const titles=(view,names,{input,allowed})=>page(names.flatMap(table=>view.rows(table)).filter(allowed)
    .sort((a,b)=>a.id<b.id?-1:1).map(row=>given(row,{title:row.title})),input.cursor,input.limit)
  // One ITEM, its text cut to the page.
  const single=(made,row)=>answer({data:[whole(made)],omitted:0,cursor:null},row)

  const chatRead=(view,{input,allowed})=>{
    const row=one(view,allowed,'chat',input.chat)
    const items=row.body.rows.map(({author,at,text})=>whole({...given(row,{text}),author,at}))
    return answer(page(items,input.cursor,input.limit),row)
  }

  const reads={
    'automations.list':(view,request)=>answer(titles(view,['automations','schedules','goals'],request)),
    'chats.list.own':(view,request)=>answer(titles(view,['chats'],request)),
    'chats.list.owner':(view,request)=>answer(titles(view,['chats'],request)),
    'chats.read.own':chatRead,
    'chats.read.owner':chatRead,
    'automations.read'(view,{input,allowed}){
      const row=one(view,allowed,'automation',input.automation,input.revision)
      const {nodes,arrows}=row.body
      return answer({data:[given(row,{title:row.title,nodes,arrows})],omitted:0,cursor:null},row)
    },
    'media.read'(view,{input,allowed}){
      const row=one(view,allowed,'media',input.media)
      const {type,transcript}=row.body
      return single(given(row,{title:row.title,type,text:transcript.slice(input.from??0,input.to)}),row)
    },
    'notes.search'(view,{input,allowed}){
      const found=search(view.rows('notes').filter(allowed),input.text,row=>row.body.text)
      return answer(page(found.map(row=>hit(view,allowed,row,input.text)),input.cursor))
    },
    'universe.search'(view,{input,allowed}){
      const rows=view.rows('universes').filter(row=>allowed(row) &&
        (input.universe===undefined || row.id===input.universe || row.universe===input.universe))
      const found=search(rows,input.text,row=>row.body.text??'')
      return answer(page(found.map(row=>hit(view,allowed,row,input.text)),input.cursor,input.limit))
    },
    'notes.read'(view,{input,allowed}){
      const row=one(view,allowed,'note',input.note,input.revision)
      const made=given(row,{title:row.title,text:row.body.text.slice(input.from??0,input.to),
        diagrams:row.body.diagrams.map(({id,title})=>({id,title}))})
      return single(made,row)
    },
    'universe.read'(view,{input,allowed}){
      const row=one(view,allowed,'universe-entry',input.entry,input.revision)
      if(row.universe!==input.universe || !open(view,allowed,{kind:'universe',id:input.universe})) refuse('not_found')
      const sources=sourcesOf(view,allowed,row)
      const next=row.body.next.filter(id=>open(view,allowed,{kind:'universe-entry',id}))
      const made=given(row,{title:row.title,text:row.body.text,sources,next},{sources})
      return single({...made,restrictedTo:restricted(view,row)},row)
    },
    'diagrams.query'(view,{input,choice,allowed}){
      const note=one(view,allowed,'note',input.note,input.revision)
      const result=query(note,input,choice)
      if(result.candidates) refuse('ambiguous')
      return answer(page(result.found.map(found=>listed(note,found,result.cut)),input.cursor),note)
    }
  }

  function read(view,request){
    if(!Object.hasOwn(reads,request.action)) return no('unsupported')
    try{ return reads[request.action](view,request) }
    catch(error){
      if(error instanceof Refused) return no(error.code)
      throw error
    }
  }

  // ---- precheck
  function precheck(view,{row,input,target,choice}){
    const fail=(code,place=null,candidates=[],at=null)=>no(code,{place,candidates,at})
    if(target.id==='new' || !(Object.hasOwn(tables,target.kind) || target.kind==='diagram')) return {ok:true}
    const held=item(view,target)
    if(held===null) return fail('not_found')
    if(target.revision!==null && target.revision!==held.revision) return fail('stale_revision')
    if(held.kind==='draft'){
      if(clock.now()>held.body.expires) return fail('expired')
      if(held.body.note!=='new' && item(view,{kind:'note',id:held.body.note})?.revision!==held.body.base)
        return fail('stale_revision')
    }
    if(row.id==='diagrams.query'){
      try{
        const result=query(held,input,choice)
        if(result.candidates) return fail('ambiguous','query',result.candidates.map(candidate(held,result.cut)))
      }catch(error){
        // a cut search that found no two ways: the read says that it was cut
        if(error instanceof Refused)
          return error.code==='limit_reached'?{ok:true}:fail(error.code,null,[],error.at??null)
        throw error
      }
    }
    return {ok:true}
  }

  // ---- changes
  // One patch op on a copy of the body. A refusal leaves the whole patch unapplied.
  const ops={
    'split-edge'(body,{edge:id,node,keep}){
      const diagram=body.diagrams.find(held=>held.edges.some(edge=>edge.id===id))??refuse('invalid_input')
      const used=new Set(body.diagrams.flatMap(held=>[held,...held.nodes,...held.edges].map(part=>part.id)))
      const added=node.id+'-edge'
      if(used.has(node.id) || used.has(added)) refuse('invalid_input')
      const at=diagram.edges.findIndex(edge=>edge.id===id), edge=diagram.edges[at]
      diagram.nodes.push({id:node.id,label:node.label,shape:node.shape})
      // The half that keeps the ID keeps its place. The new one goes to the end.
      diagram.edges[at]={...edge,...(keep==='first'?{to:node.id}:{from:node.id})}
      const [from,to]=keep==='first'?[node.id,edge.to]:[edge.from,node.id]
      diagram.edges.push({id:added,from,to,label:''})
    },
    'set-label'(body,{node:id,label}){
      const node=body.diagrams.flatMap(diagram=>diagram.nodes).find(held=>held.id===id)??refuse('invalid_input')
      node.label=label
    },
    // From the one place where `from` stands to the end of the first `to` there, both included.
    'replace-text'(body,{from,to,text}){
      const start=from?body.text.indexOf(from):-1
      if(start<0 || body.text.indexOf(from,start+1)>=0) refuse('invalid_input','from')
      const end=to?body.text.indexOf(to,start):-1
      if(end<0) refuse('invalid_input','to')
      body.text=body.text.slice(0,start)+text+body.text.slice(end+to.length)
    },
    // Text behind the end of a note is a rule of patchText, which these products do not have.
    append(){ refuse('unsupported') }
  }
  function patched(body,{content,changes}){
    const made=structuredClone(body)
    if(content!==null) made.text=content
    for(const change of changes) (Object.hasOwn(ops,change.op)?ops[change.op]:()=>refuse('invalid_input'))(made,change)
    return made
  }

  const input=(view,command)=>command.input??JSON.parse(view.text(command.textId).text)
  const rowChange=(table,value)=>({table,id:value.id,value})
  const stamped=(command,author)=>({operation:command.operation,digest:command.digest,author})

  // The note that the command targets, at the revision it names, for an actor of its account.
  function target(view,command){
    const note=item(view,{kind:'note',id:command.target.id})
    if(note===null || note.account!==command.actor.account) refuse('not_found')
    if(note.revision!==command.target.revision) refuse('stale_revision')
    return note
  }

  function stage(view,command,author){
    const {note:noteId,base_revision:base,title,content=null,changes=[]}=input(view,command)
    const note=command.action==='notes.draft.new'?null:target(view,command)
    if(note && (noteId!==note.id || base!==note.revision)) refuse('stale_revision')
    const patch={title:title??null,content,changes}
    patched(note?.body??{text:'',diagrams:[]},patch)
    const id='draft_'+command.operation.slice(3)
    const value={kind:'draft',id,revision:1,title:note?.title??patch.title,account:command.actor.account,
      workspace:command.workspace,draftedBy:null,withheld:note?.withheld??false,
      restrictedTo:note?.restrictedTo??'none',draftOf:command.actor.kind==='connection'?command.actor.id:'none',
      ownerOfChat:note?.ownerOfChat??'none',universe:'none',status:'known',...stamped(command,author),
      body:{note:note?.id??'new',base:note?.revision??null,...patch,patchDigest:patchDigest(patch),
        expires:clock.now()+limits.drafts.days*day}}
    return {ok:true,changes:[rowChange('drafts',value)],revision:null,
      evidence:{kind:'digest',ref:value.body.note,sha:value.body.patchDigest},data:[]}
  }

  const saved=(note,changes)=>({ok:true,changes:[rowChange('notes',note),...changes],revision:note.revision,
    evidence:{kind:'revision',ref:note.id,sha:sha(note.body)},data:[]})

  // The body before a save is kept under the operation that saved, for notes.undo.
  function save(view,command,draft,author){
    const {note:noteId,base,title}=draft.body
    if(clock.now()>draft.body.expires) refuse('expired')
    const dropped={table:'drafts',id:draft.id,value:null}
    if(noteId==='new'){
      const hex=sha(command.operation).slice(7)
      const id=[hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'8'+hex.slice(17,20),hex.slice(20,32)].join('-')
      const {kind,revision,account,workspace,withheld,restrictedTo,ownerOfChat,universe,status}=draft
      return saved({kind:'note',id,revision,title,account,workspace,withheld,restrictedTo,draftOf:'none',ownerOfChat,
        universe,status,draftedBy:draft.author.kind==='connection'?draft.author:null,...stamped(command,author),
        body:{...patched({text:'',diagrams:[]},draft.body),published:null}},[dropped])
    }
    const note=target(view,command)
    if(base!==note.revision) refuse('stale_revision')
    const before=JSON.stringify(note.body), prev='prev_'+command.operation.slice(3)
    const kept={id:prev,author:note.author,text:before,bytes:Buffer.byteLength(before),sha:sha(Buffer.from(before))}
    // A connection's text may stay in the note through later saves, so the row goes on saying who drafted it.
    const draftedBy=draft.author.kind==='connection'?draft.author:note.draftedBy
    return saved({...note,draftedBy,title:title??note.title,revision:note.revision+1,...stamped(command,author),
      body:patched(note.body,draft.body)},[dropped,{table:'texts',id:prev,value:kept}])
  }

  function undo(view,command,author){
    const note=target(view,command)
    const {operation}=input(view,command)
    // only the commit that made this revision of this note can be taken back
    if(note.operation!==operation) refuse('stale_revision')
    const before=view.text('prev_'+operation.slice(3))?.text??refuse('not_found')
    return saved({...note,revision:note.revision+1,...stamped(command,author),body:JSON.parse(before)},[])
  }

  function change(view,{command,item:held,author}){
    try{
      if(command.action==='notes.draft.new' || command.action==='notes.draft.change') return stage(view,command,author)
      if(command.action==='notes.save') return save(view,command,held??refuse('not_found'),author)
      if(command.action==='notes.undo') return undo(view,command,author)
      return no('unsupported')
    }catch(error){
      if(error instanceof Refused) return no(error.code,error.at?{at:error.at}:{})
      throw error
    }
  }

  // ---- what stands
  const carrying=(view,operation)=>['drafts','notes'].flatMap(table=>view.rows(table))
    .find(row=>row.operation===operation)??null
  const standing=row=>row.kind==='draft'?{revision:null,sha:row.body.patchDigest}
    :{revision:row.revision,sha:sha(row.body)}

  function readBack(view,{operation}){
    const row=carrying(view,operation)
    return row && standing(row)
  }
  function find(view,operation){
    const row=carrying(view,operation)
    if(!row) return null
    const {revision,sha:digestOf}=standing(row)
    return {target:{kind:row.kind,id:row.id,revision},revision,sha:digestOf,digest:row.digest}
  }

  return Object.freeze({item,precheck,read,change,readBack,find})
}

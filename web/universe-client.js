import {BUILTINS} from './universe-builtin.js'
import {colourOf} from './universe-colours.js'
import {createUniverseRecovery,openUniverseBytes,openUniverseGraph,sealUniverseBytes,sealUniverseGraph,
  importUniverseKey,universeDecode,universeEncode,universeId,universeKeyBytes,universeOriginalLimit} from './universe-crypto.js'

export const newUniverse=()=>({schema:1,entries:[],themes:[],machines:[],proposals:[],reviewed:[],garbage:[],
  settings:{learning:true,provider:'',model:'',effort:''}})
export const universeKinds=['Note','Chat','Workflow','Diagram','File','Media','Skill']
// The name that is filled in for one more Universe, where there are count of them.
export const suggestedName=count=>count===1?'My Second Workspace':count===2?'My Third Workspace':'Workspace '+(count+1)
export const planetDesigns=['amber','azure','ember','lilac','sage','ivory']
export {universeReference,universeReferences} from './workflows.js'
export const universeName=(text,limit=120)=>String(text||'').trim().replace(/[\p{C}]/gu,' ').slice(0,limit)
export const matchUniverse=(entry,query)=>!query || query.toLowerCase().trim().split(/\s+/).every(word=>
  [entry.title,entry.text,...entry.tags].some(value=>value.toLowerCase().includes(word)))

export function universeHttp(base='/api/universe',authorized=()=>({})){
  async function request(method,id,body,signal){
    const headers={...authorized()}
    if(body!==undefined) headers['Content-Type']=id?'application/octet-stream':'application/json'
    const res=await fetch(base+(id?'/'+id:''),{method,headers,body,signal,cache:'no-store',credentials:'same-origin'})
    if(!res.ok){
      const message=({401:'Sign in again to access Universe.',403:'Universe access has changed.',404:'This original is unavailable.',
        409:'Universe changed on another device. Reload and try again.',413:'Choose an original up to 25 MiB.'})[res.status]
      throw Object.assign(Error(message||'Universe storage is unavailable. Try again.'),{status:res.status})
    }
    return res
  }
  return {
    most:base.endsWith('local-universe')?Infinity:universeOriginalLimit,
    read:async signal=>(await request('GET',undefined,undefined,signal)).json(),
    write:(value,signal)=>request('PUT',undefined,JSON.stringify(value),signal),
    original:async(method,id,body,signal)=>{
      const res=await request(method,id,body,signal)
      if(method==='GET') return new Uint8Array(await res.arrayBuffer())
    }
  }
}

// Use the existing encrypted task relay for a paired coordinator's local
// Universe. The graph and originals retain their own ciphertext and revisions.
export function universeRelay(send){
  const chunkSize=180_000
  async function upload(id,bytes,signal){
    const {transfer}=await send({op:'begin',id,length:bytes.length},signal)
    try{
      for(let offset=0;offset<bytes.length;offset+=chunkSize){
        signal?.throwIfAborted()
        await send({op:'chunk',id,transfer,offset,chunk:universeEncode(bytes.subarray(offset,offset+chunkSize))},signal)
      }
      await send({op:'commit',id,transfer},signal)
    }catch(error){
      void send({op:'cancel',id,transfer}).catch(()=>{})
      throw error
    }
  }
  return {
    most:Infinity,
    async read(signal){
      const first=await send({op:'read',offset:0},signal)
      let ciphertext=first.chunk
      while(ciphertext.length<first.end){
        const {chunk}=await send({op:'read',offset:ciphertext.length,version:first.version},signal)
        if(!chunk) throw Error('Could not read the complete Universe.')
        ciphertext+=chunk
      }
      return {scope:first.scope,row:{version:first.version,ciphertext}}
    },
    write:(value,signal)=>upload(undefined,new TextEncoder().encode(JSON.stringify(value)),signal),
    async original(method,id,bytes,signal){
      if(method==='PUT') return upload(id,new Uint8Array(bytes),signal)
      if(method==='DELETE') return send({op:'delete',id},signal)
      const first=await send({op:'read',id,offset:0},signal)
      const data=new Uint8Array(first.end)
      let part=first,offset=0
      while(offset<data.length){
        const chunk=universeDecode(part.chunk)
        if(!chunk.length) throw Error('Could not read the complete original.')
        data.set(chunk,offset)
        offset+=chunk.length
        if(offset<data.length) part=await send({op:'read',id,offset},signal)
      }
      return data
    }
  }
}

// Contract 5.21, THE PAGE: what a line between two ends means, by the Relationship contract of plan 11.
const endKind=id=>typeof id!=='string'?'':BUILTINS.includes(id)?'builtin':id==='intelligence' || id==='system'?id:
  id.startsWith('theme:')?(universeId.test(id.slice(6))?'theme':''):id.startsWith('machine:')?(id.length>8?'machine':''):
  universeId.test(id)?'entry':''
const pairMeaning={
  'entry theme':'Membership: the entry belongs to this theme.',
  'entry machine':'Applicability: the entry is for tasks on this machine. It does not enrol, replicate or authorise the machine.',
  'machine theme':'Applicability: the entries of this theme are for tasks on this machine. It does not enrol, replicate or authorise the machine.',
  'entry intelligence':'Discovery: Luma Intelligence may find this entry when it is relevant.',
  'intelligence theme':'Discovery: Luma Intelligence may find the entries of this theme when they are relevant.',
  'entry entry':'Related evidence: neither an instruction nor permission to use tools.'}
// arrow: today's arrow, which says a direction and narrows nobody. It starts anywhere but at a machine.
function checkEnds({from,to,arrow}){
  const kinds=[endKind(from),endKind(to)].sort(),pair=kinds.join(' ')
  const refuse=says=>({ok:false,says})
  if(kinds.includes('')) return refuse('A line joins entries, themes, machines and Luma Intelligence only.')
  if(from===to) return refuse('A line needs two different ends.')
  if(kinds.includes('builtin')) return refuse('Workflows, Notes, Goals and Schedules take no lines.')
  if(kinds.includes('system')) return refuse('System is core guidance for every Universe. No line leads to it.')
  if(arrow) return String(from).startsWith('machine:')?refuse('An arrow cannot start at a machine.'):{ok:true,says:''}
  if(pairMeaning[pair]) return {ok:true,says:pairMeaning[pair]}
  if(pair==='theme theme') return refuse('Only an entry becomes a member of a theme.')
  return refuse('A machine takes an entry or a theme, and nothing else.')
}

// Who may read each entry, as the rows of hub/universe-rows.js say it: the intersection of the machines of its
// Universe, its own machine, the lines with scope at it and at its themes, and what was kept. 'none': not narrowed.
function restrictions(root){
  const found=new Map()
  for(const space of [root,...(root.universes||[])]){
    const scoped=new Map()
    for(const edge of space.edges||[]) if(edge.kind==='line' && edge.scope===true)
      for(const [point,other] of [[edge.from,edge.to],[edge.to,edge.from]])
        if(String(other).startsWith('machine:')) scoped.set(point,[...(scoped.get(point)||[]),other.slice(8)])
    for(const entry of space.entries){
      const parts=[]
      if(space.members) parts.push(space.members)
      if(entry.machine) parts.push([entry.machine])
      for(const point of [entry.id,...(entry.themes||[]).map(theme=>'theme:'+theme)]) if(scoped.has(point)) parts.push(scoped.get(point))
      if(entry.kept) parts.push(entry.kept)
      found.set(entry.id,parts.length?[...new Set(parts[0])].filter(id=>parts.every(part=>part.includes(id))).sort():'none')
    }
  }
  return found
}
// A write never widens by itself: an entry that more machines could read after it keeps its former set in kept,
// in the same write, until confirmWider.
function keepNarrow(root,before){
  const after=restrictions(root)
  for(const space of [root,...(root.universes||[])]) for(const entry of space.entries){
    const was=before.get(entry.id),now=after.get(entry.id)
    if(was && was!=='none' && (now==='none' || now.some(id=>!was.includes(id)))) entry.kept=was
  }
}
const originalsOf=graph=>[...(graph.garbage||[]),...(graph.entries||[]).flatMap(entry=>[entry.original?.id,...(entry.files||[]).map(file=>file.id)])].filter(Boolean)
// The ID of the first graph of a document, which has none of its own (Contract 5.21, IDS).
async function firstUniverseId(scope){
  if(scope.startsWith('luma-local:')) return scope.slice(11)
  const hex=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope)))].map(byte=>byte.toString(16).padStart(2,'0')).join('')
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-')
}
const dayMs=86_400_000

// removedDays is null for every caller: a removed Universe stays until it is restored. Only a test hands in a number.
export function universeClient(storage,{removedDays=null,now=Date.now}={}){
  let active,epoch=0
  const queue={tail:Promise.resolve()}
  function serial(fn){
    const work=queue.tail.then(fn)
    queue.tail=work.catch(()=>{})
    return work
  }
  function verify(entry){
    if(entry!==active || !entry) throw Error('Unlock Universe.')
    return entry
  }
  async function read(signal){
    const entry=verify(active)
    const data=await storage.read(signal)
    verify(entry)
    if(data.scope!==entry.scope || !data.row){active=undefined;throw Error('Universe access has changed. Unlock it again.')}
    const graph=await openUniverseGraph(entry.key,data.row)
    verify(entry)
    return {graph,version:data.row.version,entry}
  }
  async function persist(entry,version,graph,signal){
    verify(entry)
    const next=crypto.randomUUID()
    const ciphertext=await sealUniverseGraph(entry.key,next,graph)
    verify(entry)
    await storage.write({version:next,expected:version,ciphertext},signal)
    verify(entry)
  }
  async function unlock(recovery,initialize=false){
    const current=++epoch
    active?.raw.fill(0)
    active=undefined
    const data=await storage.read()
    if(current!==epoch) return
    if(!data.row && !initialize) throw Error('Create Universe on this account first.')
    if(data.row && initialize) throw Error('Universe already exists. Enter its recovery key.')
    const raw=await universeKeyBytes(recovery,data.scope)
    const entry={scope:data.scope,key:await importUniverseKey(raw),raw}
    if(current!==epoch) return
    if(data.row) await openUniverseGraph(entry.key,data.row)
    if(current!==epoch) return
    active=entry
    try{if(!data.row) await persist(entry,null,newUniverse())}
    catch(error){if(active===entry) active=undefined;throw error}
  }
  function scoped(spaceId){
  function project(root){
    const graph=spaceId?root.universes?.find(item=>item.id===spaceId):root
    if(!graph) throw Error('This Universe is no longer available.')
    return graph
  }
  // One write. guard keeps what would widen (keepNarrow), and whole hands the update the document in place of
  // the one Universe of this client.
  function commit(update,{whole=false,guard=true}={}){
    const key=active
    return serial(async()=>{
      verify(key)
      const {graph,version,entry}=await read()
      const before=guard && restrictions(graph)
      const value=update(whole?graph:project(graph))
      if(guard) keepNarrow(graph,before)
      if(removedDays!==null && graph.removed){
        const old=graph.removed.filter(item=>Date.parse(item.at)<now()-removedDays*dayMs)
        for(const item of old) graph.garbage.push(...originalsOf(item.graph))
        graph.removed=graph.removed.filter(item=>!old.includes(item))
        if(!graph.removed.length) delete graph.removed
      }
      await persist(entry,version,graph)
      return value
    })
  }
  const change=update=>commit(update)
  // The edits of a line, each as the update of one write. effect runs the same update and writes nothing.
  function present(graph,id){
    const kind=endKind(id)
    if(kind==='entry'?!graph.entries.some(entry=>entry.id===id):kind==='theme' && !graph.themes.some(theme=>'theme:'+theme.id===id))
      throw Error('That end is no longer in this Universe.')
  }
  const holds=(from,to)=>{
    const kinds=[endKind(from),endKind(to)]
    return kinds.includes('machine') && (kinds.includes('entry') || kinds.includes('theme'))
  }
  const member=(from,to)=>[endKind(from),endKind(to)].sort().join(' ')==='entry theme'
  const lineEdits={
    line:({from,to,label,scope,arrow})=>graph=>{
      const {ok,says}=checkEnds({from,to,arrow})
      if(!ok) throw Error(says)
      present(graph,from)
      present(graph,to)
      if(arrow){
        if(graph.edges?.some(edge=>edge.kind==='arrow' && edge.from===from && edge.to===to))
          throw Error('That arrow is there already.')
        const edge={id:crypto.randomUUID(),from,to,kind:'arrow'}
        graph.edges=[...(graph.edges||[]),edge]
        return edge
      }
      if(scope && !holds(from,to)) throw Error('Only a line to a machine holds an entry or a theme to it.')
      if(member(from,to)){
        if(label) throw Error('A membership line has no label.')
        const [id,theme]=endKind(from)==='entry'?[from,to.slice(6)]:[to,from.slice(6)]
        const entry=graph.entries.find(row=>row.id===id)
        if(entry.themes.includes(theme)) throw Error('This entry is in that theme already.')
        entry.themes=[...entry.themes,theme]
        return {from,to,kind:'membership'}
      }
      if(graph.edges?.some(edge=>edge.kind==='line' && (edge.from===from && edge.to===to || edge.from===to && edge.to===from)))
        throw Error('That line is there already.')
      const name=universeName(label,80)
      const edge={id:crypto.randomUUID(),from,to,kind:'line',...(name?{label:name}:{}),...(scope?{scope:true}:{})}
      graph.edges=[...(graph.edges||[]),edge]
      return edge
    },
    moveLine:([id,end,to])=>graph=>{
      const edge=graph.edges?.find(row=>row.id===id)
      if(!edge || end!=='from' && end!=='to') throw Error('That line is no longer in this Universe.')
      const next={...edge,[end]:to}
      const {ok,says}=checkEnds(next)
      if(!ok) throw Error(says)
      present(graph,to)
      if(edge.kind==='line' && member(next.from,next.to)) throw Error('A line between an entry and a theme is membership. Add the entry to the theme.')
      edge[end]=to
      if(edge.scope && !holds(edge.from,edge.to)) delete edge.scope
      return edge
    },
    removeLine:id=>graph=>{
      if(!graph.edges?.some(edge=>edge.id===id)) throw Error('That line is no longer in this Universe.')
      graph.edges=graph.edges.filter(edge=>edge.id!==id)
    }
  }
  // effect(change): change is an update as change takes it, or {line:{from,to,label,scope}}, {moveLine:[edge ID,end,id]}
  // or {removeLine:edge ID}. after is what the entry would have once the owner has confirmed.
  async function effect(change){
    const {graph}=await read()
    const before=restrictions(graph),[name]=typeof change==='function'?[]:Object.keys(change)
    ;(name?lineEdits[name](change[name]):change)(project(graph))
    const after=restrictions(graph),changed={}
    for(const [id,was] of before){
      const now=after.get(id)
      if(now!==undefined && JSON.stringify(was)!==JSON.stringify(now)) changed[id]={before:was,after:now}
    }
    return changed
  }
  const confirmWider=ids=>commit(graph=>{for(const entry of graph.entries) if(ids.includes(entry.id)) delete entry.kept},{guard:false})
  // A removed Universe lies whole in root.removed. The first one, which has no ID in the document, leaves an empty one.
  async function removeUniverse(id){
    const first=await firstUniverseId(verify(active).scope)
    return commit(root=>{
      const at=new Date(now()).toISOString()
      if(!id || id===first){
        const {universes,removed,...graph}=root
        for(const key of Object.keys(graph)) delete root[key]
        Object.assign(root,newUniverse(),{removed:[...(removed||[]),{at,id:null,name:graph.name||'',graph}]})
        return
      }
      const space=root.universes?.find(item=>item.id===id)
      if(!space) throw Error('That Universe is no longer here.')
      root.universes=root.universes.filter(item=>item!==space)
      if(root.home===id) delete root.home
      root.removed=[...(root.removed||[]),{at,id,name:space.name||'',graph:space}]
    },{whole:true})
  }
  // further: it came back as one more Universe under a new ID, because nothing that exists is replaced.
  async function restoreUniverse(id,at){
    const first=await firstUniverseId(verify(active).scope)
    return commit(root=>{
      const own=!id || id===first
      const item=root.removed?.find(row=>row.at===at && (own?row.id===null:row.id===id))
      if(!item) throw Error('That removed Universe is no longer here.')
      const removed=root.removed.filter(row=>row!==item)
      if(removed.length) root.removed=removed
      else delete root.removed
      if(own && !root.entries.length && !root.themes.length){
        const {universes,garbage}=root
        for(const key of Object.keys(root)) if(key!=='removed') delete root[key]
        Object.assign(root,item.graph,{garbage:[...(item.graph.garbage||[]),...garbage]},universes?{universes}:{})
        return {id:first,further:false}
      }
      const further=own || !!root.universes?.some(space=>space.id===id)
      const space={...item.graph,id:further?crypto.randomUUID():id,...(own?{name:item.name}:{})}
      root.universes=[...(root.universes||[]),space]
      return {id:space.id,further}
    },{whole:true})
  }
  // The Universes of this document: first is the oldest, default the one that new chats start in.
  async function universes(){
    const {graph,entry}=await read()
    const first=await firstUniverseId(entry.scope)
    const spaces=[graph,...(graph.universes||[])]
    const home=graph.home && spaces.some(space=>space.id===graph.home)?graph.home:first
    const local=entry.scope.startsWith('luma-local:')
    return spaces.map((space,at)=>{
      const id=space.id||first
      return {id,name:universeName(space.name),first:local && !at,default:local && id===home,
        colour:colourOf(space.colour),members:space.members??null,entries:space.entries}
    })
  }
  async function makeDefault(id){
    const first=await firstUniverseId(verify(active).scope)
    return commit(root=>{
      if(!id || id===first) delete root.home
      else if(root.universes?.some(space=>space.id===id)) root.home=id
      else throw Error('That Universe is not there.')
    },{whole:true})
  }
  // One entry goes to another Universe of this document with its ID, original and files. Its themes and lines stay
  // behind. The guard of every write keeps it from reaching a computer that could not read it before.
  async function moveEntry(id,to){
    const first=await firstUniverseId(verify(active).scope)
    return commit(root=>{
      const spaces=[root,...(root.universes||[])]
      const from=spaces.find(space=>space.entries.some(entry=>entry.id===id))
      const into=spaces.find(space=>(space.id||first)===to)
      if(!from) throw Error('This entry was removed.')
      if(!into || into===from) throw Error('Choose another Universe.')
      const entry=from.entries.find(entry=>entry.id===id)
      from.entries=from.entries.filter(row=>row!==entry)
      for(const row of from.entries) row.related=row.related.filter(other=>other!==id)
      if(from.edges) from.edges=from.edges.filter(edge=>edge.from!==id && edge.to!==id)
      if(from.layout) delete from.layout[id]
      into.entries.push({...entry,themes:[],related:[],changedAt:new Date().toISOString()})
    },{whole:true})
  }
  // The computers that can read an entry, or 'none' where it is not narrowed.
  const readers=async id=>restrictions((await read()).graph).get(id)??'none'
  async function removed(){
    const {graph,entry}=await read()
    const first=await firstUniverseId(entry.scope)
    return (graph.removed||[]).map(({id,name,at,graph:space})=>({id:id??first,name,at,entries:space?.entries?.length??0,
      until:removedDays===null?null:new Date(Date.parse(at)+removedDays*dayMs).toISOString()}))
  }
  async function withOriginal(file,id,update){
    const key=verify(active)
    const files=Array.isArray(file)?file:file?[file]:[]
    const uploaded=[]
    try{
      for(const file of files){
        if(file.size>(storage.most??universeOriginalLimit)) throw Error('This file is over 25 MB, the most the Universe store takes. Split or shrink it.')
        const item={id:uploaded.length?crypto.randomUUID():id,name:universeName(file.name,220)||'Original',type:file.type}
        const boxed=await sealUniverseBytes(key.key,'original',item.id,await file.arrayBuffer())
        verify(key)
        await storage.original('PUT',item.id,boxed)
        uploaded.push(item)
      }
      return await change(graph=>{verify(key);return update(graph,uploaded[0],uploaded.slice(1))})
    }catch(error){
      if(uploaded.length && key===active) try{
        const {graph}=await read()
        for(const {id} of uploaded) if(!project(graph).entries.some(entry=>entry.original?.id===id || entry.files?.some(f=>f.id===id))){
          verify(key)
          await storage.original('DELETE',id)
        }
      }catch{}
      throw error
    }
  }
  function organize(graph,input){
    const {newTheme,...data}=input
    if(newTheme){
      let group=graph.themes.find(t=>t.title.toLowerCase()===newTheme.toLowerCase())
      if(!group){
        group={id:crypto.randomUUID(),title:newTheme}
        graph.themes.push(group)
      }
      data.themes=[...new Set([...data.themes,group.id])]
    }
    return data
  }
  function add(input,file,{unique=false}={}){
    const id=crypto.randomUUID()
    return withOriginal(file,id,(graph,original,files)=>{
      if(unique && graph.entries.some(entry=>entry.kind===input.kind && entry.title===input.title && entry.text===input.text))
        throw Error('This entry is already in the destination Universe.')
      const entry={...organize(graph,input),id,design:planetDesigns[crypto.getRandomValues(new Uint32Array(1))[0]%planetDesigns.length],
        ...(original?{original,files}:{}),createdAt:new Date().toISOString()}
      graph.entries.push(entry)
      return entry
    })
  }
  function edit(id,input,file,{removeOriginal=false}={}){
    return withOriginal(file,crypto.randomUUID(),(graph,original,files)=>{
      const entry=graph.entries.find(row=>row.id===id)
      if(!entry) throw Error('This entry was removed. Reload Universe.')
      if(removeOriginal){
        for(const file of entry.files||[]) graph.garbage.push(file.id)
        delete entry.files
        if(entry.original) graph.garbage.push(entry.original.id)
        delete entry.original
      }
      if(original){
        if(entry.original) entry.files=[...(entry.files||[]),original,...files]
        else Object.assign(entry,{original,files})
      }
      const data={...organize(graph,input),changedAt:new Date().toISOString()}
      if(graph.layout && JSON.stringify(data.themes)!==JSON.stringify(entry.themes)) delete graph.layout[id]
      Object.assign(entry,data)
    })
  }
  async function original(id,fileId){
    const {graph,entry}=await read()
    const row=project(graph).entries.find(row=>row.id===id)
    const file=fileId?[row?.original,...(row?.files||[])].find(f=>f?.id===fileId):row?.original
    if(!file || !universeId.test(file.id)) throw Error('This original is unavailable.')
    const bytes=await storage.original('GET',file.id)
    verify(entry)
    const content=await openUniverseBytes(entry.key,'original',file.id,bytes)
    verify(entry)
    return {blob:new Blob([content]),name:file.name,type:file.type}
  }
  async function clean(){
    const {graph,entry}=await read()
    for(const id of project(graph).garbage){
      verify(entry)
      try{await storage.original('DELETE',id)}catch(error){if(error?.status!==404) throw error}
      await change(current=>{current.garbage=current.garbage.filter(value=>value!==id)})
    }
  }
  async function unlockWithDataKey(readKey){
    const current=++epoch
    const {scope,row}=await storage.read()
    if(!row || current!==epoch) return
    const {dataKey}=await readKey()
    if(current!==epoch) return
    const raw=universeDecode(dataKey)
    try{
      const key=await importUniverseKey(raw)
      await openUniverseGraph(key,row)
      if(current===epoch) active={scope,key,raw}
    }finally{if(active?.raw!==raw) raw.fill(0)}
  }
  return {scoped,unlock,unlockWithDataKey,add,edit,change,original,clean,createRecovery:createUniverseRecovery,
    line:input=>commit(lineEdits.line(input)),moveLine:(...input)=>commit(lineEdits.moveLine(input)),
    removeLine:id=>commit(lineEdits.removeLine(id)),check:checkEnds,effect,confirmWider,removeUniverse,restoreUniverse,removed,
    universes,makeDefault,moveEntry,readers,
    snapshot:signal=>read(signal).then(({graph})=>project(graph)),
    status:async()=>({exists:!!(await storage.read()).row}),
    unlocked:()=>!!active,
    async enrollmentKey(){
      const {entry}=await read()
      verify(entry)
      return universeEncode(entry.raw)
    },
    lock(){epoch++;active?.raw.fill(0);active=undefined},
    async search(query,signal){
      if(!active) return []
      const {graph}=await read(signal)
      return [graph,...(graph.universes||[])].flatMap(space=>{
        const entries=space.entries.filter(entry=>matchUniverse(entry,query))
        return entries.map(entry=>space.id?{...entry,universe:space.name+' · '+space.id.slice(0,8)}:entry)
      })
    }}
  }
  return scoped()
}

// Include the origin alongside each result. Entries with the same title in
// different universes stay distinct.
const pendingSearchUnlocks=new WeakMap()
export async function searchUniverses(spaces,query,signal){
  const results=await Promise.allSettled(spaces.map(async({label,client,unlock})=>{
    signal?.throwIfAborted()
    if(!client.unlocked() && unlock){
      let pending=pendingSearchUnlocks.get(client)
      if(!pending){
        pending=client.unlockWithDataKey(unlock).finally(()=>pendingSearchUnlocks.delete(client))
        pendingSearchUnlocks.set(client,pending)
      }
      await pending
    }
    const entries=await client.search(query,signal)
    return entries.map(entry=>({...entry,universe:entry.universe||label}))
  }))
  signal?.throwIfAborted()
  return results.flatMap(result=>result.status==='fulfilled'?result.value:[])
}

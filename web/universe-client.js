import {createUniverseRecovery,openUniverseBytes,openUniverseGraph,sealUniverseBytes,sealUniverseGraph,
  importUniverseKey,universeDecode,universeEncode,universeId,universeKeyBytes,universeOriginalLimit} from './universe-crypto.js'

export const newUniverse=()=>({schema:1,entries:[],themes:[],machines:[],proposals:[],reviewed:[],garbage:[],
  settings:{learning:true,provider:'',model:'',effort:''}})
export const universeKinds=['Note','Chat','Workflow','Diagram','File','Media','Skill']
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

export function universeClient(storage){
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
  function change(update){
    const key=active
    return serial(async()=>{
      verify(key)
      const {graph,version,entry}=await read()
      const value=update(project(graph))
      await persist(entry,version,graph)
      return value
    })
  }
  async function withOriginal(file,id,update){
    const key=verify(active)
    const files=Array.isArray(file)?file:file?[file]:[]
    const uploaded=[]
    try{
      for(const file of files){
        if(file.size>universeOriginalLimit) throw Error('Choose an original up to 25 MiB.')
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
      const data=organize(graph,input)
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
    snapshot:signal=>read(signal).then(({graph})=>project(graph)),
    status:async()=>({exists:!!(await storage.read()).row}),
    unlocked:()=>!!active,
    async enrollmentKey(){
      const {entry}=await read()
      verify(entry)
      return universeEncode(entry.raw)
    },
    lock(){epoch++;active?.raw.fill(0);active=undefined},
    async search(query,signal,includeSystem=false){
      if(!active) return []
      const {graph}=await read(signal)
      return [graph,...(graph.universes||[])].flatMap(space=>{
        const entries=space.entries.filter(entry=>matchUniverse(entry,query))
        if(includeSystem && (!query || 'system luma intelligence guidance'.includes(query.toLowerCase())))
          entries.unshift({id:'system',title:'System',kind:'Luma Intelligence guidance'})
        return entries.map(entry=>space.id?{...entry,universe:space.name+' · '+space.id.slice(0,8)}:entry)
      })
    }}
  }
  return scoped()
}

// Include the origin alongside each result. Entries with the same title in
// different universes stay distinct, including each universe's System node.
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
    const entries=await client.search(query,signal,true)
    return entries.map(entry=>({...entry,universe:entry.universe||label}))
  }))
  signal?.throwIfAborted()
  return results.flatMap(result=>result.status==='fulfilled'?result.value:[])
}

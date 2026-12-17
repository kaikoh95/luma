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
  function change(update){
    const key=active
    return serial(async()=>{
      verify(key)
      const {graph,version,entry}=await read()
      const value=update(graph)
      await persist(entry,version,graph)
      return value
    })
  }
  async function add(input,file){
    const key=verify(active),id=crypto.randomUUID()
    if(file && file.size>universeOriginalLimit) throw Error('Choose an original up to 25 MB.')
    const original=file?{id,name:universeName(file.name,220)||'Original',type:file.type}:undefined
    if(file){
      const boxed=await sealUniverseBytes(key.key,'original',id,await file.arrayBuffer())
      verify(key)
      await storage.original('PUT',id,boxed)
    }
    try{return await change(graph=>{
      verify(key)
      const entry={...input,id,design:planetDesigns[crypto.getRandomValues(new Uint32Array(1))[0]%planetDesigns.length],
        ...(original?{original}:{}),createdAt:new Date().toISOString()}
      graph.entries.push(entry)
      return entry
    })}catch(error){
      // A timeout can happen after a commit. Read the current graph before
      // removing the upload to avoid deleting a successfully linked object.
      if(file && key===active) try{
        const {graph}=await read()
        if(!graph.entries.some(e=>e.id===id)) await storage.original('DELETE',id)
      }catch{}
      throw error
    }
  }
  async function original(id){
    const {graph,entry}=await read()
    const file=graph.entries.find(row=>row.id===id)?.original
    if(!file || !universeId.test(file.id)) throw Error('This original is unavailable.')
    const bytes=await storage.original('GET',file.id)
    verify(entry)
    const content=await openUniverseBytes(entry.key,'original',file.id,bytes)
    verify(entry)
    return {blob:new Blob([content]),name:file.name,type:file.type}
  }
  async function clean(){
    const {graph,entry}=await read()
    for(const id of graph.garbage){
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
  return {unlock,unlockWithDataKey,add,change,original,clean,createRecovery:createUniverseRecovery,
    snapshot:signal=>read(signal).then(({graph})=>graph),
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
      return graph.entries.filter(entry=>matchUniverse(entry,query)).slice(0,20)
    }}
}

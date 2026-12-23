// What a product gets from the shell it is mounted in, the same in the app and in the portal (Contract 5.2).
import {createClient} from './engine-client.js'
import {loadingShell} from './loading-shell.js'

const CONTRACT=1

export function createShell({surface,send,today,state,go,toast,modal,scope,online,clock,document=globalThis.document,uuid}){
  const newClient=()=>createClient({send,surface,clock,uuid})
  const engineOf=()=>{
    const engine=state()?.engine
    return engine?.contract===CONTRACT?engine:null
  }
  let client=newClient(), seen=scope(), disposed=false
  // One record for each name, and for each host the record that is wanted in it.
  const records=new Map(), wanted=new Map()

  const kinds=new Map()
  const blocks=Object.freeze({
    add(kind,draw){
      if(kinds.has(kind)) throw new Error('block_taken')
      kinds.set(kind,draw)
    },
    draw:(host,item,shell)=>kinds.get(item.kind)?.(host,item,shell)??null
  })
  const shell=Object.freeze({
    surface,today,state,go,toast,modal,scope,online,blocks,
    get engine(){ return engineOf() && !disposed?client:null }
  })

  // A product mounts into an element of the shell, so that its nodes can leave a host and come back, to the same
  // host or to one that was drawn anew. display:contents keeps that element out of the layout.
  function newRecord(name,host){
    const element=document.createElement('div')
    element.style.display='contents'
    return {name,host,element,mount:null,pending:null,loading:null,failed:false,shown:false,dead:false}
  }
  function drop(record){
    record.dead=true
    record.loading?.cancel()
    record.element.remove()
    records.delete(record.name)
    if(wanted.get(record.host)===record) wanted.delete(record.host)
  }
  // Another name takes the host. A MOUNT is parked and keeps its state. What never mounted is forgotten.
  function leave(record){
    if(!record.mount) return drop(record)
    wanted.delete(record.host)
    if(!record.shown) return
    record.shown=false
    record.mount.park()
    record.element.remove()
  }
  function reset(){
    for(const record of [...records.values()]){
      drop(record)
      // One product that fails to dispose must not keep the others of an account alive.
      try{ record.mount?.dispose() }catch(error){ console.error(error) }
    }
    wanted.clear()
  }
  // Nothing of one account is seen by the next.
  function checkScope(){
    if(disposed || scope()===seen) return false
    seen=scope()
    reset()
    client.close()
    client=newClient()
    return true
  }

  async function start(record,load,seed){
    record.loading=loadingShell(record.element,{label:'Loading',clock,document})
    const gone=()=>{ checkScope(); return record.dead }
    try{
      const product=await load()
      if(gone()) return null
      record.mount=product.mount(record.element,shell,seed)
      // Where the product asked for a loading state of its own, that one took this over and this does nothing.
      record.loading.cancel()
      return record.mount
    }catch(error){
      if(gone()) return null
      console.error(error)
      record.failed=true
      record.loading.fail('This page did not load.',()=>{
        record.failed=false
        record.element.replaceChildren()
        record.pending=start(record,load,seed)
      })
      return null
    }finally{ record.pending=null }
  }

  function mount(name,host,load,seed){
    if(disposed) return Promise.resolve(null)
    checkScope()
    const there=wanted.get(host)
    if(there && there.name!==name) leave(there)
    let record=records.get(name)
    if(!record) records.set(name,record=newRecord(name,host))
    else if(wanted.get(record.host)===record) wanted.delete(record.host)
    const came=!record.shown || record.host!==host || ![...host.childNodes].includes(record.element)
    record.host=host
    wanted.set(host,record)
    if(came) host.replaceChildren(record.element)
    record.shown=true
    if(record.mount){
      record.mount.update(state())
      return Promise.resolve(record.mount)
    }
    // A load that failed waits for Try again: a shell mounts at every draw, and that is no retry.
    if(record.failed) return Promise.resolve(null)
    record.pending??=start(record,load,seed)
    return record.pending
  }

  return {
    shell,
    on:name=>engineOf()?.classes?.[name]==='v1',
    mount,
    update(next){
      if(disposed || checkScope()) return
      for(const record of records.values()) if(record.shown) record.mount?.update(next)
    },
    dispose(){
      if(disposed) return
      disposed=true
      reset()
      client.close()
    }
  }
}

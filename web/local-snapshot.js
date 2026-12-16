// In-memory only, scoped to one dashboard page. The app still runs its
// normal timers, progress checks and access updates on every refresh.
export const dashboardSections=Object.freeze(['jobs','goals','schedules','workflows','linkedWork','chatSessions','metrics','clips','notes','appCatalog','macCatalogs'])
function immutable(value){
  if(value && typeof value==='object' && !Object.isFrozen(value)){
    for(const key of Object.keys(value)) immutable(value[key])
    Object.freeze(value)
  }
  return value
}

export function localReader(){
  let saved
  return async read=>{
    const base=saved
    const fail=()=>{throw new Error('The dashboard changed. Refreshing the full view.')}
    try{
      const response=await read({'X-Luma-Snapshot':JSON.stringify(base?.tags||{})})
      if(!Object.hasOwn(response,'dashboardV1')){
        if(saved===base) saved=undefined
        return response
      }
      const {dashboardV1:tags,...state}=response
      if(state.self!=='mac' || state.account?.id!=='owner'){
        // Scope changed. Drop the whole base before the plain read. Never
        // attach omitted fields from the old account to the new one.
        if(saved===base) saved=undefined
        const full=await read({})
        if(full?.self!==state.self || full?.account?.id!==state.account?.id || Object.hasOwn(full,'dashboardV1')) fail()
        return full
      }
      if(!tags || typeof tags!=='object' || Array.isArray(tags)) fail()
      const values={}
      for(const [key,tag] of Object.entries(tags)){
        if(!dashboardSections.includes(key) || typeof tag!=='string' || !/^[\w-]{43}$/.test(tag)) fail()
        if(Object.hasOwn(state,key)) values[key]=immutable(state[key])
        else{
          if(!base || base.tags[key]!==tag || !Object.hasOwn(base.values,key)) fail()
          state[key]=values[key]=base.values[key]
        }
      }
      if(saved===base) saved={tags:Object.freeze(tags),values}
      return state
    }catch(error){
      if(saved===base) saved=undefined
      throw error
    }
  }
}

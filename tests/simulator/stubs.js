// The stubs of Contract P (12:604-630): just enough of later features for the checks. check(point) answers gate.check.

export function savedList({tools,allowed,check}){
  return {
    async list(){
      const {ok,code}=await check('held')
      return ok?{ok,tools:tools.filter(tool=>allowed.includes(tool))}:{ok,code}
    }
  }
}

// A token exchange that waits. Nothing is asked before release().
export function exchange({check}){
  let settle
  const waiting=new Promise(resolve=>{ settle=resolve })
  return {
    waiting,
    async release(){
      const {ok,code}=await check('send')
      settle(ok?{ok}:{ok,code})
      return waiting
    }
  }
}

// The filer: one lesson for each finished turn of the owner whose run is not marked learn:false.
export function lessons({journal}){
  const filed=new Map()
  const owners=({requester})=>requester.kind!=='connection' && requester.origin==='none'
  return {
    file(){
      const {view}=journal, added=[]
      for(const operation of view.recent(null,0)){
        const run=view.run(operation.run)
        if(!run || filed.has(run.id) || run.kind!=='turn' || run.state!=='done' || !run.learn || !owners(run)) continue
        const lesson={run:run.id,chat:run.chat,text:view.text(view.operation(run.operation).input)?.text}
        filed.set(run.id,lesson)
        added.push(lesson)
      }
      return structuredClone(added)
    },
    all:()=>structuredClone([...filed.values()])
  }
}

// An app from before the update, and an app that finds no Luma to talk to.
export const oldApp=()=>({call:async()=>({ok:false,code:'update_needed'})})
export const closedHub=({carried=false}={})=>({
  call:async()=>({ok:false,code:carried?'coordinator_offline':'luma_not_running'})
})

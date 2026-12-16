// Codex exec --json can omit model and effort. Ask the same verified CLI
// for its defaults at invocation time, without creating a thread or a turn.
// Keep just the two public values. Never save the configuration or catalog.
import {execution} from '../web/usage-report.js'

const packet=(id,method,params)=>JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n'
export function codexLookup(task){
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let tail='',initialized=false,complete=false,config=task?undefined:{},models
  return {
    input:packet(1,'initialize',{clientInfo:{name:'luma',version:'1'}}),
    read(chunk,stdin){
      if(complete) return
      const lines=(tail+decoder.decode(chunk,{stream:true})).split('\n')
      tail=lines.pop()
      for(const line of lines){
        if(!line.trim()) continue
        const {id,method,result,error}=JSON.parse(line)
        if(method || id==null) continue
        if(error || !result) throw Error()
        if(!initialized && id===1){
          initialized=true
          stdin.write(packet(undefined,'initialized',{})+
            packet(2,'model/list',{includeHidden:true,limit:250})+
            (task?packet(3,'config/read',{includeLayers:false}):''))
        }else if(initialized && id===2 && !models && Array.isArray(result.data)){
          // A partial list cannot establish whether the default is unique.
          if(result.nextCursor) throw Error()
          models=result.data.map(({id,model,isDefault,defaultReasoningEffort})=>
            ({id,model,isDefault,effort:defaultReasoningEffort}))
        }else if(initialized && id===3 && !config && result.config){
          const {model,model_reasoning_effort:effort}=result.config
          config={model,effort}
        }else throw Error()
        if(config && models){
          complete=true
          stdin.end()
          return
        }
      }
    },
    resolve(settings){
      if(!complete || settings?.defaults!=='cli') return settings
      // A native machine task honors CLI settings. Luma's isolated planner
      // ignores the user profile. Neither path changes the actual arguments.
      const selected=settings.model??config.model
      const matches=models.filter(m=>selected==null?m.isDefault===true:m.model===selected || m.id===selected)
      const found=matches.length===1?matches[0]:undefined
      const model=selected??found?.model
      const effort=settings.effort??config.effort??found?.effort
      const clean=execution({model,effort})
      if(!clean?.model || settings.model && !clean.effort) return settings
      return execution({...settings,...clean,cliDefault:{model:!settings.model,effort:!settings.effort}})
    }
  }
}

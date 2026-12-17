// Read defaults from the same verified CLI without starting a turn. Only
// allowlisted model, effort and sandbox values can reach an isolated plan.
import {execution} from '../web/usage-report.js'
import {codexDefaults} from './cli-preferences.js'

const packet=(id,method,params)=>JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n'
export function codexLookup(){
  const decoder=new TextDecoder('utf-8',{fatal:true})
  let tail='',initialized=false,complete=false,config,models,standardProvider
  function match(selected){
    const matches=models.filter(m=>selected==null?m.isDefault===true:m.model===selected || m.id===selected)
    if(matches.length===1) return matches[0]
  }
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
            packet(3,'config/read',{includeLayers:false}))
        }else if(initialized && id===2 && !models && Array.isArray(result.data)){
          // A partial list cannot establish whether the default is unique.
          if(result.nextCursor) throw Error()
          models=result.data.map(({id,model,isDefault,defaultReasoningEffort,supportedReasoningEfforts,hidden})=>
            ({id,model,isDefault,hidden,effort:defaultReasoningEffort,
              levels:supportedReasoningEfforts?.map(level=>level.reasoningEffort)}))
        }else if(initialized && id===3 && !config && result.config){
          const {model,model_reasoning_effort:effort,model_provider:provider,sandbox_mode:mode}=result.config
          standardProvider=provider==null || provider==='openai'
          const permission=['read-only','workspace-write'].includes(mode)?mode:undefined
          config=execution({model,effort,permission})??{}
        }else throw Error()
        if(config && models){
          complete=true
          stdin.end()
          return
        }
      }
    },
    catalog(){
      return complete && standardProvider?models.filter(m=>m.hidden===false):[]
    },
    planner(choice,support){
      // Never forward another provider's model to the built-in endpoint.
      // The original Luma options go through their own validation unchanged.
      if(!complete || !standardProvider) return {}
      return codexDefaults(support,choice,config,match(choice?.model || config.model))
    },
    // These labels describe the next run. They never become saved overrides.
    display(support){
      if(!complete || !standardProvider) return
      const defaults=this.planner(undefined,support)
      const {model,effort}=this.resolve({defaults:'cli'},defaults)
      return {model,effort,permission:defaults.permission||support.defaultPermission}
    },
    resolve(settings,defaults=config){
      if(!complete || settings?.defaults!=='cli') return settings
      const selected=settings.model || defaults.model || undefined
      const found=match(selected)
      const model=selected??found?.model
      const effort=settings.effort || defaults.effort || found?.effort
      const permission=settings.permission || defaults.permission
      const clean=execution({model,effort,permission})
      if(!clean?.model) return settings
      return execution({...settings,...clean,cliDefault:{model:!settings.model,effort:!settings.effort,
        permission:!settings.permission || settings.cliDefault?.permission}})
    }
  }
}

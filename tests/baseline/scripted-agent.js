// A made-up Claude Code for the product's own worker adapter (hub/agent-workers.js nativeWorkers({find,start})).
// What the adapter writes to the program's standard input holds instruction text. It is handed to observe once,
// so that the caller can take lengths, and nothing of it is kept, echoed or logged here.
import {spawn} from 'node:child_process'

const flags='--safe-mode --restricted --strict-mcp-config --tools --output-format --permission-prompts\n  --permission-mode <mode>\n  [possible values: auto, plan, dontAsk]'
const print=text=>'process.stdout.write('+JSON.stringify(text)+')'
const report=result=>({type:'result',subtype:'success',is_error:false,result})
export const madeUpUsage={input_tokens:1000,output_tokens:50,cache_read_input_tokens:200,cache_creation_input_tokens:100}
export const finishDecision=JSON.stringify({tool:'finish',input:'{}',answer:'Hello from the scripted program.'})
export const nativeDecision=JSON.stringify({tool:'native.run',input:'{}',answer:''})
const taskReply='Done.\nLUMA_OUTCOME '+JSON.stringify({status:'verified',observed:'A made-up check passed.'})
// One made-up tool use and its result, then the final answer, in the program's stream shape.
const taskEvents=[
  {type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{}}]}},
  {type:'user',message:{content:[{type:'tool_result',content:'made-up'}]}},
  report(taskReply)
].map(event=>JSON.stringify(event)).join('\n')+'\n'

// home is a folder inside the test folder. The adapter reads the program's options under it.
export function scriptedAgent({home,observe,planner=()=>finishDecision,usage}={}){
  if(typeof home!=='string') throw new TypeError('home is a folder inside the test folder.')
  const runs={planner:0,task:0}
  const find=async id=>id==='claude'?{file:'/synthetic/bin/claude',stamp:'v1',home,signature:'synthetic-signature'}:undefined
  const start=(binary,args,options)=>{
    const verify=binary==='/usr/bin/codesign',probe=args.includes('--help')
    let code=verify?'process.exit(0)':probe?print(flags):undefined
    const kind=args.includes('--system-prompt')?'planner':'task'
    if(!code){
      runs[kind]++
      const output=kind==='task'?taskEvents:JSON.stringify({...report(planner()),...(usage?{usage}:{})})
      code="require('node:fs').readFileSync(0);"+print(output)
    }
    const child=spawn(process.execPath,['-e',code],options)
    if(!verify && !probe && child.stdin){
      const chunks=[],write=child.stdin.write,end=child.stdin.end
      const keep=data=>{if(typeof data!=='function' && data!=null) chunks.push(Buffer.from(data))}
      child.stdin.write=function(data,...rest){keep(data);return write.call(this,data,...rest)}
      child.stdin.end=function(data,...rest){
        keep(data)
        // observe may return a function, called when the program has closed.
        try{
          const closed=observe?.({kind,input:Buffer.concat(chunks).toString()})
          if(closed) child.once('close',closed)
        }
        finally{chunks.length=0}
        return end.call(this,data,...rest)
      }
    }
    return child
  }
  return {find,start,runs}
}

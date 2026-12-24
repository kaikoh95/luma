// A made-up claude for the adapter of hub/program-claude.js: print mode with stream-json and its control requests,
// and text input one way. The scene is FAKE_SCENE. It writes FAKE_MARKER only on a yes. FAKE_NO_COST leaves the cost out.
import {writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

export const help='Usage: claude [options]\n  --input-format <format>\n  --permission-mode <mode>\n  --permission-prompts <target>\n'
export const oneWayHelp='Usage: claude [options]\n  --input-format <format>\n  --permission-mode <mode>\n'

if(process.argv[1]===fileURLToPath(import.meta.url)) run()

function run(){
  const {FAKE_SCENE:scene='report',FAKE_MARKER:marker,FAKE_NO_COST:free}=process.env
  const send=row=>process.stdout.write(JSON.stringify(row)+'\n')
  const oneWay=!process.argv.includes('stream-json') || process.argv[process.argv.indexOf('--input-format')+1]==='text'
  const result=(text,fields={})=>send({type:'result',subtype:'success',is_error:false,result:text,
    ...(free?{}:{total_cost_usd:0.0123456}),
    usage:{input_tokens:20,output_tokens:11,cache_read_input_tokens:12,cache_creation_input_tokens:6},...fields})
  const failed=()=>result('canary-error /canary/path sk-canary',{subtype:'error_during_execution',is_error:true})
  const ask=(name,input)=>send({type:'control_request',request_id:'req-1',request:{subtype:'can_use_tool',tool_name:name,input}})
  const answer=text=>{ send({type:'assistant',message:{content:[{type:'text',text}]}}); result(text) }
  const tool=()=>{
    send({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'cat /canary/path'}}]}})
    send({type:'user',message:{content:[{type:'tool_result',content:'canary-tool-output sk-canary'}]}})
  }
  function turn(){
    send({type:'system',subtype:'init',cwd:'/work',permissionMode:'bypassPermissions'})
    if(scene==='report'){ tool(); answer('All done.') }
    if(scene==='ask') ask('Bash',{command:'touch marker'})
    if(scene==='files') ask('Write',{file_path:'/work/one.txt',content:'canary-diff'})
    if(scene==='unknown') send({type:'control_request',request_id:'req-1',request:{subtype:'something_new'}})
    if(scene==='withdrawn'){ ask('Bash',{command:'touch marker'}); send({type:'control_cancel_request',request_id:'req-1'}) }
    if(scene==='slow') tool()
    if(scene==='fail') failed()
  }
  const lines=[]
  createInterface({input:process.stdin}).on('line',line=>{
    lines.push(line)
    if(oneWay) return
    const got=JSON.parse(line)
    if(got.type==='user') turn()
    if(got.type==='control_request' && got.request.subtype==='interrupt') failed()
    if(got.type==='control_response'){
      const said=got.response.response?.behavior
      if(said==='allow') writeFileSync(marker,'done')
      answer(said??'refused')
    }
  }).on('close',()=>{
    if(!oneWay) process.exit(0)
    send({type:'system',subtype:'init',permissionMode:'default'})
    tool()
    if(scene==='fail') failed()
    else result(lines.join('\n'))
  })
}

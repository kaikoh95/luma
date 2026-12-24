// A made-up codex for the adapter of hub/program-codex.js: `app-server` over JSON-RPC, and `exec --json` one way.
// The scene is FAKE_SCENE. It writes FAKE_MARKER only on a yes. FAKE_NO_CACHE_WRITE leaves the cache write count out.
import {writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

export const help='Usage: codex exec [OPTIONS]\n  -s, --sandbox <SANDBOX_MODE>\n      --approve-for-me\n      --json\n'
export const oneWayHelp='Usage: codex exec [OPTIONS]\n  -s, --sandbox <SANDBOX_MODE>\n      --json\n'

if(process.argv[1]===fileURLToPath(import.meta.url)) run()

function run(){
  const {FAKE_SCENE:scene='report',FAKE_MARKER:marker,FAKE_NO_CACHE_WRITE:bare}=process.env
  const send=row=>process.stdout.write(JSON.stringify(row)+'\n')
  const note=(method,params)=>send({method,params:{threadId:'thread-1',turnId:'turn-1',...params}})
  const cacheWrite=bare?{}:{cacheWriteInputTokens:6}
  if(process.argv[2]==='exec') return oneWay()

  function finish(text,status='completed'){
    note('item/completed',{item:{type:'agentMessage',id:'a1',text,phase:'final_answer'}})
    note('thread/tokenUsage/updated',{tokenUsage:{total:{inputTokens:30,outputTokens:9,cachedInputTokens:4,...cacheWrite}}})
    note('turn/completed',{turn:{id:'turn-1',status,error:status==='failed'?{message:'canary-error /canary/path sk-canary'}:null}})
  }
  function turn(){
    if(scene==='report'){
      note('item/started',{item:{type:'commandExecution',id:'i0',command:'ls',cwd:'/work'}})
      note('item/completed',{item:{type:'commandExecution',id:'i0',aggregatedOutput:'canary-tool-output /canary/path sk-canary'}})
      finish('All done.')
    }
    if(scene==='ask') send({id:'req-1',method:'item/commandExecution/requestApproval',
      params:{threadId:'thread-1',turnId:'turn-1',itemId:'i1',command:'touch marker',cwd:'/work'}})
    if(scene==='files'){
      note('item/started',{item:{type:'fileChange',id:'i2',changes:[{path:'/work/one.txt',diff:'canary-diff'},{path:'/work/two.txt'}]}})
      send({id:'req-1',method:'item/fileChange/requestApproval',params:{threadId:'thread-1',turnId:'turn-1',itemId:'i2'}})
    }
    if(scene==='unknown') send({id:'req-1',method:'item/tool/requestUserInput',params:{threadId:'thread-1'}})
    if(scene==='withdrawn'){
      send({id:'req-1',method:'item/commandExecution/requestApproval',
        params:{threadId:'thread-1',turnId:'turn-1',itemId:'i1',command:'touch marker',cwd:'/work'}})
      note('serverRequest/resolved',{requestId:'req-1'})
    }
    if(scene==='slow') note('item/started',{item:{type:'commandExecution',id:'i0',command:'sleep 60',cwd:'/work'}})
    if(scene==='fail') finish('I could not.','failed')
  }
  createInterface({input:process.stdin}).on('line',line=>{
    const got=JSON.parse(line)
    if(got.method==='initialize') send({id:got.id,result:{userAgent:'made'}})
    if(got.method==='thread/start') send({id:got.id,result:{thread:{id:'thread-1',ephemeral:true},
      approvalPolicy:'never',sandbox:{type:'dangerFullAccess'}}})
    if(got.method==='turn/start'){ send({id:got.id,result:{turn:{id:'turn-1',status:'inProgress'}}}); turn() }
    if(got.method==='turn/interrupt'){ send({id:got.id,result:{}}); note('turn/completed',{turn:{id:'turn-1',status:'interrupted'}}) }
    if(!got.method && got.id==='req-1'){
      if(got.result?.decision==='accept') writeFileSync(marker,'done')
      finish(got.result?.decision??'refused')
    }
  }).on('close',()=>process.exit(0))

  function oneWay(){
    const lines=[]
    createInterface({input:process.stdin}).on('line',line=>lines.push(line)).on('close',()=>{
      send({type:'thread.started'})
      send({type:'item.started',item:{type:'command_execution'}})
      send({type:'item.completed',item:{type:'command_execution',aggregated_output:'canary-tool-output'}})
      send({type:'item.completed',item:{type:'agent_message',text:lines.join('\n')}})
      send(scene==='fail'?{type:'turn.failed',error:{message:'canary-error'}}:{type:'turn.completed',usage:{input_tokens:30,
        cached_input_tokens:4,output_tokens:9,...(bare?{}:{cache_write_input_tokens:6})}})
    })
  }
}

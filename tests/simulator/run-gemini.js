// A made-up gemini for the adapter of hub/program-gemini.js: its agent protocol over stdio, and stream-json one way.
// The scene is FAKE_SCENE. It writes FAKE_MARKER only on a yes.
import {writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'

export const help='Usage: gemini [options]\n  --acp  Starts the agent in ACP mode\n  --approval-mode <mode>\n'
export const oneWayHelp='Usage: gemini [options]\n  --approval-mode <mode>\n  -o, --output-format <format>\n'

if(process.argv[1]===fileURLToPath(import.meta.url)) run()

function run(){
  const {FAKE_SCENE:scene='report',FAKE_MARKER:marker}=process.env
  const send=row=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...row})+'\n')
  const update=update=>send({method:'session/update',params:{sessionId:'session-1',update}})
  if(!process.argv.includes('--acp') && !process.argv.includes('--experimental-acp')) return oneWay()

  let prompt
  const end=(stopReason='end_turn')=>send({id:prompt,result:stopReason==='cancelled'?{stopReason}:
    {stopReason,usage:{inputTokens:25,outputTokens:7,cachedReadTokens:5,totalTokens:32}}})
  const answer=text=>{ update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}}); end() }
  const tool=()=>{
    update({sessionUpdate:'tool_call',toolCallId:'t1',kind:'execute',title:'cat /canary/path',status:'in_progress'})
    update({sessionUpdate:'tool_call_update',toolCallId:'t1',status:'completed',
      content:[{type:'content',content:{type:'text',text:'canary-tool-output sk-canary'}}]})
  }
  const ask=(toolCall,extra=[])=>send({id:'req-1',method:'session/request_permission',params:{sessionId:'session-1',toolCall,
    options:[{optionId:'proceed_always',name:'Always',kind:'allow_always'},...extra,
      {optionId:'proceed_once',name:'Allow',kind:'allow_once'},{optionId:'cancel',name:'Reject',kind:'reject_once'}]}})
  const command={toolCallId:'t2',kind:'execute',title:'touch marker'}
  function turn(){
    if(scene==='report'){ tool(); answer('All done.') }
    if(scene==='ask') ask(command)
    if(scene==='files') ask({toolCallId:'t3',kind:'edit',title:'Edit',locations:[{path:'/work/one.txt'}],
      content:[{type:'diff',path:'/work/two.txt',newText:'canary-diff'}]})
    if(scene==='choose') ask(command,[{optionId:'other',name:'Another way',kind:'allow_once'}])
    if(scene==='unknown') send({id:'req-1',method:'fs/write_text_file',params:{sessionId:'session-1'}})
    if(scene==='slow') tool()
    if(scene==='fail') send({id:prompt,error:{code:429,message:'canary-error sk-canary'}})
  }
  createInterface({input:process.stdin}).on('line',line=>{
    const got=JSON.parse(line)
    if(got.method==='initialize') send({id:got.id,result:{protocolVersion:1}})
    if(got.method==='session/new') send({id:got.id,result:{sessionId:'session-1',modes:{currentModeId:'yolo',availableModes:[]}}})
    if(got.method==='session/prompt'){ prompt=got.id; turn() }
    if(got.method==='session/cancel') end('cancelled')
    if(!got.method && got.id==='req-1'){
      const chosen=got.result?.outcome?.optionId
      if(chosen==='proceed_once' || chosen==='other') writeFileSync(marker,'done')
      answer(chosen??'refused')
    }
  }).on('close',()=>process.exit(0))

  function oneWay(){
    const lines=[]
    createInterface({input:process.stdin}).on('line',line=>lines.push(line)).on('close',()=>{
      send({type:'init',model:'made'})
      send({type:'tool_use',tool_name:'run_shell_command'})
      send({type:'tool_result',output:'canary-tool-output'})
      send({type:'message',role:'assistant',content:lines.join('\n'),delta:true})
      send(scene==='fail'?{type:'result',status:'error',error:{message:'canary-error'}}:
        {type:'result',status:'success',stats:{input_tokens:25,output_tokens:7,cached:5}})
    })
  }
}

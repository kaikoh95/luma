// A single ephemeral Codex thread on the verified CLI's private stdio.
// Only a server request tied to an outstanding command item may pause it.
// Luma never runs the command, parses tool output for prompts or grants a policy.
import {ProviderError} from './providers.js'

const unsupported='Codex requested access that Luma cannot review. The task stopped. Check the request on the Mac.'
const cancelled='The command review ended without approval. The task stopped.'
const unavailable='Could not start an interactive Codex task. Check Codex on this Mac.'
const sandbox=new Map([['readOnly','read-only'],['workspaceWrite','workspace-write'],['dangerFullAccess','danger-full-access']])
const tools=new Map([['commandExecution','command_execution'],['fileChange','file_change'],
  ['mcpToolCall','mcp_tool_call'],['webSearch','web_search'],['collabAgentToolCall','collab_tool_call']])
const key=id=>typeof id==='string' && !!id && id.length<=256
const rpcId=id=>key(id) || Number.isSafeInteger(id)
const commandRequest='item/commandExecution/requestApproval'

// Accept only the complete spelling of a device or developer tool check.
// No arbitrary executable path, flags, shell expansion, chaining, stdin or
// redirection. The exact original command (including its shell) is displayed.
function checkCommand(item,home){
  const {command,cwd}=item
  if(!key(item.id) || item.status!=='inProgress' || item.pluginId || item.scriptPath ||
     !['agent','unifiedExecStartup'].includes(item.source) ||
     typeof command!=='string' || command.length>500 || !/^[a-zA-Z0-9 ._/'"-]+$/.test(command) ||
     typeof cwd!=='string' || cwd!==home && !cwd.startsWith(home+'/')) return
  const folder='~'+cwd.slice(home.length)
  if(folder.length>240 || !/^~(?:\/[a-zA-Z0-9_-][a-zA-Z0-9 ._-]{0,63})*$/.test(folder) ||
      /secret|token|password|auth|private|keychain|credential|[a-zA-Z0-9_-]{28}/i.test(folder)) return
  const wrapped=/^\/bin\/(?:zsh|bash|sh) -l?c (['"])([^'"]+)\1$/.exec(command)
  const cmd=wrapped?wrapped[2]:command
  const apple=cmd.replace(/^\/usr\/bin\//,'')
  const devices=/^xcrun (?:devicectl list devices(?: (?:--timeout|-t) [1-9]\d?)?|xctrace list devices|simctl list devices(?: available)?)$/.test(apple) ||
    /^(?:\/(?:opt\/homebrew|usr\/local)\/bin\/)?adb devices(?: -l)?$/.test(cmd)
  if(!devices && !/^(?:xcrun --version|xcodebuild -(?:version|showsdks)|xcode-select (?:-p|--print-path))$/.test(apple) &&
     !/^(?:\/(?:opt\/homebrew|usr\/local)\/bin\/)?adb version$/.test(cmd)) return
  const effect=devices?'Codex may receive device names and identifiers.':'Codex may receive installed tool details.'
  return {kind:'approval',action:command,message:'Run this check once in '+folder+'? It may run outside the Codex sandbox. '+effect}
}

export function codexTask({prompt,cwd,configured,signal,onReview,stream}){
  const decoder=new TextDecoder('utf-8',{fatal:true})
  const items=new Map(),seen=new Set(),queue=[]
  let input,stop,timer,thread,turn,pending,closed=false,done=false,tail='',expected=1
  const send=body=>input.write(JSON.stringify(body)+'\n')
  const block=(message=unsupported)=>stop(ProviderError.fromReport(message,403,stream.report()))
  function close(){
    closed=true
    clearTimeout(timer)
    pending?.controller.abort()
    pending=undefined
    items.clear()
  }
  function start(stdin,terminate){
    input=stdin
    stop=terminate
    timer=setTimeout(()=>block(unavailable),30000)
    // Request the additionalPermissions field so hidden grants cannot be
    // mistaken for ordinary commands. Inherit the user's approval policy.
    send({id:1,method:'initialize',params:{clientInfo:{name:'luma',version:'1'},
      capabilities:{experimentalApi:true,requiredHumanApproval:true,requestAttestation:false}}})
  }
  function finish(event){
    if(pending) return block(cancelled)
    stream.handle(event)
    done=true
    clearTimeout(timer)
    timer=setTimeout(()=>stop(new ProviderError(unavailable)),5000)
    input.end()
  }
  function response({id,result,error}){
    if(id!==expected || id>3) throw Error()
    expected++
    if(error) return finish({type:'turn.failed',error})
    if(id===1 && !thread && result){
      send({method:'initialized',params:{}})
      send({id:2,method:'thread/start',params:{ephemeral:true,cwd,model:configured.model,sandbox:configured.permission}})
    }else if(id===2 && !thread && key(result?.thread?.id)){
      const scope=sandbox.get(result.sandbox?.type),env=result.thread.environments
      if(!result.thread.ephemeral || result.cwd!==cwd || configured.permission && scope!==configured.permission ||
        env!=null && (!Array.isArray(env) || env.length>1 || env.some(e=>e.environmentId!=='local'))) return block(unavailable)
      thread=result.thread.id
      stream.handle({type:'thread.started',model:result.model,sandbox_mode:scope,
        reasoning_effort:configured.effort?undefined:result.reasoningEffort})
      send({id:3,method:'turn/start',params:{threadId:thread,effort:configured.effort,
        input:[{type:'text',text:prompt,text_elements:[]}]}})
    }else if(id===3 && thread && !turn && key(result?.turn?.id) && result.turn.status==='inProgress'){
      turn=result.turn.id
      clearTimeout(timer)
    }else throw Error()
  }
  async function review(){
    const {id,itemId,request}=queue.shift()
    const controller=new AbortController()
    pending={id,itemId,controller}
    let reply
    try{reply=await onReview(request,controller.signal)}catch{ /* Revocation and decline both stop this worker. */ }
    if(closed || controller.signal.aborted || signal?.aborted || pending?.id!==id) return
    pending=undefined
    // Terminate on decline. An unanswered or stale request must never let
    // the CLI try the same operation through a different tool.
    if(reply?.decision!=='approve') return block(cancelled)
    send({id,result:{decision:'accept'}})
    if(queue.length) await review()
  }
  function request({id,method,params:p}){
    const item=items.get(p?.itemId)
    if(method!==commandRequest || !rpcId(id) || !turn || seen.has(id) || seen.size>=128 ||
       p?.threadId!==thread || p.turnId!==turn || !items.has(p.itemId) ||
       !['command','humanCommand'].includes(p.kind) || p.approvalId!=null ||
       p.environmentId!=null && p.environmentId!=='local' || p.additionalPermissions!=null ||
       p.networkApprovalContext!=null || p.proposedNetworkPolicyAmendments!=null ||
       p.availableDecisions!=null && (!Array.isArray(p.availableDecisions) || !p.availableDecisions.includes('accept'))) return block()
    seen.add(id)
    items.delete(p.itemId)
    // For unsupported commands, only tell Codex the check was denied. It
    // can explain the limitation to the owner or ask for a manual step.
    // In contrast an actual owner decline terminates the entire process.
    if(!item) return send({id,result:{decision:'decline'}})
    if(item.command!==p.command || item.cwd!==p.cwd || queue.length>=8) return block()
    queue.push({id,itemId:p.itemId,request:item.request})
    if(!pending) void review().catch(()=>block())
  }
  function notification({method,params:p}){
    if(!turn || p?.threadId!==thread) return
    if(method==='serverRequest/resolved' && (p.requestId===pending?.id || queue.some(q=>q.id===p.requestId))) return block(cancelled)
    if(method==='turn/completed' && p.turn?.id===turn)
      return finish({type:p.turn.status==='completed'?'turn.completed':'turn.failed',error:p.turn.error})
    if(p.turnId!==turn) return
    if(method==='thread/tokenUsage/updated'){
      const total=p.tokenUsage?.total
      stream.handle({type:'turn.usage',usage:{input_tokens:total?.inputTokens,output_tokens:total?.outputTokens,
        cached_input_tokens:total?.cachedInputTokens,cache_write_input_tokens:total?.cacheWriteInputTokens}})
    }else if(method==='item/started' || method==='item/completed'){
      const {item}=p,started=method==='item/started'
      if(item.id===pending?.itemId || queue.some(q=>q.itemId===item.id)) return block(cancelled)
      if(item.type==='commandExecution'){
        if(!started) items.delete(item.id)
        else{
          if(!key(item.id) || items.has(item.id) || items.size>=32) return block()
          const candidate=checkCommand(item,cwd)
          items.set(item.id,candidate && {command:item.command,cwd:item.cwd,request:candidate})
        }
      }
      const type=tools.get(item.type)
      if(type) stream.handle({type:started?'item.started':'item.completed',item:{type}})
      if(!started && item.type==='agentMessage' && (item.phase==null || item.phase==='final_answer'))
        stream.handle({type:'item.completed',item:{type:'agent_message',text:item.text}})
    }
  }
  function write(chunk){
    const lines=(tail+decoder.decode(chunk,{stream:true})).split('\n')
    tail=lines.pop()
    if(tail.length>8*1024*1024) throw Error()
    for(const line of lines){
      if(done || closed) return
      if(!line.trim()) continue
      const packet=JSON.parse(line)
      if(!packet.method) response(packet)
      else if(packet.id!=null) request(packet)
      else notification(packet)
    }
  }
  return {start,write,close}
}

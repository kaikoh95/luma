import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {promisify} from 'node:util'
import {baseId} from './coordinator.js'

// Read-only, machine-local observations. No prompt text enters an
// executable path, argument, environment variable, shell or tmux command.
const execute=promisify(execFile)
const binaries=['/opt/homebrew/bin/tmux','/usr/local/bin/tmux','/usr/bin/tmux']
const format='#{session_id}\t#{session_windows}\t#{session_attached}\t#{session_created}'
const limit=48
const unavailable='I couldn’t read the default tmux server. Check that it’s running under the same user as Luma.'
const accessChanged='Account access changed.'
const failure=text=>({text,failed:true})
const label=value=>value.replace(/[\p{C}\p{Z}]+/gu,' ').trim().replace(/[A-Za-z0-9_-]{36,}/g,'…').slice(0,110).toWellFormed()

// Keep the inventory entirely numeric. Labels can contain newlines, tabs and
// even text that looks like another row. Never parse them as records.
function inventory(raw){
  const ids=new Set(),rows=[]
  for(const line of raw.replace(/\n$/,'').split('\n')){
    const m=/^(\$(?:0|[1-9]\d{0,9}))\t([1-9]\d{0,8})\t(0|[1-9]\d{0,8})\t([1-9]\d{0,11})$/.exec(line)
    if(!m || ids.has(m[1])) return
    ids.add(m[1])
    rows.push({line,id:m[1],windows:Number(m[2]),attached:m[3]!=='0'})
  }
  return rows
}

function tmuxReader({run=execute,installed=existsSync,authorized=()=>true,signal}={}){
  const binary=binaries.find(installed),deadline=performance.now()+3000
  const valid=()=>!signal?.aborted && authorized()
  async function read(args,maxBuffer,limit=deadline){
    const timeout=Math.ceil(limit-performance.now())
    if(!binary || timeout<=0 || !valid()) throw Error()
    const {stdout,truncated,code}=await run(binary,args,{shell:false,encoding:'utf8',timeout,maxBuffer,signal,
      env:{HOME:homedir(),PATH:'/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',LANG:'en_US.UTF-8'}})
    if(truncated || code || typeof stdout!=='string' || Buffer.byteLength(stdout)>maxBuffer) throw Error()
    return stdout
  }
  return {binary,deadline,valid,read}
}

export async function tmuxSnapshot({filter='all',countOnly=false,allowNames=true,deviceName='Coordinator',issue,select,inspect,...options}={}){
  const {binary,deadline,valid,read}=tmuxReader(options)
  if(!binary) return failure('I couldn’t find tmux on this coordinator.')
  let raw
  try{raw=await read(['list-sessions','-F',format],65536)}
  catch(error){
    if(!valid()) return failure(accessChanged)
    if(error?.killed || !/no server running|no sessions|error connecting to .+ \((?:no such file or directory|connection refused)\)/i.test(error?.stderr||''))
      return failure(unavailable)
    raw=''
  }
  if(!valid()) return failure(accessChanged)
  const all=raw===''?[]:inventory(raw)
  if(!all) return failure('I couldn’t verify the tmux session list. Ask for a fresh check.')
  const checkedAt=new Date().toISOString()
  const checked=checkedAt.slice(0,19).replace('T',' ')+' UTC'
  const source=(label(deviceName)||'Coordinator')+' · Default server · '+checked
  if(inspect && !all.length) return {pending:select.map(()=>'missing')}
  if(!all.length) return {text:'No active tmux sessions on the default server.\n'+source,
    inventory:{checkedAt,total:0,attached:0,...(countOnly?{}:{sessions:[]})}}
  const rows=filter==='all'?all:all.filter(row=>row.attached===(filter==='attached'))
  const attached=rows.filter(row=>row.attached).length
  const title=rows.length+' tmux session'+(rows.length===1?'':'s')+' · '+attached+' attached'
  const lines=[title,(rows.length-attached)+' detached'+(filter==='all'?'':' · '+filter+' only')+' · '+source]
  const snapshot={checkedAt,total:rows.length,attached}
  if(countOnly || !allowNames || !rows.length) return {text:lines.join('\n'),inventory:snapshot}

  // Fixed, print-only lookup by validated numeric ID. Verify the same ID,
  // creation time and counters again before associating a name with a row.
  const selected=rows.slice(0,limit),names=new Array(selected.length)
  let next=0
  async function worker(){
    while(next<selected.length && valid() && performance.now()<deadline){
      const index=next++,row=selected[index]
      try{
        const answer=await read(['display-message','-p','-t',row.id+':',format+'\t#{session_name}'],4096)
        if(answer.startsWith(row.line+'\t')) names[index]=label(answer.slice(row.line.length+1))
      }catch{ /* A session may have closed between the two reads. */ }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,selected.length)},worker))
  if(!valid()) return failure(accessChanged)
  if(inspect) return {pending:await pendingPanes({selected,names,select,read,valid,complete:selected.length===rows.length && names.filter(Boolean).length===selected.length})}
  const partial=names.filter(Boolean).length!==selected.length
  const sessions=[]
  selected.forEach(({windows,attached},index)=>{
    if(!names[index]) return
    const row=selected[index]
    const ref=issue?.(row.id,row.line.split('\t')[3])
    sessions.push({name:names[index],windows,attached,...(ref?{ref}:{})})
    lines.push('• '+names[index]+' · '+windows+' window'+(windows===1?'':'s')+' · '+(attached?'attached':'detached'))
  })
  if(rows.length>limit) lines.push((partial?'Limited to':'Showing')+' the first '+limit+' sessions.')
  if(partial) lines.push('Some sessions changed or could not be read. Ask for a fresh list.')
  return {text:lines.join('\n'),failed:partial,inventory:{...snapshot,sessions,...(partial?{partial:true}:{})}}
}

const sessionKey=name=>name.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/ app$/,'')
export const pendingSelectors=names=>Array.isArray(names) && names.length>=1 && names.length<=4 &&
  names.every(name=>typeof name==='string' && /^[a-z0-9][a-z0-9 _.-]{0,59}$/i.test(name))

export const pendingStates={
  missing:'No matching session on this machine.',
  ambiguous:'Several sessions match. Use the exact name from Advanced → tmux.',
  unknown:'The current pane could not be checked.',
  waiting:'The current pane shows a prompt waiting for input.',
  clear:'No recognizable approval or input prompt in the current pane.'
}
async function pendingPanes({selected,names,select,read,valid,complete}){
  const deadline=performance.now()+1700
  return Promise.all(select.map(async name=>{
    const matches=selected.filter((_,i)=>names[i] && sessionKey(names[i])===sessionKey(name))
    if(matches.length!==1) return matches.length?'ambiguous':complete?'missing':'unknown'
    const row=matches[0]
    try{
      const inspect=['display-message','-p','-t',row.id+':','#{session_id}\t#{session_created}\t#{pane_id}']
      const meta=await read(inspect,4096,deadline)
      const [id,created,pane]=meta.trimEnd().split('\t')
      if(id!==row.id || created!==row.line.split('\t')[3] || !/^%\d{1,10}$/.test(pane)) return 'unknown'
      const screen=await read(['capture-pane','-p','-t',pane,'-S','-8'],96000,deadline)
      if(!valid() || await read(inspect,4096,deadline)!==meta || !valid()) return 'unknown'
      // Look only for a prompt near the current cursor. Raw pane output
      // stays on the host and never reaches a model, relay or transcript.
      const tail=screen.split('\n').map(line=>line.trim()).filter(Boolean).slice(-10)
      return tail.some(line=>/^(?:would you like to (?:run|allow|proceed)|(?:do you )?(?:approve|allow) (?:this|the|execution)|waiting for (?:your )?(?:input|approval)|allow once|approve once|press enter to continue|continue\?)/i.test(line) ||
        /\[(?:y\/n|yes\/no)\]\s*[:?]?$/i.test(line))?'waiting':'clear'
    }catch{return 'unknown'}
  }))
}

export function tmuxPendingRequest(message){
  const match=/^(?:(?:please |can you )?(?:show|tell|check)(?: me)? )?(?:what(?:['’]s| is) pending|pending (?:input|requests|prompts)) (?:in|on) (?:my |the )?tmux(?: sessions?)? (?:for |in )?(.+?)[?!]*$/i.exec(message.trim())
  if(!match) return
  const names=match[1].split(/\s+and\s+|,\s*/i).map(name=>name.trim().replace(/^"|"$/g,''))
  if(pendingSelectors(names)) return names
}

export async function tmuxPending(hub,self,device,select,signal){
  const reply=(text,failed=false)=>({reply:text,job:null,...(failed?{failed:true}:{}),engine:{type:'observation',name:'tmux'}})
  const sender=hub.clipOwner(self),target=hub.clipOwner(device.id)
  const valid=()=>!signal?.aborted && sender && sender===hub.clipOwner(self) && hub.identity(self).id==='owner' &&
    target && target===hub.clipOwner(device.id) && (self===baseId || hub.workspaceOwner?.(self)) &&
    !device.shared && device.accountId==='owner' && ['macos','linux'].includes(device.platform)
  if(!valid()) return reply('Open the owner workspace and choose your Mac or Linux desktop to check tmux.',true)
  if(!device.online) return reply('This machine is offline. Reconnect it to check tmux.',true)
  try{
    const result=device.id===baseId?await (hub.readTmux||tmuxSnapshot)({select,inspect:true,authorized:valid,signal}):
      await hub.assistance.relay.direct(self,device.id,{op:'pending',select},signal)
    if(!valid()) return reply(accessChanged,true)
    if(!Array.isArray(result.pending) || result.pending.length!==select.length)
      return reply(result?.text || unavailable,true)
    const states=result.pending.map(value=>Object.hasOwn(pendingStates,value)?value:'unknown')
    return reply('tmux on '+label(device.name)+'\n'+select.map((name,i)=>
      '• '+name+' · '+pendingStates[states[i]]).join('\n'),states.some(value=>value==='unknown' || value==='ambiguous'))
  }catch{
    return reply(device.id===baseId?unavailable:'Check that linked tmux access is enabled for this machine in Constellation.',true)
  }
}

// Keep the text interface used by the standalone package check.
export async function tmuxSessions(options){return (await tmuxSnapshot(options)).text}

// Accept a complete read phrase, never a bag of words or command arguments.
function sessionQuery(request){
  if(request.length>240) return
  const when=/(?:,? (?:please|again|right now|now|at the moment))+$/
  let text=request.replace(/^(?:(?:kindly|please|just|again|can you|could you|would you|will you) )+/,'')
    .replace(/^(?:what's|what’s|whats) /,'what is ')
    .replace(when,'')
    .replace(/ (?:on|from|in) (?:(?:my|the|this|our) )?(?:(?:mac|linux) coordinator|mac|macbook|linux|computer|machine|coordinator|base|host)$/,'')
    .replace(when,'')
    .replace(/ (?:with|and) (?:their )?(?:window counts?(?: and (?:attachment|attached) status)?|(?:attachment|attached) status)$/,'')
    .replace(/ (?:with|including|and(?: show(?: me)?| tell(?: me)?)?) (?:their )?(?:names?(?: and (?:attachment )?status)?|which (?:ones )?are attached)$/,'')
    .replace(/^only (show|list) /,'$1 only ')
    .replace(/^list out /,'list ')
  if(/^is tmux (?:still )?(?:running|active)$/.test(text)) return {filter:'all',countOnly:true}
  const countOnly=/\b(?:counts?|how many|number of|vs)\b|^(?:are there|do i have any)\b/.test(text)
  const lead=/^(?:check|recheck|refresh|show|list|inspect|get|give|tell|display|find|retrieve|fetch|count)(?: me| us)? /.exec(text)
  if(lead) text=text.slice(lead[0].length)
  if(/^tmux (?:ls|list-sessions|list sessions)$/.test(text) || text==='tmux' && lead && /^(?:check|recheck|refresh|list|count) /.test(lead[0]))
    return {filter:'all',countOnly}
  text=text.replace(/^(?:how many|what(?: are| is)?|which|are there|do i have|can i see) /,'')
    .replace(/^(?:the |a )?(?:number|count|list|names?|status) of /,'')
    .replace(/^all of /,'all ')
    .replace(/ (?:do i have|i have|are there|(?:which |that )?are|is)(?= |$)/,'')
    .replace(/\bsessions? (?:(?:running|active|open) )?(?:in|on) tmux\b/,'tmux sessions')
    .replace(/\b(?:attached (?:and|vs) detached|detached (?:and|vs) attached)\b/,'').replace(/ +/g,' ').trim()
  // "open tmux" is a command. "Which tmux sessions are open?" is a read.
  if(!/^(?:(?:just|only|my|our|the|all|any|current|currently|active|running|available|live|existing|attached|detached) )*(?:(?:tmux(?: terminal)?|terminal) sessions?|tmux (?:list|status|counts?))(?: (?:list|status|names?|counts?|currently|still|active|running|open|attached|detached|only|available))*$/.test(text)) return
  const attached=/\battached\b/.test(text),detached=/\bdetached\b/.test(text)
  if(attached && detached) return
  return {filter:attached?'attached':detached?'detached':'all',countOnly}
}

function selection(message){
  const request=message.trim().toLowerCase().replace(/^(?:(?:hey |hi )?luma[,!]?\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i,'')
    .replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ')
  if(/^(?:note|copy|remind|save|write|explain|draft)\b/.test(request)) return
  if(/\b(?:tmux|terminals?)\b/.test(request)){
    const explicitList=/^what are the (?:(?:attached|detached) )?(?:tmux|terminal) sessions$/.test(request)
    if(!explicitList && /^(?:what(?:'s|’s| is| are) (?:a |an |the )?(?:(?:attached|detached) )?(?:tmux|terminal)(?: sessions?)?$|what does |how (?:do|can|does|to) |why )/.test(request)) return
    const query=sessionQuery(request)
    if(query) return {kind:'tmux',...query}
    if(/\btmux\b/.test(request) || /\bterminal (?:sessions?|commands?|output|contents?|panes?|history)\b/.test(request) ||
       /^(?:terminals? |(?:run|execute|type|send|paste|read|list|check|show|inspect|what(?:'s|’s| is) in)\b.*\bterminals?\b)/.test(request)) return {kind:'unsupported'}
  }
  if(/^(?:(?:check|show|list|get|what(?:'s| is| are)?|how(?:'s| is)) (?:me )?)?(?:(?:my|the|this|current|machine|mac|system|computer|device) )*(?:resources|cpu|memory|ram|disk|storage|machine status|system load|capacity)(?: (?:usage|space|status|load|available|left|right now))?$/.test(request)) return {kind:'resources'}
  if(/^(?:agent status|\/tools|(?:list|show|check) (?:my |your |the )?(?:available |agent )?tools|(?:what|which) tools (?:are available|can you use|do you have)|how many steps can you take|is there a step limit)$/.test(request)) return {kind:'tools'}
  if(/^(?:what (?:ai|model)(?: is (?:running|this|powering (?:you|chat))| are you using)?|which model|who powers (?:you|chat)|ai status|model status)$/.test(request)) return {kind:'model'}
}
export function readIntent(message){return selection(message)?.kind}

// Resolve short conversational follow-ups only after a verified read in
// this exact chat. A bare refresh preserves any earlier filter and privacy.
export function sessionFollowUp(message,prior){
  const request=message.trim().toLowerCase().replace(/[?!.]+$/,'').replace(/\s+/g,' ')
    .replace(/^(?:(?:can|could|would) you )?(?:please )?/,'')
  if(/^(?:refresh|recheck|check again|refresh the list|check once more|show me again|refresh the session list)$/.test(request)) return prior
  const subject=selection(prior)
  if(subject?.kind!=='tmux') return
  const list=(subject.filter==='all'?'':subject.filter+' ')+'tmux sessions'
  if(/^(?:what are their names|(?:show|list|give)(?: me)? (?:their names|the (?:current )?session list|the names))$/.test(request))
    return 'List '+list
  const filter=/^(?:which (?:ones )?are |(?:show(?: me)?|list) (?:only )?(?:the )?)(attached|detached)(?: ones| sessions)?$/.exec(request)
  if(filter) return 'List '+filter[1]+' tmux sessions'
  if(/^(?:how many|how many are there|(?:(?:show|give) me )?just the counts?)$/.test(request)) return 'Count '+list
}
// What Luma may use now, for the owner alone: no provider, connector or machine is asked.
function toolStatus(hub,self,device){
  const state=hub.identity(self).id==='owner' && hub.providerLink?.state()
  if(!state) return
  if(!state.on) return 'Luma intelligence is off.'
  const settings=hub.data.agentSettings,servers=new Set((hub.data.agentConnectors||[]).map(entry=>entry.id))
  const tools=Object.entries(settings?.connectors||{}).filter(([id,server])=>id.startsWith('mcp.') &&
    settings.tools?.includes(id) && servers.has(server)).length
  const actions=device.capabilities?.length||0
  return ['Luma intelligence · '+(state.name||'On-device'),
    tools+' approved connector tool'+(tools===1?'':'s'),
    String(device.name||'This device').replace(/[\p{C}]/gu,' ').slice(0,80)+' · '+(device.online?'Online':'Offline')+' · '+actions+' supported device action'+(actions===1?'':'s')].join('\n')
}
export function observe(hub,self,device,message,{timing,readTmux=tmuxSnapshot,inventorySession}={}){
  const {kind,filter,countOnly}=selection(message)||{}
  if(!timing){
    const pending=tmuxPendingRequest(message)
    if(pending) return tmuxPending(hub,self,device,pending,hub.sessions?.signal?.())
  }
  if(!kind) return
  const reply=(text,failed=false)=>({reply:text,job:null,...(failed?{failed:true}:{}),engine:{type:'observation',name:kind==='tmux'?'tmux':kind==='resources'?'Machine resources':'Luma'}})
  if(kind==='unsupported') return reply('For a live session list, ask “List my tmux”. To attach and type, open Advanced and choose the machine. I don’t run terminal commands from chat.',true)
  if(timing) return reply('Ask for a live check in chat without a scheduled time.',true)
  if(kind==='tools'){
    const status=toolStatus(hub,self,device)
    return status?reply(status):reply('Only the owner can check Agent tools.',true)
  }
  if(kind==='model'){
    const model=hub.ai?.info(self) ?? {name:hub.think?'On-device AI':'Built-in commands'}
    return reply(hub.hasAI(self)?
      'Chat and writing use '+model.name+(model.local===false
        ?' through a provider configured by the coordinator owner. Prompts and recent context may leave the machine. API charges may apply.'
        :' on the coordinator.')+' Luma handles exact commands and live machine checks directly.':
      'AI is off or unavailable. Luma can still handle built-in commands and live checks.')
  }
  if(kind==='resources'){
    const row=hub.pool?.state(self).machines.find(m=>m.id===device.id)
    if(!row?.usage || !Object.keys(row.usage).length) return reply('Live resource measurements aren’t available for this machine.',true)
    const labels={cpu:'CPU',memory:'Memory',disk:'Storage'}
    const detail=Object.entries(labels).map(([key,label])=>{
      const value=row.usage[key]
      if(!Number.isFinite(value)) return label+' · No reading'
      return label+' · '+Math.round(value)+'% in use'+(row.pressure?.includes(key)?key==='disk'?' · Low space':' · High use':'')
    })
    return reply([device.name+' · Online',...detail].join('\n'))
  }
  if((/\bmac(?:book)?\b/.test(message.toLowerCase()) && device.platform!=='macos') ||
      (/\blinux\b/i.test(message) && device.platform!=='linux'))
    return reply('The named machine differs from the selected destination. Check the selected destination.',true)
  return sessionCheck(hub,self,device,{readTmux,filter,countOnly,inventorySession})
}

// A model can select only a fixed session summary on the user's destination.
// No session names, terminal text or input reach the model.
export function sessionCheck(hub,self,device,{readTmux=hub.readTmux||tmuxSnapshot,filter='all',countOnly=false,inventorySession}={}){
  const reply=(text,failed=false)=>({reply:text,job:null,...(failed?{failed:true}:{}),engine:{type:'observation',name:'tmux'}})
  if(!['attached','detached','all'].includes(filter)) return reply('Choose all, attached or detached sessions.',true)
  const sender=hub.clipOwner(self)
  const authorized=()=>sender && sender===hub.clipOwner(self) && hub.identity(self).id==='owner' &&
    (self===baseId || sender.platform!=='web' || Date.parse(sender.expiresAt)>Date.now())
  if(!authorized()) return reply('This check is available only to the coordinator owner.',true)
  if(!['macos','linux'].includes(device.platform)) return reply('Choose a Mac or Linux coordinator or paired desktop to list tmux sessions.',true)
  // Chat receives counts. Only opening Advanced retrieves names or refs.
  const card=hub.sessions?.inTurn && (self===baseId || sender.platform==='web' && !!sender.cloudPin)
  const options={filter,countOnly,allowNames:!card,authorized,deviceName:device.name,signal:hub.sessions?.signal?.()}
  const read=async()=>{
    if(!authorized()) return failure(accessChanged)
    if(device.id===baseId) return readTmux(options)
    if(!card || device.shared || device.accountId!=='owner') return failure('Use the owner’s workspace to check one of your own desktops.')
    if(!device.online) return failure('The selected machine is offline. Reconnect and check again.')
    // Reuse Advanced's exact sender and target. A direct grant is checked
    // separately by sessionInventory on each call.
    const requestAccess=()=>({access:true,text:'Open Advanced and request access on this machine to check its tmux sessions.'})
    const grant=hub.assistance?.status(self)?.targets?.find(t=>t.id===device.id || t.target===device.id)
    const access=grant?.terminalDirect?{}:{sessionId:inventorySession}
    if(!grant?.terminalDirect && (typeof inventorySession!=='string' || !inventorySession)) return requestAccess()
    const {sessionInventory}=await import('./session-inventory.js')
    try{
      const {total,attached,checkedAt}=await sessionInventory(hub,self,{target:device.id,countOnly:true,...access},options.signal)
      return {inventory:{checkedAt,total:filter==='attached'?attached:filter==='detached'?total-attached:total,
        attached:filter==='detached'?0:attached}}
    }catch(error){
      if(error.status===403) return requestAccess()
      return failure(error.status===409?'Take over the current screen task before checking sessions.':
        'Cannot verify tmux on the selected desktop. Check its installation and screen access in Advanced.')
    }
  }
  return read().catch(()=>failure(unavailable)).then(result=>{
    if(!authorized()) return reply(accessChanged,true)
    if(options.signal?.aborted) return reply('Session check stopped.',true)
    if(result?.access) return {...reply(result.text,true),tmux:{access:true}}
    if(typeof result==='string'){
      // Legacy injected readers return a formatted list. Never surface their
      // unfiltered labels in a count or a filtered answer.
      if(countOnly || filter!=='all'){
        const match=/^(\d+) tmux sessions? · (\d+) attached(?:\n|$)/.exec(result)
        if(!countOnly || !match) return reply(unavailable,true)
        const total=Number(match[1]),attached=Number(match[2])
        const count=filter==='all'?total:filter==='attached'?attached:total-attached
        return reply(count+' tmux session'+(count===1?'':'s')+(filter==='all'?'':' · '+filter+' only'))
      }
      return reply(result,result.startsWith('I couldn’t'))
    }
    if(card && result?.inventory){
      const {total,attached,checkedAt}=result.inventory
      if(result.failed || !Number.isSafeInteger(total) || !Number.isSafeInteger(attached) || attached<0 ||
         attached>total || typeof checkedAt!=='string' || !Number.isFinite(Date.parse(checkedAt))) return reply(unavailable,true)
      const summary=total+' tmux session'+(total===1?'':'s')+(filter==='all'?
        ' · '+attached+' attached · '+(total-attached)+' detached':' · '+filter+' only')
      return {...reply(summary),tmux:{total,attached,filter,checkedAt:new Date(checkedAt).toISOString()}}
    }
    if(!result?.text) return reply(unavailable,true)
    return reply(result.text,result.failed)
  })
}

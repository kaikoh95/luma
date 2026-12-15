import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {promisify} from 'node:util'
import {baseId} from './coordinator.js'

// Read-only, coordinator-local observations. No prompt text enters an
// executable path, argument, environment variable, shell or tmux command.
const execute=promisify(execFile)
const binaries=['/opt/homebrew/bin/tmux','/usr/local/bin/tmux','/usr/bin/tmux']
const format='#{session_windows}\t#{session_attached}\t#{session_name}'
export async function tmuxSessions({run=execute,installed=existsSync}={}){
  const binary=binaries.find(installed)
  if(!binary) return 'I couldn’t find tmux on this coordinator.'
  let raw
  try{
    const response=await run(binary,['list-sessions','-F',format],{shell:false,encoding:'utf8',timeout:3000,maxBuffer:65536,
      env:{HOME:homedir(),PATH:'/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',LANG:'en_US.UTF-8'}})
    raw=response.stdout
  }catch(e){
    if(/no server running|no sessions|no such file or directory/i.test(e.stderr||'')) return 'No active tmux sessions on the default server.'
    return 'I couldn’t read the default tmux server. Check that it’s running under the same user as Luma.'
  }
  const rows=raw.trimEnd().split('\n').map(line=>/^(\d+)\t(\d+)\t(.+)$/.exec(line)).filter(Boolean)
  if(!rows.length) return 'No active tmux sessions on the default server.'
  const attached=rows.filter(([,w,n])=>Number(n)>0).length
  const title=rows.length+' tmux session'+(rows.length===1?'':'s')+' · '+attached+' attached'
  const lines=rows.slice(0,48).map(([,w,n,name])=>{
    const safe=name.replace(/[\p{C}]/gu,'').replace(/[A-Za-z0-9_-]{36,}/g,'…').slice(0,110)
    return '• '+safe+' · '+w+' window'+(w==='1'?'':'s')+' · '+(Number(n)>0?'attached':'detached')
  })
  if(rows.length>lines.length) lines.push('Showing the first '+lines.length+' sessions.')
  return [title,...lines].join('\n')
}
// Parse an explicit read only. No output from providers or earlier chats
// can authorize a read. The adapter receives no part of the request.
function sessionQuery(text){
  const words=text
    .replace(/^(?:(?:please|kindly|hey|just|now|again|luma|can|could|would|will|you|u|me|help|to)\s+)+/,'')
    .replace(/\btmux (?:ls|list-sessions)\b/,'tmux sessions')
    .replace(/\b(?:what's|whats)\b/,'what is')
    .replace(/\s+/g,' ').split(' ')
  if(!words.includes('tmux') || words.length>30) return false
  // Handles flexible word order without accepting trailing shell syntax
  // or combining "list" with another action.
  return words.every(word=>/^(?:tmux|sessions?|status|ls|check|recheck|refresh|show|list|listing|inspect|get|give|see|display|tell|find|retrieve|fetch|names?|which|how|many|what|are|is|there|do|i|have|can|you|me|all|my|the|current|currently|active|running|open|attached|detached|available|existing|any|of|live|again|on|in|this|our|machine|mac|macbook|computer|coordinator|linux|host|base|please|right|now|and|their|window|windows|counts?|for|us|today|at|moment|here|still|up|out|from|that|we|got|has|as|with)$/.test(word))
}
export function readIntent(message){
  const request=message.trim().toLowerCase().replace(/^(?:(?:hey |hi )?luma[,!]?\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i,'')
    .replace(/[?!.]+$/,'').trim().replace(/\s+/g,' ')
  if(/^(?:note|copy|remind|save|write|explain|draft)\b/.test(request)) return
  if(/\btmux\b/.test(request)){
    if(sessionQuery(request)) return 'tmux'
    if(/^(?:check|show|list|run|send|kill|stop|open|attach|write|start|inspect)\b/.test(request)) return 'unsupported'
  }
  if(/^(?:(?:check|show|list|get|what(?:'s| is| are)?|how(?:'s| is)) (?:me )?)?(?:(?:my|the|this|current|machine|mac|system|computer|device) )*(?:resources|cpu|memory|ram|disk|storage|machine status|system load|capacity)(?: (?:usage|space|status|load|available|left|right now))?$/.test(request)) return 'resources'
  if(/^(?:what (?:ai|model)(?: is (?:running|this|powering (?:you|chat))| are you using)?|which model|who powers (?:you|chat)|ai status|model status)$/.test(request)) return 'model'
}
export function observe(hub,self,device,message,{timing,readTmux=tmuxSessions}={}){
  const kind=readIntent(message)
  if(!kind) return
  const reply=(text,failed=false)=>({reply:text,job:null,...(failed?{failed:true}:{}),engine:{type:'observation',name:kind==='tmux'?'tmux':kind==='resources'?'Machine resources':'Luma'}})
  if(kind==='unsupported') return reply('I can list tmux sessions and their attached status. I don’t run terminal commands or read pane contents.',true)
  if(timing) return reply('Live checks are available in chat. Scheduled runs currently support actions and writing goals.')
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
    return reply([device.name+' · '+(row.status==='limited'?'Near capacity':'Online'),
      ...Object.entries(row.usage).map(([key,v])=>({cpu:'CPU',memory:'Memory',disk:'Storage'})[key]+' · '+Math.round(v)+'% in use')].join('\n'))
  }
  const sender=hub.clipOwner(self)
  const authorized=()=>sender && sender===hub.clipOwner(self) && hub.identity(self).id==='owner' &&
    (self===baseId || sender.platform!=='web' || Date.parse(sender.expiresAt)>Date.now())
  if(!authorized()) return reply('This check is available only to the coordinator owner.',true)
  if(device.id!==baseId || !['macos','linux'].includes(device.platform)) return reply('Choose the Mac or Linux coordinator to list its tmux sessions.',true)
  if((/\bmac(?:book)?\b/.test(message.toLowerCase()) && device.platform!=='macos') ||
      (/\blinux\b/i.test(message) && device.platform!=='linux'))
    return reply('The named machine differs from the coordinator. Check the selected destination.',true)
  return Promise.resolve(readTmux()).then(result=>{
    if(!authorized()) return reply('Account access changed.',true)
    return reply(result,result.startsWith('I couldn’t'))
  })
}

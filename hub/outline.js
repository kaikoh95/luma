import {baseId} from './coordinator.js'
import { plan, windowsApps, delayStep } from './planner.js'
import { requireThat } from './core.js'

export async function outline(hub,{brief,target=baseId},self=baseId) {
  const device=hub.device(target,self)
  requireThat(hub.hasAI(self),400,'Enable AI on the coordinator first.')
  requireThat(!hub.thinking,429,'The model is finishing another request. Try again shortly.')
  requireThat(typeof brief==='string' && brief.trim() && brief.length<=1500,400,'Describe your routine in up to 1,500 characters.')
  const catalog={
    timer:'Set a timer for [integer] minutes',note:'Note [text]',
    volume:'Set volume to [integer]%',window:'Tile window [left, right, center or maximize]',
    launch:'Open [app name]. Supported apps include '+(device.platform==='windows'?windowsApps.join(', '):(device.apps||[]).slice(0,140).join(', ')),
    open_url:'Open [complete HTTPS address]',
    browse:'Open [browser name] and go to [complete HTTPS address]. Browsers: '+(device.browsers||[]).join(', '),
    maps:'Map [location]',reminder:'Remind me to [task]',clipboard:'Copy [text]'
  }
  const capabilities=device.capabilities.filter(k=>Object.hasOwn(catalog,k))
  const context=capabilities.map(k=>catalog[k]).concat('Wait [integer] minutes between actions').join('\n')
  hub.thinking=true
  try {
    const output=await hub.think({text:brief,capabilities,context},['--outline'],undefined,self)
    requireThat(!output?.error,422,output?.error||'Unable to make a plan.')
    const current=hub.device(target,self)
    requireThat(capabilities.every(k=>current.capabilities.includes(k)),403,'The machine’s permissions changed. Try again.')
    const commands=Array.isArray(output.commands)?output.commands:[]
    const accepted=[]
    for(const line of commands.slice(0,6)){
      if(typeof line!=='string' || !line.trim() || /[\r\n]/.test(line) || line.length>350) continue
      const candidate=plan(line,device,hub.devices(self))
      if(capabilities.includes(candidate?.action) || delayStep(line)?.kind==='wait') accepted.push(line.trim())
    }
    requireThat(accepted.length && accepted.join('\n').length<=1500,422,'I couldn’t make a supported routine. Try listing the actions and their values.')
    return {commands:accepted,skipped:commands.length-accepted.length}
  } finally {hub.thinking=false}
}

// Enforce an explicit maximum mechanically. Other writing criteria remain reviewable.
export function checkLength(brief,output) {
  const match=brief.match(/\b(under|fewer than|at most|no more than|up to|max(?:imum)?(?: of)?)\s+(\d{1,4})\s+words?\b/i)
  if(!match) return
  const max=Number(match[2])-(/^(under|fewer)/i.test(match[1])?1:0)
  const actual=output.trim().split(/\s+/u).length
  if(actual>max) return 'The draft is '+actual+' words. Shorten it to '+max+' words or fewer.'
}

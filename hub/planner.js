import {baseId} from './coordinator.js'
import {readIntent} from './observations.js'
import {directNavigation, matchApp, webURL, multipleDestinations, wantsNavigation} from './navigation.js'
export const windowsApps=['Notepad','Calculator','Paint','Explorer','Edge','Settings']
export const windowsActions = ['note','timer','open_url','maps','clipboard','launch','window']
export const mobile = ['note','timer','open_url','maps','clipboard','reminder','ask_ai']
const androidActions=mobile.filter(action=>action!=='reminder')
export const phoneActions=platform=>platform==='ios'?mobile:platform==='android'?androidActions:undefined
export function phoneAI(device){
  if(device?.accountId!=='owner' || device.shared!==false || !device.capabilities?.includes('ask_ai')) return
  if(device.platform==='ios' && device.mobileAI?.apple===true) return 'Apple Intelligence'
  if(device.platform==='android' && device.mobileAI?.gemini===true) return 'Gemini Nano'
}
const command=text=>text.trim().replace(/^(?:(?:hey |hi )?luma[,!]?\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?/i,'')
const aiCommand=/^ask device ai(?:[\s:]+([\s\S]*))?$/i
// Reserve the full payload before scheduling, sequence splitting or inference.
// An empty or invalid request must also stay out of external providers.
export const devicePrompt=text=>aiCommand.test(command(text.trim().replace(/^on [^,\n]+,\s*/i,'')))
export const desktop = ['note','timer','open_url','maps','clipboard','launch','volume','window','shortcut','browse']
const names = {note:'Save note', maps:'Search Maps', clipboard:'Copy to clipboard', reminder:'Add undated reminder',
  launch:'Open', window:'Position window', shortcut:'Run Apple Shortcut', open_url:'Open link'}
const reply = message => ({reply:message, job:null})

export function duration(seconds) {
  return [[3600,'hour'],[60,'minute'],[1,'second']].map(([unit,name]) => {
    const n = Math.floor(seconds/unit)
    seconds %= unit
    return n ? n + ' ' + name + (n===1?'':'s') : ''
  }).filter(Boolean).join(' ')
}
function parseTime(str) {
  if (/^(seconds?|minutes?|hours?)$/i.test(str)) str='1 '+str
  const words = {a:1,an:1,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,
    fifteen:15,twenty:20,thirty:30,sixty:60}
  let total = 0
  const rest = str.toLowerCase().replace(/\b(?:for|and)\b/g,' ').replace(/(\d+(?:\.\d+)?|[a-z]+)[ -]*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?=\b|\d)/g, (_,q,u) => {
    const n = words[q] || Number(q)
    total += n * ({h:3600,m:60,s:1}[u[0]])
    return ''
  })
  return rest.trim() ? NaN : total
}
export function delayStep(line) {
  const match=/^(?:wait|pause)(?: for)?\s+(.+)$/i.exec(line.trim())
  if(!match) return
  const seconds=parseTime(match[1])
  if(Number.isInteger(seconds) && seconds>0 && seconds<=86400)
    return {kind:'wait',title:'Wait for '+duration(seconds),text:line.trim(),value:String(seconds),state:'queued',detail:''}
  return {error:'Choose a wait from one second to 24 hours.'}
}
export function validate(action, raw, device) {
  if (!device.capabilities.includes(action)) return reply(device.name+' can’t do that. Choose another device or ask “What can you do?”')
  let value = typeof raw === 'string' ? raw.trim() : ''
  if (!value || value.length>1800 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value))
    return reply('Please include a short, readable value for this action.')
  if (!['note','clipboard'].includes(action) && /[\r\n]/.test(value)) return reply('Use a single line for this action.')
  let summary
  switch (action) {
    case 'ask_ai':
      if(!phoneAI(device)) return reply('Choose a phone with available on-device AI on your own account.')
      if(!value.isWellFormed() || /[\u0085\u2028\u2029]/u.test(value)) return reply('Use a single line of readable text.')
      summary='Ask '+phoneAI(device)+' · '+value
      break
    case 'timer':
      if (!/^\d+$/.test(value) || +value<1 || +value>86400) return reply('Choose between 1 second and 24 hours. Try “Set a 5 minute timer”.')
      summary = 'Start a timer for '+duration(+value)
      break
    case 'volume':
      if (!/^\d{1,3}$/.test(value) || +value>100) return reply('Choose a volume from 0% to 100%.')
      summary = 'Set volume to '+value+'%'
      break
    case 'window':
      value = value.toLowerCase()
      if (!['left','right','maximize','center'].includes(value)) return reply('Choose left, right, center, or maximize.')
      break
    case 'launch': {
      const supported=device.platform==='windows'?windowsApps:device.apps
      value=matchApp(value,supported)
      if(!value) return {...reply('I couldn’t match that to an installed app. Try its full name or an HTTPS address.'),unmatched:true}
      break
    }
    case 'browse': {
      let parsed
      try {parsed=JSON.parse(value)} catch {}
      const browser=matchApp(parsed?.browser,device.browsers)
      const url=webURL(parsed?.url)
      if(!browser || !url) return reply('Choose an installed browser and a valid HTTPS address.')
      value=JSON.stringify({browser,url})
      summary='Open '+url+' in '+browser
      break
    }
    case 'shortcut':
      if (value.startsWith('-') || value.length>100) return reply('Use a shortcut name of up to 100 characters without a leading dash.')
      break
    case 'open_url': {
      let link
      try { link = new URL(value) } catch { /* explained below */ }
      if (!link || link.protocol!=='https:' || link.username || link.password || /[\s\\]/.test(value) || !/^https:\/\//i.test(value))
        return reply('Please provide a complete HTTPS link without embedded credentials.')
      value = link.href
      break
    }
    case 'note': case 'reminder': case 'clipboard': case 'maps': break
    default: return reply('That action isn’t supported.')
  }
  return { action, value, summary:summary || names[action]+' · '+value }
}
export function plan(text, device, devices) {
  const cmd = command(text)
  const action = (tag,val)=>validate(tag,val,device)
  let m
  if ((m=cmd.match(aiCommand))) return action('ask_ai',m[1])
  if ((m=cmd.match(/^(?:(?:take|make|save|add|write|create) (?:a )?(?:quick )?)?note(?: down)?(?: that)?(?:\s*:\s*|\s+)([\s\S]+)$/i))) return action('note',m[1])
  if ((m=cmd.match(/^(?:copy(?: to (?:the )?clipboard)?|clipboard)(?:\s*:\s*|\s+)([\s\S]+?)(?: to (?:the )?clipboard)?$/i))) return action('clipboard',m[1])
  if ((m=cmd.match(/^(?:remind me to|(?:add |create )?(?:a )?reminder(?: to)?)[ :]+(.+)$/i))) return action('reminder',m[1])
  if ((m=cmd.match(/^(?:run (?:the )?shortcut|shortcut)[ :]+(.+)$/i))) return action('shortcut',m[1])
  if((m=cmd.match(/^(?:launch|open|start app) (.+)$/i)) && (matchApp(m[1],device.apps)||matchApp(m[1],device.browsers))) return action('launch',m[1])
  if(multipleDestinations(cmd,device)) return reply('Which browser should I use? Please choose one for each step.')
  const navigation=directNavigation(cmd,device)
  if(navigation) return action(...navigation)
  if(device.capabilities.includes('browse') && wantsNavigation(cmd,device) && /^(?:open|launch) /i.test(cmd)) return null
  if ((m=cmd.match(/^(?:(?:search |open )?maps for|map|maps|directions to|navigate to|find on maps)[ :]+(.+)$/i))) return action('maps',m[1])
  if ((m=cmd.match(/^find (.+) (?:in|on) maps$/i))) return action('maps',m[1])
  if ((m=cmd.match(/^(?:open |visit |go to )?(https?:\/\/.+)$/i))) return action('open_url',m[1])
  if ((m=cmd.match(/^(?:launch|open|start app) (.+?)[.!?]*$/i))) return action('launch',m[1])
  const task = cmd.replace(/[.!?]+$/,'').toLowerCase()
  if ((m=task.match(/^(?:set |start |create )?(?:a )?timer(?: for)?[ :]+(.+)$/)) ||
      (m=task.match(/^(?:set |start |create )?(?:a |an )?(.+?) timer$/))) return action('timer',String(parseTime(m[1])))
  if ((m=task.match(/^(?:set |change |turn )?(?:the )?(?:system )?volume(?: to)?[ :]+(\d+)\s*(?:%|percent)?$/))) return action('volume',m[1])
  if (task==='mute' || task==='mute volume') return action('volume','0')
  if ((m=task.match(/^(?:(?:tile|move|snap|position) )?(?:(?:the|this|my|current|active) )?window (?:to (?:the )?)?(left|right|center|maximize)$/)) ||
      (m=task.match(/^(maximize|center) (?:the |this |my |active )?window$/))) return action('window',m[1])
  if (/^(?:what(?:'s| is) the time|what time is it|time|today|date|what(?:'s| is) the date)$/.test(task))
    return reply('The Mac’s clock reads '+new Date().toLocaleString('en-US',{dateStyle:'full',timeStyle:'short'})+'.')
  if (/^(?:list |show )?(?:my )?devices$/.test(task))
    return reply(devices.map(d=>d.name+' · '+(d.online?'online':'offline')).join('\n'))
  if (/^(?:help|hi|hello|hey|what can you do|commands|actions)$/.test(task)) {
    const examples={browse:'Open an HTTPS link in a browser',timer:'Set a 25 minute timer',note:'Note buy coffee',launch:device.platform==='windows'?'Open Calculator':'Open an installed app',maps:'Map Kyoto Station',
      reminder:'Remind me to call Sam',clipboard:'Copy hello',window:'Tile window left',volume:'Set volume to 30%',
      shortcut:'Run shortcut Morning',open_url:'Open https://example.com',ask_ai:'Ask device AI Suggest a title for my note'}
    return reply('Try one of these on '+device.name+'.\n\n'+device.capabilities.map(c=>'•  '+examples[c]).join('\n'))
  }
  return null
}

// Explicit prefixes allow any text. A suffix is reserved for control commands
// so a note ending in "on my Mac" never changes destination accidentally.
export function routeCommand(message,devices,selected) {
  const prefix=/^on (?:my |the )?([^,\n]+),\s*([\s\S]+)$/i.exec(message)
  // Resolve a complete read request before the selected chat destination.
  // Ordinary prose (especially a note's contents) must remain literal.
  const query=!prefix && /^([^,\n]{1,240}?) (?:on|from) (?:my |the |our )?([^,\n]{1,60}?)[.!?]*$/i.exec(message)
  const read=query && ['resources','tmux'].includes(readIntent(query[1])) && query
  const suffix=read || /^((?:open|launch|set|start|tile|move|run shortcut|mute|center|maximize)\b.+?) on (?:my |the )?(mac|macbook|iphone|ipad|ios|android|phone|windows|pc|linux|coordinator|base|hub)[.!?]*$/i.exec(message)
  const link=/^send (https:\/\/\S+) to (?:my |the )?([^,\n]+)$/i.exec(message)
  if(!prefix && !suffix && !link) return {message,selected}
  const label=(prefix?.[1] || suffix?.[2] || link[2]).trim().toLowerCase()
  const aliases={linux:['linux'],mac:['macos'],macbook:['macos'],windows:['windows'],pc:['windows'],
    iphone:['ios'],ipad:['ios'],ios:['ios'],android:['android'],phone:['ios','android']}
  const machines=devices.filter(d=>d.platform!=='web')
  const matches=machines.filter(d=>['base','coordinator','hub'].includes(label)?d.id===baseId:Object.hasOwn(aliases,label)?aliases[label].includes(d.platform):d.name.toLowerCase()===label)
  if(machines.some(d=>d.name.toLowerCase()===label && !matches.includes(d)))
    return {error:'A machine name conflicts with this device type. Choose the exact destination in the picker and omit the name.'}
  if(matches.length!==1) return {error:matches.length?'More than one device matches. Choose a destination and leave its name out of the request.':'I can’t find that device. Choose a paired device or create a new pairing.'}
  return {message:prefix?.[2] || suffix?.[1] || link[1],selected:matches[0].id}
}

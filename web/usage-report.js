// Keep the run snapshot separate from counters and the downloadable report.
// Never copy provider settings, paths, endpoint addresses or tool output.
export function execution(value){
  if(!value || typeof value!=='object' || Array.isArray(value)) return
  const {model,effort,permission}=value
  const result={}
  if(typeof model==='string' && model.length<=96 && /^[\w][\w.-]*(?:\/[\w-][\w.-]*)?(?::[\w.-]+)?$/.test(model) &&
    !/(?:^|[/:])(?:sk-|xai-|AIza|hf_|gh[pousr]_|github_pat_|AKIA|eyJ[a-z0-9_-]{12})|^(?:https?:|localhost:|\d+\.\d+\.\d+\.\d+)|^[\w.-]+\.[a-z]{2,}(?::\d+|\/)/i.test(model) &&
    !/^(?:users|home|private|var|tmp|etc|opt|volumes)\/|\.gguf$/i.test(model) && !model.includes('..')) result.model=model
  if(typeof effort==='string' && /^(none|minimal|low|medium|high|xhigh|max|ultra|persistent|adaptive|auto)$/.test(effort)) result.effort=effort
  if(typeof permission==='string' && /^[a-zA-Z][a-zA-Z_-]{0,39}$/.test(permission) &&
    !/^(?:sk-|xai-|AIza|hf_|gh[pousr]_|github_pat_)/i.test(permission)) result.permission=permission
  const keys=Object.keys(result)
  // Only a recorded invocation can say it left options to the CLI. Older
  // receipts without this marker stay unknown even after another scan.
  if(value.defaults==='cli' && keys.length<3) result.defaults='cli'
  if(!keys.length && !result.defaults) return
  const reported=keys.filter(key=>value.reported?.[key]===true)
  if(reported.length) result.reported=Object.fromEntries(reported.map(key=>[key,true]))
  const defaults=keys.filter(key=>!reported.includes(key) && value.cliDefault?.[key]===true)
  if(defaults.length) result.cliDefault=Object.fromEntries(defaults.map(key=>[key,true]))
  return result
}

// A saved desktop message calls the actual destination "assigned". On the
// portal it is "target". Never substitute today's default provider or expose
// an internal ID when a machine is no longer visible to this account.
export function turnLabel(turn,devices=[]){
  const name=id=>typeof id==='string' && id && devices.find(d=>d.id===id)?.name
  const target=turn.assigned||turn.target||turn.requestedTarget
  const host=turn.agent?.host
  const via=host!==target && name(host)
  const provider=typeof turn.agent?.provider==='string' && turn.agent.provider.trim()
  // "mac" is the coordinator’s wire ID on every OS. A Luma chat can
  // explicitly run its provider on a paired machine instead.
  const actor=turn.delegated===true || turn.parentChatId?'delegated':
    host && host!=='mac'?'machine':turn.luma===true?'luma':host?'machine':''
  const role=roles.get(actor)
  return [role,name(target),via?(provider||'AI')+' via '+via:provider].filter(Boolean).join(' · ')
}

// Display only the snapshot attached to this call. A provider may confirm
// the model but leave effort or permissions at their configured values.
const unreported='Model, effort and permissions not reported'
function runFields(settings){
  const fallback=settings.defaults==='cli'?'CLI default':'Not reported'
  return [['model','Model'],['effort','Effort'],['permission','Permissions']].map(([key,label])=>
    [label,settings[key]?settings[key]+(settings.reported?.[key]?'':settings.cliDefault?.[key]?' (CLI default)':' (configured)'):fallback])
}
export function executionFields(value,includeMissing=false){
  const settings=execution(value)
  if(settings?.defaults && !settings.model && !settings.effort && !settings.permission)
    return [['Run settings','CLI defaults for model, effort and permissions']]
  if(settings) return runFields(settings)
  return includeMissing?[['Run settings',unreported]]:[]
}
export function executionSummary(value,includeMissing=false){
  return executionFields(value).map(([label,setting])=>label+' '+setting).join(' · ') || (includeMissing?unreported:'')
}
export function lastCallSummary(row){
  const label=typeof row?.model==='string'?row.model:''
  const settings=execution(row?.execution)
  if(!settings){
    if(!label) return row?.calls?unreported:''
    return 'Last model · '+label+(row.calls?' · Run settings not reported':'')
  }
  const [model,...options]=runFields(settings)
  let shown=model[1]
  if(!settings.model && label) shown=label+(settings.defaults?' · CLI default':' · Model not reported')
  else if(settings.model && label.endsWith(' · '+settings.model)) shown=label.slice(0,-settings.model.length)+shown
  return 'Last model · '+shown+' · '+options.map(([key,text])=>key+' '+text).join(' · ')
}
export function executionList(value,includeMissing=false){
  const fields=executionFields(value,includeMissing)
  if(!fields.length) return
  const list=document.createElement('dl')
  list.className='agent-settings-receipt'
  list.setAttribute('aria-label','Run settings')
  for(const [label,text] of fields){
    const cell=document.createElement('div'),name=document.createElement('dt'),setting=document.createElement('dd')
    name.textContent=label
    setting.textContent=text
    cell.append(name,setting)
    list.append(cell)
  }
  return list
}

// The report contains only UTC dates, fixed status values and numeric
// counters. Session titles, models, identifiers and text never enter it.
const columns=['date_utc','coverage','requests','model_calls','failed_attempts','unavailable_attempts',
  'external_attempts','input_tokens','output_tokens','cached_input_tokens','cache_write_tokens',
  'token_status','measured_calls','missing_usage','known_usd','cost_status','unpriced_attempts','model_ms']
const timelineCounters=['requests','calls','failed','unavailable','external','input','output','cached',
  'cacheWrite','measured','missingUsage','unpriced','ms','reportedCosts']
function check(valid){
  if(!valid) throw Error('Refresh Usage before exporting the report.')
}
function dateMs(value){
  check(typeof value==='string' && /^\d{4}-\d\d-\d\d$/.test(value))
  const ms=Date.parse(value)
  check(Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value))
  return ms
}
function record(date,row){
  if(!row) return [date,'untracked',...Array(columns.length-2).fill('')]
  const {requests=0,calls=0,failed=0,unavailable=0,external=0,input=0,output=0,cached=0,cacheWrite=0,
    measured=0,missingUsage=0,cost=0,unpriced=0,ms=0}=row
  const attempts=calls+unavailable
  const missing=missingUsage>0 && !input && !output && attempts<=missingUsage
  const noPrice=unpriced>0 && unpriced>=external
  const tokens=missing?'unknown':missingUsage?'partial':!attempts && !input && !output?'none':
    attempts>measured?'estimated':'measured'
  const price=noPrice?'unknown':unpriced?'partial':!external?'none':
    row.reportedCosts===external?'reported':row.reportedCosts?'mixed':'estimated'
  return [date,'tracked',requests,calls,failed,unavailable,external,...(missing?['','','','']:[input,output,cached,cacheWrite]),
    tokens,measured,missingUsage,noPrice?'':cost,price,unpriced,ms]
}

// Use the same validated counters on screen and in the saved report. A
// missing price on an older external reading cannot imply a zero price.
export function usageTimeline(data){
  const end=dateMs(data?.today),since=dateMs(data.since)
  check(since<=end && Array.isArray(data.days) && data.days.length<=30)
  const seen=new Set()
  const days=data.days.map(row=>{
    const at=dateMs(row?.date)
    check(!seen.has(at) && at<=end && at>=since)
    seen.add(at)
    const clean={date:row.date}
    for(const key of timelineCounters){
      if(!(key in row)) continue
      check(Number.isSafeInteger(row[key]) && row[key]>=0)
      clean[key]=row[key]
    }
    if('cost' in row){
      check(Number.isFinite(row.cost) && row.cost>=0)
      clean.cost=row.cost
    }else if(row.external) clean.unpriced=row.external
    check((clean.reportedCosts||0)<=Math.max(0,(clean.external||0)-(clean.unpriced||0)))
    return clean
  })
  return {today:data.today,since:data.since,days}
}

export function usageReport(data,period){
  check(period===7 || period===30)
  const timeline=usageTimeline(data)
  const end=Date.parse(timeline.today),since=Date.parse(timeline.since)
  const byDate=new Map(timeline.days.map(row=>[Date.parse(row.date),row]))
  const rows=Array.from({length:period},(_,i)=>{
    const at=end-(period-i-1)*86400000
    return record(new Date(at).toISOString().slice(0,10),at<since?null:byDate.get(at)||{})
  })
  const name='Luma-usage-'+rows[0][0]+'-to-'+timeline.today+'.csv'
  const text=[columns,...rows].map(row=>row.join(',')+'\r\n').join('')
  return {name,text}
}

export async function saveUsageReport(timeline,period){
  const {name,text}=usageReport(timeline,period)
  const bridge=window.webkit?.messageHandlers?.lumaMedia
  if(bridge){
    const saved=await bridge.postMessage({op:'saveArtifact',name,text})
    if(saved===true) return 'saved'
    if(saved===false) return 'cancelled'
    throw Error('Could not confirm the save.')
  }
  const link=document.createElement('a')
  const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}))
  try{
    link.download=name
    link.href=url
    link.click()
    return 'started'
  }finally{setTimeout(()=>URL.revokeObjectURL(url),30000)}
}

// One scheduled turn, never the chat total. Only numeric counters from the
// original worker are eligible. No pricing assumptions for incomplete calls.
const runDigits=new Intl.NumberFormat()
const runUSD=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:6})
const counter=n=>Number.isSafeInteger(n) && n>=0
export function runReceipt({usage,elapsedMs,stepCount}){
  if(!usage || !counter(usage.calls)) return ''
  const {calls,input,output,measured,missingUsage,external,unpriced,cost,unavailable}=usage
  const fields=[]
  if(counter(elapsedMs)){
    const seconds=Math.floor(elapsedMs/1000),minutes=Math.floor(seconds/60)
    fields.push(minutes>=60?Math.floor(minutes/60)+' hr '+minutes%60+' min':
      minutes?minutes+' min '+seconds%60+' s':seconds?seconds+' s':'<1 s')
  }
  if(counter(stepCount)) fields.push(runDigits.format(stepCount)+(stepCount===1?' step':' steps'))
  if(!calls && !unavailable) fields.push('No recorded model calls')
  else if([input,output,measured,missingUsage].every(counter) && counter(input+output)){
    const estimated=calls>measured+missingUsage
    const amount=(estimated?'~':'')+runDigits.format(input+output)
    fields.push(!input && !output && missingUsage?'Tokens unknown':
      amount+(missingUsage?' + unknown tokens':input+output===1?' token':' tokens'))
    if(!counter(external) || !counter(unpriced) || !Number.isFinite(cost) || cost<0 ||
      (unpriced && unpriced>=external)) fields.push('Cost unknown')
    else{
      const subtotal=cost>0 && cost<0.000001?'Under $0.000001':(external>unpriced+(usage.reportedCosts||0)?'~':'')+runUSD.format(cost)
      fields.push(subtotal+(unpriced?' + unknown':''))
    }
  }else fields.push('Usage unavailable')
  return fields.join(' · ')
}

// A session can span several machines or models. Keep work groups separate
// from the model rollup. Both already contribute to the account total.
const roles=new Map([
  ['luma','Luma'],['machine','Machine agent'],['delegated','Delegated task'],
  ['other','Other AI work'],['earlier','Earlier usage']
])
const kinds=new Map([
  ['goal','Goal'],['schedule','Scheduled task'],['browser','Browser'],['desktop','App task'],
  ['notes','Notes'],['check','Provider check'],['plan','Plan']
])
const workRole=item=>item.rolled && item.actor==='delegated'?'Earlier delegated work':roles.get(item.actor)||'Other AI work'
const groupedName=actor=>actor==='delegated'?'Delegated tasks':actor==='machine'?'Machine agents':roles.get(actor)||'Other AI work'
const workTitle=item=>[workRole(item),kinds.get(item.kind),item.target].filter(Boolean).join(' · ')
const via=item=>item.host && item.host!==item.target?' via '+item.host:''
const workCount=(n,label)=>runDigits.format(n||0)+' '+label+(n===1?'':'s')
const workTime=new Intl.DateTimeFormat([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
export function hasWorkDetails(row){
  return !!row?.work?.some(item=>item.actor!=='earlier')
}
export function workSummary(row){
  const item=row?.work?.[0]
  return item?[row.work.length>1 && 'Latest',workTitle(item),item.provider?item.provider+via(item):via(item).trim()].filter(Boolean).join(' · '):''
}

// Child chats have their own counters. Never add them to the conversation
// receipt or associate another sender's matching chat ID with this device.
export function delegatedUsage(row,sessions=[]){
  if(!row?.id || row.here!==true || row.category!=='Chat') return ''
  const tasks=new Set()
  const totals={calls:0,input:0,output:0,measured:0,missingUsage:0,cost:0,unpriced:0,external:0,reportedCosts:0,unavailable:0}
  for(const other of sessions){
    if(other.here!==true || other.category!=='Chat' || !other.id || other.id===row.id || tasks.has(other.id)) continue
    for(const item of other.work||[]){
      if(item.actor!=='delegated' || item.parentChatId!==row.id) continue
      tasks.add(other.id)
      for(const key of Object.keys(totals)) totals[key]+=item[key]||0
    }
  }
  return tasks.size?workCount(tasks.size,'recent delegated task')+' · '+runReceipt({usage:totals})+' · Counted separately':''
}

function block(tag,text,cls){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
function workCounts(item){
  return [workCount(item.calls,'call'),item.failed && runDigits.format(item.failed)+' failed',
    item.unavailable && runDigits.format(item.unavailable)+' unavailable'].filter(Boolean).join(' · ')
}

export function actorTotals(actors){
  const panel=block('div',null,'usage-actors')
  panel.append(block('strong','AI work · All time'))
  const list=block('div')
  for(const item of actors){
    const cell=block('div')
    cell.append(block('strong',groupedName(item.actor)),block('span',runReceipt({usage:item})),
      block('span',workCounts(item)))
    list.append(cell)
  }
  panel.append(list,block('span','Luma is free. No extra subscription. Your provider’s rates and limits still apply.'))
  return panel
}

// Build the expanded breakdown only when a row is opened. Most sessions
// stay collapsed, including during live refreshes of the Usage page.
export function sessionWork(details,row,parent){
  if(!hasWorkDetails(row)) return
  function show(){
    if(!details.open) return
    details.removeEventListener('toggle',show)
    const list=block('div',null,'usage-work')
    for(const item of row.work){
      const card=block('div'),date=Date.parse(item.updatedAt)
      const ago=Number.isFinite(date)?workTime.format(date):''
      const title=workTitle(item)
      const model=item.provider||item.model
      const settings=executionSummary(item.execution)
      const info=[model && model+via(item),settings].filter(Boolean).join(' · ')
      const counts=[workCounts(item),item.ms && runDigits.format(item.ms)+' ms',
        item.input && runDigits.format(item.input)+' input',item.output && runDigits.format(item.output)+' output',
        item.cached && runDigits.format(item.cached)+' cached',item.cacheWrite && runDigits.format(item.cacheWrite)+' cache writes'
      ].filter(Boolean).join(' · ')
      card.append(block('strong',title),block('span',runReceipt({usage:item}),'usage-amount'))
      if(info) card.append(block('span',info))
      card.append(block('span',[ago,counts].filter(Boolean).join(' · ')))
      if(parent && item.actor==='delegated' && item.parentChatId===parent.row.id){
        card.append(block('span','From chat · '+parent.title))
      }
      list.append(card)
    }
    details.querySelector('summary').after(list)
  }
  details.addEventListener('toggle',show)
  show()
}

// Account totals use the same formatter on the desktop and portal.
const number=n=>(Number(n)||0).toLocaleString()
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:6})
function money(m){
  if(m?.unpriced && m.unpriced>=m.external) return 'Unknown'
  const value=m?.cost||0
  const amount=value>0 && value<0.000001?'Under $0.000001':(m?.external>(m.unpriced||0)+(m.reportedCosts||0)?'~':'')+usd.format(value)
  return amount+(m?.unpriced?' + unknown':'')
}
const countLabel=(n,noun)=>number(n)+' '+noun+(n===1?'':'s')
const estimated=m=>Math.max(0,(m?.calls||0)+(m?.unavailable||0)-(m?.missingUsage||0)-(m?.measured||0))
function tokens(m){
  const n=(m?.input||0)+(m?.output||0)
  if(m?.missingUsage && !n) return 'Unknown'
  return (estimated(m)?'~':'')+number(n)+(m?.missingUsage?' + unknown':'')
}
function counts(m){
  if(m?.missingUsage) return [
    m.measured && number(m.measured)+' model-reported',
    estimated(m) && number(estimated(m))+' estimated',
    number(m.missingUsage)+' without token counts'
  ].filter(Boolean).join(' · ')
  if(!m?.calls) return 'No model calls'
  if(!m.measured) return 'Estimated token counts'
  if(!estimated(m)) return 'Model-reported token counts'
  return number(m.measured)+' of '+number(m.calls)+' calls reported counts. The rest are estimated.'
}
const split=m=>[
  number(m.input)+' input',number(m.output)+' output',
  m.cached && number(m.cached)+' cached input',m.cacheWrite && number(m.cacheWrite)+' cache writes'
].filter(Boolean).join(' · ')
const detail=m=>split(m)+' · '+countLabel(m.calls,'AI call')+' · '+number(m.failed)+' failed · '+((m.ms||0)/1000).toFixed(1)+'s in model calls'
const missing=m=>m.unpriced?'Cost unknown for '+countLabel(m.unpriced,'external call')+' without pricing or complete usage.':''
const reported=m=>m?.reportedCosts?
  'Provider reported '+money({cost:m.reportedUSD})+' across '+countLabel(m.reportedCosts,'call')+' · included in total':''
export {number,money,countLabel,tokens,counts,detail,missing,reported,split}
const escapeText=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))
const providerNames={apple:'Apple Intelligence',ollama:'Ollama',lmstudio:'LM Studio',llamacpp:'llama.cpp',
  commands:'Built-in commands',codex:'Codex CLI',claude:'Claude Code',geminiCLI:'Gemini CLI',openai:'OpenAI',
  anthropic:'Claude',gemini:'Gemini',xai:'Grok','ollama-custom':'Ollama endpoint',geminiNano:'Gemini Nano',
  paired:'Paired machine',other:'Earlier models',unknown:'Unattributed'}
function providerBreakdown(models){
  const groups=new Map()
  for(const model of models){
    const id=Object.hasOwn(providerNames,model.provider)?model.provider:'unknown'
    let group=groups.get(id)
    if(!group){
      group={id,name:providerNames[id],models:[],calls:0,input:0,output:0,missingUsage:0,measured:0,
        unavailable:0,cost:0,external:0,unpriced:0,reportedCosts:0}
      groups.set(id,group)
    }
    group.models.push(model)
    for(const key of ['calls','input','output','missingUsage','measured','unavailable','cost','external','unpriced','reportedCosts'])
      group[key]+=model[key]||0
  }
  return [...groups.values()].sort((a,b)=>b.calls-a.calls || a.name.localeCompare(b.name)).map(group=>{
    const prefix=group.name+' · '
    return `<details class="usage-provider" data-key="usage-provider-${group.id}" name="usage-provider">
      <summary><strong>${group.name}</strong><span>${countLabel(group.calls,'call')}</span><span>${money(group)}</span></summary>
      <ul aria-label="Models from ${group.name}">${group.models.map(model=>{
        const modelName=String(model.model||'Model not reported')
        const label=modelName.startsWith(prefix)?modelName.slice(prefix.length):modelName
        return `<li><div><strong>${escapeText(label)}</strong><span>${countLabel(model.calls,'call')} · ${tokens(model)} tokens</span></div>
          <span>${money(model)}</span></li>`
      }).join('')}</ul>
    </details>`
  }).join('')
}
export function usageInfo(total={}){
  const providers=providerBreakdown(total.models||[])
  return `<section class="usage-info usage-breakdown">
    <p class="usage-overview">${countLabel(total.requests,'request')}${total.unpriced?' · '+countLabel(total.unpriced,'call')+' with unknown cost':''}</p>
    ${providers?`<details data-key="usage-models"><summary>By provider and model</summary>
      <div class="usage-providers">${providers}</div></details>`:''}
    <details data-key="usage-method"><summary>How usage is counted</summary>
      <p>${split(total)}</p><p>${counts(total)}</p>
      ${reported(total)?'<p>'+reported(total)+'</p>':''}
      ${total.unpriced?'<p>'+missing(total)+'</p>':''}
      <p>~ marks estimates. Local commands and on-device models have no API charge.</p>
      ${total.external?'<p>Estimated costs use your rates at the time of each call. Provider bills may differ.</p>':''}
    </details>
  </section>`
}
export function renderUsageInfo(host,total){
  const open=new Set([...host.querySelectorAll('details[open]')].map(item=>item.dataset.key))
  const focused=host.contains(document.activeElement)?document.activeElement.closest('details')?.dataset.key:undefined
  const scroll=host.querySelector('.usage-providers')?.scrollTop||0
  host.innerHTML=usageInfo(total)
  for(const item of host.querySelectorAll('details')){
    if(open.has(item.dataset.key)) item.open=true
    if(item.dataset.key===focused) item.querySelector('summary').focus({preventScroll:true})
  }
  const providers=host.querySelector('.usage-providers')
  if(providers) providers.scrollTop=scroll
}

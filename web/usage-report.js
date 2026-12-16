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
  if(!keys.length) return
  const reported=keys.filter(key=>value.reported?.[key]===true)
  if(reported.length) result.reported=Object.fromEntries(reported.map(key=>[key,true]))
  return result
}

// Display only the snapshot attached to this call. A provider may confirm
// the model but leave effort or permissions at their configured values.
const unreported='Model, effort and permissions not reported'
function runFields(settings){
  return [['model','Model'],['effort','Effort'],['permission','Permissions']].map(([key,label])=>
    [label,settings[key]?settings[key]+(settings.reported?.[key]?'':' (configured)'):'Not reported'])
}
export function executionFields(value,includeMissing=false){
  const settings=execution(value)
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
  if(!settings.model && label) shown=label+' · Model not reported'
  else if(label.endsWith(' · '+settings.model)) shown=label.slice(0,-settings.model.length)+shown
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
const counts=['requests','calls','failed','unavailable','external','input','output','cached',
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
    for(const key of counts){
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

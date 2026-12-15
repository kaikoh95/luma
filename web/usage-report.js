// The report contains only UTC dates, fixed status values and numeric
// counters. Session titles, models, identifiers and text never enter it.
const columns=['date_utc','coverage','requests','model_calls','failed_attempts','unavailable_attempts',
  'external_attempts','input_tokens','output_tokens','cached_input_tokens','cache_write_tokens',
  'token_status','measured_calls','missing_usage','known_usd','cost_status','unpriced_attempts','model_ms']
const counts=['requests','calls','failed','unavailable','external','input','output','cached',
  'cacheWrite','measured','missingUsage','unpriced','ms']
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
  const price=noPrice?'unknown':unpriced?'partial':external?'estimated':'none'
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

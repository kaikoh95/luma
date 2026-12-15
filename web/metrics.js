const number=n=>(Number(n)||0).toLocaleString()
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:6})
function money(m){
  if(m?.unpriced && !m.cost) return 'Unknown'
  const value=m?.cost||0
  const amount=value>0 && value<0.000001?'Under $0.000001':(m?.external?'~':'')+usd.format(value)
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
export function chatMeter(metrics,id,icon){
  const m=metrics?.sessions?.find(row=>row.id===id && row.here)
  return `<button class="meter" data-do="usage" title="See account usage · ${counts(m)}">${icon('Sparkles')}${countLabel(m?.calls,'AI call')} · ${tokens(m)} tokens · ${money(m)}</button>`
}
export function usageTotals(total={}){
  const stat=(value,label)=>`<div class="stat"><strong>${value}</strong>${label}</div>`
  return `<div class="list-title"><h2>Usage</h2><span class="meta">This account · All time</span></div>
    <div class="stats usage-summary">${stat(tokens(total),'AI tokens')+stat(number(total.calls),'Model calls')+stat(money(total),'Est. API cost · USD')}</div>`
}
export function usageInfo(total={},esc){
  const models=(total.models||[]).map(m=>
    `<p><strong>${esc(m.model)}</strong> · ${tokens(m)} tokens · ${money(m)}<br>${split(m)} · ${countLabel(m.calls,'AI call')}</p>`)
  return `<section class="usage-info"><strong>${countLabel(total.requests,'request')} · ${split(total)}</strong>
    <p>${counts(total)}</p>
    ${total.unpriced?'<p>'+missing(total)+'</p>':''}
    <p>~ marks estimates. Missing token counts are estimated from message size when a reply is available. Local commands and on-device models have no API charge.</p>
    ${total.external?'<p>External costs use your prices at the time of each call. Cache rates default to the input price. Provider bills may differ.</p>':''}
    ${models.length?`<details data-key="usage-models" class="meta" ${models.length<=3?'open':''}><summary class="heading">By model · All time</summary>${models.join('')}</details>`:''}</section>`
}

const sessionDate=new Intl.DateTimeFormat([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
export function usageSessions({metrics,id,esc,icon,history=[]}){
  const sessions=metrics?.sessions||[]
  const titles=new Map(history.map(chat=>[chat.id,chat.title]))
  const rowHTML=(row,key,label,subline,breakdown='')=>`<details class="usage-row" data-key="${esc(key)}">
    <summary><span class="cut">${esc(label)}<small>${esc(subline)}</small></span>
    <span>${tokens(row)}<small>tokens · ${money(row)}</small></span>${icon('ChevronDown')}</summary>
    <div class="usage-detail">${detail(row)}<br>${counts(row)}${row.unpriced?'<br>'+missing(row):''}
      ${row.model?'<br>Last model · '+esc(row.model):''}${breakdown}</div>
  </details>`
  const rows=sessions.map(row=>{
    const active=row.here && row.id===id
    const title=row.here && titles.get(row.id)
    const label=title||((row.category==='Chat'?'Chat':row.category)+' · '+row.id.slice(0,6))
    const stamp=Date.parse(row.updatedAt)
    const date=Number.isFinite(stamp)?sessionDate.format(stamp):'Unknown time'
    const parts=row.models?.length>1?row.models.map(m=>
      `<br>${esc(m.model)} · ${tokens(m)} tokens · ${money(m)} · ${split(m)}`).join(''):''
    return rowHTML(row,'usage-'+row.id,label,date+' · '+(active?'Current chat':row.here?'Here':'Another device')+' · '+countLabel(row.requests,'request'),
      parts)
  })
  return `<div class="heading">Recent sessions · ${sessions.length}</div>
    ${rows.length?'<section class="usage-log">'+rows.join('')+'</section>':'<p class="meta">Send a message to see your first session here.</p>'}`
}

// The peer dashboard also uses these sections without a chart.
export function usagePage(options){
  const total=options.metrics?.total
  return usageTotals(total)+usageInfo(total,options.esc)+usageSessions(options)
}

import {executionSummary,lastCallSummary,delegatedUsage,workSummary,hasWorkDetails,usageInfo,number,money,countLabel,tokens,counts,detail,missing,reported,split} from './usage-report.js'
export const currentUsage=(metrics,id)=>id && metrics?.sessions?.find(row=>
  row.here===true && row.id===id && (!row.category || row.category==='Chat'))
export function conversationUsage(row,turn,esc,delegated=''){
  if(!row) return '<p class="meta">Usage unavailable for this conversation.</p>'
  const latest=turn?.chatId===row.id && (turn.agent?.usage||turn.usage)
  const settings=latest?executionSummary(turn.agent?.execution,latest.calls>0):lastCallSummary(row)
  const waiting=m=>!m.calls && !m.failed && turn?.chatId===row.id && ['running','queued'].includes(turn.state)
  const summary=m=>waiting(m)?'Waiting for usage…':tokens(m)+' tokens · '+money(m)
  const breakdown=m=>waiting(m)?'Totals update as calls finish.':[detail(m),counts(m),reported(m),missing(m)].filter(Boolean).join('<br>')
  return `<details class="usage-current" data-key="current-${esc(row.id)}" open>
    <summary><strong>This conversation</strong><span>${summary(row)}</span></summary>
    ${workSummary(row)?'<p>'+esc(workSummary(row))+'</p>':''}
    <p>${breakdown(row)}</p>
    ${delegated?'<p>'+esc(delegated)+'</p>':''}
    ${row.models?.length?`<p>${row.models.map(m=>esc(m.model)+' · '+summary(m)).join('<br>')}</p>`:''}
    ${latest?`<p><strong>Latest turn</strong> · ${summary(latest)}<br>${breakdown(latest)}</p>`:''}
    ${settings?`<p>${esc(settings)}</p>`:''}
  </details>`
}
export function usageTotals(total={}){
  const stat=(value,label)=>`<div class="stat"><strong>${value}</strong>${label}</div>`
  return `<div class="list-title"><h2>Usage</h2><span class="meta">This account · All time</span></div>
    <div class="stats usage-summary">${stat(tokens(total),'AI tokens')+stat(number(total.calls),'Model calls')+stat(money(total),'API cost · USD')}</div>`
}
const sessionDate=new Intl.DateTimeFormat([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
function sessionRow(row,key,label,active,esc,icon,action=''){
  const traced=hasWorkDetails(row)
  const settings=!traced && lastCallSummary(row)
  const stamp=Date.parse(row.updatedAt)
  const date=Number.isFinite(stamp)?sessionDate.format(stamp):'Unknown time'
  const subline=[workSummary(row),date,active?'Current chat':row.here?'Here':'Another device',countLabel(row.requests,'request')].filter(Boolean).join(' · ')
  const breakdown=row.models?.length>1?row.models.map(m=>
    `<br>${esc(m.model)} · ${tokens(m)} tokens · ${money(m)} · ${split(m)}`).join(''):''
  const notes=[(!traced || row.work.length>1) && detail(row),counts(row),reported(row),row.unpriced && missing(row)].filter(Boolean)
  return `<details class="usage-row" data-key="${esc(key)}">
    <summary><span class="cut">${esc(label)}<small>${esc(subline)}</small></span>
    <span>${tokens(row)}<small>tokens · ${money(row)}</small></span>${icon('ChevronDown')}</summary>
    <div class="usage-detail">${notes.join('<br>')}
      ${settings?'<br>'+esc(settings):''}${breakdown}${action}</div>
  </details>`
}

export function usageSessions({metrics,id,esc,icon,history=[]}){
  const sessions=metrics?.sessions||[]
  const titles=new Map(history.map(chat=>[chat.id,chat.title]))
  const rows=sessions.map(row=>{
    const active=row.here && row.id===id
    const title=row.here && titles.get(row.id)
    const label=title||((row.category==='Chat'?'Chat':row.category)+' · '+row.id.slice(0,6))
    return sessionRow(row,'usage-'+row.id,label,active,esc,icon)
  })
  return `<div class="heading">Recent sessions · ${sessions.length}</div>
    ${rows.length?'<section class="usage-log">'+rows.join('')+'</section>':'<p class="meta">Send a message to see your first session here.</p>'}`
}

// The peer dashboard also uses these sections without a chart.
export function usagePage(options){
  const total=options.metrics?.total
  const row=currentUsage(options.metrics,options.id)
  const current=options.id?conversationUsage(row,options.session,options.esc,delegatedUsage(row,options.metrics?.sessions)):''
  return current+usageTotals(total)+usageInfo(total)+usageSessions(options)
}

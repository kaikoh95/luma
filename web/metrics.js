import {executionSummary,lastCallSummary,delegatedUsage,workSummary,hasWorkDetails,sessionWork} from './usage-report.js'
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
export function chatMeter(metrics,id,icon){
  const m=currentUsage(metrics,id)
  if(!m) return `<button class="meter" data-do="usage">${icon('Sparkles')}View usage</button>`
  return `<button class="meter" data-do="usage" title="See account usage · ${counts(m)}">${icon('Sparkles')}${countLabel(m?.calls,'AI call')} · ${tokens(m)} tokens · ${money(m)}</button>`
}
export function usageTotals(total={}){
  const stat=(value,label)=>`<div class="stat"><strong>${value}</strong>${label}</div>`
  return `<div class="list-title"><h2>Usage</h2><span class="meta">This account · All time</span></div>
    <div class="stats usage-summary">${stat(tokens(total),'AI tokens')+stat(number(total.calls),'Model calls')+stat(money(total),'API cost · USD')}</div>`
}
export function usageInfo(total={},esc){
  const models=(total.models||[]).map(m=>
    `<p><strong>${esc(m.model)}</strong> · ${tokens(m)} tokens · ${money(m)}<br>${split(m)} · ${countLabel(m.calls,'AI call')}${reported(m)?'<br>'+reported(m):''}</p>`)
  return `<section class="usage-info"><strong>${countLabel(total.requests,'request')} · ${split(total)}</strong>
    <p>${counts(total)}</p>
    ${reported(total)?'<p>'+reported(total)+'</p>':''}
    ${total.unpriced?'<p>'+missing(total)+'</p>':''}
    <p>~ marks estimates. Missing token counts are estimated from message size when a reply is available. Local commands and on-device models have no API charge.</p>
    ${total.external?'<p>Estimates use your rates at the time of each call. Reported costs and estimates may differ from your bill.</p>':''}
    ${models.length?`<details data-key="usage-models" class="meta" ${models.length<=3?'open':''}><summary class="heading">By model · All time</summary>${models.join('')}</details>`:''}</section>`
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

// The desktop keeps the field, selection and expanded disclosures mounted while
// filtering. The caller supplies a fresh search index only when a row changes.
export function sessionPanel(host,{esc,icon,open}){
  host.innerHTML=`<div class="usage-heading heading"><h3>Recent sessions</h3><span role="status" aria-atomic="true"></span></div>
    <div class="usage-find">${icon('Search')}<input type="search" id="usage-search" aria-label="Search sessions" placeholder="Search chats, machines or models"
      maxlength="180" autocomplete="off" spellcheck="false" aria-controls="usage-results">
      <button type="button">Clear</button></div>
    <section class="usage-log" id="usage-results" aria-label="Recent sessions"></section><p class="meta"></p>`
  const search=host.querySelector('input'),clear=host.querySelector('button'),log=host.querySelector('.usage-log')
  const count=host.querySelector('[role=status]'),empty=host.querySelector('p')
  let entries=[]
  function filter(){
    let visible=0
    for(const {match,node} of entries){
      const show=match(search.value)
      if(show) visible++
      if(node.hidden===show) node.hidden=!show
    }
    const status=number(visible)+' of '+countLabel(entries.length,'session')
    if(count.textContent!==status) count.textContent=status
    clear.disabled=!search.value
    log.hidden=!visible
    empty.hidden=!!visible
    if(!visible) empty.textContent=entries.length || search.value?'No sessions match this search.':'Send a message to see your first session here.'
  }
  function reset(){
    search.value=''
    filter()
    search.focus()
  }
  clear.onclick=reset
  search.oninput=filter
  search.onkeydown=e=>{
    if(e.key==='Escape' && search.value && !e.isComposing){
      e.preventDefault()
      e.stopPropagation()
      reset()
    }
  }
  return (rows,id)=>{
    const focused=log.contains(document.activeElement)?document.activeElement.closest('details')?.dataset.key:null
    const opening=focused && document.activeElement.matches('.usage-open')
    log.innerHTML=rows.map(({row,key,title,parent})=>{
      const label=title||((row.category||'Session')+' · '+row.id.slice(0,6))
      const source=parent?`<button type="button" class="usage-open usage-parent" id="usage-parent-${esc(key)}">Open parent chat ${icon('ArrowRight')}</button>`:''
      const action=title?`<button type="button" class="usage-open" id="usage-open-${esc(key)}" aria-label="Open chat · ${esc(title)}">Open chat ${icon('ArrowRight')}</button>`:''
      return sessionRow(row,'usage-'+key,label,title && row.id===id,esc,icon,action+source)
    }).join('')
    entries=rows.map((entry,i)=>{
      const node=log.children[i]
      sessionWork(node,entry.row,entry.parent)
      const visit=target=>()=>{
        if(node.isConnected && node.open && !node.hidden) open(target)
      }
      if(entry.title) node.querySelector('.usage-open').onclick=visit(entry)
      if(entry.parent) node.querySelector('.usage-parent').onclick=visit(entry.parent)
      return {node,match:entry.match}
    })
    filter()
    if(focused && !entries.some(({node})=>node.dataset.key===focused && !node.hidden &&
      (!opening || node.querySelector('button')))) search.focus()
  }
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
  return current+usageTotals(total)+usageInfo(total,options.esc)+usageSessions(options)
}

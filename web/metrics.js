const number=n=>(Number(n)||0).toLocaleString()
const money=n=>'$'+(Number(n)||0).toFixed(2)
const countLabel=(n,noun)=>number(n)+' '+noun+(n===1?'':'s')
const estimated=m=>(m?.measured||0)<(m?.calls||0)
const tokens=m=>(estimated(m)?'~':'')+number((m?.input||0)+(m?.output||0))
const counts=m=>!m?.calls?'No model calls':!m.measured?'Estimated token counts':
  !estimated(m)?'Model-reported token counts':number(m.measured)+' of '+number(m.calls)+' calls reported counts. The rest are estimated.'
export function chatMeter(metrics,id,icon){
  const m=metrics?.sessions?.find(row=>row.id===id && row.here)
  return `<button class="meter" data-do="usage" title="See account usage · ${counts(m)}">${icon('Sparkles')}${countLabel(m?.calls,'AI call')} · ${tokens(m)} tokens · ${money(m?.cost)}</button>`
}
export function usagePage({metrics,id,esc,icon,history=[]}){
  const {total={},sessions=[]}=metrics||{}
  const stat=(value,label)=>`<div class="stat"><strong>${value}</strong>${label}</div>`
  const rows=sessions.map(row=>{
    const active=row.here && row.id===id
    const title=row.here && history.find(chat=>chat.id===row.id)?.title
    const label=title||((row.category==='Chat'?'Chat':row.category)+' · '+row.id.slice(0,6))
    const date=new Date(row.updatedAt).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
    return `<details class="usage-row" data-key="usage-${esc(row.id)}">
      <summary><span class="cut">${esc(label)}<small>${esc(date)} · ${active?'Current chat':row.here?'Here':'Another device'} · ${countLabel(row.requests,'request')}</small></span>
      <span>${tokens(row)}<small>tokens · ${money(row.cost)}</small></span>${icon('ChevronDown')}</summary>
      <div class="usage-detail">${number(row.input)} input · ${number(row.output)} output · ${countLabel(row.calls,'AI call')} · ${number(row.failed)} failed · ${((row.ms||0)/1000).toFixed(1)}s in model calls<br>
        ${row.model?'Last model · '+esc(row.model)+'<br>':''}${counts(row)}</div>
    </details>`
  })
  return `<div class="list-title"><h2>Usage</h2><span class="meta">This account · All time</span></div>
    <div class="stats usage-summary">${stat(tokens(total),'AI tokens')+stat(number(total.calls),'Model calls')+stat(money(total.cost),'API cost · USD')}</div>
    <section class="usage-info"><strong>${countLabel(total.requests,'request')} · ${number(total.input)} input · ${number(total.output)} output</strong>
    <p>${counts(total)}</p>
    <p>Ollama reports token counts when available. A ~ marks totals that include estimates based on input and output size, including Apple Intelligence. Local commands use no model tokens. Local AI has no API charge.</p></section>
    <div class="heading">Recent sessions · ${sessions.length}</div>
    ${rows.length?'<section class="usage-log">'+rows.join('')+'</section>':'<p class="meta">Send a message to see your first session here.</p>'}`
}

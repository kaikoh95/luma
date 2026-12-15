// Use the coordinator's UTC calendar, even if a browser is in another time zone.
import {saveUsageReport,usageTimeline} from '/usage-report.js'

const day=86400000,update=Symbol('usageChart')
let descriptionId=0
const dateFormat=options=>new Intl.DateTimeFormat(undefined,{...options,timeZone:'UTC'})
const full=dateFormat({month:'short',day:'numeric',year:'numeric'})
const brief=dateFormat({month:'short',day:'numeric'})
const weekday=dateFormat({weekday:'short'})
const number=new Intl.NumberFormat()
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:12})
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1})
const keys=['input','output','calls','measured','unavailable','missingUsage','external','cost','unpriced','reportedCosts']
function reading(row,metric){
  if(!row) return {quality:'none',text:'Not tracked'}
  const {calls=0,input=0,output=0,cost=0,measured=0,missingUsage=0,unavailable=0,unpriced=0,external=0}=row
  const cash=metric==='cost',tokens=metric==='tokens'
  const missing=cash?unpriced:tokens?missingUsage:0
  const value=cash?cost:tokens?input+output:calls
  const estimate=cash?external>unpriced+(row.reportedCosts||0):tokens && calls+unavailable>measured+missingUsage
  if(missing && (cash?unpriced>=external:!value && calls+unavailable<=missing))
    return {quality:'unknown',text:cash?'Cost unknown':'Tokens unknown'}
  const amount=cash?(value>0 && value<1e-12?'$'+value.toExponential():usd.format(value))+' USD':
    number.format(value)+' '+(tokens?'token':'call')+(value===1?'':'s')
  return {value,estimate,text:(estimate?'~':'')+amount+(missing?' + unknown':''),
    quality:missing?'partial':!value?'zero':estimate?'estimate':'measured'}
}
function node(tag,name,text){
  const el=document.createElement(tag)
  el.className='uc-'+name
  if(text!=null) el.textContent=text
  return el
}
function build(container){
  let period=7,metric='tokens',timeline,key,rows,index=-1
  const card=node('section','card'),head=node('div','row'),overview=node('div','row')
  card.setAttribute('aria-label','Daily usage')
  function choices(label,field,items,apply){
    const group=node('div','switch')
    group.setAttribute('role','group')
    group.setAttribute('aria-label',label)
    for(const [key,text] of items){
      const button=node('button','choice',text)
      button.type='button'
      button.dataset[field]=key
      button.onclick=()=>{
        if(button.getAttribute('aria-pressed')==='true') return
        apply(key)
        draw(rows[index]?.date)
      }
      group.append(button)
    }
    return group
  }
  head.append(node('h2','heading','Daily activity'),
    choices('Time range','period',[[7,'7 days'],[30,'30 days']],v=>period=v))
  const total=node('div','total'),amount=node('strong','amount'),coverage=node('span','coverage')
  total.append(amount,coverage)
  overview.append(total,choices('Metric','metric',[['tokens','Tokens'],['calls','Calls'],['cost','Cost']],v=>metric=v))
  const graph=node('div','graph'),scale=node('div','scale'),plot=node('div','plot'),axis=node('div','axis')
  graph.append(scale,plot,axis)
  scale.setAttribute('aria-hidden','true')
  axis.setAttribute('aria-hidden','true')
  plot.tabIndex=0
  plot.setAttribute('role','slider')
  plot.setAttribute('aria-valuemin','1')
  const footer=node('div','day'),selected=node('div','selected'),date=node('span','date'),value=node('strong','value')
  selected.append(date,value)
  selected.setAttribute('role','status')
  function step(delta){
    const button=node('button','step',delta<0?'‹':'›')
    button.type='button'
    button.dataset.step=delta
    button.setAttribute('aria-label',delta<0?'Previous day':'Next day')
    button.onclick=()=>inspect(index+delta)
    return button
  }
  const previous=step(-1),next=step(1),legend=node('div','legend')
  footer.append(previous,selected,next)
  const report=node('div','report'),save=node('button','export','Export CSV')
  const copy=node('div','export-copy'),info=node('div','export-info'),feedback=node('div','export-status')
  info.id='uc-export-info-'+(++descriptionId)
  save.type='button'
  save.setAttribute('aria-describedby',info.id)
  feedback.setAttribute('role','status')
  feedback.setAttribute('aria-atomic','true')
  copy.append(info,feedback)
  report.append(save,copy)
  card.append(head,overview,graph,footer,legend,report)
  container.replaceChildren(card)

  save.onclick=async()=>{
    if(!card.isConnected || card.parentNode!==container || save.hasAttribute('aria-disabled')) return
    const range=period,source=key
    // Preserve keyboard focus while the system save dialog is open.
    save.setAttribute('aria-disabled','true')
    feedback.removeAttribute('data-error')
    feedback.textContent='Saving '+range+'-day report…'
    let result
    try{result=await saveUsageReport(timeline,range)}catch{}
    save.removeAttribute('aria-disabled')
    if(!card.isConnected || card.parentNode!==container || source!==key || range!==period) return
    if(result==='saved') feedback.textContent=range+'-day report saved.'
    else if(result==='started') feedback.textContent=range+'-day download started.'
    else if(result==='cancelled') feedback.textContent='Export cancelled.'
    else{
      feedback.setAttribute('data-error','')
      feedback.textContent='Couldn’t save the report. Try again.'
    }
  }

  function inspect(i){
    if(i<0 || i>=period || i===index) return
    plot.children[index]?.removeAttribute('data-selected')
    index=i
    const row=rows[i]
    plot.children[i].setAttribute('data-selected','')
    const label=full.format(row.time)+' · UTC'
    if(date.textContent!==label) date.textContent=label
    if(value.textContent!==row.text) value.textContent=row.text
    previous.setAttribute('aria-disabled',String(i===0))
    next.setAttribute('aria-disabled',String(i===period-1))
    plot.setAttribute('aria-valuenow',String(i+1))
    plot.setAttribute('aria-valuetext',date.textContent+', '+row.text.replace('~','estimated '))
  }
  plot.onkeydown=event=>{
    const to={ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1,
      Home:0,End:period-1,PageUp:Math.min(index+7,period-1),PageDown:Math.max(index-7,0)}
    if(!Object.hasOwn(to,event.key)) return
    event.preventDefault()
    inspect(to[event.key])
  }
  function point(event){
    const {left,width}=plot.getBoundingClientRect()
    inspect(Math.max(0,Math.min(period-1,Math.floor((event.clientX-left)*period/width))))
  }
  plot.onpointerdown=event=>{
    if(!event.isPrimary || event.button!==0) return
    plot.setPointerCapture(event.pointerId)
    plot.focus({preventScroll:true})
    point(event)
  }
  plot.onpointermove=event=>{if(plot.hasPointerCapture(event.pointerId)) point(event)}

  function draw(preferred){
    const {today,since,days}=timeline
    const byDate=new Map(days.map(row=>[row.date,row])),sum={}
    let tracked=0,peak=0
    rows=Array.from({length:period},(_,i)=>{
      const time=Date.parse(today)-(period-1-i)*day
      const date=new Date(time).toISOString().slice(0,10)
      const row=date<since?null:(byDate.get(date)||{})
      if(row){
        tracked++
        for(const k of keys) sum[k]=(sum[k]||0)+(row[k]||0)
      }
      const readingDay=reading(row,metric)
      peak=Math.max(peak,readingDay.value||0)
      return {date,time,...readingDay}
    })
    const summary=reading(sum,metric)
    amount.textContent=summary.text
    coverage.textContent=tracked+' of '+period+' days tracked · UTC'
    const description='All metrics · '+period+' days · UTC. Created on this device.'
    if(info.textContent!==description){
      info.textContent=description
      feedback.textContent=''
    }
    for(const button of card.querySelectorAll('.uc-choice')){
      button.setAttribute('aria-pressed',String(button.dataset.period===String(period) || button.dataset.metric===metric))
    }
    plot.setAttribute('aria-label','Daily '+metric+'. Use the arrow keys to inspect a day.')
    plot.setAttribute('aria-valuemax',String(period))
    const max=metric==='cost'?'$'+(peak<10?Number(peak.toPrecision(3)):compact.format(peak)):compact.format(peak)
    scale.replaceChildren(node('span','max',peak?max:''),node('span','min','0'))
    plot.replaceChildren(...rows.map(row=>{
      const column=node('span','column'),bar=node('span','bar')
      column.dataset.date=row.date
      column.dataset.quality=row.quality
      column.setAttribute('aria-hidden','true')
      if(row.value) bar.style.height=100*row.value/peak+'%'
      column.append(bar)
      return column
    }))
    axis.replaceChildren(...(period===7?rows:[rows[0],rows[14],rows[29]]).map(row=>
      node('span','tick',(period===7?weekday:brief).format(row.time))))
    const quality=new Set(rows.map(row=>row.quality))
    legend.replaceChildren()
    if(tracked<period) legend.append(node('span','before','Not tracked'))
    if(quality.has('partial')) legend.append(node('span','partial','Known subtotal'))
    if(quality.has('unknown')) legend.append(node('span','unknown','? Unknown'))
    if(summary.estimate) legend.append(node('span','approx','~ Estimated'))
    index=-1
    const chosen=rows.findIndex(row=>row.date===preferred)
    inspect(chosen===-1?period-1:chosen)
  }
  return data=>{
    const next=JSON.stringify(data)
    if(key===next) return
    const date=rows?.[index]?.date
    const follow=date===timeline?.today
    key=next
    if(feedback.textContent) feedback.textContent=''
    timeline=data
    draw(follow?data.today:date)
  }
}

// Keep the selected metric, range and inspected day on this mount only.
export function usageChart(container,timeline){
  try{timeline=usageTimeline(timeline)}catch{
    if(container[update]) container.replaceChildren()
    delete container[update]
    container.hidden=true
    return
  }
  container.hidden=false
  container[update]??=build(container)
  container[update](timeline)
}

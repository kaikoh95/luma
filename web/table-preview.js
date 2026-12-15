// Local presentation only. Copy and download keep the original verified text.
import {parseTable,tableView,columnSummary} from '/table-data.js'

const pageSize=20
const noop=()=>{}
function el(tag,cls,...children){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  node.append(...children)
  return node
}
function button(cls,label){
  const node=el('button',cls,label)
  node.type='button'
  return node
}

export function mountTable(pre,name,text){
  if(!pre?.parentNode) return noop
  const table=parseTable(name,text)
  if(!table) return noop
  const wasHidden=pre.hidden,events=new AbortController()
  const on=(node,type,handler)=>node.addEventListener(type,handler,{signal:events.signal})
  const root=el('section','table-preview')
  root.tabIndex=0
  root.setAttribute('aria-label','File display')

  const grid=button('tp-mode','Table'),raw=button('tp-mode','Text')
  grid.dataset.view='table'
  raw.dataset.view='text'
  const modes=el('div','tp-modes',grid,raw)
  modes.setAttribute('role','group')
  modes.setAttribute('aria-label','Preview format')
  const search=el('input','tp-search')
  Object.assign(search,{type:'search',placeholder:'Search rows',autocomplete:'off',spellcheck:false,autocapitalize:'off'})
  search.setAttribute('aria-label','Search rows')
  search.setAttribute('autocorrect','off')
  const clear=button('tp-clear','Clear')
  clear.setAttribute('aria-label','Clear search')
  const field=el('div','tp-field',search,clear)
  const note=el('div','tp-note','Search and sort affect only this preview. Copy and download use the original file.')
  const whole=el('input')
  whole.type='checkbox'
  const exact=el('label','tp-exact',whole,'Match whole cells')
  const status=el('div','tp-status')
  status.setAttribute('role','status')
  status.setAttribute('aria-atomic','true')
  const previous=button('tp-prev','‹'),next=button('tp-next','›')
  previous.setAttribute('aria-label','Previous page')
  next.setAttribute('aria-label','Next page')
  const pages=el('div','tp-pages',previous,next)
  const heads=el('tr'),body=el('tbody')
  const data=el('table','',el('thead','',heads),body)
  data.setAttribute('aria-label','File data')
  const scroll=el('div','tp-scroll',data)
  scroll.tabIndex=0
  scroll.setAttribute('role','region')
  scroll.setAttribute('aria-label','Scrollable table')
  const summary=el('div','tp-summary')
  // macOS and phone browsers often hide scrollbars until a gesture.
  // Keep a small position marker visible when columns extend out of view.
  const thumb=el('span'),track=el('div','tp-track',thumb)
  track.hidden=true
  track.setAttribute('aria-hidden','true')
  const pane=el('div','tp-pane',note,el('div','tp-nav',status,exact,pages),scroll,track,summary)
  root.append(el('div','tp-tools',modes,field),pane)

  let column=-1,descending=false,indices,start
  function page(offset){
    if(offset<0 || (offset && offset>=indices.length)) return
    start=offset
    const total=indices.length,end=Math.min(start+pageSize,total)
    body.replaceChildren(...indices.slice(start,end).map(index=>{
      const row=el('tr')
      row.dataset.index=index
      for(const value of table.rows[index]){
        const cell=el('td','',value)
        cell.dir='auto'
        row.append(cell)
      }
      return row
    }))
    scroll.scrollTop=0
    pages.hidden=total<=pageSize
    previous.setAttribute('aria-disabled',String(start===0))
    next.setAttribute('aria-disabled',String(end===total))
    const range=(start+1)+'–'+end+' of '+total+' rows'
    const filtered=total===table.rows.length?'':' · '+table.rows.length+' total'
    status.textContent=total?(total===1?'1 row':range)+filtered:table.rows.length?'No matching rows':'0 rows'
  }
  function refresh(){
    const query=search.value
    clear.hidden=!query
    exact.hidden=!query.trim()
    if(exact.hidden) whole.checked=false
    indices=tableView(table,{query,exact:whole.checked,column,descending})
    page(0)
    const stats=column<0?null:columnSummary(table,indices,column)
    summary.hidden=!stats
    summary.replaceChildren()
    if(!stats) return
    const title=el('div','tp-summary-name',el('bdi','',table.columns[column]))
    if(query.trim()) title.append(' · Matching rows')
    if(stats.missing) title.append(' · '+stats.missing+(stats.missing===1?' blank':' blanks')+' ignored')
    const values=el('dl')
    for(const key of ['count','sum','min','max']){
      const label=key[0].toUpperCase()+key.slice(1)
      values.append(el('div','',el('dt','',label),el('dd','',String(stats[key]))))
    }
    summary.append(title,values)
  }
  // Update the active heading in place, keeping keyboard focus and horizontal scroll.
  const headers=table.columns.map((label,i)=>{
    const arrow=el('span','tp-arrow','↕')
    arrow.setAttribute('aria-hidden','true')
    const sort=button('tp-sort','')
    sort.dataset.column=i
    sort.setAttribute('aria-label','Sort by '+label)
    sort.append(el('bdi','',label),arrow)
    const header=el('th','',sort)
    header.scope='col'
    on(sort,'click',()=>{
      if(column===i && descending) column=-1
      else{
        descending=column===i
        column=i
      }
      if(column<0) descending=false
      headers.forEach(({header,arrow},n)=>{
        if(n===column) header.setAttribute('aria-sort',descending?'descending':'ascending')
        else header.removeAttribute('aria-sort')
        arrow.textContent=n!==column?'↕':descending?'↓':'↑'
      })
      refresh()
    })
    heads.append(header)
    return {header,arrow}
  })
  const resetSearch=()=>{
    search.value=''
    refresh()
    search.focus()
  }
  on(search,'input',refresh)
  on(whole,'change',refresh)
  on(search,'keydown',event=>{
    if(event.key!=='Escape' || !search.value || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    resetSearch()
  })
  on(clear,'click',resetSearch)
  on(previous,'click',()=>page(start-pageSize))
  on(next,'click',()=>page(start+pageSize))
  function showTable(enabled){
    grid.setAttribute('aria-pressed',String(enabled))
    raw.setAttribute('aria-pressed',String(!enabled))
    pane.hidden=field.hidden=!enabled
    pre.hidden=enabled
  }
  on(grid,'click',()=>showTable(true))
  on(raw,'click',()=>showTable(false))
  refresh()
  pre.before(root)
  showTable(true)
  let range=0,travel=0
  const position=()=>{
    if(!range) return
    const fraction=Math.max(0,Math.min(1,scroll.scrollLeft/range))
    thumb.style.transform='translateX('+fraction*travel+'px)'
  }
  function measure(){
    const width=scroll.clientWidth,total=scroll.scrollWidth
    range=Math.max(0,total-width)
    track.hidden=!width || !range
    if(track.hidden) return
    const size=Math.max(20,width*width/total)
    thumb.style.width=size+'px'
    travel=Math.max(0,width-size)
    position()
  }
  const observer=new ResizeObserver(measure)
  observer.observe(scroll)
  observer.observe(data)
  on(scroll,'scroll',position)
  return ()=>{
    if(events.signal.aborted) return
    observer.disconnect()
    events.abort()
    root.remove()
    pre.hidden=wasHidden
  }
}

// Only the coordinator owns the work. Leaving this view stops observation.
export function previewHistory({runs,find,current,paint,announce,show,canSwitch,modes}){
  const panel=find('history'),list=find('history-list'),count=find('history-count'),status=find('history-status')
  let rows=[],timer,reading=0,seq=0,active,waiting,dead=false,delay=500
  let uncertain,failures=0
  const alive=()=>!dead && current()
  const running=()=>rows.some(item=>item.state==='running')
  const button=text=>{
    const el=document.createElement('button')
    el.type='button'
    el.textContent=text
    el.className='ne-btn'
    return el
  }
  const states={complete:'Ready',running:'Generating…',failed:'Failed',interrupted:'Interrupted'}
  function retry(error){
    if(!alive()) return
    const again=button('Refresh')
    again.onclick=()=>refresh()
    status.replaceChildren(error.message||'Couldn’t load previews.',again)
  }
  async function open(id){
    if(!canSwitch()) return announce('Finish editing or close the current preview first.',true)
    const turn=++reading
    waiting=undefined
    try{
      const {preview}=await runs.request({op:'previewRead',requestId:id})
      if(!alive() || turn!==reading || !canSwitch()) return
      if(preview.state!=='complete' || !preview.text) throw Error('Refresh to see the latest status.')
      active=id
      show(preview)
      render()
      announce('Preview ready. Review it before adding text.')
    }catch(error){if(turn===reading) retry(error)}
  }
  function render(){
    count.textContent=running()?'Generating…':String(rows.length)
    status.textContent=rows.length?'Latest 10 previews per note · 100 across Notes':'Your previews will appear here.'
    list.replaceChildren()
    for(const row of rows){
      const {state,requestId:id}=row
      const wrap=document.createElement('div'),read=button(''),title=document.createElement('strong'),meta=document.createElement('small')
      title.textContent=row.request||modes[row.mode]?.[0]||'Preview'
      meta.textContent=[states[state],row.name,row.machine,new Date(row.createdAt).toLocaleString()].filter(Boolean).join(' · ')
      read.append(title,meta)
      read.dataset.previewId=id
      read.disabled=state!=='complete'
      read.setAttribute('aria-pressed',String(id===active))
      read.onclick=()=>open(id)
      wrap.append(read)
      if(state!=='running'){
        const remove=button('Delete')
        remove.setAttribute('aria-label','Delete preview · '+title.textContent)
        let expiry
        remove.onblur=()=>{
          clearTimeout(expiry)
          remove.textContent='Delete'
          delete remove.dataset.confirm
        }
        remove.onclick=async()=>{
          if(id===active && !canSwitch()) return announce('Close the edited preview first.',true)
          if(!remove.dataset.confirm){
            remove.dataset.confirm='true'
            remove.textContent='Confirm delete'
            expiry=setTimeout(()=>remove.onblur(),5000)
            return
          }
          clearTimeout(expiry)
          remove.disabled=true
          try{
            await runs.request({op:'previewDelete',requestId:id})
            if(!alive()) return
            reading++
            if(id===active) find('reset').click()
            refresh()
          }catch(error){remove.disabled=false;retry(error)}
        }
        wrap.append(remove)
      }
      if(row.error){
        const error=document.createElement('p')
        error.textContent=row.error
        wrap.append(error)
      }
      list.append(wrap)
    }
    paint()
  }
  function schedule(recover=false){
    clearTimeout(timer)
    if(alive() && (recover || running()) && !document.hidden){
      timer=setTimeout(refresh,delay)
      delay=Math.min(recover?15000:3000,delay*1.5)
    }
  }
  async function refresh(){
    if(!alive() || !runs.row()) return
    const turn=++seq
    try{
      const {previews}=await runs.request({op:'previewHistory'})
      if(!alive() || turn!==seq) return
      failures=0
      if(uncertain && previews.some(item=>item.requestId===uncertain.requestId)) uncertain=undefined
      if(JSON.stringify(rows)!==JSON.stringify(previews) || !previews.length || status.querySelector('button')){
        rows=previews
        render()
      }
      const done=waiting && rows.find(item=>item.requestId===waiting)
      if(done && done.state!=='running'){
        waiting=undefined
        if(done.state==='complete' && panel.open && !document.hidden) void open(done.requestId)
        else announce(done.error||'Preview ready in AI previews.',!!done.error)
      }
      schedule()
    }catch(error){
      if(turn!==seq || !alive()) return
      retry(error)
      if(++failures<=5 && ![401,403,404].includes(error.status)) schedule(true)
    }
  }
  const visible=()=>{
    if(document.hidden) return clearTimeout(timer)
    delay=500
    failures=0
    if(running() || uncertain || panel.open || status.querySelector('button')) void refresh()
  }
  panel.hidden=false
  panel.ontoggle=()=>{if(panel.open && !waiting) refresh()}
  document.addEventListener('visibilitychange',visible)
  window.addEventListener('online',visible)
  render()
  if(runs.row()) void refresh()
  return {
    running,
    refresh,
    async start(data){
      // The coordinator may have accepted a job even if the reply was lost.
      // Look up that exact request and never automatically submit it again.
      const key=()=>JSON.stringify([runs.row()?.id,runs.row()?.version,data])
      const requestId=uncertain?.key===key()?uncertain.requestId:crypto.randomUUID()
      let preview
      try{
        preview=(await runs.start({...data,requestId})).preview
      }catch(error){
        if(!alive() || !runs.row()) throw error
        uncertain={key:key(),requestId}
        if(!error.status || error.status>=500 || error.status===408){
          const history=await runs.request({op:'previewHistory'}).catch(()=>null)
          preview=history?.previews?.find(row=>row.requestId===requestId)
        }
        if(!preview){
          if(alive()) schedule(true)
          throw error
        }
      }
      if(!alive()) return
      uncertain=undefined
      ++seq
      ++reading
      rows=[preview,...rows.filter(item=>item.requestId!==requestId)].slice(0,10)
      waiting=requestId
      delay=500
      panel.open=true
      render()
      announce('Generating in the background. You can leave this note.')
      if(!running()) void refresh()
      else schedule()
      return true
    },
    deselect(){active=waiting=undefined;reading++;render()},
    dispose(){
      dead=true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',visible)
      window.removeEventListener('online',visible)
      uncertain=undefined
      panel.ontoggle=null
      rows=[]
    }
  }
}

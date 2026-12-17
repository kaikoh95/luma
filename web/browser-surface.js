// Owner controls only exist while this exact handoff is paused. The site
// never supplies markup, scripts, field values or image URLs. A guarded
// viewport image is optional and is never used to dispatch coordinates.
const uuid=s=>typeof s==='string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(s)
const plain=(s,n)=>typeof s==='string' && s.trim() && s.length<=n && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s)
const roles={click:['button','checkbox','radio','link'],fill:['searchbox','textbox'],select:['combobox']}
function checked(data,ref,details){
  const view=data?.view
  if(!view || data.handoffId!==ref.handoffId || data.liveTab!==details.liveTab || !uuid(data.viewId) ||
     typeof view.text!=='string' || view.text.length>1200 || !Array.isArray(view.controls) || view.controls.length>36) throw Error()
  if(view.private===true) return {private:true,browserStatus:view.browserStatus}
  const ids=new Set()
  for(const item of view.controls){
    if(!uuid(item?.ref) || ids.has(item.ref) || !Object.hasOwn(roles,item.op) || !roles[item.op].includes(item.role) ||
       (item.navigate!==undefined && (typeof item.navigate!=='boolean' || item.role!=='link')) ||
       (item.search!==undefined && (typeof item.search!=='boolean' || item.op!=='fill')) ||
       !plain(item.label,96) || ![item.x,item.y,item.width,item.height].every(n=>Number.isFinite(n) && n>=0 && n<=1) ||
       !item.width || !item.height || item.x+item.width>1.000001 || item.y+item.height>1.000001 ||
       (item.op==='select' && (!Array.isArray(item.options) || !item.options.length || item.options.length>40 ||
         !item.options.every(s=>plain(s,96))))) throw Error()
    ids.add(item.ref)
  }
  const {frame}=view
  if(frame!==undefined && (typeof frame!=='string' || frame.length>144000 || frame.length%4 ||
    !/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(frame))) throw Error()
  return view
}
function make(tag,cls,text){
  const el=document.createElement(tag)
  el.className=cls
  if(text) el.textContent=text
  return el
}
export function browserSurface({host,ref,details,read,valid,busy,onPrivate}){
  if(!document.getElementById('browser-surface-css')){
    const sheet=make('link','')
    sheet.rel='stylesheet'
    sheet.href='/browser-surface.css'
    sheet.id='browser-surface-css'
    document.head.append(sheet)
  }
  let disposed=false,blocked=false,flight,viewId,expires=0,timeout,lastChoice
  const current=()=>!disposed && !blocked && host.isConnected && !document.hidden && valid()
  function button(label,run,cls=''){
    const el=make('button',cls,label)
    el.type='button'
    el.onclick=event=>{
      if(event.isTrusted && host.contains(el) && !el.disabled && current() && !flight) run(el)
    }
    return el
  }
  const top=make('div','bs-top'),state=make('p','bs-status')
  state.setAttribute('role','status')
  function icon(label,path,run){
    const el=button('',run,'bs-icon')
    el.title=label
    el.setAttribute('aria-label',label)
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),stroke=document.createElementNS(ns,'path')
    svg.setAttribute('viewBox','0 0 24 24')
    svg.setAttribute('aria-hidden','true')
    stroke.setAttribute('d',path)
    svg.append(stroke)
    el.append(svg)
    return el
  }
  const refresh=icon('Refresh browser controls','M20 11a8 8 0 1 0-2 6M20 5v6h-6',()=>load({op:'inspect'}))
  const movement=make('div','bs-movement')
  movement.hidden=true
  const back=icon('Go back','M14 5l-7 7 7 7',()=>load({op:'history',direction:'back'}))
  const forward=icon('Go forward','M10 5l7 7-7 7',()=>load({op:'history',direction:'forward'}))
  const address=make('input','bs-address')
  Object.assign(address,{type:'text',spellcheck:false,autocomplete:'off',autocapitalize:'none',maxLength:495,
    inputMode:'url',enterKeyHint:'go',title:'Open a public page on this site'})
  address.setAttribute('aria-label','Page address on this site')
  let shown
  const go=()=>{
    if(!current() || flight || !viewId) return
    try{
      const text=address.value.trim()
      const url=new URL(text.startsWith('/')?text:text.includes('://')?text:'https://'+text,details.origin)
      if(url.origin!==details.origin){
        state.textContent='Choose New browser to open another site.'
        return
      }
      if(url.username || url.password || !text || url.href.length>495) throw Error()
      load({op:'navigate',url:url.href})
    }catch{state.textContent='Check the public page address and try again.'}
  }
  address.onfocus=()=>address.select()
  address.onkeydown=event=>{
    if(event.isComposing || !event.isTrusted) return
    event.stopPropagation()
    if(event.key==='Enter'){event.preventDefault();go()}
    if(event.key==='Escape'){event.preventDefault();address.value=shown;address.blur()}
  }
  movement.append(back,forward,address,icon('Go to page','M5 12h14m-7-7 7 7-7 7',go))
  const page=make('div','bs-page'),choice=make('div','bs-choice')
  const nav=make('div','bs-nav')
  const zoom=button('Zoom in',()=>{
    const expanded=page.classList.toggle('bs-zoom')
    zoom.textContent=expanded?'Fit to width':'Zoom in'
  })
  nav.append(icon('Scroll up','M6 12l6-6 6 6m-6-6v13',()=>load({op:'scroll',direction:'up'})),
    icon('Scroll down','M6 12l6 6 6-6m-6 6V5',()=>load({op:'scroll',direction:'down'})))
  const tabName=make('b','','Tab '+details.liveTab.slice(1))
  top.append(tabName,movement,zoom,refresh,nav)
  host.replaceChildren(top,state,page,choice)
  function resetChoice(){
    choice.onkeydown=null
    choice.replaceChildren()
    if(choice.parentNode!==host) host.append(choice)
    choice.classList.remove('bs-search')
  }
  function clear(){
    viewId=lastChoice=undefined
    clearTimeout(timeout)
    resetChoice()
    page.replaceChildren()
    zoom.hidden=movement.hidden=true
    tabName.hidden=false
    nav.hidden=true
    refresh.hidden=false
  }
  function placeholder(){
    const skeleton=make('div','bs-placeholder')
    skeleton.setAttribute('aria-hidden','true')
    skeleton.append(make('div',''),make('div',''))
    page.replaceChildren(skeleton)
  }
  function expire(){
    if(!current()) return clear()
    // A one-use reference expires independently of the open tab. Preserve
    // the visible public snapshot until refresh, hiding or disposal.
    const focus=choice.contains(document.activeElement) || page.contains(document.activeElement)
    viewId=lastChoice=undefined
    resetChoice()
    nav.hidden=movement.hidden=true
    for(const el of page.querySelectorAll('button')) el.disabled=true
    state.textContent='Showing the last view. Refresh to use the page again.'
    if(focus) refresh.focus({preventScroll:true})
  }
  function choose(c,source){
    if(!viewId || performance.now()>=expires) return expire()
    if(c.navigate===true) return load({op:'click',ref:c.ref})
    resetChoice()
    lastChoice?.removeAttribute('aria-pressed')
    source.setAttribute('aria-pressed','true')
    lastChoice=source
    const closeChoice=()=>{
      resetChoice()
      source.removeAttribute('aria-pressed')
      source.focus()
    }
    const cancel=button('Cancel',closeChoice)
    const name=make('b','','“'+c.label+'”')
    name.dir='auto'
    const label=make('label','bs-field')
    let value
    label.append(name)
    const submit=()=>{
      if(value && !value.value.trim()) return
      load({op:c.op,ref:c.ref,...(value?{value:value.value}:{}),...(c.search?{submit:true}:{})})
    }
    const go=button(c.op==='click'?'Click once':c.search?'Search':c.op==='fill'?'Enter text':'Select option',submit,'bs-go')
    if(c.op==='select'){
      value=make('select','')
      value.append(new Option('Choose an option',''))
      for(const item of c.options) value.append(new Option(item,item))
    }else if(c.op==='fill'){
      value=make('input','')
      value.autocomplete='off'
      value.spellcheck=false
      value.maxLength=500
      value.placeholder=c.search?'Search this site':'Public text only'
      value.enterKeyHint=c.search?'search':'done'
      value.onkeydown=event=>{
        if(!event.isTrusted || event.key!=='Enter' || event.isComposing || event.keyCode===229) return
        event.preventDefault()
        event.stopPropagation()
        if(current() && !flight && !go.disabled && choice.contains(go) && !event.repeat) submit()
      }
    }
    if(value){
      go.disabled=true
      value.oninput=()=>{go.disabled=!value.value.trim()}
      label.append(value)
    }
    choice.replaceChildren(label,make('p','bs-warning',value?'The site will receive this value. Keep personal details, passwords and codes out.':
      'This click can change the site.'),go,cancel)
    choice.onkeydown=event=>{
      if(event.key!=='Escape' || !event.isTrusted || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      closeChoice()
    }
    const viewport=c.search && source.closest('.bs-scroll')
    if(viewport){
      // Edit search in the page, next to the public field the user chose.
      // Anchor only to the rendered control, never to raw input coordinates.
      const outer=viewport.getBoundingClientRect(),target=source.getBoundingClientRect()
      choice.classList.add('bs-search')
      viewport.append(choice)
      const x=target.left-outer.left-(choice.offsetWidth-target.width)/2
      const y=target.top-outer.top-10
      const bound=(n,size)=>Math.max(4,Math.min(n,size-4))
      choice.style.left=viewport.scrollLeft+bound(x,viewport.clientWidth-choice.offsetWidth)+'px'
      choice.style.top=viewport.scrollTop+bound(y,viewport.clientHeight-choice.offsetHeight)+'px'
    }
    ;(value||cancel).focus({preventScroll:true})
    choice.scrollIntoView({block:'nearest'})
  }
  // Local panning takes precedence when the user zooms in. At the frame
  // edge, send one bounded page scroll per gesture, never a coordinate.
  function scrolling(viewport){
    let wheel=0,last=0,swipe
    const scroll=delta=>load({op:'scroll',direction:delta>0?'down':'up'})
    function local(delta){
      return delta>0?viewport.scrollTop+viewport.clientHeight<viewport.scrollHeight-1:viewport.scrollTop>1
    }
    viewport.onwheel=event=>{
      if(!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        Math.abs(event.deltaX)>=Math.abs(event.deltaY) || local(event.deltaY) || !viewId || !current()) return
      event.preventDefault()
      if(flight || choice.childElementCount) return
      if(event.timeStamp-last>180 || Math.sign(wheel)!==Math.sign(event.deltaY)) wheel=0
      last=event.timeStamp
      wheel+=event.deltaY*(event.deltaMode?32:1)
      if(Math.abs(wheel)>=32) scroll(wheel)
    }
    viewport.onkeydown=event=>{
      if(!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          !viewId || !current() || choice.childElementCount) return
      const dir=({ArrowDown:1,PageDown:1,ArrowUp:-1,PageUp:-1})[event.key]
      if(!dir || local(dir)) return
      event.preventDefault()
      event.stopPropagation()
      if(!event.repeat && !flight) scroll(dir)
    }
    viewport.onpointerdown=event=>{
      swipe=event.isTrusted && event.pointerType==='touch' && event.isPrimary && !page.classList.contains('bs-zoom')?event:null
    }
    viewport.onpointercancel=()=>{swipe=null}
    viewport.onpointerup=event=>{
      const start=swipe
      swipe=null
      if(!start || !event.isTrusted || event.pointerId!==start.pointerId || !viewId || flight ||
         !current() || choice.childElementCount) return
      const dy=start.clientY-event.clientY
      if(Math.abs(dy)>Math.max(35,Math.abs(event.clientX-start.clientX)) && !local(dy)) scroll(dy)
    }
  }
  function render(view){
    if(view.private){
      const code=view.browserStatus
      state.textContent=Number.isInteger(code) && code>=400 && code<=599?
        (code===403 || code===401?'The site denied access':'The site couldn’t show this page')+' (HTTP '+code+'). No page image is available.':
        onPrivate?'This page needs a private browser. Close the tab and open a public page.':
          'This step needs a private browser. Choose Hand back to open the private step, or decline to stop.'
      refresh.hidden=true
      onPrivate?.(code)
      return
    }
    nav.hidden=false
    if(view.navigation && details.origin){
      const url=new URL(view.navigation.address)
      if(url.origin!==details.origin || url.username || url.password || url.search || url.hash) throw Error()
      address.value=shown=url.href
      movement.hidden=false
      tabName.hidden=true
      back.disabled=view.navigation.back!==true
      forward.disabled=view.navigation.forward!==true
    }
    const count=view.controls.length
    const content=make('div','bs-viewport'),list=make('div','bs-options')
    const photo=view.frame?make('div','bs-photo'):null
    if(photo){
      const image=make('img','')
      image.alt='Current browser page'
      image.draggable=false
      image.onerror=()=>{
        if(!current() || !page.contains(image) || flight || !viewId) return
        page.replaceChildren()
        zoom.hidden=true
        render({...view,frame:undefined})
      }
      image.src='data:image/jpeg;base64,'+view.frame
      photo.append(image)
      const viewport=make('div','bs-scroll')
      viewport.tabIndex=0
      viewport.setAttribute('role','region')
      viewport.setAttribute('aria-label','Browser page')
      viewport.setAttribute('aria-description','Scroll or use Page Up and Page Down. Tab moves between available controls.')
      scrolling(viewport)
      viewport.append(photo)
      content.append(viewport)
      zoom.hidden=false
      state.textContent=count?'':'No available controls here. Scroll or refresh the page.'
    }else{
      state.textContent='Page image unavailable. Luma only shows images it can share safely.'
      if(!count && !view.text) state.textContent+=' No public text or controls are available. Try scrolling or refreshing.'
    }
    if(view.text){
      const text=make('p','bs-text',view.text)
      text.dir='auto'
      if(photo){
        const summary=make('details','bs-transcript')
        summary.append(make('summary','','Page text'),text)
        content.append(summary)
      }else content.append(text)
    }
    if(count){
      const controls=make('details','bs-controls')
      controls.append(make('summary','','Page controls ('+count+')'),list)
      list.setAttribute('role','group')
      list.setAttribute('aria-label','Page controls')
      for(const c of view.controls){
        const entry=button('',source=>choose(c,source))
        const role=typeof c.checked==='boolean'?(c.checked?'Checked':'Unchecked'):c.search?'Search':
          ({searchbox:'Search field',textbox:'Text field',combobox:'Choose',button:'Button',link:'Link',checkbox:'Checkbox',radio:'Option'})[c.role]
        entry.append(make('bdi','',c.label),make('small','',role))
        list.append(entry)
        if(!photo) continue
        const mark=button('',source=>choose(c,source))
        mark.title=c.label
        mark.setAttribute('aria-label',c.label)
        mark.setAttribute('aria-description',c.navigate?'Follow link':c.search?'Search this site':c.op==='click'?'Review this action':c.op==='fill'?'Enter text':'Select an option')
        if(c.op!=='click'){
          mark.className='bs-input'
          mark.append(make('bdi','',c.label))
        }
        Object.assign(mark.style,{left:c.x*100+'%',top:c.y*100+'%',width:c.width*100+'%',height:c.height*100+'%'})
        const highlight=on=>mark.classList.toggle('bs-active',on)
        entry.onpointerenter=entry.onfocus=()=>highlight(true)
        entry.onpointerleave=entry.onblur=()=>highlight(false)
        photo.append(mark)
      }
      content.append(controls)
    }
    if(content.childElementCount) page.append(content)
  }
  async function load(command){
    if(!current() || flight) return
    const action=command.op!=='inspect'
    if(action && (!viewId || performance.now()>=expires)) return expire()
    const input=action?{...command,viewId}:command
    const hadFocus=host.contains(document.activeElement)
    const viewport=page.querySelector('.bs-scroll')
    const left=viewport?.scrollLeft,top=viewport?.scrollTop
    const request=flight=new AbortController()
    const abort=setTimeout(()=>request.abort(),15000)
    if(command.op==='scroll' && viewport){
      clearTimeout(timeout)
      for(const button of viewport.querySelectorAll('button')) button.disabled=true
    }else{
      clear()
      placeholder()
    }
    refresh.disabled=true
    host.setAttribute('aria-busy','true')
    state.textContent=command.op==='scroll' && viewport?'':action?'Updating the tab…':'Reading the tab…'
    try{
      busy?.(true)
      const data=await read({op:'browserSurface',...ref,input},request.signal)
      if(request!==flight || !current()) return
      if(request.signal.aborted) throw Error()
      const view=checked(data,ref,details)
      const restoreFocus=viewport?.contains(document.activeElement)
      clear()
      viewId=data.viewId
      render(view)
      if(restoreFocus) page.querySelector('.bs-scroll')?.focus({preventScroll:true})
      if((left || top) && view.frame){
        const photo=page.querySelector('.bs-photo img')
        if(photo) photo.onload=()=>photo.closest('.bs-scroll')?.scrollTo(left,top)
      }
      if(!view.private){
        expires=performance.now()+30000
        timeout=setTimeout(expire,30000)
      }
    }catch{
      if(request===flight && current()){
        clear()
        state.textContent=action?'Action unconfirmed. Refresh to check the result before trying again.':'Couldn’t read this tab. Refresh to check whether it’s available.'
      }
    }finally{
      clearTimeout(abort)
      if(request===flight){
        flight=undefined
        refresh.disabled=false
        host.removeAttribute('aria-busy')
        busy?.(false)
        if(hadFocus && document.activeElement===document.body && current()) refresh.focus({preventScroll:true})
      }
    }
  }
  function block(value){
    if(value===blocked) return
    blocked=value
    if(!value){void load({op:'inspect'});return}
    if(flight){
      flight.abort()
      flight=undefined
      busy?.(false)
    }
    clear()
    host.removeAttribute('aria-busy')
    state.textContent=''
  }
  void load({op:'inspect'})
  return {block,dispose(){disposed=true;block(true);host.replaceChildren()}}
}

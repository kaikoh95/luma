// Owner controls only exist while this exact handoff is paused. The site
// supplies plain text, never markup, pixels, scripts, field values or URLs.
const uuid=s=>typeof s==='string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(s)
const plain=(s,n)=>typeof s==='string' && s.trim() && s.length<=n && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(s)
const roles={click:['button','checkbox','radio','link'],fill:['searchbox','textbox'],select:['combobox']}
function checked(data,ref,details){
  const view=data?.view
  if(!view || data.handoffId!==ref.handoffId || data.liveTab!==details.liveTab || !uuid(data.viewId) ||
     typeof view.text!=='string' || view.text.length>1200 || !Array.isArray(view.controls) || view.controls.length>36) throw Error()
  if(view.private===true) return {private:true}
  const ids=new Set()
  for(const item of view.controls){
    if(!uuid(item?.ref) || ids.has(item.ref) || !Object.hasOwn(roles,item.op) || !roles[item.op].includes(item.role) ||
       !plain(item.label,96) || ![item.x,item.y,item.width,item.height].every(n=>Number.isFinite(n) && n>=0 && n<=1) ||
       (item.op==='select' && (!Array.isArray(item.options) || !item.options.length || item.options.length>40 ||
         !item.options.every(s=>plain(s,96))))) throw Error()
    ids.add(item.ref)
  }
  return view
}
function make(tag,cls,text){
  const el=document.createElement(tag)
  el.className=cls
  if(text) el.textContent=text
  return el
}
export function browserSurface({host,ref,details,read,valid}){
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
      if(event.isTrusted && !el.disabled && current() && !flight) run(el)
    }
    return el
  }
  const top=make('div','bs-top'),state=make('p','bs-status')
  state.setAttribute('role','status')
  const refresh=button('Refresh',()=>load({op:'inspect'}))
  refresh.setAttribute('aria-label','Refresh browser controls')
  const page=make('div','bs-page'),choice=make('div','bs-choice')
  const nav=make('div','bs-nav')
  for(const dir of ['up','down']) nav.append(button('Scroll '+dir,()=>load({op:'scroll',direction:dir})))
  top.append(make('b','','Tab '+details.liveTab.slice(1)),refresh,nav)
  host.replaceChildren(top,state,page,choice)
  function clear(){
    viewId=lastChoice=undefined
    clearTimeout(timeout)
    choice.replaceChildren()
    page.replaceChildren()
    nav.hidden=true
    refresh.hidden=false
  }
  function expire(){
    const focus=host.contains(document.activeElement)
    clear()
    state.textContent='Refresh to check the latest page before acting.'
    if(focus) refresh.focus({preventScroll:true})
  }
  function choose(c,source){
    if(!viewId || performance.now()>=expires) return expire()
    lastChoice?.removeAttribute('aria-pressed')
    source.setAttribute('aria-pressed','true')
    lastChoice=source
    const cancel=button('Cancel',()=>{
      choice.replaceChildren()
      source.removeAttribute('aria-pressed')
      source.focus()
    })
    const name=make('b','','“'+c.label+'”')
    name.dir='auto'
    const label=make('label','bs-field')
    let value
    label.append(name)
    const go=button(c.op==='click'?'Click once':c.op==='fill'?'Enter text':'Select option',()=>{
      if(value && !value.value.trim()) return
      load({op:c.op,ref:c.ref,...(value?{value:value.value}:{})})
    },'bs-go')
    if(c.op==='select'){
      value=make('select','')
      value.append(new Option('Choose an option',''))
      for(const item of c.options) value.append(new Option(item,item))
    }else if(c.op==='fill'){
      value=make('input','')
      value.autocomplete='off'
      value.spellcheck=false
      value.maxLength=500
      value.placeholder='Public text only'
    }
    if(value){
      go.disabled=true
      value.oninput=()=>{go.disabled=!value.value.trim()}
      label.append(value)
    }
    choice.replaceChildren(label,make('p','bs-warning',value?'The site will receive this value. Keep personal details, passwords and codes out.':
      'This click can change the site. The agent stays paused.'),go,cancel)
    ;(value||cancel).focus({preventScroll:true})
    choice.scrollIntoView({block:'nearest'})
  }
  function render(view){
    if(view.private){
      state.textContent='This step needs a private browser. Choose Hand back to open the private step, or decline to stop.'
      refresh.hidden=true
      return
    }
    nav.hidden=false
    const count=view.controls.length
    state.textContent=count?'Choose a highlighted control to review it.':'No available controls here. Scroll or refresh the page.'
    const content=make('div','bs-viewport')
    if(view.text){
      const text=make('p','bs-text',view.text)
      text.dir='auto'
      content.append(text)
    }
    if(count){
      const map=make('div','bs-layout'),list=make('div','bs-options')
      map.setAttribute('aria-hidden','true')
      list.setAttribute('role','group')
      list.setAttribute('aria-label','Page controls')
      for(const [i,c] of view.controls.entries()){
        const n=String(i+1),name=make('bdi','',c.label)
        const entry=button('',source=>choose(c,source))
        const role=typeof c.checked==='boolean'?(c.checked?'Checked':'Unchecked'):c.role
        entry.append(make('span','bs-num',n),name,make('small','',role))
        list.append(entry)
        const mark=button(n,()=>choose(c,entry))
        mark.tabIndex=-1
        mark.title=c.label
        Object.assign(mark.style,{left:(c.x+c.width/2)*100+'%',top:(c.y+c.height/2)*100+'%'})
        const highlight=on=>{mark.classList.toggle('bs-active',on);entry.classList.toggle('bs-active',on)}
        for(const item of [entry,mark]){
          item.onpointerenter=item.onfocus=()=>highlight(true)
          item.onpointerleave=item.onblur=()=>highlight(false)
        }
        map.append(mark)
      }
      content.append(map)
      page.append(content,list)
    }else page.append(content)
  }
  async function load(command){
    if(!current() || flight) return
    const action=command.op!=='inspect'
    if(action && (!viewId || performance.now()>=expires)) return expire()
    const input=action?{...command,viewId}:command
    const hadFocus=host.contains(document.activeElement)
    const request=flight=new AbortController()
    const abort=setTimeout(()=>request.abort(),15000)
    clear()
    refresh.disabled=true
    host.setAttribute('aria-busy','true')
    state.textContent=action?'Updating the tab…':'Reading the tab…'
    try{
      const data=await read({op:'browserSurface',...ref,input},request.signal)
      if(request!==flight || !current()) return
      if(request.signal.aborted) throw Error()
      const view=checked(data,ref,details)
      viewId=data.viewId
      render(view)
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
        if(hadFocus && document.activeElement===document.body && current()) refresh.focus({preventScroll:true})
      }
    }
  }
  function block(value){
    if(value===blocked) return
    blocked=value
    if(!value){void load({op:'inspect'});return}
    flight?.abort()
    flight=undefined
    clear()
    host.removeAttribute('aria-busy')
    state.textContent=''
  }
  void load({op:'inspect'})
  return {block,dispose(){disposed=true;block(true);host.replaceChildren()}}
}

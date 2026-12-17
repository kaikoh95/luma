// Runs in Chrome's isolated world in the assigned main frame.
export function pageOperation(op,input){
  const scope='__lumaBeamPage'
  const state=globalThis[scope]??={records:[]}
  const clip=(s,n=90)=>String(s||'').replace(/[\p{C}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,n)
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b\d{5,}\b|\b[A-Za-z0-9_-]{24,}\b/gi,'[redacted]')
  const confidential=/\b(?:password|passcode|one[- ]time code|verification code|recovery code|security code|api key|access token|session token|private key|secret key|bearer)\b/i
  const values='input,textarea,select,[contenteditable],iframe,video,[data-private],[data-sensitive]'
  const login='input[type=password],input[autocomplete^=cc-],input[autocomplete=one-time-code],input[autocomplete=username],input[type=email]'
  const visible=e=>{
    const box=e.getBoundingClientRect(),css=getComputedStyle(e)
    return box.width>0 && box.height>0 && css.visibility==='visible' && css.display!=='none' && css.opacity!=='0' && !e.closest('[hidden],[inert],[aria-hidden=true]')
  }
  const privatePage=()=>[...document.querySelectorAll(login)].some(visible) ||
    /(?:^|\/)(?:login|signin|sign-in|checkout|password|security|billing|account)(?:\/|$)/i.test(location.pathname)
  const describe=e=>{
    if(!visible(e) || e.disabled || e.closest('[aria-disabled=true]')) return
    if(e.matches(login)) return
    const label=clip(e.getAttribute('aria-label')||[...(e.labels||[])].map(label=>label.textContent).join(' ')||e.getAttribute('title')||
      (e.matches('a,button,[role=button]')?e.textContent:e.getAttribute('placeholder')))
    if(!label) return
    if(e.matches('a[href]')){
      try{
        const target=new URL(e.href)
        if(target.origin===location.origin && !e.hasAttribute('download') &&
          (!e.target || e.target==='_self')) return {role:'link',label,op:'click'}
      }catch{}
      return {role:'link',label,op:'read'}
    }
    if(e.matches('input[type=checkbox],input[type=radio]') && !e.form)
      return {role:e.type,label,op:'click'}
    if(e.matches('input[type=search],input[type=text]')){
      if(!e.matches('input[type=search],[role=searchbox]') || /pass|secret|token|code|user|account|card|email/i.test(label+' '+e.name)) return
      return {role:'searchbox',label,op:'fill'}
    }
    if(e.matches('button,[role=button]')){
      // Restrict synthetic clicks to recognizable local navigation and disclosure.
      // Submit, persistence and ambiguous controls are handled by the person.
      const local=/^(?:next|previous|back|show|hide|expand|collapse|filter|sort|search|more|less|details|results|overview|continue reading|learn more|view)\b/i.test(label)
      return {role:'button',label,op:local && !(e.form && e.type==='submit')?'click':'read'}
    }
  }
  const controls=()=>[...document.querySelectorAll('a[href],button,[role=button],input')].slice(0,850)
    .flatMap(e=>{const item=describe(e);return item?[{e,item,target:item.role==='link'?e.href:undefined}]:[]}).slice(0,24)
  const stop=()=>{
    if(state.record){document.removeEventListener('click',state.record,true);document.removeEventListener('input',state.record,true)}
    delete state.record
  }
  if(op==='stopRecord'){stop();return state.records.splice(0)}
  if(op==='private'){stop();delete state.last;state.records.length=0;return}
  if(privatePage()) return {private:true}
  if(op==='record'){
    if(!state.record){
      const record=value=>{
        if(globalThis.chrome?.runtime?.sendMessage){
          chrome.runtime.sendMessage({op:'recordingStep',value}).catch(()=>{})
        }else state.records.push(value)
      }
      let textStep=false
      state.record=event=>{
        if(!event.isTrusted || privatePage() || state.records.length>=36) return
        if(event.type==='input'){
          if(!textStep) record({op:'manual',label:'Enter text in the browser'})
          textStep=true
          return
        }
        textStep=false
        const e=event.target.closest('a[href],button,[role=button],input[type=checkbox],input[type=radio]')
        const item=e && describe(e)
        if(item?.op==='click') record({op:'click',role:item.role,label:item.label})
        else if(item) record({op:'manual',label:'Complete '+item.label})
      }
      document.addEventListener('click',state.record,true)
      document.addEventListener('input',state.record,true)
    }
    return true
  }
  if(op==='drain') return state.records.splice(0)
  if(op==='preview') {
    const masks=[]
    for(const element of document.querySelectorAll(values)){
      if(!visible(element)) continue
      const box=element.getBoundingClientRect()
      if(box.right<0 || box.bottom<0 || box.left>innerWidth || box.top>innerHeight) continue
      masks.push({x:box.x/innerWidth,y:box.y/innerHeight,width:box.width/innerWidth,height:box.height/innerHeight})
      if(masks.length>60) return {safe:false}
    }
    return {safe:!confidential.test(document.title),masks}
  }
  if(op==='act'){
    const prior=state.last
    delete state.last
    const list=controls(),entry=list[input.ref],expected=prior?.list[input.ref]
    if(prior?.revision!==input.revision || !entry || !expected ||
      entry.e!==expected.e || entry.target!==expected.target || JSON.stringify(entry.item)!==JSON.stringify(expected.item) || entry.item.op!==input.action)
      return {error:'The page changed. Inspect the current controls before continuing.'}
    if(input.action==='click'){
      if(entry.item.role==='link'){
        const url=new URL(entry.e.href)
        if(url.origin!==location.origin || /(?:^|[?&#])(?:token|password|auth|code|session|key|state)=/i.test(url.search+url.hash))
          return {error:'Open this link directly in the browser.'}
      }
      entry.e.click()
      return {ok:true}
    }
    if(input.action==='fill' && typeof input.value==='string' && input.value.length<=180 && clip(input.value,180)===input.value){
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(entry.e,input.value)
      entry.e.dispatchEvent(new Event('input',{bubbles:true}))
      entry.e.dispatchEvent(new Event('change',{bubbles:true}))
      return {ok:true}
    }
    return {error:'Complete this input directly in the browser.'}
  }
  const list=controls(),revision=crypto.randomUUID()
  state.last={revision,list}
  const readable=document.querySelector('main,article,[role=main]')||document.body
  const walker=document.createTreeWalker(readable,NodeFilter.SHOW_TEXT)
  const pageText=[]
  for(let i=0,node;(node=walker.nextNode()) && i<1600 && pageText.length<24;i++){
    const raw=node.nodeValue?.trim(),container=node.parentElement
    if(!raw || !container || container.closest(values+',script,style,noscript,nav,header,footer,[role=alert],pre,code') ||
      !(container.getClientRects().length && getComputedStyle(container).visibility==='visible') ||
      container.closest('[hidden],[aria-hidden=true],[inert]') || confidential.test(raw) ||
      confidential.test(container.parentElement?.textContent?.slice(0,260)||'')) continue
    const line=clip(raw,180)
    if(line && !pageText.includes(line)) pageText.push(line)
  }
  return {revision,url:location.href,title:clip(document.title),pageText,controls:list.map(({item},ref)=>({...item,ref})),
    headings:[...document.querySelectorAll('h1,h2,h3,[role=status]')].filter(visible).slice(0,12).map(e=>clip(e.innerText,120))}
}

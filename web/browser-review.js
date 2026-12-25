// The Browsers dialog of web/chat-remotes.js: its tabs, its launcher and the address rule.
function element(tag,text,cls){
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
let descriptionId=0
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
// Preserve an offer while the viewer is closed, never its image or controls.
// Opening the dialog or returning from a different tab requests a fresh view.
const visible=node=>!node.closest('[hidden],dialog:not([open])')
// Shared by the address field and the manual tab launcher. Inspect the raw
// path before URL normalization, including query keys and hash routes.
export function publicStart(value){
  if(typeof value!=='string' || value.length>495 || !value.isWellFormed() || /[\s\\\p{C}]/u.test(value)) return false
  const [base,...suffix]=value.split(/[?#]/)
  const match=/^https:\/\/([a-z0-9.-]+)(\/.*)?$/i.exec(base)
  if(!match) return false
  try{
    const url=new URL(value),host=url.hostname
    if(url.href.length>495 || host!==match[1].toLowerCase() || host.length>253 ||
       !/\.[a-z]{2,63}$/.test(host) || url.pathname.includes('//') ||
       /(?:^|\.)(?:local|localhost|localdomain|internal|intranet|home|lan|private|corp|arpa|onion|i2p|test|example|invalid|ts\.net)$/i.test(host)) return false
    const labels=host.split('.')
    if(!labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false
    const parts=suffix.flatMap(s=>s.split(/[&/]/)).flatMap(pair=>{
      const [key,...values]=pair.split('=')
      const name=decodeURIComponent(key).normalize('NFKC').replace(/[-_. ]/g,'')
      if(values.length && /(?:code|token|secret|auth|signature|password|session|credential|passkey|apikey|accesskey|^(?:key|sig|pin|ticket|state|jwt|sid|pwd|otp))$/i.test(name)) throw Error()
      return [key,...values].map(v=>v.replaceAll('+',' '))
    })
    return [...labels,...(match[2]||'').split('/'),...parts].every(raw=>{
      const part=decodeURIComponent(raw).normalize('NFKC')
      return part!=='.' && part!=='..' && /^[\p{L}\p{N}\p{M}._~()! '-]*$/u.test(part) &&
        !/(?:^|[-_. ])(?:log[-_ ]?(?:in|out|on)|sign[-_ ]?(?:in|out|up)|register|sso|oauth2?|auth|authorize|authentication|callback|accounts?|admin|sessions?|password|passcode|reset|verify|activate|confirm|invites?|join|pair|unsubscribe|webhooks?|checkout|payment|billing|delete|tokens?|secret|api[-_ ]?key|bearer|private)(?:$|[-_. ])/i.test(part) &&
        !/(?:^|[._-])(?:sk-|xai-|gh[pousr]_|github_pat_|AIza|eyJ)[\w-]{8,}|[a-z\d]{32,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/i.test(part)
    })
  }catch{return false}
}

// Manual tabs are ephemeral. Agent tasks live in Chats and are linked here
// only while active. Recover an acknowledged task if its sender disconnected.
export function browserIndex(state,threads,turns,disabledReason=''){
  if(state?.account?.id!=='owner' || state.account.role!=='owner')
    return {machines:[],rows:[],disabledReason:'Open your owner workspace to start a browser.'}
  const machines=state.devices.filter(d=>d.platform!=='web' && !d.shared && (!d.accountId || d.accountId==='owner'))
    .map(({id,name,online,capabilities})=>{
      const info=state.agent?.browserHosts?.find(b=>b.target===id)
      return {id,name,online:!!online,native:!!capabilities?.includes('open_url'),...(info?{browserInfo:info}:{})}
    })
    .sort((a,b)=>Number(b.online)-Number(a.online) || Number(b.id===state.pool?.coordinatorId)-Number(a.id===state.pool?.coordinatorId))
  const rows=[]
  const known=new Set(threads.map(t=>t.id))
  const extras=(state.chatSessions||[]).filter(s=>s.browserDelegated && !known.has(s.chatId))
  for(const turn of [...(state.browserSessions||[]),...extras]){
    if(!uuid(turn.chatId) || !uuid(turn.turnId) || turn.linked || turn.parentChatId ||
      turn.self && turn.self!==state.self || turn.accountId && turn.accountId!=='owner') continue
    const machine=machines.find(m=>m.id===turn.target)?.name||'Unavailable machine'
    rows.push({chatId:turn.chatId,turnId:turn.turnId,tab:true,machine,time:turn.updatedAt,
      ...(turn.browserChatId?{browserChatId:turn.browserChatId}:{}),
      title:turn.browserOrigin||'Open browser task',stage:turn.browserDelegated?'chat':turn.agent?.handoff?'manual':'opening'})
  }
  for(const {id,title} of threads){
    const turn=turns.get(id)
    if(!turn || turn.linked || turn.parentChatId || turn.self && turn.self!==state.self ||
      turn.accountId && turn.accountId!=='owner') continue
    const {turnId,agent,state:phase,updatedAt:time}=turn
    const handoff=agent?.handoff?.kind
    if(!turn.browserStart && !agent?.browserControl && handoff!=='browser' &&
       !agent?.steps?.some(s=>s.kind==='browser')) continue
    const machine=machines.find(d=>d.id===(turn.requestedTarget||turn.target))?.name||'Unavailable machine'
    const stage=phase==='complete'?'complete':['stopped','failed','cancelled'].includes(phase)?'stopped':
      handoff==='browser'?'manual':handoff || phase==='waiting'?'review':
      agent?.browserControl || agent?.rounds?'working':'opening'
    if(stage!=='complete' && stage!=='stopped') rows.push({chatId:id,turnId,title,machine,stage,time})
  }
  rows.sort((a,b)=>Date.parse(b.time)-Date.parse(a.time))
  if(!disabledReason && !state.agent?.enabled) disabledReason='Choose a provider in Settings to start a browser.'
  if(!disabledReason && !state.agent?.lumaAgent) disabledReason='Update Luma on your coordinator to start a browser.'
  return {machines,rows,disabledReason}
}

// Never render a site's error document or a handoff URL here. Both the
// initial handoff and a later inspection can report an HTTP failure.
function siteError(status){
  if(!Number.isInteger(status) || status<400 || status>599) return
  if(status===401) return ['Sign-in required','Open the site in your usual browser to sign in privately.']
  if(status===403) return ['The site refused access','Copy the site address and try opening it in your usual browser.']
  if(status===404) return ['Page not found','Check the address or try the site’s home page.']
  if(status===429) return ['Site temporarily limited access','This can happen on the first search. Wait before retrying, or open the site in your usual browser.']
  if(status>=500) return ['The site is having trouble','Try again later or open a different site.']
  return ['The site couldn’t open this page','Check the address or try your usual browser.']
}

// Keep the tab and its command surface alive through ordinary state updates.
// Only a successful task submission can add its turn to chat history.
function manualTab(host,ref,{call,refresh,promote,leave,edit,continueChat,setBusy}){
  host.classList.add('bl-opening')
  const stop=new AbortController()
  const top=element('div',null,'br-heading')
  const title=element('strong','Opening browser…','br-mode')
  const close=element('button','Close tab','br-toggle')
  const actions=element('div',null,'br-actions')
  actions.append(close)
  top.append(title,actions)
  const info=element('p','Connecting to this tab…','bl-status')
  info.role='status'
  const again=element('button','Check tab','br-toggle'),approve=element('button','Open site','br-toggle')
  const task=element('form',null,'bl-task'),prompt=element('input')
  prompt.placeholder='What should Luma do on this page?'
  prompt.setAttribute('aria-label','Task for Luma')
  prompt.autocomplete='off'
  prompt.required=true
  prompt.maxLength=1000
  const hand=element('button','Hand to Luma','bl-hand')
  const disclosure=element('small')
  task.append(prompt,hand,disclosure)
  const viewer=element('div',null,'br-surface')
  const problem=element('section',null,'bl-problem')
  const retry=element('button','Edit address','bl-hand'),copy=element('button','Copy site address','br-toggle')
  host.append(top,info,again,approve,viewer,task,problem)
  again.hidden=approve.hidden=task.hidden=problem.hidden=true
  let surface,offer,busy=false,reading=false
  const active=()=>!stop.signal.aborted && host.isConnected
  const valid=()=>active() && !document.hidden && !busy && visible(host)
  const update=()=>{
    hand.disabled=busy || reading || !prompt.value.trim()
    prompt.readOnly=busy
    close.disabled=busy
    setBusy(busy)
    retry.disabled=copy.disabled=again.disabled=approve.disabled=busy
  }
  const send=(op,data={},signal)=>call('sessions',{op,...ref,...data},
    AbortSignal.any([stop.signal,signal||AbortSignal.timeout(20000)]))
  const read=(data,signal)=>send('browserSurface',{handoffId:offer.id,input:data.input},signal)
  function pause(){surface?.block(true)}
  function resume(){
    if(!valid()) return pause()
    surface?.block(false)
  }
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('pagehide',pause)
  window.addEventListener('pageshow',resume)
  function reset(){
    surface?.dispose()
    surface=undefined
    offer=undefined
    approve.hidden=task.hidden=problem.hidden=true
    problem.replaceChildren()
  }
  function showError(origin,status){
    const message=siteError(status)
    if(!message) return false
    reset()
    prompt.value=''
    const verified=publicStart(origin) && new URL(origin).origin===origin
    title.textContent=verified?origin:'Website unavailable'
    info.textContent=''
    const heading=element('div',null,'bl-reason')
    heading.append(element('span','HTTP '+status),element('strong',message[0]))
    const tools=element('div',null,'br-actions'),feedback=element('span')
    feedback.role='status'
    tools.append(retry)
    if(verified){
      copy.onclick=async event=>{
        if(!event.isTrusted || !valid() || !copy.isConnected) return
        try{
          await navigator.clipboard.writeText(origin)
          feedback.textContent='Site address copied.'
        }catch{
          feedback.textContent='Select the address above to copy it.'
        }
      }
      tools.append(copy,feedback)
    }
    problem.append(heading,element('p',message[1]),tools)
    problem.hidden=false
    return true
  }
  function dispose(){
    stop.abort()
    reset()
    prompt.value=''
    document.removeEventListener('visibilitychange',resume)
    window.removeEventListener('pagehide',pause)
    window.removeEventListener('pageshow',resume)
    host.remove()
  }
  async function check(action){
    if(busy || !active() || (action && (document.hidden || !visible(host)))) return
    // Capture the intended destination before releasing manual control.
    // Never silently fall back to a new chat or a newer turn during a delay.
    let head
    if(action==='hand' && continueChat){
      try{head=continueChat()}catch{}
      if(!uuid(head?.chatId) || !uuid(head?.turnId)){
        info.textContent='Finish the current turn before handing this tab to Luma.'
        return
      }
    }
    busy=true
    again.hidden=true
    update()
    pause()
    const accepted=action==='approve' || (action==='hand' && offer.kind==='browser') ? offer.id : null
    let answer=action==='hand'?prompt.value.trim():''
    try{
      if(action==='stop' || action==='edit'){
        const stopped=await send('stop')
        if(stopped?.ok===false) throw Error()
        if(active()){
          if(action==='edit') edit()
          else leave()
        }
        return
      }
      if(action==='approve' || (answer && offer.kind==='browser')){
        info.textContent=answer?'Preparing the tab for Luma…':'Opening the site…'
        const sent=await send('respond',{handoffId:offer.id,decision:answer?'continue':'approve'})
        if(!sent?.ok) throw Error()
      }
      reset()
      // A paired host acknowledges the handback before the task question
      // arrives. Wait for that exact turn. Never replay a mutation on timeout.
      const until=Date.now()+30000
      let delay=160,result
      while(active()){
        const data=result||await send('status')
        if(!active()) return
        const s=data?.session
        const expected=head && result?head.chatId:ref.chatId
        if(s?.chatId!==expected || s.turnId!==ref.turnId || !s.browserStart || s.parentChatId ||
          s.linked || (s.accountId && s.accountId!=='owner')) throw Error()
        if(!s.browserOnly){
          if(!s.luma || !s.browserDelegated || !s.browserPrompt?.trim() ||
            (continueChat && (!head || !result || s.browserPrompt!==prompt.value.trim()))) throw Error()
          await promote(data)
          return
        }
        if(result) throw Error()
        if(['stopped','cancelled','failed','complete'].includes(s.state)){
          title.textContent='Browser closed'
          info.textContent=s.detail?.includes('Inspect the current tab again')?
            'The page changed while it was opening. Check the address and try again.':s.detail||''
          prompt.value=''
          close.hidden=true
          actions.append(retry)
          return
        }
        title.textContent=s.browserOrigin||'Opening browser…'
        const h=s.agent?.handoff
        if(h && uuid(h.id) && h.id!==accepted){
          if(h.kind==='approval' && !h.liveTab && h.browserMode==='background' && h.origin && h.action){
            offer=h
            info.textContent=h.message
            approve.textContent=h.action
            approve.hidden=false
            return
          }
          if(h.kind==='browser' && h.website && h.origin===s.browserOrigin && showError(h.origin,h.browserStatus)) return
          if(h.kind==='question'){
            if(answer && !document.hidden && visible(host)){
              if(head){
                const latest=continueChat()
                if(latest?.chatId!==head.chatId || latest?.turnId!==head.turnId) throw Error()
              }
              info.textContent=head?'Handing the tab back to this chat…':'Starting the chat…'
              result=await send('respond',{decision:'answer',answer,handoffId:h.id,...(head?{continueChat:head}:{})})
              if(!result?.ok) throw Error()
              answer=''
              continue
            }
            info.textContent=continueChat?'Enter a task to continue this chat.':'Your tab is ready. Enter a task to start a chat.'
          }else if(h.kind==='browser' && h.canControl && h.browserMode==='background' &&
            /^b[1-9]\d{0,7}$/.test(h.liveTab) && !h.website && h.origin===s.browserOrigin){
            const {browserSurface}=await import('/browser-surface.js')
            if(!active()) return
            info.textContent=''
            offer=h
            busy=false
            surface=browserSurface({host:viewer,ref:{...ref,handoffId:h.id},details:h,read,valid,
              busy:value=>{reading=value;update()},onPrivate:status=>{
                task.hidden=true
                showError(h.origin,status)
              }})
            if(document.hidden) pause()
          }else{
            info.textContent='This page needs a private step or changed sites. Close the tab and open a public page directly.'
            again.hidden=false
            return
          }
          offer=h
          disclosure.textContent=(continueChat?'Luma continues in this chat. ':'Luma uses this tab in a new chat. ')+
            (s.agent.provider||'The selected provider')+' receives your task and the current public page.'
          task.hidden=false
          return
        }
        if(Date.now()>=until) throw Error()
        await new Promise(resolve=>setTimeout(resolve,delay))
        delay=Math.min(1200,delay*1.6)
      }
    }catch(error){
      if(!active()) return
      reset()
      info.textContent=head && error?.status===409?'This chat or tab changed. Check the tab and the latest turn before trying again.':
        error?.status===400?'Check the task. Use plain text without private details, then check the tab again.':
        'Couldn’t confirm this step. Check the tab before trying again.'
      again.hidden=false
    }finally{
      busy=false
      host.classList.remove('bl-opening')
      if(active()){update();resume();refresh()}
    }
  }
  function respond(action){
    if(!valid() || !offer || reading) return
    void check(action)
  }
  task.onsubmit=e=>{e.preventDefault();if(!hand.disabled) respond('hand')}
  prompt.oninput=update
  retry.onclick=()=>{
    if(!valid() || !retry.isConnected) return
    if(close.hidden) edit()
    else void check('edit')
  }
  close.onclick=()=>void check('stop')
  again.onclick=()=>void check()
  approve.onclick=()=>respond('approve')
  void check()
  return {dispose}
}

export function mountBrowsers(host,data,{discover,call,refresh,open,promote,settings,libraryHeader,libraryBlank,continueChat,activeTab}){
  const controller=new AbortController()
  let current=data,active
  const live=()=>!controller.signal.aborted && host.isConnected && visible(host) && !document.hidden
  const readyProvider=view=>view?.revision && view.providers?.find(p=>p.id===view.defaultProvider && p.available!==false)
  const supported=view=>view?.browserStart===true && view.browserInline===true
  function leave(){
    active?.dispose()
    active=null
    library.show()
    activeTab?.(false)
    refresh()
  }
  function show(ref,address=''){
    active?.dispose()
    const panel=element('section',null,'br-panel bl-tab')
    panel.setAttribute('aria-label','Browser tab')
    library.show(panel,ref)
    activeTab?.(true)
    active=manualTab(panel,ref,{call,refresh,promote,leave,continueChat,setBusy:library.setBusy,edit(){
      leave()
      library.edit(address)
    }})
  }
  const library=browserLibrary(host,{...data,libraryHeader,libraryBlank,settings,leave,
    async external(target,url){
      if(!live() || !current.machines.some(m=>m.id===target && m.online && m.native)) throw Error('Check the selected machine.')
      const result=await call('sessions',{op:'openSite',target,url},AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]))
      if(result?.status==='done') return 'Sent to the default browser.'
      if(result?.status==='pending' || result?.status==='running') return 'Sent to the selected machine. Check its browser.'
      throw Error('Couldn’t confirm the open request. Check the browser on the selected machine.')
    },
    open(ref){
      if(current.rows.some(r=>r.tab && r.chatId===ref.chatId && r.turnId===ref.turnId)) show(ref)
      else open(ref)
    },
    async checkMachine(target,signal){
      const view=await discover({op:'chatProviders',target},signal)
      return view?.host===target && supported(view) && !!readyProvider(view)
    },
    async start({target,url}){
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])
      let view
      try{view=await discover({op:'chatProviders',target},signal)}
      catch{throw Error('Couldn’t reach this machine. Check its connection and try again.')}
      if(!live()) return
      if(current.disabledReason || !current.machines.some(m=>m.id===target && m.online))
        throw Error('This machine is unavailable. Check its connection and try again.')
      if(view?.host!==target) throw Error('Enable AI sharing on this machine or choose another computer.')
      if(!supported(view)) throw Error('Update Luma and check for a supported browser on this machine.')
      const provider=readyProvider(view)
      if(!provider) throw Error('Choose a default AI provider on this machine first.')
      const agentChoice={id:provider.id,revision:view.revision}
      const ref={chatId:crypto.randomUUID(),turnId:crypto.randomUUID()}
      const {session}=await call('ask',{...ref,agent:true,modelFirst:true,luma:true,background:true,
        text:'Browse '+url,context:'',target,browserStart:url,browserOnly:true,agentChoice},signal)
      if(!live()) return
      if(!session?.browserOnly || session.chatId!==ref.chatId || session.turnId!==ref.turnId)
        throw Error('Couldn’t confirm the browser on this machine. Check the open tabs.')
      // A closed tab can return to the launcher. Keep only a bare site
      // the user typed here, never a redirect, path, query or fragment.
      show(ref,new URL(url).origin+'/'===url?url:'')
    }})
  return {update(next){current=next;library.update(next)},dispose(){controller.abort();active?.dispose();library.dispose()}}
}

export function browserLibrary(host,{machines=[],rows=[],disabledReason='',start,checkMachine,open,settings,external,leave,libraryHeader,libraryBlank}){
  const root=element('section',null,'browser-library chat-library')
  const dialog=host.closest('dialog')
  const header=libraryHeader('browsers',dialog?create:null),add=header.querySelector('.library-create')
  const blank=dialog?libraryBlank('browsers'):element('div',null,'library-blank bl-launcher')
  if(dialog) blank.querySelector('h2').textContent='Start a browser'
  else blank.append(element('h2','Open a browser'))
  const form=element('form',null,'bl-start'),prefix='bl-'+(++descriptionId)
  form.id=prefix
  form.noValidate=true
  form.autocomplete='off'
  add?.removeAttribute('aria-haspopup')
  add?.setAttribute('aria-controls',prefix)
  function field(name,input,id){
    const label=element('label',name)
    label.htmlFor=input.id=prefix+id
    label.append(input)
    return label
  }
  const machine=element('select'),address=element('input')
  address.type='url'
  address.required=true
  address.autocomplete='off'
  address.autocapitalize='off'
  address.spellcheck=false
  address.placeholder='https://example.com'
  address.enterKeyHint='go'
  address.dir='ltr'
  const submit=element('button','Open browser','btn primary library-create')
  submit.type='submit'
  const inputs=element('div',null,'bl-fields')
  const mode=element('select')
  mode.append(new Option('Default browser','native'),new Option('Inside Luma','managed'))
  const destination=field('Open in',mode,'-mode')
  inputs.append(field('Machine',machine,'-machine'),destination,field('Website',address,'-url'),submit)
  const hint=element('p')
  const engine=element('strong')
  hint.append(engine,'Use public HTTPS links only.')
  hint.id=prefix+'-hint'
  const alert=element('p',null,'bl-alert'),setup=element('button','Open Settings','bl-settings')
  alert.role='alert'
  alert.id=prefix+'-alert'
  address.setAttribute('aria-describedby',hint.id+' '+alert.id)
  setup.type='button'
  setup.onclick=()=>{if(!disposed && !pending) settings()}
  const status=element('p',null,'bl-status')
  status.role='status'
  const suggest=element('button',null,'bl-suggest')
  suggest.type='button'
  suggest.hidden=true
  const recovery=element('div',null,'bl-recovery')
  recovery.setAttribute('aria-live','polite')
  recovery.append(suggest)
  form.append(inputs,hint,alert,status,recovery,setup)
  blank.append(form)
  const list=element('ul',null,'cl-list')
  list.setAttribute('aria-label','Browser sessions')
  const strip=element('nav',null,'bl-switch')
  strip.setAttribute('aria-label','Browser tabs')
  root.append(header,strip,blank,list)
  host.replaceChildren(root)

  const labels={chat:'Open chat',opening:'Opening',review:'Review needed',manual:'Your turn',working:'Luma working',complete:'Complete',stopped:'Stopped'}
  const date=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
  let panel,expanded=!rows.length && !dialog,pending=false,disposed=false,target='',machineStamp,rowStamp
  let selectedTab,locked=false,stamp='',notice='',order=new Map()
  function switcher(){
    const tabs=rows.filter(row=>row.tab && row.stage!=='chat')
    if(selectedTab && !tabs.some(t=>t.turnId===selectedTab.turnId)) tabs.push(selectedTab)
    // The library is sorted by activity. Keep open tabs in their original positions.
    tabs.sort((a,b)=>(order.get(a.turnId)??Infinity)-(order.get(b.turnId)??Infinity))
    order=new Map(tabs.map((t,i)=>[t.turnId,i]))
    strip.hidden=!tabs.length || !leave
    const key=JSON.stringify([selectedTab?.turnId,tabs.map(t=>[t.turnId,t.title,t.machine])])
    if(stamp!==key){
      stamp=key
      const previous=strip.contains(document.activeElement)?document.activeElement.dataset.id:null
      strip.replaceChildren()
      function item(id,label,run){
        const button=element('button',label)
        button.type='button'
        button.dataset.id=id
        button.setAttribute('aria-pressed',String(id===(selectedTab?.turnId||'all')))
        button.onclick=()=>{if(!locked && !pending && button.isConnected) run()}
        strip.append(button)
      }
      item('all','All',()=>{if(panel) leave()})
      for(const [i,row] of tabs.entries()){
        const label=(row.title||'Opening…').replace(/^https:\/\//,'')
        item(row.turnId,label,()=>{
          if(row.turnId!==selectedTab?.turnId) open({turnId:row.turnId,chatId:row.chatId})
        })
        strip.lastChild.title=[label,row.machine].filter(Boolean).join(' · ')
        strip.lastChild.setAttribute('aria-label','Tab '+(i+1)+' · '+strip.lastChild.title)
      }
      if(panel) item('new','New browser',()=>{leave();create()})
      const current=strip.querySelector('[aria-pressed=true]')
      if(previous) current?.focus({preventScroll:true})
      if(current) strip.scrollLeft=Math.max(0,current.offsetLeft-strip.clientWidth/2+current.offsetWidth/2)
    }
    for(const button of strip.children) button.disabled=locked || pending
  }
  let search,suggestion
  function cancelSearch(){
    search?.abort()
    search=undefined
    suggestion=undefined
    suggest.hidden=true
  }
  async function findAlternative(){
    // Only run once for a given outage and set of choices, even while
    // the workspace polls or the user edits the draft.
    if(search || !checkMachine) return
    search=new AbortController()
    const {signal}=search
    for(const item of machines){
      if(!item.online || item.id===target) continue
      const probe=AbortSignal.any([signal,AbortSignal.timeout(5000)])
      let ready
      try{ready=await checkMachine(item.id,probe)}
      catch{ready=false}
      if(signal.aborted) return
      if(!ready || probe.aborted) continue
      suggestion=item.id
      suggest.textContent='Use '+item.name
      suggest.hidden=false
      return
    }
  }
  suggest.onclick=()=>{
    if(disposed || pending || disabledReason || !suggestion || !machines.some(m=>m.id===suggestion && m.online)) return
    machine.value=suggestion
    machine.dispatchEvent(new Event('change',{bubbles:true}))
    const next=address.value.trim()?submit:address
    next.focus({preventScroll:true})
  }
  function create(){
    if(disposed || pending) return
    expanded=true
    display()
    if(!inputs.hidden) address.focus()
    else setup.focus()
  }
  function clearError(){
    alert.textContent=''
    address.removeAttribute('aria-invalid')
  }
  function display(){
    switcher()
    const choice=machines.find(m=>m.id===target)
    destination.hidden=!(external && choice?.native)
    inputs.classList.toggle('bl-modes',!destination.hidden)
    const native=!destination.hidden && mode.value==='native'
    const available=machines.length>0 && (!disabledReason || external && machines.some(m=>m.native))
    const current=dialog?.querySelector('.br-pinned')
    blank.hidden=!!panel || !!dialog && !!available && !expanded && !!(rows.length || current)
    if(dialog) header.hidden=!!panel || !blank.hidden
    add?.setAttribute('aria-expanded',String(!blank.hidden))
    list.hidden=!!panel || !rows.length
    const ready=machines.some(m=>m.online)
    const selected=choice?.online
    const {preferred,selected:app}=selected && choice.browserInfo || {}
    const description=native?(preferred||'Default browser')+' · Opens on '+choice.name+'. Manage the tab there. ':
      !app?(preferred?preferred+' can’t run in Luma. Use Remotes → Desktops or install a supported browser. ':''):
      (app===preferred?app+' · Machine default':preferred?app+' · '+preferred+' can’t run in Luma':app)+
      '. Opens inside Luma with a separate profile. '
    if(engine.textContent!==description) engine.textContent=description
    inputs.hidden=hint.hidden=!!panel || !available
    if(add){add.hidden=inputs.hidden;add.disabled=pending}
    mode.disabled=machine.disabled=address.disabled=pending
    submit.disabled=pending || !available || !selected || !native && !!disabledReason
    submit.textContent=pending?'Opening…':'Open browser'
    const text=pending?'Opening the browser…':
      !native && disabledReason?disabledReason:
      !machines.length?'Set up a machine with a browser and an AI provider to get started.':
      !ready?'Bring a machine online to open a browser.':
      !selected?(choice?choice.name+' is offline.':'This machine is unavailable.')+' Choose another machine or wait for it to reconnect.':notice
    if(status.textContent!==text) status.textContent=text
    if(available && ready && !selected && !pending && !blank.hidden) void findAlternative()
    else if(search) cancelSearch()
    setup.hidden=pending || (available && ready && !alert.textContent && (native || !disabledReason))
  }
  address.oninput=mode.onchange=()=>{notice='';clearError();display()}
  machine.onchange=()=>{notice='';target=machine.value;clearError();display()}
  form.onsubmit=async event=>{
    event.preventDefault()
    if(disposed || pending || !root.isConnected || blank.hidden || submit.disabled) return
    const raw=address.value.trim()
    const url=/^https:\/\//i.test(raw)?raw:'https://'+raw
    if(!publicStart(url)){
      address.setAttribute('aria-invalid','true')
      alert.textContent='Enter a public HTTPS address without private codes, sign-in details or custom ports.'
      address.focus()
      return
    }
    clearError()
    pending=true
    display()
    try{
      if(!destination.hidden && mode.value==='native') notice=await external(target,new URL(url).href)
      else await start({target,url:new URL(url).href})
      if(!disposed) address.value=''
    }catch(error){
      if(!disposed) alert.textContent=error?.message || 'Couldn’t start this browser. Try again.'
    }finally{
      pending=false
      if(!disposed) display()
    }
  }
  function renderRows(){
    const previous=list.querySelector(':focus')?.dataset.turn
    const items=[]
    for(const {chatId,turnId,title,machine,stage,time} of rows){
      if(!chatId || !turnId || !Object.hasOwn(labels,stage)) continue
      const item=element('li'),button=element('button'),info=element('span',null,'cl-info')
      const when=new Date(time||NaN)
      info.append(element('bdi',title||'Browser'),element('small',[machine,Number.isFinite(+when)?date.format(when):''].filter(Boolean).join(' · ')))
      const arrow=element('span','›')
      arrow.setAttribute('aria-hidden','true')
      button.type='button'
      button.dataset.turn=turnId
      button.dataset.state=stage==='review'?'attention':stage==='complete' || stage==='stopped'?'idle':'busy'
      button.append(info,element('span',labels[stage],'cl-state'),arrow)
      button.onclick=()=>{if(!disposed && !pending && button.isConnected) open({chatId,turnId})}
      item.append(button)
      items.push(item)
    }
    list.replaceChildren(...items)
    if(previous) (items.find(item=>item.firstChild.dataset.turn===previous)?.firstChild || add || address).focus({preventScroll:true})
  }
  function update({machines:nextMachines=machines,rows:nextRows=rows,disabledReason:reason=''}={}){
    if(disposed) return
    disabledReason=reason
    machines=nextMachines
    rows=nextRows
    const choices=JSON.stringify(machines),sessions=JSON.stringify(rows)
    if(choices!==machineStamp){
      cancelSearch()
      machineStamp=choices
      // Never silently send a draft to a different machine after a reconnect.
      if(!target) target=machines[0]?.id || ''
      const options=machines.map(m=>{
        const option=new Option(m.name+(m.online?'':' · Offline'),m.id)
        option.disabled=!m.online
        return option
      })
      if(!machines.some(m=>m.id===target)) options.unshift(new Option('Choose a machine',''))
      machine.replaceChildren(...options)
      machine.value=options.some(o=>o.value===target)?target:''
    }
    if(sessions!==rowStamp){
      rowStamp=sessions
      renderRows()
    }
    display()
  }
  update({disabledReason})
  return {update,edit(value){
    if(!address.value) address.value=value
    create()
  },setBusy(value){
    if(locked===value) return
    locked=value
    switcher()
  },show(node,ref){
    locked=false
    selectedTab=ref
    panel=node
    expanded=false
    if(panel) root.append(panel)
    display()
  },dispose(){
    disposed=true
    cancelSearch()
    address.value=''
    root.remove()
  }}
}

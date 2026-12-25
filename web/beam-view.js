import {remoteHeader} from '/sidebar.js'
import {remotesShell,remoteStyles} from '/chat-remotes.js'


const el=(tag,text,className)=>{
  const node=document.createElement(tag)
  if(text) node.textContent=text
  if(className) node.className=className
  return node
}
const button=(label,run)=>{
  const node=el('button',label,'btn')
  node.type='button'
  node.addEventListener('click',run)
  return node
}
const path=(portal,screen)=>(portal?'/workspace':'')+(screen==='install'?'/install':'/remotes/beams')
const link=(href,label)=>{const node=el('a',label);node.href=href;return node}

const timers={now:()=>Date.now(),every(ms,run){const id=setInterval(run,ms);return ()=>clearInterval(id)}}
export function beamSetupPrompt(browser){
  return 'Help me set up Luma Beam on the selected machine. '+(browser?
    'Use '+browser+' for this setup.':'Discover the machine’s default browser and check whether it supports Beam. Ask me to choose a compatible browser if needed.')+
    ' Use the installed Luma desktop app and its Remotes → Beams setup. Try the machine’s native tools first. If you need to interact with the browser’s extensions page, use Remotes → Desktops and let me take over for browser confirmation or the pairing code. Keep the code out of chat. Continue after takeover and confirm the profile is connected before reporting success.'
}

export function mountBeams(host,{send,go,chat,portal=false,embedded=false,workflows=false,openChat,machines,startSetup,clock=timers}){
  remoteStyles()
  const status=el('p','','meta'),listing=el('div','','beam-list'),viewer=el('div','','beam-viewer')
  status.setAttribute('role','status')
  const header=embedded||workflows?null:remoteHeader('beams',null,go)
  const connect=el('div','','beam-connect')
  const skeleton=el('div','','luma-skeleton page-load')
  skeleton.setAttribute('aria-label','Loading Beams')
  listing.append(skeleton)
  host.replaceChildren(...(header?[header]:[]),status,listing,connect,viewer)
  let current,stopped=false,request=0,loading=false,ops=0,last,frame,editor,setup,claim,browserChoice,asking
  // What the last list said, whether the host answered it, and what was deleted.
  let latest,panel,reachable=true
  const deleted=new Set(),reasons=new Map()
  const tell=message=>{if(!stopped) status.textContent=message||''}
  const tick=()=>{
    panel?.check()
    if(!document.hidden && !loading && !ops) void refresh(current)
  }
  const stopTimer=clock.every(1800,tick)
  // A tab that was away takes an old code out before anything else.
  const wake=()=>{if(!document.hidden) tick()}
  document.addEventListener('visibilitychange',wake)
  function stop(){
    stopped=true
    asking?.close()
    stopTimer()
    document.removeEventListener('visibilitychange',wake)
    if(frame) frame.removeAttribute('src')
    viewer.replaceChildren()
  }
  function action(op,data={},after){
    return async event=>{
      const control=event.currentTarget
      control.disabled=true
      ops++
      try{
        const result=await send({op,...data})
        if(stopped) return
        tell('')
        after?.(result)
        await refresh(current)
      }catch(error){tell(error.message)}
      finally{ops--;if(!stopped) control.disabled=false}
    }
  }
  function finishReplay(result){
    current=result.tab.key
    const same=claim?.index===result.index
    claim=result.paused?{id:claim?.id,resume:true,index:result.index,
      uncertain:!!(result.uncertain || same && claim.uncertain),private:!!(same && claim.private)}:null
    latestView=undefined
    tell(result.paused?'Step '+(result.index+1)+' needs your attention. '+result.message+
      (claim.uncertain?' The click may have arrived.':''):'Workflow replay completed.')
  }
  // A step of the person is taken as made. Any other is tried once more, after
  // a fresh look, where no click may have arrived.
  async function resume(key,control){
    const {id,index,uncertain,private:hidden}=claim
    control.disabled=true
    ops++
    try{
      let how={verified:true}
      if(!uncertain && !hidden){
        const {workflow}=await send({op:'workflow',id})
        if(workflow.steps[index]?.op!=='manual') how={again:true}
      }
      await action('replay',{id,key,...how},finishReplay)({currentTarget:control})
    }catch(error){tell(error.message);control.disabled=false}
    finally{ops--}
  }
  // One question. false too once the panel has stopped.
  async function confirmed(question){
    const yes=await window.LumaModal.confirm({...question,danger:true,fill:sheet=>{asking=sheet}})
    return yes && !stopped
  }
  async function remove(workflow,control){
    if(!await confirmed({title:'Delete '+workflow.name+'?',intro:'This cannot be undone.',action:'Delete'})) return
    control.disabled=true
    ops++
    reasons.delete(workflow.id)
    try{
      await send({op:'delete',id:workflow.id,revision:workflow.revision})
      deleted.add(workflow.id)
    }catch(error){reasons.set(workflow.id,error.message)}
    finally{ops--}
    if(stopped) return
    last=undefined
    renderList(latest)
  }
  // The Connect instructions of one prepared enrolment. The host's expiry is
  // the authority: the code leaves the page once it has run out, and only the
  // host's own word offers a new one.
  function showSetup(result,browser){
    const section=el('section','','beam-card beam-enrollment')
    section.tabIndex=-1
    const steps=el('ol')
    const install=el('li'),pair=el('li')
      install.append(el('strong','Load the extension'),
        el('p','In '+result.browser+', open Manage extensions, turn on Developer mode, then choose Load unpacked. Select this folder.'),
        el('code',result.folder,'beam-enrollment-folder'))
      pair.append(el('strong','Pair the browser profile'),
        el('p','Open Luma Beam from the Extensions menu and enter this one-use code.'),
      )
      const code=el('code',result.code,'beam-enrollment-code')
      const expiry=el('p','Expires at '+new Date(result.expires).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit',second:'2-digit'}),'meta')
      pair.append(code,expiry)
      steps.append(install,pair)
    const said=el('p','','meta'),actions=el('div','','remote-actions')
    said.setAttribute('role','status')
    section.append(el('h2','Connect '+result.browser),steps,said,actions)
    actions.append(button('Open '+result.browser,action('openBrowser',{browser})))
    const renew=button('Refresh code',async()=>{
      renew.disabled=true
      ops++
      try{
        const next=await send({op:'refresh',browser})
        if(stopped) return
        tell('')
        showSetup(next,browser)
        await refresh(current)
      }catch(error){tell(error.message);renew.disabled=false}
      finally{ops--}
    })
    let connected=false
    function check(){
      const told=latest?.enrollment?.expires===result.expires?latest.enrollment.state:undefined
      connected||=told==='connected'
      const expired=!connected && (told==='expired' || clock.now()>=result.expires)
      const text=connected?'Browser profile connected.':
        [expired?'Code expired.':'',reachable?'':'The coordinator is not reachable.'].filter(Boolean).join(' ')
      // Written on a change alone, so that it is announced once.
      if(said.textContent!==text) said.textContent=text
      if(connected || expired){code.remove();expiry.remove()}
      if(connected){steps.remove();actions.remove()}
      if(expired && reachable && told==='expired'){
        if(!renew.isConnected) actions.append(renew)
      }else renew.remove()
    }
    connect.replaceChildren(section)
    panel={check}
    check()
    section.focus()
  }
  function editWorkflow(draft){
    editor?.remove()
    editor=el('form','','beam-card')
    const name=el('input'),url=el('input'),steps=el('textarea')
    name.required=true;name.maxLength=80;name.value=draft.name||''
    url.type='url';url.required=true;url.value=draft.url
    steps.value=draft.steps.map(step=>step.op==='visit'?'Visit | '+step.url:step.op==='click'?
      'Click | '+step.role+' | '+step.label:(step.op==='manual'?'Manual | ':'Check | ')+step.label).join('\n')
    steps.rows=8;steps.required=true
    const labeled=(title,data)=>{const label=el('label',title,'field');label.append(data);return label}
    help('Use one step per line. Check matches a page title or heading. Manual pauses the replay.')
    function help(text){editor.append(el('p',text,'meta'))}
    const save=el('button',draft.id?'Save new revision':'Save to Workflows','btn')
    editor.append(labeled('Workflow name',name),labeled('Starting URL',url),labeled('Steps to replay',steps),save,
      button('Cancel',()=>{editor.remove();editor=null}))
    editor.onsubmit=async event=>{
      event.preventDefault()
      save.disabled=true
      try{
        const parsed=steps.value.trim().split('\n').map(line=>{
          const [op,type,...words]=line.split('|').map(value=>value.trim())
          if(/^visit$/i.test(op)) return {op:'visit',url:type}
          if(/^click$/i.test(op)) return {op:'click',role:type,label:words.join(' | ')}
          return {op:String(op||'').toLowerCase(),label:type}
        })
        const {workflow}=await send({op:'saveWorkflow',name:name.value,url:url.value,steps:parsed,id:draft.id,revision:draft.revision})
        editor.remove();editor=null
        await refresh(current)
        tell('Saved '+workflow.name+' · revision '+workflow.revision)
      }catch(error){tell(error.message);save.disabled=false}
    }
    host.append(editor)
    name.focus()
  }
  function startForm(state){
    const form=el('form','','beam-card'),address=el('input'),choose=el('select')
    address.type='url';address.placeholder='https://example.com';address.required=true
    address.setAttribute('aria-label','Website address')
    choose.setAttribute('aria-label','Beam profile')
    choose.append(el('option','Use chat or machine default'))
    choose.options[0].value=''
    for(const beam of state.beams.filter(beam=>beam.connected)){
      const option=el('option',beam.name+' · '+beam.browser)
      option.value=beam.id;choose.append(option)
    }
    const open=el('button','Open in Beam','btn')
    const boxed=control=>{const box=el('label','','field');box.append(control);return box}
    form.append(el('h2','Open a tab'),el('p','Grant the site in the Beam extension on the browser machine.','meta'),boxed(address),boxed(choose),open)
    form.onsubmit=async event=>{
      event.preventDefault()
      open.disabled=true;ops++
      try{
        const result=await send({op:'open',chat:chat||crypto.randomUUID(),beam:choose.value,url:address.value})
        current=result.key
        await refresh(current)
      }catch(error){tell(error.message)}
      finally{open.disabled=false;ops--}
    }
    return form
  }
  function setupForm(state){
    const section=el('section','','beam-card beam-setup'),machine=el('select'),browser=el('select')
    const devices=machines?.().filter(device=>device.platform!=='web')||[]
    const coordinator=devices.find(device=>device.id==='mac')
    machine.setAttribute('aria-label','Machine for Beam setup')
    machine.append(new Option(coordinator?.name||state.machine||'Coordinator','mac'))
    for(const device of devices.filter(device=>device.id!=='mac')){
      const option=new Option(device.name+' · Beam unavailable',device.id)
      option.disabled=true
      machine.append(option)
    }
    machine.value='mac'
    browser.setAttribute('aria-label','Browser for Beam setup')
    const supported=state.browsers.filter(entry=>entry.supported)
    const preferred=supported.find(entry=>entry.name===state.preferredBrowser)
    const placeholder=new Option('Choose a compatible browser','')
    placeholder.disabled=true
    browser.append(placeholder)
    for(const entry of supported)
      browser.append(new Option(entry.name+(entry===preferred?' · System default':''),entry.id))
    browser.value=browserChoice ?? preferred?.id ?? ''
    const help=el('p',supported.length?
      preferred?'':state.preferredBrowser?'The system default is '+state.preferredBrowser+'. Choose a compatible browser.':'Choose a compatible browser on this machine.':
      'Set up Beam from the Luma desktop app on a machine with a compatible browser.','meta')
    const assisted=button('Set up with Luma',async event=>{
      const control=event.currentTarget
      control.disabled=true
      try{
        const selected=supported.find(entry=>entry.id===browser.value)
        await startSetup(machine.value,selected?.name)
      }catch(error){tell(error.message)}
      finally{if(!stopped) control.disabled=false}
    })
    const manual=button('Manual setup',event=>{
      const chosen=browser.value
      void action('install',{browser:chosen},result=>showSetup(result,chosen))(event)
    })
    function choose(){
      browserChoice=browser.value
      manual.disabled=!browser.value
    }
    manual.disabled=!browser.value
    browser.onchange=choose
    assisted.disabled=coordinator?.online===false
    const actions=el('div','','remote-actions'),fields=el('div','','beam-setup-fields')
    const machineLabel=el('label','Machine','field'),browserLabel=el('label','Browser','field')
    machineLabel.append(machine)
    browserLabel.append(browser)
    fields.append(machineLabel,browserLabel)
    section.append(el('h2','Connect a browser profile'),fields,...(help.textContent?[help]:[]),actions)
    if(startSetup){assisted.classList.remove('btn');actions.append(assisted)}
    if(portal) section.append(el('p','For manual setup, open Remotes → Beams in the Luma app on '+(state.machine||'the coordinator')+'.','meta'))
    else{manual.className='soft';actions.append(manual)}
    return section
  }
  function renderList(state){
    if(JSON.stringify(state)===last) return
    if(listing.contains(document.activeElement) && document.activeElement.matches('input,select,textarea')) return
    last=JSON.stringify(state)
    const nodes=[]
    if(workflows){
      nodes.push(el('h2','Beam workflows'))
    }else{
      const browsers=el('div','','beam-card')
      browsers.append(el('h2','Browser profiles'))
      for(const entry of state.beams){
        const profile=el('div','','beam-profile')
        profile.append(el('strong',entry.name),el('span',entry.browser+(entry.connected?' · Connected':' · Disconnected')+(entry.default?' · Default':''),'meta'))
        if(entry.connected) profile.append(button('Disconnect',action('disconnect',{beam:entry.id})))
        if(!entry.default && entry.connected) profile.append(button('Set default',action('default',{beam:entry.id})))
        const revoke=button('Revoke connection',async event=>{
          const control=event.currentTarget
          if(await confirmed({title:'Revoke connection',intro:'Revoke '+entry.name+'? You can pair it again from the app.',action:'Revoke'}))
            void action('revoke',{beam:entry.id})({currentTarget:control})
        })
        profile.append(revoke)
        browsers.append(profile)
      }
      if(!state.beams.length) browsers.append(el('p','No browser profile connected.','meta'))
      if(embedded){
        if(!state.beams.length && state.browsers && !state.browsers.some(entry=>entry.supported))
          browsers.append(el('p','No compatible browser is installed on '+(state.machine||'the coordinator')+'.','meta'))
        if(state.beams.length && !state.tabs.length) browsers.append(el('p','No tab is attached to this chat.','meta'))
        browsers.append(link(path(portal,'beams'),state.beams.length?'Manage Beam connections':'Connect browser profile'))
      }
      else nodes.push(setupForm(state))
      if(embedded || state.beams.length) nodes.push(browsers)
      if(state.beams.some(entry=>entry.connected)) nodes.push(startForm(state))
      const tabs=el('section','','beam-card')
      tabs.append(el('h2','Active tabs'))
      if(!state.tabs.length) tabs.append(el('p',chat?'No Beam tab is attached to this chat.':'No active Beam tab.','meta'))
      for(const tab of state.tabs){
        const profile=state.beams.find(beam=>beam.id===tab.beam)
        const description=[profile?.name,tab.agent,tab.controller==='human'?'You’re in control':'Agent in control',
          tab.waiting.length?tab.waiting.length+' waiting for this tab':'',tab.windowWaiting.length?tab.windowWaiting.length+' waiting for the browser window':''].filter(Boolean).join(' · ')
        const row=el('div','','beam-profile')
        row.append(button(tab.title||tab.url||'Open Beam tab',()=>{current=tab.key;claim=null;void refresh(current)}),el('span',description,'meta'))
        if(openChat && !chat && tab.run) row.append(button('Open chat',()=>openChat(tab.chat,tab.run)))
        tabs.append(row)
      }
      if(state.tabs.length || !embedded && state.beams.length) nodes.push(tabs)
    }
    const saved=state.workflows.filter(workflow=>!deleted.has(workflow.id))
    if(workflows || saved.length){
      const section=el('section','','beam-card')
      if(!workflows) section.append(el('h2','Beam workflows'))
      if(!saved.length) section.append(el('p','Record a workflow from an active Beam tab.','meta'),link(path(portal,'beams'),'Open Beams'))
      for(const workflow of saved){
        const row=el('div','','beam-profile')
        row.append(el('strong',workflow.name),el('span','Revision '+workflow.revision,'meta'),
          button('Edit',action('workflow',{id:workflow.id},result=>editWorkflow(result.workflow))),
          button('Replay',action('replay',{id:workflow.id,chat:chat||crypto.randomUUID()},result=>{
            claim={id:workflow.id}
            finishReplay(result)
          })))
        row.append(button('Delete',event=>void remove(workflow,event.currentTarget)))
        if(reasons.has(workflow.id)) row.append(el('span',reasons.get(workflow.id),'meta'))
        section.append(row)
      }
      nodes.push(section)
    }
    listing.replaceChildren(...nodes)
  }
  let latestView
  function renderView(state){
    const {tab,view}=state
    if(JSON.stringify(state)===latestView) return
    if(viewer.contains(document.activeElement) && document.activeElement.matches('input,textarea')) return
    latestView=JSON.stringify(state)
    const top=el('div','','beam-profile')
    top.append(el('h2',view?.title||'Beam tab'),button('Close viewer',()=>{
      current=null;request++;latestView=undefined;viewer.replaceChildren()
    }))
    const actions=el('div','','beam-profile'),controls=el('div','','beam-profile')
    if(tab.controller==='agent') actions.append(button('Take over',action('takeover',{key:tab.key})))
    else actions.append(button('Hand back',action('handback',{key:tab.key})),
      button('Private step',action('private',{key:tab.key},()=>{if(claim) claim.private=true})))
    actions.append(button('Inspect page',action('inspect',{key:tab.key})))
    if(tab.controller==='human' && !tab.private){
      if(tab.recording) actions.append(button('Review recording',action('stopRecord',{key:tab.key},r=>editWorkflow(r.draft))))
      else actions.append(button('Record workflow',action('record',{key:tab.key})))
    }
    if(claim?.resume && tab.controller==='agent')
      actions.append(button(claim.uncertain?'Take the step as made':'Continue',event=>void resume(tab.key,event.currentTarget)))
    if(!tab.run || tab.controller==='human')
      actions.append(button('Release tab',action('release',{key:tab.key},()=>{current=null;viewer.replaceChildren()})))
    if(tab.private || view?.private) controls.append(el('p','Private step. Complete it in the browser, then hand back.','meta'))
    else if(view){
      if(view.pageText) controls.append(el('p',view.pageText,'beam-page-text'))
      for(const title of view.headings||[]) controls.append(el('p',title))
      if(tab.controller==='human') for(const item of view.controls||[]){
        if(item.op==='click') controls.append(button(item.label,action('click',{key:tab.key,ref:item.ref,revision:view.revision})))
        if(item.op==='fill'){
          const field=el('input'),label=el('label',item.label,'field')
          field.maxLength=180;label.append(field)
          controls.append(label,button('Enter search text',event=>void action('fill',{key:tab.key,ref:item.ref,revision:view.revision,value:field.value})(event)))
        }
      }
    }
    const note=el('p','For a visual preview, take over, open Luma Beam in the browser, then review and send a preview of the current tab. Previews expire after 18 seconds.','meta')
    if(tab.uncertain) controls.append(el('p','Input was not confirmed. Inspect the current page before continuing.','meta'))
    if(claim?.uncertain) controls.append(el('p','The click may have arrived.','meta'))
    if(frame) frame.removeAttribute('src')
    frame=undefined
    if(state.frame){
      frame=el('img','','beam-frame')
      frame.alt='Temporary preview shared from the active Beam tab'
      frame.src='data:image/jpeg;base64,'+state.frame
    }
    viewer.replaceChildren(top,actions,note,...(frame?[frame]:[]),controls)
  }
  async function refresh(key){
    if(stopped) return
    const id=++request
    loading=true
    let listed=false
    try{
      const state=await send({op:'list',...(chat?{chat}:{})})
      if(stopped || id!==request) return
      listed=true
      latest=state
      reachable=true
      panel?.check()
      renderList(state)
      if(key){
        const currentState=await send({op:'state',key})
        if(!stopped && id===request && key===current) renderView(currentState)
      }
    }catch(error){
      if(!stopped && id===request){
        tell(error.message)
        if(!listed){reachable=false;panel?.check()}
      }
      skeleton.remove()
    }finally{if(request===id) loading=false}
  }
  void refresh()
  return {stop}
}

export function beamDialog({send,context,portal=false,go}){
  const shell=remotesShell()
  const section=el('section','','cr-beams')
  section.id='chat-beams'
  section.hidden=true
  shell.body.append(section)
  let mounted,key,scope,target
  function leave(){
    mounted?.stop()
    mounted=undefined
    section.replaceChildren()
    section.hidden=true
  }
  function open(){
    if(!context()?.enabled) return
    const state=context()
    if(!shell.open('Layers3','Beams',leave)) return
    key=state.chat
    scope=state.scope
    target=state.target
    section.hidden=false
    if(target!=='mac'){
      const beams=button('Open Beams',()=>{shell.close();go?.('beams')})
      section.replaceChildren(el('p','Beam is available on your workspace’s coordinator Mac. Choose that Mac in chat to use Beam.'),beams)
      return
    }
    mounted=mountBeams(section,{send,portal,go,embedded:true,chat:key})
  }
  return {open,sync(){
    const state=context()
    if(shell.dialog.open && !section.hidden && (!state?.enabled || (state.chat!==key || state.scope!==scope || state.target!==target))) shell.close()
  }}
}

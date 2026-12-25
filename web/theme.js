// Shared by the dashboard, linked clients and portal. Resolve the theme
// before paint. A preference belongs to this browser, never a machine grant.
(() => {
  const system=matchMedia('(prefers-color-scheme: dark)')
  const paths={
    light:'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
    dark:'M20.6 14.2A9 9 0 0 1 9.8 3.4a9 9 0 1 0 10.8 10.8Z',
    system:'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm4 17h8m-4-3v3'
  }
  const choices=Object.keys(paths)
  const controls=new Set()
  const read=()=>{
    try{
      const stored=localStorage.getItem('appearance')
      if(choices.includes(stored)) return stored
    }catch{ /* Storage can be blocked in a private window. */ }
    return 'system'
  }
  let selection=read()
  function update(){
    const value=selection==='system'?(system.matches?'dark':'light'):selection
    document.documentElement.dataset.theme=value
    for(const meta of document.querySelectorAll('meta[name="theme-color"][media]')){
      const original=meta.dataset.scheme ||= meta.media
      meta.media=selection==='system'?original:original.includes(value)?'all':'not all'
    }
    for(const element of controls) element.reflect()
  }
  update()
  system.addEventListener('change',update)
  addEventListener('storage',event=>{
    if(event.key==='appearance'||event.key===null){selection=read();update()}
  })
  addEventListener('lumaTheme',()=>{selection=read();update()})
  class Appearance extends HTMLElement {
    connectedCallback(){
      if(!this.firstElementChild){
        const group=document.createElement('div')
        group.className='luma-palette'
        group.setAttribute('role','group')
        group.setAttribute('aria-label','Appearance')
        for(const key of choices){
          const button=document.createElement('button')
          const label=key[0].toUpperCase()+key.slice(1)
          button.type='button'
          button.title=key==='system'?'System · Follow this device':label
          button.setAttribute('aria-label',label)
          button.dataset.themeChoice=key
          button.innerHTML='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[key]+'"/></svg><span>'+label+'</span>'
          button.addEventListener('click',()=>{
            selection=key
            try{localStorage.setItem('appearance',key)}catch{ /* Apply for this page. */ }
            update()
          })
          group.append(button)
        }
        this.append(group)
      }
      controls.add(this)
      this.reflect()
    }
    disconnectedCallback(){controls.delete(this)}
    reflect(){
      for(const button of this.querySelectorAll('button[data-theme-choice]'))
        button.setAttribute('aria-pressed',String(button.dataset.themeChoice===selection))
    }
  }
  customElements.define('luma-appearance',Appearance)

  function dismissAppearance(event){
    const picker=document.querySelector('.header-appearance[open]')
    if(!picker) return
    if(event.type==='keydown'){
      if(event.key!=='Escape') return
      picker.open=false
      picker.querySelector('summary')?.focus()
    }else if(!picker.contains(event.target)) picker.open=false
    else if(event.type==='click' && event.target.closest('button[data-theme-choice]')){
      picker.open=false
      picker.querySelector('summary')?.focus()
    }
  }
  document.addEventListener('pointerdown',dismissAppearance)
  document.addEventListener('click',dismissAppearance)
  document.addEventListener('focusin',dismissAppearance)
  document.addEventListener('keydown',dismissAppearance)

  // showModal() and async updates can focus a field, link, or close button
  // after a tap. Keep focus and the dialog's return target intact.
  function keyboardFocus(){
    document.documentElement.removeAttribute('data-pointer-focus')
    document.activeElement?.removeAttribute('data-quiet-focus')
  }
  document.addEventListener('keydown',event=>{
    if(event.isComposing) return
    const {key,ctrlKey,metaKey,altKey,shiftKey}=event
    const editing=event.composedPath()[0]?.matches?.(':read-write')
    // Some web views interpret an unhandled Backspace as history navigation.
    // Keep dispatching the event to the canvas and terminal for their actions.
    if(key==='Backspace'){
      if(!editing && !ctrlKey && !metaKey && !altKey && !shiftKey) event.preventDefault()
      return
    }
    // Keep the current mode across Escape, app switching and text shortcuts.
    // Only keyboard navigation or activation should undo a pointer choice.
    const command=ctrlKey!==metaKey && !altKey && !shiftKey
    const alternate=altKey && shiftKey && !ctrlKey && !metaKey
    const home=event.code==='KeyH' && shiftKey && (alternate || !altKey && ctrlKey!==metaKey)
    const shortcut=!event.getModifierState('AltGraph') && (home ||
      (command || alternate) && /^(Digit[0-9]|Numpad[0-9]|Comma|Key[KL])$/.test(event.code) ||
      command && !editing && event.code==='KeyB') &&
      !document.querySelector('dialog[open]')
    if(shortcut || (key==='Tab' && !altKey && !ctrlKey && !metaKey) || key==='F6' ||
       !editing && /^(Enter| |Arrow|Home|End|Page)/.test(key)) keyboardFocus()
  },true)
  for(const type of ['lumaFocus','lumaHistory','lumaSidebar']) window.addEventListener(type,keyboardFocus)

  // Shared native dialog chrome. Keep form ownership, focus and cancel
  // handlers with the feature, including editors that can veto dismissal.
  function closeButton(button,label='Close'){
    if(!button.form) button.type='button'
    button.classList.add('luma-dismiss')
    button.setAttribute('aria-label',label)
    button.title=label
    button.innerHTML='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M6 18 18 6"/></svg>'
    return button
  }
  function header(dialog,title,{actions=[],dismiss,subtitle,icon}={}){
    const head=document.createElement('header'),name=document.createElement('div')
    head.className='luma-modal-head'
    name.className='luma-modal-title'
    const heading=document.createElement('h2')
    heading.textContent=title
    name.append(heading)
    if(subtitle) name.append(subtitle)
    if(icon) head.append(icon)
    const close=dismiss||document.createElement('button')
    if(!dismiss) close.onclick=()=>dialog.requestClose?dialog.requestClose():dialog.close()
    head.append(name,...actions,closeButton(close,close.getAttribute('aria-label')||'Close'))
    dialog.classList.add('luma-modal')
    dialog.prepend(head)
    return {head,name,close}
  }
  // Keep form ownership and existing close handlers, including method=dialog.
  function prepare(panel){
    panel.classList.add('luma-dialog')
    const head=panel.querySelector(':scope > :is(header,.modal-head,.dialog-head,.toolbar,.ar-chat-heading,.cr-header,.auto-bar,:scope > #modal > .modal-head,:scope > form > header')
    if(!head || head.classList.contains('luma-modal-head')) return
    const dismiss=[...head.querySelectorAll('button')].find(button=>
      button.dataset.do==='close' || /^Close(?:$| )/i.test(button.getAttribute('aria-label')||button.title||button.textContent.trim()))
    if(!dismiss) return
    head.classList.add('luma-modal-head')
    closeButton(dismiss,dismiss.getAttribute('aria-label')||dismiss.title||'Close')
  }
  // The one modal of Luma: a head, a body that alone scrolls, an issue line and a footer. Dialogs stack, and
  // closing one closes all that lie over it. Escape, the cross and a click outside ask leave, which may refuse.
  const stack=[]
  const make=(tag,name,text='')=>{const node=document.createElement(tag);node.className=name;node.textContent=text;return node}
  // The row that ends a drawn body: nothing but buttons and links that look like them.
  function lastRow(node){
    while((node=node.lastElementChild)&&!node.hidden){
      const all=[...node.children]
      if(node.matches('.row')&&all.length&&all.every(one=>one.matches('button,a.btn'))) return node
      if(!node.matches('div,form')) return null
    }
    return null
  }
  // A side action at the start, then Cancel, further actions, the danger, and the primary at the end.
  const cancels=node=>node.matches('[data-do=close]')||/^(Cancel|Back|Done)$/.test(node.textContent.trim())
  const rank=node=>node.matches('[data-side]')?0:cancels(node)?1:node.matches('.primary')?4:node.matches('.danger')?3:2
  function order(footer){
    const active=document.activeElement
    const ordered=[...footer.children].sort((a,b)=>rank(a)-rank(b))
    if(ordered.some((node,at)=>node!==footer.children[at])) footer.append(...ordered)
    // Moving a button takes the focus from it.
    if(active&&active!==document.activeElement&&footer.contains(active)) active.focus()
  }
  // What a drawn body marks with data-actions, or else ends with, stands in the footer. A redraw brings a new
  // row, and what came from the old one goes.
  function place(body,footer){
    lastRow(body)?.setAttribute('data-actions','')
    const active=document.activeElement
    for(const row of body.querySelectorAll('[data-actions]')){
      const found=[...row.children]
      if(!found.length) continue
      for(const old of [...footer.children]) if(old.row===row) old.remove()
      const form=row.closest('form')
      for(const node of found){
        node.row=row
        node.classList.add('luma-modal-action')
        if(form&&node.type==='submit') node.setAttribute('form',form.id||(form.id='luma-modal-form'))
        footer.append(node)
      }
    }
    for(const old of [...footer.children]) if(old.row&&!old.row.isConnected) old.remove()
    order(footer)
    // Moving a button takes the focus from it.
    if(active&&active!==document.activeElement&&footer.contains(active)) active.focus()
  }
  // host is a dialog of the page that scripts hold on to: the sheet takes its content over, and the next one replaces it.
  // free: it may be closed while its action still waits for an answer.
  function open({title,intro,size='medium',form=false,free=false,leave,from=document.activeElement,closed,host,icon,subtitle}={}){
    const held=host&&stack.find(one=>one.dialog===host),listening=host&&new AbortController()
    const dialog=host||make('dialog','luma-sheet'),dismiss=make('button','')
    const on=(type,run)=>dialog.addEventListener(type,run,listening?{signal:listening.signal}:undefined)
    if(held){from=held.from;held.off()}
    if(host){host.classList.add('luma-sheet');host.replaceChildren()}
    dialog.setAttribute('aria-label',title)
    dialog.setAttribute('data-size',size)
    const {name}=header(dialog,title,{dismiss,icon,subtitle})
    const heading=dialog.querySelector('h2'),frame=make(form?'form':'div','luma-modal-frame')
    const body=make('div','luma-modal-body'),issue=make('p','luma-modal-issue'),footer=make('footer','luma-modal-foot')
    heading.tabIndex=-1
    issue.setAttribute('role','alert')
    if(intro) body.append(make('p','luma-modal-intro',intro))
    frame.append(body,issue,footer)
    dialog.append(frame)
    // A page that hands its buttons over itself gets the same order. A question that destroys begins on Cancel.
    new MutationObserver(()=>{
      order(footer)
      const [first,second,...more]=[...footer.children].filter(node=>!node.hidden)
      if(second&&!more.length&&cancels(first)&&second.matches('.danger')&&document.activeElement===heading) first.focus()
    }).observe(footer,{childList:true})
    // What an on-screen keyboard leaves of the window, and how far a bottom sheet is lifted over it.
    const view=window.visualViewport
    const room=()=>{
      if(!view) return
      dialog.style.setProperty('--luma-modal-room',Math.round(view.height)+'px')
      dialog.style.setProperty('--luma-modal-lift',(Math.max(0,Math.round(window.innerHeight-view.height-view.offsetTop))||0)+'px')
    }
    let busy=false,asking=false
    const sheet={dialog,heading,name,body,footer,issue,from,off:()=>listening?.abort(),form:form?frame:null,get busy(){return busy},
      // For a body that a script draws: its actions go to the footer now, and again after every redraw.
      actions(){
        place(body,footer)
        new MutationObserver(()=>place(body,footer)).observe(body,{childList:true,subtree:true})
      },
      // One press is one run. What it throws stays in the dialog.
      act:run=>async(...given)=>{
        if(busy) return
        busy=true
        issue.textContent=''
        try{await run(...given)}catch(error){
          issue.textContent=String(error?.message||'').split('\n')[0].trim()||'That could not be done.'
        }finally{busy=false}
      },
      async leave(){
        if((busy&&!free)||asking||stack.at(-1)!==sheet) return
        asking=true
        try{if(leave&&await leave()===false) return}finally{asking=false}
        sheet.close()
      },
      close(){
        const at=stack.indexOf(sheet)
        if(at<0) return
        const gone=stack.splice(at).reverse()
        for(const one of gone) one.end()
        const top=stack.at(-1)
        top?.dialog.removeAttribute('data-under')
        const back=sheet.from
        if(top) (back?.isConnected&&top.dialog.contains(back)?back:top.heading).focus()
        else if(back?.isConnected) back.focus()
        for(const one of gone) one.closed?.()
      },
      closed,
      end(){
        for(const type of ['resize','scroll']) view?.removeEventListener(type,room)
        sheet.off()
        if(dialog.open) dialog.close()
        if(!host) dialog.remove()
      }
    }
    dismiss.onclick=()=>void sheet.leave()
    on('cancel',event=>{event.preventDefault();void sheet.leave()})
    // A page that closes its own dialog has put the focus where it wants it: a late close event leaves it there.
    // The event comes late: when the next sheet stands in the same dialog by then, it is not meant for that one.
    on('close',()=>{
      if(dialog.open) return
      if(host) sheet.from=null
      sheet.close()
    })
    on('keydown',event=>{
      if(event.key!=='Tab') return
      const stops=[...dialog.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex],[contenteditable="true"]')]
        .filter(node=>!node.disabled&&node.tabIndex!==-1&&!node.closest('[hidden]'))
      const [first,last]=event.shiftKey?[stops.at(-1),stops[0]]:[stops[0],stops.at(-1)]
      const at=document.activeElement
      if(!first||(at!==last&&dialog.contains(at)&&!(event.shiftKey&&at===heading))) return
      event.preventDefault()
      first.focus()
    })
    for(const type of ['resize','scroll']) view?.addEventListener(type,room)
    if(held) stack[stack.indexOf(held)]=sheet
    else{
      for(const under of stack) under.dialog.toggleAttribute('data-under',true)
      stack.push(sheet)
    }
    if(!host) document.body.append(dialog)
    if(!dialog.open) dialog.showModal()
    room()
    heading.focus()
    return sheet
  }
  // One question. True only after run has succeeded. fill draws into the body what an intro cannot say.
  function confirm({title,intro,action,cancel:later='Cancel',danger=false,run,fill,from}){
    return new Promise(done=>{
      let answer=false
      const sheet=open({title,intro,from,size:'small',free:true,closed:()=>done(answer)})
      const press=(label,kind,click)=>{
        const node=make('button',('luma-modal-action '+kind).trim(),label)
        node.type='button'
        node.onclick=click
        return node
      }
      const cancel=press(later,'',()=>void sheet.leave())
      const go=press(action,danger?'danger':'primary',sheet.act(async()=>{
        await run?.(sheet)
        answer=true
        sheet.close()
      }))
      sheet.footer.append(cancel,go)
      const ready=()=>stack.includes(sheet)&&cancel.focus()
      const drawn=fill?.(sheet)
      if(drawn?.then) void sheet.act(()=>drawn)().then(ready)
      else ready()
    })
  }
  // What names an element that a shell is given to show: its label, or the heading it starts with, which the head takes over.
  function titleOf(element){
    const label=element.getAttribute('aria-label'),first=element.firstElementChild
    if(label||!first?.matches('h2')) return label||'Luma'
    first.remove()
    return first.textContent
  }
  window.LumaModal=Object.freeze({prepare,open,confirm,titleOf})
  document.addEventListener('beforetoggle',event=>{
    if(event.newState==='open' && event.target instanceof HTMLDialogElement) prepare(event.target)
  },true)
  if(!('onbeforetoggle' in HTMLDialogElement.prototype)){
    new MutationObserver(records=>{
      for(const {target} of records) if(target instanceof HTMLDialogElement && target.open) prepare(target)
    }).observe(document,{subtree:true,attributeFilter:['open']})
  }

  // All surfaces load this script before their dialogs (including dynamically
  // created ones). Dialog backgrounds and padding share the same event target.
  // Decide on click, after both pointer events, so the tap can't reach a control
  // behind the dialog or dismiss it while selecting text or dragging a scroll bar.
  function backdrop({target,clientX:x,clientY:y}){
    if(target.matches?.('.veil')) return target
    if(!target.matches?.('dialog[open],#live-assist.expanded')) return
    const box=target.getBoundingClientRect()
    if(x<box.left || x>=box.right || y<box.top || y>=box.bottom) return target
  }
  let press
  document.addEventListener('pointerdown',event=>{
    if(event.isPrimary && event.button===0) document.documentElement.toggleAttribute('data-pointer-focus',true)
    const panel=event.isPrimary && event.button===0 && backdrop(event)
    press=panel?{panel,id:event.pointerId,x:event.clientX,y:event.clientY}:null
  },true)
  document.addEventListener('pointerup',event=>{
    if(!press) return
    if(press.id!==event.pointerId || backdrop(event)!==press.panel ||
       Math.hypot(event.clientX-press.x,event.clientY-press.y)>12) press=null
    else press.released=true
  },true)
  document.addEventListener('pointercancel',()=>{press=null},true)
  document.addEventListener('click',event=>{
    const gesture=press
    press=null
    if(!event.detail){
      if(event.isTrusted) keyboardFocus()
      return
    }
    const panel=backdrop(event)
    if(!panel) return
    const dismiss=gesture?.released && gesture.panel===panel && !event.defaultPrevented
    if(dismiss && panel.matches('.veil')) return // Use the drawer's existing navigation handler.
    event.preventDefault()
    event.stopImmediatePropagation()
    if(!dismiss) return
    if(panel.id==='live-assist'){
      panel.querySelector('[data-do="assist-zoom"]')?.click()
      return
    }
    // Use the same cancel/close lifecycle as Escape. Busy forms can veto it
    // and draft editors can ask whether to save changes.
    if(panel.requestClose) panel.requestClose()
    else if(panel.dispatchEvent(new Event('cancel',{cancelable:true})) && panel.open) panel.close()
  },true)
})()

// Keep the select itself in the form. Use one transient top-layer list for
// pointer and keyboard input. Leave forced colors and explicitly native
// controls to the system.
;(()=>{
  if(!HTMLElement.prototype.showPopover) return
  let active
  function open(event){
    const field=event.target
    if(!event.isTrusted || event.defaultPrevented || !(field instanceof HTMLSelectElement) ||
        field.matches(':disabled') || !field.length) return
    const style=getComputedStyle(field).getPropertyValue('--luma-field').trim()
    const machine=style==='machine'
    if(!machine && style!=='picker') return
    const keys=event.type==='keydown'
    if(keys){
      if(event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey ||
          !(['Enter',' ','F4'].includes(event.key) || (event.altKey && event.key==='ArrowDown'))) return
    }else if(event.button!==0 || event.ctrlKey ||
        (event.type==='pointerdown'?event.pointerType==='mouse':event.sourceCapabilities?.firesTouchEvents)) return
    event.preventDefault()
    event.stopPropagation()
    if(active?.field===field) return active.close()
    active?.close()
    field.focus({preventScroll:true})
    if(!field.isConnected || field.matches(':disabled')) return
    // Avoid inheriting dialog layout rules for generic child divs (e.g. action rows).
    const menu=document.createElement('luma-dropdown')
    menu.id='luma-dropdown'
    menu.className=menu.id
    menu.popover='manual'
    menu.setAttribute('role','listbox')
    menu.tabIndex=-1
    const label=field.getAttribute('aria-labelledby')
    if(label) menu.setAttribute('aria-labelledby',label)
    else menu.setAttribute('aria-label',field.getAttribute('aria-label') ||
      field.labels[0]?.innerText.trim() || field.title || 'Choose an option')
    const choices=[]
    const glyph=machine && field.closest('label')?.querySelector('svg')
    let current,group,query='',last=0
    if(machine){
      const heading=document.createElement('div')
      heading.textContent='Run on'
      heading.className='group-name'
      heading.setAttribute('aria-hidden','true')
      menu.append(heading)
    }
    for(const option of field.options){
      if(option.hidden || option.parentElement.hidden) continue
      if(option.parentElement!==group){
        group=option.parentElement
        if(group instanceof HTMLOptGroupElement){
          const heading=document.createElement('div')
          heading.textContent=group.label
          heading.className='group-name'
          menu.append(heading)
        }
      }
      const row=document.createElement('div'),name=document.createElement('bdi')
      name.textContent=option.label
      row.id=menu.id+'-'+option.index
      row.setAttribute('role','option')
      row.setAttribute('aria-selected',String(option.selected))
      if(glyph) row.append(glyph.cloneNode(true))
      row.append(name)
      menu.append(row)
      if(option.matches(':disabled')) row.setAttribute('aria-disabled','true')
      else{
        const item={option,row,index:choices.length}
        choices.push(item)
        if(option.selected) current=item
        row.onpointermove=()=>highlight(item,false)
        row.onclick=e=>{if(e.isTrusted) select(item)}
      }
    }
    if(!menu.childElementCount) return
    const events=new AbortController(),{signal}=events
    const previous=field.getAttribute('aria-controls')
    const observer=new MutationObserver(changes=>{
      if(!field.isConnected || !field.getClientRects().length || field.matches(':disabled') ||
          field.closest('[inert]') || changes.some(change=>field.contains(change.target))) close()
    })
    function close(restore=false){
      if(signal.aborted) return
      events.abort()
      observer.disconnect()
      active=null
      menu.remove()
      field.removeAttribute('aria-expanded')
      if(previous) field.setAttribute('aria-controls',previous)
      else field.removeAttribute('aria-controls')
      if(restore && field.isConnected) field.focus({preventScroll:true})
    }
    function select(item){
      const changed=!item.option.selected
      close(true)
      if(!changed || !field.isConnected || field.matches(':disabled') || !field.contains(item.option) ||
          item.option.matches(':disabled') || item.option.hidden) return
      field.selectedIndex=item.option.index
      field.dispatchEvent(new Event('input',{bubbles:true}))
      field.dispatchEvent(new Event('change',{bubbles:true}))
    }
    function highlight(item,scroll=true){
      if(!item) return
      menu.classList.toggle('keyboard',scroll)
      if(!scroll && item===current) return
      current?.row.classList.remove('current')
      current=item
      current.row.classList.add('current')
      menu.setAttribute('aria-activedescendant',current.row.id)
      if(scroll) current.row.scrollIntoView({block:'nearest'})
    }
    function navigate(e){
      if(e.key==='Tab') return close(true)
      if(e.ctrlKey || e.metaKey || e.isComposing) return
      e.stopPropagation()
      e.preventDefault()
      if(e.key==='Escape' || (e.altKey && e.key==='ArrowUp')) return close(true)
      if(!current) return
      if(e.key==='Enter' || e.key===' ') return select(current)
      const end=choices.length-1,n=current.index
      const index={Home:0,End:end,ArrowUp:n-1,ArrowDown:n+1,PageUp:n-6,PageDown:n+6}[e.key]
      if(Number.isInteger(index)) return highlight(choices[Math.max(0,Math.min(index,end))])
      if(e.key.length!==1 || e.altKey) return
      const letter=e.key.toLocaleLowerCase()
      query=e.timeStamp-last>650 || query===letter?letter:query+letter
      last=e.timeStamp
      for(let i=1;i<=choices.length;i++){
        const item=choices[(n+i)%choices.length]
        if(item.option.label.toLocaleLowerCase().startsWith(query)) return highlight(item)
      }
    }
    const viewport=window.visualViewport,margin=12
    function place(){
      const bounds=field.getBoundingClientRect()
      if(!bounds.width) return close()
      const x=viewport?.offsetLeft||0,y=viewport?.offsetTop||0
      const w=viewport?.width||innerWidth,h=viewport?.height||innerHeight
      const above=bounds.top-y-margin-6,below=y+h-bounds.bottom-margin-6
      const width=Math.min(w-2*margin,Math.max(machine?246:210,bounds.width))
      menu.style.width=width+'px'
      const needed=Math.min(330,menu.scrollHeight+2)
      const up=machine?above>=needed || above>=below:below<needed && above>below
      menu.style.maxHeight=Math.max(44,Math.min(330,up?above:below))+'px'
      menu.style.left=Math.max(x+margin,Math.min(bounds.left,x+w-width-margin))+'px'
      menu.style.top=Math.max(y+margin,Math.min(up?bounds.top-menu.offsetHeight-6:bounds.bottom+6,y+h-menu.offsetHeight-margin))+'px'
      if(menu.classList.contains('keyboard')) current?.row.scrollIntoView({block:'nearest'})
    }
    // Keep the list inside its panel for outside-click and focus handling.
    const host=field.closest('dialog[open],#la-panel,#account-panel,#live-assist')||document.body
    host.append(menu)
    menu.showPopover()
    place()
    if(signal.aborted) return
    field.setAttribute('aria-controls',menu.id)
    field.setAttribute('aria-expanded','true')
    active={field,close}
    menu.focus({preventScroll:true})
    highlight(current||choices[0])
    menu.classList.toggle('keyboard',keys)
    menu.addEventListener('keydown',navigate,{signal})
    for(const type of ['pointerdown','focusin']) document.addEventListener(type,e=>{
      if(!menu.contains(e.target) && e.target!==field) close()
    },{capture:true,signal})
    document.addEventListener('scroll',e=>{
      if(e.target.contains(field)) machine?place():close()
    },{capture:true,signal})
    for(const type of ['pagehide','blur']) addEventListener(type,()=>close(),{signal})
    const resize=new ResizeObserver(place)
    resize.observe(field)
    if(host!==document.body) resize.observe(host)
    signal.addEventListener('abort',()=>resize.disconnect(),{once:true})
    window.addEventListener('resize',place,{signal})
    for(const type of ['resize','scroll']) viewport?.addEventListener(type,place,{signal})
    field.addEventListener('change',()=>close(),{signal})
    observer.observe(field,{childList:true,characterData:true,subtree:true,attributes:true,
      attributeFilter:['label','value','disabled','selected','hidden']})
    for(let node=field.parentElement;node;node=node.parentElement)
      observer.observe(node,{childList:true,attributes:true,attributeFilter:['hidden','inert','open']})
  }
  // A caption still names and focuses its field. Opening belongs to the
  // select itself, including when the select is nested inside its label.
  document.addEventListener('click',event=>{
    if(!event.isTrusted || event.defaultPrevented) return
    const label=event.target.closest?.('label')
    const field=label?.control
    if(event.target===active?.field){event.preventDefault();return}
    if(!(field instanceof HTMLSelectElement) || event.target===field || field.matches(':disabled') ||
       event.target.closest('a,button') || label.matches('.picker,.la-machine')) return
    if(!['picker','machine'].includes(getComputedStyle(field).getPropertyValue('--luma-field').trim())) return
    event.preventDefault()
    field.focus({preventScroll:true})
  },true)
  document.addEventListener('pointerdown',open,true)
  document.addEventListener('mousedown',open,true)
  document.addEventListener('keydown',open,true)
})()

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
    if(!event.detail) return // Keyboard and assistive activation of the sidebar close button.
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

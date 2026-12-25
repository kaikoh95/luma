import {universeName} from './universe-client.js'
export {universeClient,universeHttp,universeRelay} from './universe-client.js'
import {universeId} from './universe-crypto.js'
import {loadingShell} from './loading-shell.js'
import {addIcon,button,control,el,universeSettings} from './universe-settings.js'

// The page of one graph. given is an OPENED of Contract 5.21, tools the map and the dialogs it is drawn with.
// picker is the strip of Universes and below what stands under the map: both are the list's (web/universe-list.js).
function universeView(host,given,{universe,mode='edit',entry,SHELL,tools,picker,below,onCreate,onDraw,onDelete,onDisconnect}){
  let {client}=given
  const {runtime,recordingKey,identity,devices=()=>[],deviceScope=()=>'',references=()=>[],mentionReferences,classify,destination}=given
  const navigate=id=>show(id)
  const storage=client
  let selected
  const css='/universe.css'
  if(!document.querySelector('link[data-universe-css]'))
    document.head.append(el('link','',{rel:'stylesheet',href:css,'data-universe-css':''}))
  if(!document.querySelector('link[href="/universe-dialog.css"]'))
    document.head.append(el('link','',{rel:'stylesheet',href:'/universe-dialog.css'}))
  if(!document.querySelector('link[href="/note-editor.css"]'))
    document.head.append(el('link','',{rel:'stylesheet',href:'/note-editor.css'}))
  const root=el('section','',{class:'universe-page'})
  const header=el('div','',{class:'library-head'})
  const status=el('p','',{role:'status'})
  if(!document.getElementById('constellation-css'))
    document.head.append(el('link','',{id:'constellation-css',rel:'stylesheet',href:'/constellation.css'}))

  const main=el('div'),toolbar=el('div','',{class:'universe-tools'})
  const nameplate=el('strong','',{class:'universe-name'})
  const surface=el('section','',{class:'universe-surface cs-map','aria-label':'Universe'})
  const controls=el('div','',{class:'universe-control-group'})
  const palette=el('div','',{class:'universe-palette'})
  palette.hidden=true
  const add=button('Add node',()=>togglePalette(palette.hidden)),preferences=button('Settings',()=>settings())
  function togglePalette(open){
    palette.hidden=!open
    add.setAttribute('aria-expanded',String(open))
    if(!open) return
    function option(label,icon,run){
      const item=button(label,()=>{togglePalette(false);run()})
      addIcon(item,icon)
      return item
    }
    palette.replaceChildren(option('Add entry','Plus',()=>fresh.open('new-entry',undefined,add)),
      option('Add theme','Sparkles',()=>fresh.open('new-theme',undefined,add)))
    const machines=availableMachines()
    if(machines.length){
      palette.append(el('strong','Linked machines'))
      for(const device of machines) palette.append(option(device.name,'Laptop',()=>{
        const key='machine:'+device.id
        if(graph.layout?.[key] || graph.entries.some(e=>e.machine===device.id)) editMachine(device.id)
        else void place(key)
      }))
    }
  }
  function availableMachines(){
    return graph.machines.filter(m=>!m.former && (!graph.members || graph.members.includes(m.id)))
  }
  add.className='universe-primary'
  preferences.className='universe-secondary'
  addIcon(add,'Plus')
  addIcon(preferences,'SlidersHorizontal')
  root.append(header,status,main)
  if(picker) main.before(picker)
  if(below) root.append(below)
  host.replaceChildren(root)
  let graph,pending,dialog,opened,revision=0,disposed=false,needsSync=false,checkedSync=false
  async function syncCoordinator(){
    if(disposed || !runtime?.enroll || checkedSync) return
    checkedSync=true
    try{
      const {expires,paused}=await runtime.status()
      if(!disposed && client.unlocked() && !paused && !(expires>Date.now()+60000)) await runtime.enroll(true)
    }catch(err){
      if(!disposed && client.unlocked()) status.textContent='Could not sync Universe to this machine. '+plain(err)
    }
  }
  function resumeSync(){
    if(needsSync && !disposed) void load().catch(error)
  }
  if(runtime?.link) window.addEventListener('focus',resumeSync)
  // Luma's own refusals are sentences for a person. A fault of the program or of the browser is not.
  const plain=err=>err?.name==='Error' && err.message || 'Something went wrong. Try again.'
  const error=err=>{if(!disposed) status.textContent=plain(err)}
  const perform=run=>async(...args)=>{
    if(pending) return
    pending=true
    status.textContent=''
    try{await run(...args)}catch(err){error(err)}
    finally{pending=false}
  }
  // What the settings and the other sheets share with this page (web/universe-settings.js).
  const page={navigate,runtime,devices,load,availableMachines,mode,SHELL,
    review:id=>fresh.open('proposal',id,add),addEntry:id=>fresh.open('new-entry',id,add),
    get graph(){return graph},get client(){return client},get dialog(){return dialog},set dialog(value){dialog=value},
    remove:onDelete,disconnect:onDisconnect,
    get disposed(){return disposed}}
  const {close,settings,proposal,editMachine}=universeSettings(page)
  const say=text=>{status.textContent=text}
  const changed=()=>void load().catch(error)
  const fresh=tools.dialogs({SHELL,opened:given,universe,mode,say,changed,closed:()=>{opened=undefined}})
  let drawing,parked=false
  // The question of the map. true: Continue.
  const ask=text=>{
    close()
    return window.LumaModal.confirm({title:text,action:'Continue',fill:sheet=>{dialog=sheet}})
  }
  function reveal(id){fresh.open('entry',id,document.activeElement)}
  function openItem(kind,id){
    if(kind==='entry') return navigate(id)
    return fresh.open(kind,id,document.activeElement)
  }
  async function place(key){
    try{
      await client.change(data=>{
        data.layout??={}
        data.layout[key]=[0,0]
      })
      changed()
    }catch(err){error(err)}
  }
  function updateTitle(){
    header.replaceChildren(el('h1','Universes',{id:'universes-title'}))
    if(!onCreate) return
    const create=button('Create Universe',()=>onCreate(create))
    create.className='universe-secondary'
    addIcon(create,'Plus')
    header.append(create)
  }
  let drawnControls
  // Today's toolbar: the line tools stand before Settings, the view controls at the end.
  function stand(view,lineTools){
    drawnControls?.remove()
    drawnControls=view
    toolbar.append(view)
    if(lineTools && lineTools.parentNode!==controls) controls.insertBefore(lineTools,preferences)
  }
  function paint(){
    if(!graph || parked) return
    updateTitle()
    const name=graph.name||'My Universe'
    const code=selected?.slice(0,8)||identity
    nameplate.textContent=name+(code?' · '+code:'')
    nameplate.hidden=!!picker && !picker.hidden
    onDraw?.(graph)
    if(!toolbar.parentNode){
      if(mode!=='view') controls.append(add,preferences)
      togglePalette(false)
      preferences.className='universe-secondary'
      toolbar.append(nameplate,controls)
      surface.append(toolbar,palette)
    }
    if(!drawing){
      const mapHost=el('div')
      surface.append(mapHost)
      drawing=tools.map({host:mapHost,client,universe,mode,devices,open:openItem,say,ask,changed,stand})
    }
    drawing.draw(graph)
    if(picker && surface.firstChild!==picker) surface.prepend(picker)
    const content=[surface]
    if(graph.proposals.length){
      const proposals=el('section','',{class:'universe-proposals'})
      proposals.append(el('h2','Learning proposals'))
      for(const row of graph.proposals) proposals.append(button(row.title,()=>proposal(row)))
      content.push(proposals)
    }
    if(main.firstChild!==surface) main.replaceChildren(...content)
    else{
      while(surface.nextSibling) surface.nextSibling.remove()
      main.append(...content.slice(1))
    }
  }
  async function load(){
    const current=++revision
    if(disposed) return
    needsSync=false
    close()
    graph=undefined
    updateTitle()
    main.replaceChildren()
    if(!client.unlocked()) loadingShell(main,{label:'Loading Universe',kind:'map'})
    if(!client.unlocked() && runtime?.unlock){
      try{await client.unlockWithDataKey(runtime.unlock)}catch(error){if(runtime.local) throw error}
      if(disposed || current!==revision) return
    }
    if(!client.unlocked()){
      let exists
      try{({exists}=await client.status())}
      catch(err){
        if(!runtime?.link){
          if(!disposed && current===revision) main.replaceChildren()
          throw err
        }
        if(!disposed && current===revision){
          needsSync=true
          const card=el('section','',{class:'universe-setup'})
          card.append(el('h2','Connect the linked Universe'),
            el('p','Open Universes in your linked workspace. Once you unlock your Universe, it syncs to this paired computer.'),
            el('a','Open linked workspace',{class:'primary universe-setup-action',href:runtime.link,rel:'noopener noreferrer',target:'_blank','data-universe-portal':''}))
          main.replaceChildren(card)
        }
        return
      }
      if(disposed || current!==revision) return
      if(!exists){
        main.replaceChildren(el('p','Connect your coordinator to see your Universes.',{class:'universe-setup'}))
        return
      }
      const card=el('section','',{class:'universe-setup'})
      const recovery=el('input','',{type:'password',autocomplete:'off','aria-label':'Universe recovery key',spellcheck:'false'})
      recovery.maxLength=43
      const unlock=button('Unlock',perform(async()=>{await client.unlock(recovery.value.trim());await load()}))
      recovery.onkeydown=event=>{if(event.key==='Enter') unlock.click()}
      card.append(el('h2','Unlock Universe'),control('Recovery key',recovery),unlock)
      main.replaceChildren(card)
      return
    }
    if(disposed || current!==revision) return
    let contents=await storage.snapshot()
    const all=[contents,...(contents.universes||[])]
    const chosen=all.find(space=>space.id===universe)||contents
    selected=chosen.id
    client=selected?storage.scoped(selected):storage
    contents=chosen
    if(disposed || current!==revision) return
    const known=devices(),scope=deviceScope()
    if(mode!=='view' && scope && known.length){
      const next=known.filter(row=>!contents.members || contents.members.includes(row.id)).map(row=>({id:row.id,name:universeName(row.name),platform:row.platform,former:false,scope}))
      const merge=rows=>rows.map(row=>next.find(d=>d.id===row.id)||(row.scope===scope?{...row,former:true}:row))
        .concat(next.filter(row=>!rows.some(d=>d.id===row.id)))
      const fresh=merge(contents.machines)
      if(JSON.stringify(fresh)!==JSON.stringify(contents.machines)){
        await client.change(data=>{data.machines=merge(data.machines)})
        contents=await client.snapshot()
        if(disposed || current!==revision) return
      }
    }
    graph=contents
    paint()
    void syncCoordinator()
    if(opened && !parked) reveal(opened)
    if(mode!=='view' && graph.garbage.length) void client.clean().catch(()=>{})
  }
  if(entry) opened=entry
  void load().catch(error)
  function show(id){
    opened=id
    if(!graph) return
    if(id && universeId.test(id) && !graph.entries.some(row=>row.id===id)) void load().catch(error)
    else if(id) reveal(id)
    else{
      close()
      void fresh.close()
    }
  }
  // A parked page keeps its graph and its open entry, and holds no listener until update brings it back.
  function park(){
    if(parked || disposed) return
    const keep=opened
    close()
    void fresh.close()
    opened=keep
    parked=true
    window.removeEventListener('focus',resumeSync)
  }
  function update(){
    if(!parked || disposed) return
    parked=false
    if(runtime?.link) window.addEventListener('focus',resumeSync)
    if(!graph) return void load().catch(error)
    paint()
    if(opened) reveal(opened)
  }
  function dispose(){
    disposed=true;revision++;drawing?.dispose();fresh.dispose();window.removeEventListener('focus',resumeSync);close();host.replaceChildren()
  }
  return {show,dispose,update,park,dirty:()=>!!dialog?.touched || !!fresh.dirty()}
}

// The list of Contract 5.21 opens one Universe of a graph that was opened by View or Edit.
export function mountUniverse(host,{opened,...options}){
  const view=universeView(host,opened,options)
  return {update:view.update,park:view.park,dispose:view.dispose,dirty:view.dirty}
}

import {universeMap} from '/universe-map.js'
import {universeName} from './universe-client.js'
export {universeClient,universeHttp,universeRelay} from './universe-client.js'
import {universeId} from './universe-crypto.js'
import {addIcon,button,control,el,universeForms} from './universe-forms.js'
import {universeSettings} from './universe-settings.js'

// The page of one graph. given is an OPENED of Contract 5.21. universePage hands in what today's shells give it,
// mountUniverse what the list gives it: mounted, with the Universe, the mode and the entry it opens on.
function universeView(host,given,{link,navigate,spaces,universe,mode='edit',entry,SHELL,tools,onClose,mounted=false}){
  let {client}=given
  const {runtime,recordingKey,identity,devices=()=>[],deviceScope=()=>'',references=()=>[],mentionReferences,discover,classify,destination}=given
  if(mounted){
    navigate=id=>show(id)
    link=id=>'#'+id
  }
  const storage=client
  let selected,primaryName,requested=new URLSearchParams(location.search).get('space')
  const picker=el('div','',{class:'universe-origins',role:'group','aria-label':'Active Universe'})
  picker.hidden=mounted
  const css='/universe.css'
  if(!document.querySelector('link[data-universe-css]'))
    document.head.append(el('link','',{rel:'stylesheet',href:css,'data-universe-css':''}))
  if(!document.querySelector('link[href="/note-editor.css"]'))
    document.head.append(el('link','',{rel:'stylesheet',href:'/note-editor.css'}))
  const root=el('section','',{class:'universe-page'})
  const header=el('div','',{class:'library-head'})
  const status=el('p','',{role:'status'})
  const switcher=el('div','',{class:'universe-switch cs-map',role:'group','aria-label':'Available Universes'})
  if(!document.getElementById('constellation-css'))
    document.head.append(el('link','',{id:'constellation-css',rel:'stylesheet',href:'/constellation.css'}))
  if(spaces){
    for(const [key,title] of [['local',spaces.localLabel||'This computer'],['linked','Linked workspace']]){
      const item=button(title,()=>spaces.open(key))
      item.setAttribute('aria-pressed',String(spaces.active===key))
      item.prepend(el('span','',{class:'universe-sun','aria-hidden':'true'}))
      item.append(el('small',spaces[key]))
      switcher.append(item)
    }
  }

  const main=el('div'),toolbar=el('div','',{class:'universe-tools'})
  const activeName='Universe'
  const nameplate=el('strong','',{class:'universe-name'})
  const surface=el('section','',{class:'universe-surface cs-map','aria-label':spaces?
    activeName+' Universe · '+spaces[spaces.active]:'Universe'})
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
    palette.replaceChildren(option('Add entry','Plus',()=>edit()),option('Add theme','Sparkles',()=>themeEditor()))
    const machines=availableMachines()
    if(machines.length){
      palette.append(el('strong','Linked machines'))
      for(const device of machines) palette.append(option(device.name,'Laptop',()=>{
        const key='machine:'+device.id
        if(graph.layout?.[key] || graph.entries.some(e=>e.machine===device.id)) editMachine(device.id)
        else change(data=>{data.layout[key]=[0,0]})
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
  root.append(header)
  if(spaces) root.append(switcher)
  root.append(status,main)
  host.replaceChildren(root)
  let graph,map,pending,dialog,opened,revision=0,disposed=false,needsSync=false,checkedSync=false
  async function syncCoordinator(){
    if(disposed || !runtime?.enroll || checkedSync) return
    checkedSync=true
    try{
      const {expires,paused}=await runtime.status()
      if(!disposed && client.unlocked() && !paused && !(expires>Date.now()+60000)) await runtime.enroll(true)
    }catch(err){
      if(!disposed && client.unlocked()) status.textContent='Could not sync Universe to this machine. '+err.message
    }
  }
  function resumeSync(){
    if(needsSync && !disposed) void load().catch(error)
  }
  if(runtime?.link) window.addEventListener('focus',resumeSync)
  const error=err=>{if(!disposed) status.textContent=err.message}
  const perform=run=>async(...args)=>{
    if(pending) return
    pending=true
    status.textContent=''
    try{await run(...args)}catch(err){error(err)}
    finally{pending=false}
  }
  // What the dialogs and the settings share with this page (web/universe-forms.js, web/universe-settings.js).
  const page={root,status,storage,host,navigate,link,runtime,recordingKey,spaces,identity,devices,deviceScope,references,
    mentionReferences,discover,classify,destination,mode,SHELL,load,change,perform,availableMachines,
    get graph(){return graph},get client(){return client},get dialog(){return dialog},set dialog(value){dialog=value},
    get selected(){return selected},set selected(value){selected=value},get opened(){return opened},
    set opened(value){opened=value},get disposed(){return disposed}}
  const forms=universeForms(page)
  const {close,modal,action,edit,themeEditor,editMachine,editEdge,detail,createSpace}=forms
  const {settings,proposal}=universeSettings(page,forms)
  // tools of Contract 5.21: the new dialogs and the new map, each in the place of today's where it was handed in.
  const say=text=>{status.textContent=text}
  const changed=()=>void load().catch(error)
  const fresh=tools?.dialogs?.({SHELL,opened:given,universe,mode,say,changed,closed:()=>{opened=undefined}})
  let drawing,parked=false
  const ask=text=>new Promise(done=>{
    const sheet=modal(text,()=>done(false))
    sheet.append(button('Continue',()=>{done(true);close()}))
  })
  function reveal(id){
    if(fresh) fresh.open('entry',id,document.activeElement)
    else detail(id)
  }
  function openItem(kind,id){
    if(kind==='entry') return navigate(id)
    if(fresh) return fresh.open(kind,id,document.activeElement)
    if(mode==='view') return
    if(kind==='theme') themeEditor(graph.themes.find(row=>row.id===id))
    else if(kind==='line') editEdge(graph.edges.find(row=>row.id===id))
    else if(kind==='new-entry') edit()
    else if(kind==='new-theme') themeEditor()
  }
  function updateTitle(){
    if(mounted){
      header.replaceChildren()
      if(onClose){
        const back=button('Back to Universes',()=>onClose())
        back.className='universe-secondary'
        header.append(back)
      }
      return
    }
    header.replaceChildren(el('h1','Universes',{id:'universes-title'}))
    if(runtime?.local && graph){
      const create=button('Create Universe',createSpace)
      create.className='universe-secondary'
      addIcon(create,'Plus')
      header.append(create)
    }
  }
  const history={back:[],forward:[],go:step=>moveHistory(step)}
  const capture=data=>({edges:data.edges||[],sizes:data.sizes||{},layout:data.layout||{},groups:data.entries.map(e=>[e.id,e.themes])})
  function applyMap(data,state){
    data.edges=state.edges
    data.sizes=state.sizes
    data.layout=state.layout
    const groups=new Map(state.groups)
    for(const entry of data.entries) entry.themes=groups.get(entry.id)||entry.themes
  }
  function moveHistory(step){
    const [from,to]=step<0?[history.back,history.forward]:[history.forward,history.back]
    if(!from.length) return
    const state=from.pop()
    to.push(capture(graph))
    change(data=>applyMap(data,state),false)
  }
  // Fold rapid moves into the pending read. Once encryption starts, later
  // moves use the client's serial queue and compare against that saved map.
  let batch,lastSave,saveGroup={}
  function saveMap(before,after){
    map.board.setAttribute('aria-busy','true')
    if(status.textContent.startsWith('Could not save the map.')) status.textContent=''
    if(batch){
      batch.after=after
      return
    }
    const current=revision,target=client,group=saveGroup
    const job=batch={after}
    const save=target.change(data=>{
      if(group.failed) throw Error('An earlier move failed.')
      if(batch===job) batch=null
      const knownThemes=new Set(data.themes.map(t=>t.id))
      if(JSON.stringify(capture(before))!==JSON.stringify(capture(data)) ||
        before.themes.some(t=>!knownThemes.has(t.id)))
        throw Error('The map changed on another device.')
      applyMap(data,job.after)
    }).then(()=>{
      if(!disposed && current===revision && lastSave===save) map.board.setAttribute('aria-busy','false')
    }).catch(async err=>{
      group.failed=true
      if(batch===job) batch=null
      if(disposed || current!==revision) return
      // A rejected move invalidates later moves based on it. Reconcile with
      // storage, falling back to the last confirmed state when offline.
      saveGroup={}
      const recovery=++revision
      batch=null
      history.back=[]
      history.forward=[]
      graph=before
      paint()
      error(Error('Could not save the map. '+err.message))
      const latest=await target.snapshot().catch(()=>null)
      if(latest && !disposed && recovery===revision && graph===before){
        graph=latest
        paint()
      }
    })
    lastSave=save
  }
  function change(update,remember=true){
    if(mode==='view') return
    const before=graph
    // Run the drag callback while the original DOM geometry is still live.
    // Leave large note bodies and attachment metadata untouched.
    const next={...before,sizes:{...before.sizes},edges:structuredClone(before.edges||[]),layout:{...before.layout},
      entries:before.entries.map(entry=>({...entry}))}
    update(next)
    if(remember){
      history.back.push(capture(before))
      history.forward=[]
    }
    graph=next
    paint()
    saveMap(before,capture(next))
  }
  function paint(){
    if(!graph || parked) return
    updateTitle()
    const name=graph.name||(spaces?spaces.active==='local'?'Coordinator':'Account':'My Universe')
    const code=selected?.slice(0,8)||identity
    nameplate.textContent=name+(code?' · '+code:'')
    nameplate.hidden=runtime?.local && !picker.hidden
    if(spaces) switcher.querySelector('[aria-pressed=true]').childNodes[1].textContent=selected?primaryName:name
    if(!toolbar.parentNode){
      if(mode!=='view') controls.append(add,preferences)
      togglePalette(false)
      preferences.className='universe-secondary'
      if(runtime?.local && !mounted) surface.append(picker)
      toolbar.append(nameplate,controls)
      surface.append(toolbar,palette)
    }
    if(tools?.map){
      if(!drawing){
        const mapHost=el('div')
        surface.append(mapHost)
        drawing=tools.map({host:mapHost,client,universe,mode,devices,open:openItem,say,ask,changed})
      }
      drawing.draw(graph)
    }else{
    const view=map?.view()
    map?.tools.remove()
    map?.controls.remove()
    map?.dispose()
    map=undefined
    function node(title,id,design,special=false,kind){
      const route=()=>navigate(id)
      const target=special?button('',route):el('a','',{href:link(id)})
      if(!special) target.onclick=event=>{
        if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        route()
      }
      target.className='universe-node'
      target.dataset.design=design
      const glyph=el('span','',{class:'universe-glyph','aria-hidden':'true'})
      if(design==='sun') glyph.append(el('img','',{src:'/orb.png',alt:''}))
      target.append(glyph,el('span',title,{class:'universe-label'}))
      if(kind) target.append(el('small',kind,{class:'universe-kind','aria-hidden':'true'}))
      return target
    }
    // View: today's map gets nothing that writes. A drag ends where it began, because the graph is drawn anew.
    const read=mode==='view'?{editEdge(){},editTheme(){},create(){},duplicate(){},change:()=>paint(),history:{back:[],forward:[],go(){}}}:null
    map=universeMap({graph,node,editEdge,editMachine,editTheme:themeEditor,history,create:()=>edit(),
      change,duplicate:entry=>edit(undefined,undefined,entry),...read})
    if(!read) controls.insertBefore(map.tools,preferences)
    if(read) for(const grip of map.board.querySelectorAll('.universe-grip')) grip.remove()
    const board=map.board
    board.setAttribute('aria-busy','false')
    toolbar.append(map.controls)
    if(palette.nextSibling) palette.nextSibling.replaceWith(board)
    else surface.append(board)
    if(view) map.restore(view)
    }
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
    map?.tools.remove()
    map?.controls.remove()
    map?.dispose()
    map=undefined
    updateTitle()
    main.replaceChildren()
    if(!client.unlocked()) main.append(el('div','',{class:'luma-skeleton page-load',role:'status','aria-label':'Loading Universe'}))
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
      const unlock=action('Unlock',async()=>{await client.unlock(recovery.value.trim());await load()})
      recovery.onkeydown=event=>{if(event.key==='Enter') unlock.click()}
      card.append(el('h2','Unlock Universe'),control('Recovery key',recovery),unlock)
      main.replaceChildren(card)
      return
    }
    if(lastSave) await lastSave
    if(disposed || current!==revision) return
    let contents=await storage.snapshot()
    if(mounted){
      const all=[contents,...(contents.universes||[])]
      const chosen=all.find(space=>space.id===universe)||contents
      selected=chosen.id
      client=selected?storage.scoped(selected):storage
      contents=chosen
    }else if(runtime?.local){
      const all=[contents,...(contents.universes||[])]
      primaryName=contents.name||'My Universe'
      const target=opened && all.find(space=>space.entries.some(entry=>entry.id===opened))
      if(target) selected=target.id
      else if(requested) selected=all.find(space=>space.id?.startsWith(requested))?.id
      requested=null
      const chosen=all.find(space=>space.id===selected)||contents
      selected=chosen.id
      client=selected?storage.scoped(selected):storage
      picker.hidden=all.length<2
      picker.replaceChildren(...all.map(space=>{
        const item=button('',()=>{
          if(selected===space.id) return
          selected=space.id
          opened=undefined
          const url=new URL(location.href)
          url.searchParams.set('space',selected?.slice(0,8)||identity)
          window.history.replaceState(window.history.state,'',url)
          void load().catch(error)
        })
        item.setAttribute('aria-pressed',String(space===chosen))
        item.append(el('span','',{class:'universe-sun','aria-hidden':'true'}),el('strong',space.name||primaryName),
          el('small',space.id?.slice(0,8)||identity||'Coordinator'))
        return item
      }))
      contents=chosen
    }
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
    saveGroup={}
    history.back=[];history.forward=[]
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
      void fresh?.close()
    }
  }
  // A parked page keeps its graph and its open entry, and holds no listener until update brings it back.
  function park(){
    if(parked || disposed) return
    const keep=opened
    close()
    void fresh?.close()
    opened=keep
    parked=true
    map?.dispose()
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
    disposed=true;revision++;map?.dispose();drawing?.dispose();fresh?.dispose();window.removeEventListener('focus',resumeSync);close();host.replaceChildren()
  }
  return {show,dispose,update,park,dirty:()=>!!dialog?.touched || !!fresh?.dirty()}
}

// Today's shells: the same arguments as before, made into an OPENED, over the same parts.
export function universePage(host,{client,link,navigate,runtime,recordingKey,spaces,identity,devices=()=>[],deviceScope=()=>'',references=()=>[],mentionReferences,discover,classify}){
  const view=universeView(host,{client,runtime,identity,recordingKey,devices,deviceScope,references,mentionReferences,discover,classify,
    destination:spaces?.destination},{link,navigate,spaces})
  return {show:view.show,dispose:view.dispose}
}

// The list of Contract 5.21 opens one Universe of a graph that was opened by View or Edit.
export function mountUniverse(host,{opened,universe,mode,entry,SHELL,tools,onClose}){
  const view=universeView(host,opened,{universe,mode,entry,SHELL,tools,onClose,mounted:true})
  return {update:view.update,park:view.park,dispose:view.dispose,dirty:view.dirty}
}

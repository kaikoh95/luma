import icons from '/icons.js'
import {notePreview} from '/note-rich.js'
import {noteEditor} from '/note-editor.js'
import {universeMap} from '/universe-map.js'
import {newUniverse,planetDesigns,universeName,universeReferences} from './universe-client.js'
export {universeClient,universeHttp,universeRelay} from './universe-client.js'
import {universeId,universeOriginalLimit} from './universe-crypto.js'

function el(tag,text='',attrs={}){
  const node=document.createElement(tag)
  node.textContent=text
  for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value)
  return node
}
function button(name,run){
  const node=el('button',name,{type:'button'})
  node.onclick=run
  return node
}
function control(title,field){
  const label=el('label')
  label.append(el('span',title),field)
  field.setAttribute('aria-label',title)
  return label
}
const sourceKinds=new Set(['notes','chats','workflows'])
const nodeId=id=>id==='system'||id==='intelligence'||universeId.test(id)

export function universePage(host,{client,link,navigate,runtime,recordingKey,spaces,identity,devices=()=>[],deviceScope=()=>'',references=()=>[],mentionReferences,discover,classify}){
  const storage=client
  let selected,primaryName,requested=new URLSearchParams(location.search).get('space')
  const picker=el('div','',{class:'universe-origins',role:'group','aria-label':'Active Universe'})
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
  const add=button('Add node',()=>togglePalette(palette.hidden)),preferences=button('Settings',settings)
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
  function addIcon(button,name){
    const icon=el('span','',{'aria-hidden':'true'})
    icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">'+icons[name]+'</svg>'
    button.prepend(icon)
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
  function close(){
    if(dialog?.open) dialog.close()
    dialog?.remove()
    dialog=undefined
  }
  function modal(title,cancel){
    close()
    const element=dialog=el('dialog','',{class:'universe-modal','aria-label':title})
    window.LumaModal.header(element,title)
    element.addEventListener('close',()=>{
      if(dialog!==element) return
      dialog=undefined
      element.remove()
      if(cancel) cancel()
    },{once:true})
    root.append(element)
    element.showModal()
    return element
  }
  function action(title,run){
    const control=button(title,perform(run))
    return control
  }
  function updateTitle(){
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
  function editMachine(id){
    const machine=graph.machines.find(m=>m.id===id)
    const sheet=modal(machine?.name||'Unavailable machine')
    sheet.append(el('p','These entries apply only to tasks on this machine.'))
    for(const entry of graph.entries.filter(e=>e.machine===id))
      sheet.append(button(entry.title,()=>navigate(entry.id)))
    if(availableMachines().some(m=>m.id===id)) sheet.append(button('Add entry',()=>edit(undefined,undefined,undefined,id)))
  }
  function editEdge(edge){
    const label=el('input','',{maxlength:'80',placeholder:'Optional label'})
    label.value=edge.label||''
    const arrow=edge.kind==='arrow'
    const sheet=withForm(arrow?'Edit arrow':'Edit line',[control('Label',label),
      el('small',arrow?'Knowledge flows from the source to the destination.':'Lines show a relationship without passing knowledge.')],async()=>{
      change(data=>{data.edges.find(e=>e.id===edge.id).label=universeName(label.value,80)})
    })
    const remove=button('Remove connection',()=>{
      change(data=>{data.edges=data.edges.filter(e=>e.id!==edge.id)})
      close()
    })
    remove.className='universe-danger'
    sheet.querySelector('footer').prepend(remove)
    label.focus()
  }
  function paint(){
    if(!graph) return
    updateTitle()
    const name=graph.name||(spaces?spaces.active==='local'?'Coordinator':'Account':'My Universe')
    const code=selected?.slice(0,8)||identity
    nameplate.textContent=name+(code?' · '+code:'')
    nameplate.hidden=runtime?.local && !picker.hidden
    if(spaces) switcher.querySelector('[aria-pressed=true]').childNodes[1].textContent=selected?primaryName:name
    if(!toolbar.parentNode){
      controls.append(add,preferences)
      togglePalette(false)
      preferences.className='universe-secondary'
      if(runtime?.local) surface.append(picker)
      toolbar.append(nameplate,controls)
      surface.append(toolbar,palette)
    }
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
    map=universeMap({graph,node,editEdge,editMachine,editTheme:themeEditor,history,create:()=>edit(),
      change,duplicate:entry=>edit(undefined,undefined,entry)})
    controls.insertBefore(map.tools,preferences)
    const board=map.board
    board.setAttribute('aria-busy','false')
    toolbar.append(map.controls)
    if(palette.nextSibling) palette.nextSibling.replaceWith(board)
    else surface.append(board)
    if(view) map.restore(view)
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
  function withForm(title,fields,save){
    const sheet=modal(title),form=el('form'),issue=el('p','',{role:'alert'})
    const submit=el('button','Save',{type:'submit',class:'universe-primary'})
    const actions=el('footer','',{class:'universe-form-actions'})
    const cancel=button('Cancel',()=>sheet.close())
    cancel.className='universe-secondary'
    actions.append(cancel,submit)
    form.append(...fields,issue,actions)
    form.onsubmit=async event=>{
      event.preventDefault()
      if(submit.disabled) return
      submit.disabled=true
      issue.textContent=''
      try{await save();if(dialog===sheet) close()}
      catch(err){issue.textContent=err.message}
      finally{submit.disabled=false}
    }
    sheet.append(form)
    return sheet
  }
  function edit(entry,learned,copy,machineId){
    const title=el('input','',{required:'',maxlength:'120'})
    const initial=entry||learned||copy
    title.value=copy?copy.title+' copy':initial?.title||''
    title.placeholder='Give this entry a name'
    const writeup=el('div','',{class:'universe-writeup'})
    const file=el('input','',{type:'file',multiple:'','aria-label':'Attach a file or recording'})
    const fileButton=button('Attach files',()=>file.click())
    fileButton.className='universe-secondary'
    file.hidden=true
    const files=el('div','',{class:'universe-files'})
    const filenames=el('span')
    const selectedFiles=[]
    function addFiles(items){
      if(items.some(f=>f.size>universeOriginalLimit)) throw Error('Choose attachments up to 25 MiB each.')
      selectedFiles.push(...items)
      filenames.replaceChildren()
      for(const item of selectedFiles){
        const remove=button(item.name+' ×',()=>{
          selectedFiles.splice(selectedFiles.indexOf(item),1)
          remove.remove()
        })
        remove.className='universe-secondary'
        remove.setAttribute('aria-label','Remove '+item.name)
        filenames.append(remove)
      }
    }
    file.onchange=()=>{
      try{addFiles([...file.files])}
      catch(err){sheet.querySelector('[role=alert]').textContent=err.message}
      file.value=''
    }
    files.append(file,fileButton,filenames)
    const machine=el('select')
    machine.append(new Option('All machines in this Universe',''))
    for(const item of availableMachines()) machine.append(new Option(item.name,item.id))
    const scope=machineId||initial?.machine||''
    if(scope && ![...machine.options].some(o=>o.value===scope))
      machine.append(new Option('Unavailable machine',scope))
    machine.value=scope
    const always=el('input','',{type:'checkbox'})
    always.checked=entry?.apply==='always'
    const topics=el('div','',{class:'universe-topics'})
    const chosen=new Set(initial?.themes||[])
    for(const theme of graph.themes){
      const toggle=button(theme.title,()=>{
        if(chosen.has(theme.id)) chosen.delete(theme.id)
        else chosen.add(theme.id)
        toggle.setAttribute('aria-pressed',String(chosen.has(theme.id)))
      })
      toggle.setAttribute('aria-pressed',String(chosen.has(theme.id)))
      topics.append(toggle)
    }
    const details=el('section','',{class:'universe-entry-details'})
    const follow=control('Use as a standing instruction',always)
    follow.className='universe-toggle'
    const heading=el('div','',{class:'universe-theme-heading'})
    heading.append(el('strong','Themes'))
    const suggest=button('Suggest theme',async()=>{
      const draft={title:title.value.trim(),text:editor.value.slice(0,1800),space:graph.id}
      if(!draft.title && !draft.text.trim()){hint.textContent='Add a title or write something first.';return}
      suggest.disabled=true
      hint.textContent='Asking Luma Intelligence…'
      try{
        const result=await classify(entry?.id,draft)
        if(!result?.theme) throw Error('No suggestion available. Check the provider in Universe settings.')
        const match=graph.themes.find(t=>t.title.toLowerCase()===result.theme.toLowerCase())
        const accept=button(result.theme,()=>{
          if(match){
            if(!chosen.has(match.id)) topics.children[graph.themes.indexOf(match)].click()
          }else{
            themeName.value=result.theme
            themeName.parentElement.hidden=false
          }
          hint.textContent='Theme selected. Save to apply.'
        })
        accept.className='universe-secondary'
        hint.replaceChildren(el('span',match?'Suggested theme':'Create a theme'),accept)
      }catch(err){hint.textContent=err.message}
      finally{suggest.disabled=false}
    })
    addIcon(suggest,'Sparkles')
    if(classify) heading.append(suggest)
    const hint=el('div','',{class:'universe-hint',role:'status'})
    details.append(heading,topics,hint)
    if(!graph.themes.length) topics.append(el('small','No themes yet.'))
    const themeName=el('input')
    themeName.value=learned?.theme||''
    const newGroup=control('New theme',themeName)
    newGroup.hidden=!learned
    details.append(newGroup,control('Use on',machine),follow,
      el('small','Apply this instruction to matching tasks on the selected machines, even without an @ mention.'))
    const removeOriginal=el('input','',{type:'checkbox'})
    const inputs=[control('Title',title),writeup]
    if(!learned) inputs.push(files)
    if(entry?.original){const remove=control('Remove attachments',removeOriginal);remove.className='universe-toggle';inputs.push(remove)}
    inputs.push(details)
    const sheet=withForm(entry?'Edit '+entry.title:learned?'Review lesson':'Add entry',inputs,async()=>{
      if(editor.busy) throw Error('Finish the current recording or transfer before saving.')
      if(always.checked && !editor.value.trim()) throw Error('Write the instructions to follow.')
      const preserve=entry && always.checked===(entry.apply==='always')
      const data={title:universeName(title.value),kind:entry?.kind||(selectedFiles.length?'File':'Note'),
        text:editor.value,source:entry?.source||'',tags:initial?.tags||[],machine:machine.value,
        themes:[...chosen],related:entry?.related||[],use:preserve?entry.use:always.checked?'instruction':'reference',
        apply:preserve?entry.apply:always.checked?'always':'mention',scope:preserve?entry.scope:'',
        global:preserve?!!entry.global:always.checked}
      if(!data.title) throw Error('Enter a title.')
      if(themeName.value.trim()) data.newTheme=universeName(themeName.value)
      if(entry?.learning) data.learning={...entry.learning,edited:true}
      if(entry){
        await client.edit(entry.id,data,selectedFiles,{removeOriginal:removeOriginal.checked})
        if(selectedFiles[0] || removeOriginal.checked) void client.clean().catch(()=>{})
      }
      else if(learned) await client.change(current=>{
        if(!current.proposals.some(row=>row.id===learned.id)) throw Error('This proposal was already reviewed.')
        delete data.newTheme
        if(themeName.value.trim()){
          let theme=current.themes.find(row=>row.title.toLowerCase()===themeName.value.trim().toLowerCase())
          if(!theme){
            theme={id:crypto.randomUUID(),title:universeName(themeName.value)}
            current.themes.push(theme)
          }
          if(!data.themes.includes(theme.id)) data.themes.push(theme.id)
        }
        current.entries.push({...data,id:crypto.randomUUID(),design:planetDesigns[crypto.getRandomValues(new Uint32Array(1))[0]%planetDesigns.length],
          createdAt:new Date().toISOString(),source:learned.source||data.source})
        current.proposals=current.proposals.filter(row=>row.id!==learned.id)
      })
      else await client.add(data,selectedFiles)
      await load()
    })
    sheet.classList.add('universe-editor')
    const editor=noteEditor(writeup,{text:initial?.text||'',references:mentionReferences,recordingKey,addFiles,attachFiles:()=>file.click(),
      close:()=>sheet.close(),save:()=>sheet.querySelector('form').requestSubmit()})
    sheet.addEventListener('close',()=>editor.dispose(),{once:true})
    title.focus()
  }
  function themeEditor(theme){
    const title=el('input','',{required:'',maxlength:'120'})
    title.value=theme?.title||''
    const sheet=withForm(theme?'Manage theme':'Add theme',[control('Name',title)],async()=>{
      const name=universeName(title.value)
      if(!name) throw Error('Enter a theme name.')
      await client.change(current=>{
        if(!theme){
          if(current.themes.some(row=>row.title.toLowerCase()===name.toLowerCase())) throw Error('A theme already has this name.')
          current.themes.push({id:crypto.randomUUID(),title:name})
          return
        }
        const stored=current.themes.find(row=>row.id===theme.id)
        if(!stored) throw Error('This theme was removed. Reload Universe.')
        if(current.themes.some(row=>row!==stored && row.title.toLowerCase()===name.toLowerCase()))
          throw Error('A theme already has this name.')
        stored.title=name
      })
      await load()
    })
    if(theme){
      const remove=button('Delete theme',()=>{
        const confirm=modal('Delete '+theme.title+'?')
        confirm.append(el('p','Entries will stay in this Universe.'),action('Delete theme',async()=>{
          await client.change(data=>{
            data.themes=data.themes.filter(t=>t.id!==theme.id)
            for(const entry of data.entries) entry.themes=entry.themes.filter(id=>id!==theme.id)
            const key='theme:'+theme.id
            data.edges=data.edges?.filter(e=>e.from!==key && e.to!==key)
            if(data.layout) delete data.layout[key]
            if(data.sizes) delete data.sizes[key]
          })
          await load()
        }))
      })
      remove.className='universe-danger'
      sheet.querySelector('footer').prepend(remove)
    }
  }
  function membership(members){
    const group=el('fieldset','',{class:'universe-members'})
    group.append(el('legend','Machines'),el('small','Luma uses this Universe for tasks and learning on the selected machines.'))
    const choices=devices().map(device=>{
      const box=el('input','',{type:'checkbox'})
      box.checked=!members || members.includes(device.id)
      const label=control(device.name,box)
      label.className='universe-toggle'
      group.append(label)
      return {id:device.id,box}
    })
    return {group,read(){
      const ids=choices.filter(item=>item.box.checked).map(item=>item.id)
      if(!ids.length) throw Error('Choose at least one paired machine.')
      return [...ids,...(members||[]).filter(id=>!choices.some(item=>item.id===id))]
    }}
  }
  function createSpace(){
    const name=el('input','',{required:'',maxlength:'120',placeholder:'Project or team name'})
    const machines=membership()
    const form=withForm('Create Universe',[control('Universe name',name),machines.group,
      el('p','Selected machines share this knowledge. Your existing Universes stay separate.')],async()=>{
      const title=universeName(name.value)
      if(!title) throw Error('Enter a Universe name.')
      const id=crypto.randomUUID(),members=machines.read()
      await storage.change(root=>{
        root.universes??=[]
        root.universes.push({...newUniverse(),id,name:title,members})
      })
      selected=id
      const url=new URL(location.href)
      url.searchParams.set('space',id.slice(0,8))
      window.history.replaceState(window.history.state,'',url)
      opened=undefined
      await load()
    })
    form.querySelector('[type=submit]').textContent='Create Universe'
    name.focus()
  }
  function settings(){
    const machines=runtime?.local && devices().length?membership(graph.members):null
    const name=el('input','',{maxlength:'120'})
    name.value=graph.name||'My Universe'
    const current=graph.settings,learning=el('input','',{type:'checkbox'})
    const provider=el('select'),model=el('select'),effort=el('select')
    const defaultProvider=new Option('Use Luma Intelligence provider','')
    provider.append(defaultProvider)
    if(current.provider) provider.append(new Option('Saved provider',current.provider))
    provider.value=current.provider
    let choices=[]
    function models(selected=current.model){
      const picked=choices.find(row=>row.id===provider.value)
      const variants=picked?.kind==='saved'?choices.filter(row=>row.service===picked.service):[]
      model.replaceChildren(new Option('Automatic',''),...variants.map(row=>{
        const name=row.name.replace(row.serviceName+' · ','')
        return new Option(name,name)
      }))
      if(selected && !Array.from(model.options).some(option=>option.value===selected))
        model.append(new Option(selected,selected))
      model.value=selected
    }
    models()
    provider.onchange=()=>models('')
    effort.append(...[['Automatic',''],['Low','low'],['Medium','medium'],['High','high']].map(([name,value])=>new Option(name,value)))
    learning.checked=current.learning!==false
    effort.value=current.effort
    const learningControl=control('Self-improvement',learning)
    learningControl.className='universe-toggle'
    const sheet=withForm('Universe settings',[control('Universe name',name),...(machines?[machines.group]:[]),learningControl,control('AI provider',provider),
      control('Model',model),control('Effort',effort)],async()=>{
      await client.change(data=>{if(machines) data.members=machines.read();data.name=universeName(name.value);data.settings={learning:learning.checked,provider:provider.value,model:model.value,effort:effort.value}})
      await load()
    })
    if(discover){
      const controller=new AbortController()
      sheet.addEventListener('close',()=>controller.abort(),{once:true})
      void discover({op:'chatProviders',target:'mac'},controller.signal).then(result=>{
        if(dialog!==sheet || controller.signal.aborted) return
        choices=(result.providers||[]).filter(row=>['current','saved','model'].includes(row.kind))
        const grouped=choices.filter(row=>row.kind!=='saved' || row.id===row.service)
        const saved=provider.value
        provider.replaceChildren(defaultProvider,...grouped.map(row=>new Option(row.serviceName||row.name,row.id)))
        if(saved && !grouped.some(row=>row.id===saved)){
          const previous=choices.find(row=>row.id===saved)
          provider.append(new Option(previous?.name||'Saved provider · unavailable',saved))
        }
        provider.value=saved
        models()
      }).catch(()=>{})
    }
  }

  function proposal(row){
    const sheet=modal(row.title)
    sheet.append(el('p',row.text))
    if(row.evidence) sheet.append(el('p',row.evidence))
    if(row.theme) sheet.append(el('p','Suggested theme · '+row.theme))
    sheet.append(button('Review and edit',()=>edit(undefined,row)),action('Dismiss',async()=>{
      await client.change(current=>{current.proposals=current.proposals.filter(p=>p.id!==row.id)})
      close()
      await load()
    }))
  }
  function detail(id){
    if(!nodeId(id)) return
    const entry=graph.entries.find(row=>row.id===id)
    const sheet=modal(entry?.title||({system:'System',intelligence:'Luma Intelligence'})[id]||'Entry unavailable',()=>navigate(''))
    if(id==='system'){
      sheet.append(el('p','Luma Intelligence guidance on features and how to use them.'))
      return
    }
    if(id==='intelligence'){
      sheet.append(el('p','Luma Intelligence uses entries you mention and standing instructions you’ve enabled for this Universe.'))
      return
    }
    if(!entry){
      sheet.append(el('p','This entry may have been removed.'))
      return
    }
    if(entry.learning){
      const info=el('details','',{class:'universe-entry-details'})
      info.append(el('summary',entry.learning.action+' by Luma · '+new Date(entry.learning.date).toLocaleDateString()),
        el('p',entry.learning.evidence))
      if(entry.learning.previous && !entry.learning.edited) info.append(action('Restore previous text',async()=>{
        await client.change(data=>{
          const saved=data.entries.find(row=>row.id===entry.id)
          if(saved?.learning?.turn!==entry.learning.turn || saved.learning.edited) throw Error('The entry changed. Reopen it first.')
          saved.text=saved.learning.previous
          saved.learning.edited=true
        })
        await load()
      }))
      sheet.append(info)
    }
    if(entry.text){
      const content=el('div','',{class:'universe-content'})
      sheet.append(content)
      void notePreview(content,entry.text)
    }
    if(entry.source){
      const [kind,sourceId]=entry.source.split('/')
      if(sourceKinds.has(kind) && universeId.test(sourceId))
        sheet.append(el('a','Open source',{href:link('').replace(/universes\/?$/,'')+kind+(kind==='notes'?'/'+sourceId:'')}))
      else sheet.append(el('p','Source · '+entry.source))
    }
    const machine=graph.machines.find(row=>row.id===entry.machine)
    if(machine) sheet.append(el('p','Machine · '+machine.name+(machine.former?' · Formerly paired':'')))
    const themes=graph.themes.filter(row=>entry.themes.includes(row.id))
    if(themes.length){
      const chips=el('div','',{class:'universe-meta'})
      chips.append(el('strong','Themes'),...themes.map(t=>el('span',t.title)))
      sheet.append(chips)
    }
    for(const related of graph.entries.filter(row=>entry.related.includes(row.id))){
      const a=el('a',related.title,{href:link(related.id)})
      sheet.append(a)
    }
    if(entry.use==='instruction') sheet.append(el('p',entry.scope?'Follow for '+entry.scope:'Standing instruction'))
    for(const original of [entry.original,...(entry.files||[])].filter(Boolean)){
      const native=!!window.webkit?.messageHandlers?.lumaClipboard
      const download=action(entry.files?.length?'Download '+original.name:native?'Prepare original':'Download original',async()=>{
        const file=await client.original(id,original.id)
        if(dialog!==sheet) return
        const href=URL.createObjectURL(file.blob)
        const clean=file.name.replace(/[\\/:]/g,'_').replace(/^\.+|\.+$/g,'').trim()
        const name=Array.from(clean).slice(0,56).join('')||'Original'
        const a=el('a',native?'Download original':'',{href,download:native?name:file.name,'data-universe-original':''})
        if(native){
          download.replaceWith(a)
          sheet.addEventListener('close',()=>URL.revokeObjectURL(href),{once:true})
          a.focus()
        }else{
          a.click()
          setTimeout(()=>URL.revokeObjectURL(href),30000)
        }
      })
      sheet.append(download)
    }
    if(spaces?.destination) sheet.append(button('Copy to another Universe',()=>{
      const other=spaces.active==='local'?'Linked workspace':spaces.localLabel||'This computer'
      const confirmation=modal('Copy '+entry.title+'?',()=>navigate(id))
      confirmation.append(el('p','Copy this entry to '+other+'. This keeps the original and adds the copy as reference material.'),
        action('Copy entry',async()=>{
          const destination=await spaces.destination()
          if(!destination?.unlocked()) throw Error('Open '+other+' to unlock it, then try again.')
          const originals=await Promise.all([entry.original,...(entry.files||[])].filter(Boolean).map(f=>client.original(id,f.id)))
          if(disposed || dialog!==confirmation) return
          const file=originals.map(f=>new File([f.blob],f.name,{type:f.type}))
          await destination.add({
            title:entry.title,kind:entry.kind,text:entry.text,tags:entry.tags,
            source:'Universe '+spaces[spaces.active],related:[],themes:[],use:'reference',apply:'mention',scope:''
          },file,{unique:true})
          if(disposed || dialog!==confirmation) return
          close()
          navigate('')
          status.textContent='Copied to '+other+'.'
        }))
    }))
    const footer=el('footer','',{class:'universe-form-actions'})
    const remove=button('Delete',()=>confirmRemoval(entry)),modify=button('Edit',()=>edit(entry))
    remove.className='universe-danger'
    modify.className='universe-primary'
    addIcon(modify,'Pencil')
    footer.append(remove,modify)
    sheet.append(footer)
  }
  function confirmRemoval(entry){
    const sheet=modal('Delete '+entry.title+'?',()=>navigate(entry.id))
    const dependent=row=>graph.edges?.some(edge=>edge.from===entry.id && edge.to===row.id)
    const affected=graph.entries.filter(row=>dependent(row) || row.related.includes(entry.id) || universeReferences(row.text).includes(entry.id))
    const external=references(entry.id)
    sheet.append(el('p',affected.length||external.length?'Affected references are listed below.':'No references were found in the loaded workspace.'))
    const list=el('ul')
    for(const name of [...affected.map(row=>row.title),...external]) list.append(el('li',name))
    if(list.children.length) sheet.append(list)
    sheet.append(action('Delete entry',async()=>{
      await client.change(current=>{
        const existing=current.entries.find(row=>row.id===entry.id)
        if(!existing) return
        const now=current.entries.filter(row=>row.related.includes(entry.id)||universeReferences(row.text).includes(entry.id))
        if(now.some(row=>!affected.some(old=>old.id===row.id))) throw Error('References changed. Reopen this confirmation.')
        for(const file of [existing.original,...(existing.files||[])]) if(file) current.garbage.push(file.id)
        current.edges=current.edges?.filter(edge=>edge.from!==entry.id && edge.to!==entry.id)
        if(current.layout) delete current.layout[entry.id]
        current.entries=current.entries.filter(row=>row!==existing)
        for(const row of current.entries) row.related=row.related.filter(id=>id!==entry.id)
      })
      close()
      navigate('')
      await load()
      await client.clean()
    }))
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
    if(runtime?.local){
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
    if(scope && known.length){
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
    if(opened) detail(opened)
    if(graph.garbage.length) void client.clean().catch(()=>{})
  }
  void load().catch(error)
  return {show(id){opened=id;if(graph){if(id && universeId.test(id) && !graph.entries.some(row=>row.id===id)) void load().catch(error);else if(id) detail(id);else close()}},dispose(){
    disposed=true;revision++;map?.dispose();window.removeEventListener('focus',resumeSync);close();host.replaceChildren()
  }}
}

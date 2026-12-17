import icons from '/icons.js'
import {noteRich,notePreview} from '/note-rich.js'
import {mentionField} from '/workflows.js'
import {universeMap} from '/universe-map.js'
import {universeKinds,planetDesigns,matchUniverse,universeName,universeReferences} from './universe-client.js'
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
const split=text=>[...new Set(text.split(',').map(value=>universeName(value,60)).filter(Boolean))].slice(0,24)
const sourceKinds=new Set(['notes','chats','workflows'])
const nodeId=id=>id==='system'||id==='intelligence'||universeId.test(id)

export function universePage(host,{client,link,navigate,runtime,spaces,devices=()=>[],deviceScope=()=>'',references=()=>[],mentionReferences,discover,classify}){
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
  const searchIcon=el('span','',{'aria-hidden':'true',class:'universe-search-icon'})
  searchIcon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">'+icons.Search+'</svg>'
  const searchBox=el('label','',{class:'universe-search'})
  const activeName=spaces?.active==='local'?(spaces.localLabel||'Coordinator'):'Linked workspace'
  const surface=el('section','',{class:'universe-surface cs-map','aria-label':spaces?
    activeName+' Universe · '+spaces[spaces.active]:'Universe'})
  const controls=el('div','',{class:'universe-control-group'})
  const add=button('Add entry',()=>edit()),preferences=button('Settings',settings)
  function addIcon(button,name){
    const icon=el('span','',{'aria-hidden':'true'})
    icon.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">'+icons[name]+'</svg>'
    button.prepend(icon)
  }
  add.className='universe-primary'
  preferences.className='universe-secondary'
  addIcon(add,'Plus')
  addIcon(preferences,'SlidersHorizontal')
  const search=el('input','',{type:'search',placeholder:'Search Universe','aria-label':'Search Universe'})
  root.append(header)
  if(spaces) root.append(switcher)
  searchBox.append(searchIcon,search)
  root.append(status,main)
  host.replaceChildren(root)
  let graph,mode='graph',map,pending,dialog,opened,revision=0,disposed=false,needsSync=false,checkedSync=false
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
  const perform=run=>async()=>{
    if(pending) return
    pending=true
    status.textContent=''
    try{await run()}catch(err){error(err)}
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
    const head=el('header')
    const dismiss=button('Close',()=>element.close())
    dismiss.className='universe-secondary'
    head.append(el('h2',title),dismiss)
    element.append(head)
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
  }
  const visible=()=>graph.entries.filter(entry=>matchUniverse(entry,search.value))
  const toggle=button('List view',()=>{
    mode=mode==='graph'?'list':'graph'
    paint()
  })
  const addTheme=button('Add theme',()=>themeEditor())
  function paint(){
    if(!graph) return
    updateTitle()
    const value=search.value.trim(),rows=visible()
    if(!toolbar.parentNode){
      controls.append(addTheme,toggle,preferences,add)
      for(const control of [addTheme,toggle]) control.className='universe-secondary'
      toolbar.append(searchBox,controls)
      surface.append(toolbar)
    }
    toggle.textContent=mode==='graph'?'List view':'Graph view'
    addTheme.hidden=mode!=='graph' || !!value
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
    let board
    if(mode==='list' || value){
      board=el('div','',{class:'universe-list'})
      if(!value || 'luma intelligence'.includes(value.toLowerCase())) board.append(node('Luma Intelligence','intelligence','sun',true))
      if(!value || 'system'.includes(value.toLowerCase())) board.append(node('System','system','hole',true))
      for(const entry of rows) board.append(node(entry.title,entry.id,entry.design,false,entry.kind))
      if(value && !board.children.length) board.append(el('p','No matching entries.'))
    }else{
      map=universeMap({entries:rows,machines:graph.machines,themes:graph.themes,node,editTheme:themeEditor})
      board=map.board
      toolbar.append(map.controls)
    }
    if(toolbar.nextSibling) toolbar.nextSibling.replaceWith(board)
    else surface.append(board)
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
  search.oninput=paint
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
  function edit(entry,learned){
    const title=el('input','',{required:'',maxlength:'120'}),kind=el('select'),text=el('textarea','',{rows:'9',maxlength:'40000'})
    const source=el('input','',{maxlength:'240'}),tags=el('input','',{maxlength:'600'}),scope=el('input','',{maxlength:'180'})
    const machine=el('select'),topics=el('select','',{multiple:'',size:'4'}),apply=el('select'),use=el('select')
    const related=el('select','',{multiple:'',size:'4'})
    const file=el('input','',{type:'file','data-universe-upload':''})
    title.value=entry?.title||learned?.title||''
    text.value=entry?.text||learned?.text||''
    source.value=entry?.source||''
    tags.value=(entry?.tags||learned?.tags||[]).join(', ')
    scope.value=entry?.scope||''
    kind.append(...universeKinds.map(name=>new Option(name,name,false,name===(entry?.kind||'Note'))))
    machine.append(new Option('Personal knowledge',''),...graph.machines.map(row=>new Option(row.name+(row.former?' · Formerly paired':''),row.id,false,entry?.machine===row.id)))
    // If a proposal suggests a new theme, the review can adopt that theme.
    const themeName=el('input','',{maxlength:'120'})
    themeName.value=learned?.theme||''
    const namedTheme=graph.themes.find(row=>row.title.toLowerCase()===themeName.value.toLowerCase())
    if(namedTheme) themeName.value=''
    topics.append(...graph.themes.map(row=>new Option(row.title,row.id,false,entry?.themes.includes(row.id)||namedTheme?.id===row.id)))
    related.append(...graph.entries.filter(row=>row.id!==entry?.id).map(row=>new Option(row.title,row.id,false,entry?.related.includes(row.id))))
    use.append(new Option('Reference material','reference'),new Option('Standing instructions','instruction'))
    use.value=entry?.use||'reference'
    apply.append(new Option('When explicitly mentioned','mention'),new Option('When relevant','relevant'),new Option('Always within scope','always'))
    apply.value=entry?.apply||'mention'
    title.placeholder='Give this entry a name'
    text.placeholder='Write your note…'
    const writeup=el('div','',{class:'universe-writeup note-editor'})
    text.className='ne-draft'
    text.setAttribute('aria-label','Content')
    writeup.append(text)
    const details=el('details','',{class:'universe-entry-details'})
    details.append(el('summary','Entry settings'),control('Type',kind),control('Source',source),
      control('Machine',machine),control('Themes',topics),control('Related entries',related),control('Tags (comma separated)',tags),
      ...(learned?[control('Create suggested theme',themeName)]:[]),
      control('Use as',use),control('Apply',apply),control('Scope terms (comma separated)',scope))
    const removeOriginal=el('input','',{type:'checkbox'})
    const inputs=[control('Title',title),writeup]
    if(!learned) inputs.push(control(entry?.original?'Replace attachment':'Attach a file or recording',file))
    if(entry?.original){
      const remove=control('Remove '+entry.original.name,removeOriginal)
      remove.className='universe-toggle'
      inputs.push(remove)
    }
    inputs.push(details)
    const sheet=withForm(entry?'Edit '+entry.title:learned?'Review lesson':'Add entry',inputs,async()=>{
      if(use.value==='instruction' && !text.value.trim()) throw Error('Write the standing instructions.')
      if(apply.value==='always' && (!scope.value.trim() || use.value!=='instruction'))
        throw Error('Choose standing instructions and enter at least one scope term.')
      if(file.files[0]?.size>universeOriginalLimit) throw Error('Choose an original up to 25 MiB.')
      const data={title:universeName(title.value),kind:kind.value,text:text.value.trim(),source:source.value.trim(),
        tags:split(tags.value),machine:machine.value,themes:[...topics.selectedOptions].map(option=>option.value),
        related:[...related.selectedOptions].map(option=>option.value),use:use.value,apply:apply.value,scope:scope.value.trim()}
      if(!data.title) throw Error('Enter a title.')
      if(entry){
        await client.edit(entry.id,data,file.files[0],{removeOriginal:removeOriginal.checked})
        if(file.files[0] || removeOriginal.checked) void client.clean().catch(()=>{})
      }
      else if(learned) await client.change(current=>{
        if(!current.proposals.some(row=>row.id===learned.id)) throw Error('This proposal was already reviewed.')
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
      else{
        const saved=await client.add(data,file.files[0])
        if(classify) void classify(saved.id).then(async suggested=>{
          if(!suggested || !client.unlocked()) return
          await client.change(current=>{
            const row=current.entries.find(value=>value.id===saved.id)
            if(row && !row.suggestion) row.suggestion=suggested
          })
        }).catch(()=>{})
      }
      await load()
    })
    const editor=noteRich(text,{announce:message=>{sheet.querySelector('[role=alert]').textContent=message},
      blocked:()=>dialog!==sheet,devices,references:mentionReferences})
    text.addEventListener('input',editor.sync)
    const mention=mentionReferences && mentionField(text,{references:mentionReferences,
      anchor:always=>always || !editor.surface.hidden?editor.surface:text,
      chooseReference:(from,to,value)=>editor.replaceRange(from,to,value)})
    if(mention) writeup.append(mention.element)
    sheet.addEventListener('close',()=>{editor.dispose();mention?.dispose()},{once:true})
    title.focus()
  }
  function themeEditor(theme){
    const title=el('input','',{required:'',maxlength:'120'})
    title.value=theme?.title||''
    withForm(theme?'Manage theme':'Add theme',[control('Name',title)],async()=>{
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
  }
  function settings(){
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
    const sheet=withForm('Universe settings',[learningControl,control('AI provider',provider),
      control('Model',model),control('Effort',effort)],async()=>{
      await client.change(data=>{data.settings={learning:learning.checked,provider:provider.value,model:model.value,effort:effort.value}})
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
      sheet.append(el('p','Mention @System to consult Luma Intelligence guidance on features and how to use them.'))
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
    if(entry.tags.length) sheet.append(el('p','Tags · '+entry.tags.join(', ')))
    const themes=graph.themes.filter(row=>entry.themes.includes(row.id))
    if(themes.length) sheet.append(el('p','Themes · '+themes.map(row=>row.title).join(', ')))
    for(const related of graph.entries.filter(row=>entry.related.includes(row.id))){
      const a=el('a',related.title,{href:link(related.id)})
      sheet.append(a)
    }
    const use=entry.use==='instruction'?'Standing instructions':'Reference material'
    sheet.append(el('p',[use,entry.apply==='always'?'Always within scope':entry.apply==='relevant'?'When relevant':'When mentioned',entry.scope].filter(Boolean).join(' · ')))
    if(entry.original){
      const native=!!window.webkit?.messageHandlers?.lumaClipboard
      const download=action(native?'Prepare original':'Download original',async()=>{
        const file=await client.original(id)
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
    const showSuggestion=suggested=>{
      const suggestion=modal('Review suggested classification',()=>navigate(id))
      suggestion.append(el('p',[suggested.theme,...suggested.tags].filter(Boolean).join(' · ')),action('Apply suggestions',async()=>{
        await client.change(data=>{
          const row=data.entries.find(value=>value.id===id)
          if(!row) throw Error('This entry was removed.')
          row.tags=[...new Set([...row.tags,...suggested.tags])]
          if(suggested.theme){
            let theme=data.themes.find(t=>t.title.toLowerCase()===suggested.theme.toLowerCase())
            if(!theme){theme={id:crypto.randomUUID(),title:suggested.theme};data.themes.push(theme)}
            if(!row.themes.includes(theme.id)) row.themes.push(theme.id)
          }
          delete row.suggestion
        })
        await load()
      }))
    }
    if(entry.suggestion) sheet.append(button('Review suggested tags and theme',()=>showSuggestion(entry.suggestion)))
    else if(classify) sheet.append(action('Suggest tags and theme',async()=>{
      const suggested=await classify(id)
      if(!suggested) throw Error('Choose an available small model for Universe suggestions.')
      showSuggestion(suggested)
    }))
    if(spaces?.destination) sheet.append(button('Copy to another Universe',()=>{
      const other=spaces.active==='local'?'Linked workspace':spaces.localLabel||'This computer'
      const confirmation=modal('Copy '+entry.title+'?',()=>navigate(id))
      confirmation.append(el('p','Copy this entry to '+other+'. This keeps the original and adds the copy as reference material.'),
        action('Copy entry',async()=>{
          const destination=await spaces.destination()
          if(!destination?.unlocked()) throw Error('Open '+other+' to unlock it, then try again.')
          const original=entry.original?await client.original(id):null
          if(disposed || dialog!==confirmation) return
          const file=original?new File([original.blob],original.name,{type:original.type}):undefined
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
    sheet.append(button('Edit',()=>edit(entry)),button('Delete',()=>confirmRemoval(entry)))
  }
  function confirmRemoval(entry){
    const sheet=modal('Delete '+entry.title+'?',()=>navigate(entry.id))
    const affected=graph.entries.filter(row=>row.related.includes(entry.id) || universeReferences(row.text).includes(entry.id))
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
        if(existing.original) current.garbage.push(existing.original.id)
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
      const card=el('section','',{class:'universe-setup'})
      const recovery=el('input','',{type:'password',autocomplete:'off','aria-label':'Universe recovery key',spellcheck:'false'})
      recovery.maxLength=43
      const create=()=>{
        const key=client.createRecovery()
        const sheet=modal('Save your Universe recovery key')
        const backup=el('input','',{readonly:'',value:key,'aria-label':'Universe recovery key'})
        sheet.append(el('p','Keep this key somewhere safe. You need it to enroll another browser or recover Universe.'),
          backup,action('I saved the key',async()=>{await client.unlock(key,true);await load()}))
      }
      const unlock=action('Unlock',async()=>{await client.unlock(recovery.value.trim());await load()})
      recovery.onkeydown=event=>{if(event.key==='Enter') unlock.click()}
      card.append(el('h2',exists?'Unlock Universe':'Create your Universe'),
        exists?control('Recovery key',recovery):el('p','Save knowledge, files, and standing instructions for Luma.'),
        exists?unlock:button('Create Universe',create))
      main.replaceChildren(card)
      return
    }
    let contents=await client.snapshot()
    if(disposed || current!==revision) return
    const known=devices(),scope=deviceScope()
    if(scope && known.length){
      const next=known.map(row=>({id:row.id,name:universeName(row.name),platform:row.platform,former:false,scope}))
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
    if(opened) detail(opened)
    if(graph.garbage.length) void client.clean().catch(()=>{})
  }
  void load().catch(error)
  return {show(id){opened=id;if(graph){if(id) detail(id);else close()}},dispose(){
    disposed=true;revision++;map?.dispose();window.removeEventListener('focus',resumeSync);close();host.replaceChildren()
  }}
}

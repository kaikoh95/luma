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
const none='Personal knowledge'
const sourceKinds=new Set(['notes','chats','workflows'])
const nodeId=id=>id==='system'||id==='intelligence'||universeId.test(id)

export function universePage(host,{client,link,navigate,runtime,spaces,devices=()=>[],deviceScope=()=>'',references=()=>[],classify}){
  const css='/universe.css'
  if(!document.querySelector('link[data-universe-css]'))
    document.head.append(el('link','',{rel:'stylesheet',href:css,'data-universe-css':''}))
  const root=el('section','',{class:'universe-page'})
  const header=el('div','',{class:'library-head'})
  const status=el('p','',{role:'status'})
  const switcher=el('div','',{class:'universe-switch cs-map',role:'group','aria-label':'Available Universes'})
  if(spaces){
    if(!document.getElementById('constellation-css'))
      document.head.append(el('link','',{id:'constellation-css',rel:'stylesheet',href:'/constellation.css'}))
    for(const [key,title] of [['local',spaces.localLabel||'This computer'],['linked','Linked workspace']]){
      const item=button(title,()=>spaces.open(key))
      item.setAttribute('aria-pressed',String(spaces.active===key))
      item.prepend(el('span','',{class:'universe-sun','aria-hidden':'true'}))
      item.append(el('small',spaces[key]))
      switcher.append(item)
    }
  }

  const main=el('div'),toolbar=el('div','',{class:'universe-tools'})
  const search=el('input','',{type:'search',placeholder:'Search Universe','aria-label':'Search Universe'})
  root.append(header)
  if(spaces) root.append(switcher)
  root.append(status,toolbar,main)
  host.replaceChildren(root)
  let graph,mode='graph',expanded=new Set(),pending,dialog,opened,revision=0,disposed=false,needsSync=false,checkedSync=false,locked=false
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
    head.append(el('h2',title),button('Close',()=>element.close()))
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
    if(graph) header.append(button('Add entry',()=>edit()),button('Settings',settings),action('Lock',async()=>{
      locked=true
      client.lock()
      await load()
    }))
  }
  const visible=()=>graph.entries.filter(entry=>matchUniverse(entry,search.value))
  function paint(){
    if(!graph) return
    updateTitle()
    const toggle=button(mode==='graph'?'List view':'Graph view',()=>{
      mode=mode==='graph'?'list':'graph'
      paint()
      toolbar.lastElementChild.focus()
    })
    toolbar.replaceChildren(search,toggle)
    const value=search.value.trim(),rows=visible()
    const board=el('div','',{class:mode==='graph' && !value?'universe-graph':'universe-list'})
    function node(title,id,design,size=0){
      const anchor=el('a',title,{href:link(id),class:'universe-node',
        'data-design':design,'data-size':String(Math.min(3,Math.floor(Math.sqrt(size))))})
      anchor.onclick=event=>{
        if(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigate(id)
      }
      return anchor
    }
    const entryNode=entry=>node(entry.title,entry.id,entry.design,entry.related.length+entry.themes.length)
    if(!value || 'system'.includes(value.toLowerCase())) board.append(node('System','system','hole'))
    if(!value || 'luma intelligence'.includes(value.toLowerCase()))
      board.prepend(node('Luma Intelligence','intelligence','sun',graph.themes.length+graph.machines.length))
    if(mode==='list' || value){
      board.append(...rows.map(entryNode))
      if(value && !board.children.length) board.append(el('p','No matching entries.'))
    }else{
      const groups=[{id:'personal',name:none,items:rows.filter(entry=>!entry.machine)},
        ...graph.machines.map(machine=>({id:machine.id,name:machine.name+(machine.former?' · Formerly paired':''),
          items:rows.filter(entry=>entry.machine===machine.id)})),
        ...graph.themes.map(theme=>({id:theme.id,name:theme.title,theme,items:rows.filter(entry=>entry.themes.includes(theme.id))}))]
      for(const group of groups){
        const branch=el('details','',{class:'universe-branch'})
        branch.open=expanded.has(group.id)
        branch.ontoggle=()=>branch.open?expanded.add(group.id):expanded.delete(group.id)
        branch.append(el('summary',group.name+' ('+group.items.length+')'))
        const children=el('div')
        if(group.theme) children.append(button('Manage theme',()=>themeEditor(group.theme)))
        children.append(...group.items.map(entryNode))
        branch.append(children)
        board.append(branch)
      }
      board.append(button('Add theme',()=>themeEditor()))
    }
    const content=[board]
    if(graph.proposals.length){
      const proposals=el('section','',{class:'universe-proposals'})
      proposals.append(el('h2','Learning proposals'))
      for(const row of graph.proposals) proposals.append(button(row.title,()=>proposal(row)))
      content.push(proposals)
    }
    main.replaceChildren(...content)
  }
  search.oninput=paint
  function withForm(title,fields,save){
    const sheet=modal(title),form=el('form'),issue=el('p','',{role:'alert'})
    const submit=el('button','Save',{type:'submit'})
    form.append(...fields,submit,issue)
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
    machine.append(new Option(none,''),...graph.machines.map(row=>new Option(row.name+(row.former?' · Formerly paired':''),row.id,false,entry?.machine===row.id)))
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
    const inputs=[control('Title',title),control('Type',kind),control('Content',text),control('Source',source),
      control('Machine',machine),control('Themes',topics),control('Related entries',related),control('Tags (comma separated)',tags),
      ...(learned?[control('Create suggested theme',themeName)]:[]),
      control('Use as',use),control('Apply',apply),control('Scope terms (comma separated)',scope)]
    if(!entry) inputs.push(control('Original file or recording (up to 25 MiB)',file))
    withForm(entry?'Edit '+entry.title:learned?'Review lesson':'Add entry',inputs,async()=>{
      if(use.value==='instruction' && !text.value.trim()) throw Error('Write the standing instructions.')
      if(apply.value==='always' && (!scope.value.trim() || use.value!=='instruction'))
        throw Error('Choose standing instructions and enter at least one scope term.')
      if(file.files[0]?.size>universeOriginalLimit) throw Error('Choose an original up to 25 MiB.')
      const data={title:universeName(title.value),kind:kind.value,text:text.value.trim(),source:source.value.trim(),
        tags:split(tags.value),machine:machine.value,themes:[...topics.selectedOptions].map(option=>option.value),
        related:[...related.selectedOptions].map(option=>option.value),use:use.value,apply:apply.value,scope:scope.value.trim()}
      if(!data.title) throw Error('Enter a title.')
      if(entry) await client.change(current=>{
        const row=current.entries.find(row=>row.id===entry.id)
        if(!row) throw Error('This entry was removed. Reload Universe.')
        Object.assign(row,data)
      })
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
  }
  function themeEditor(theme){
    const title=el('input','',{required:'',maxlength:'120'}),merge=el('select')
    title.value=theme?.title||''
    merge.append(new Option('Keep separate',''),...graph.themes.filter(row=>row.id!==theme?.id).map(row=>new Option(row.title,row.id)))
    withForm(theme?'Manage theme':'Add theme',[control('Name',title),...(theme?[control('Merge into theme',merge)]:[])],async()=>{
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
        if(merge.value){
          if(!current.themes.some(row=>row.id===merge.value)) throw Error('The destination theme was removed.')
          for(const row of current.entries)
            row.themes=[...new Set(row.themes.map(id=>id===theme.id?merge.value:id))]
          current.themes=current.themes.filter(row=>row!==stored)
        }else{
          if(current.themes.some(row=>row!==stored && row.title.toLowerCase()===name.toLowerCase()))
            throw Error('A theme already has this name.')
          stored.title=name
        }
      })
      await load()
    })
  }
  function settings(){
    const current=graph.settings,learning=el('input','',{type:'checkbox'})
    const provider=el('input','',{maxlength:'120',placeholder:'Selected provider'}),model=el('input','',{maxlength:'200',placeholder:'Automatic'})
    const effort=el('select')
    effort.append(...[['Automatic',''],['Low','low'],['Medium','medium'],['High','high']].map(([name,value])=>new Option(name,value)))
    learning.checked=current.learning!==false
    provider.value=current.provider
    model.value=current.model
    effort.value=current.effort
    const sheet=withForm('Universe settings',[control('Self-improvement',learning),control('Provider connection ID',provider),
      control('Model',model),control('Effort',effort)],async()=>{
      await client.change(data=>{data.settings={learning:learning.checked,provider:provider.value.trim(),model:model.value.trim(),effort:effort.value}})
      await load()
    })
    runtimeControls(sheet)
  }
  function runtimeControls(sheet){
    if(!runtime) return
    const group=el('section','',{class:'universe-runtime'}),statusLine=el('p','',{role:'status'})
    group.append(el('h3','Coordinator access'),statusLine)
    sheet.append(group)
    let checking=false
    function show({expires,paused}={}){
      if(dialog!==sheet) return
      const live=expires>Date.now()
      statusLine.textContent=live?'Authorized until '+new Date(expires).toLocaleString():
        paused?'Sync is paused on this coordinator.':'Universe sync renews when you open it in your linked workspace.'
      group.replaceChildren(group.firstElementChild,statusLine)
      if(runtime.enroll && (paused || !live)) group.append(button(paused?'Resume sync':'Sync now',async()=>{
        if(checking) return
        checking=true
        statusLine.textContent='Syncing to this coordinator…'
        try{show(await runtime.enroll())}
        catch(err){statusLine.textContent=err.message}
        finally{checking=false}
      }),el('p','This computer can use knowledge in scheduled runs until the current account session expires.'))
      if(runtime.link) group.append(el('a','Manage sync in the linked workspace',{href:runtime.link,rel:'noopener noreferrer',target:'_blank','data-universe-portal':''}))
      if(expires && runtime.remove) group.append(button('Pause sync',async()=>{
        if(checking) return
        checking=true
        try{await runtime.remove();show({paused:true})}
        catch(err){statusLine.textContent=err.message}
        finally{checking=false}
      }))
    }
    void runtime.status().then(show).catch(err=>{
      if(dialog!==sheet) return
      statusLine.textContent=err.message
      if(runtime.link) group.append(el('a','Open the linked workspace',{href:runtime.link,rel:'noopener noreferrer',target:'_blank','data-universe-portal':''}))
    })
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
      sheet.append(el('p','Use @System to consult product-managed guidance.'))
      return
    }
    if(id==='intelligence'){
      sheet.append(el('p','Luma retrieves relevant Universe material when a trusted runtime has access.'))
      return
    }
    if(!entry){
      sheet.append(el('p','This entry may have been removed.'))
      return
    }
    if(entry.text) sheet.append(el('p',entry.text,{class:'universe-content'}))
    if(entry.source){
      const [kind,sourceId]=entry.source.split('/')
      if(sourceKinds.has(kind) && universeId.test(sourceId))
        sheet.append(el('a','Open source',{href:link('').replace(/universes\/?$/,'')+kind+(kind==='notes'?'/'+sourceId:'')}))
      else sheet.append(el('p','Source · '+entry.source))
    }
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
    updateTitle()
    toolbar.replaceChildren()
    main.replaceChildren()
    if(!client.unlocked()) main.append(el('div','',{class:'luma-skeleton page-load',role:'status','aria-label':'Loading Universe'}))
    if(!client.unlocked() && runtime?.unlock && !locked){
      try{await client.unlockWithDataKey(runtime.unlock)}catch(error){if(runtime.local) throw error}
      if(disposed || current!==revision) return
    }
    if(!client.unlocked()){
      if(runtime?.unlock && locked){
        const unlock=action('Unlock on this computer',async()=>{locked=false;await load()})
        main.replaceChildren(unlock)
        return
      }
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
    disposed=true;revision++;window.removeEventListener('focus',resumeSync);close();host.replaceChildren()
  }}
}

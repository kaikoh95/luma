import {workflowMessage,workflowPlan,workflowTarget} from './workflow-plan.js'
import {exportControls} from './diagram-export.js'

// Copy instructions into the brief, so each run or schedule owns the exact
// text the user saw. Editing a workflow later never changes an existing task.
export function workflowPicker(items,field){
  items=items?.filter(w=>!w.graph)
  const holder=document.createElement('div')
  holder.className='wf-picker'
  if(!items?.length){
    holder.hidden=true
    return holder
  }
  const label=document.createElement('label'),picker=document.createElement('select')
  label.textContent='Add workflow'
  picker.setAttribute('aria-label','Add workflow')
  picker.add(new Option('Choose a workflow (optional)',''))
  items.forEach((row,i)=>picker.add(new Option(row.name,String(i))))
  const hint=document.createElement('small')
  hint.setAttribute('role','status')
  picker.onchange=()=>{
    const row=items[picker.value]
    picker.value=''
    if(!row) return
    const content=row.prompt+(field.value.trim()?'\n\n'+field.value:'')
    if(field.maxLength>0 && content.length>field.maxLength){
      hint.textContent='Shorten your brief by '+(content.length-field.maxLength)+' characters to add this workflow.'
      return
    }
    field.value=content
    field.dispatchEvent(new Event('input',{bubbles:true}))
    hint.textContent='Instructions added. You can edit this copy.'
    field.focus()
    field.setSelectionRange(content.length,content.length)
  }
  holder.append(label,picker,hint)
  label.htmlFor=picker.id='wf-add-'+crypto.randomUUID()
  return holder
}

function element(tag,text,cls){
  const node=document.createElement(tag)
  if(text) node.textContent=text
  if(cls) node.className=cls
  return node
}
function action(label,handler,cls){
  const button=element('button',label,cls)
  button.type='button'
  button.onclick=handler
  return button
}

const blockPattern=/^```luma-diagram\r?\n[\s\S]*?^```[ \t]*\r?$/gm
function splitDrawing(text=''){
  const parts=Array.from(text.matchAll(blockPattern))
  const block=parts.at(-1)
  if(!block || text.slice(block.index+block[0].length).trim()) return {text}
  return {text:text.slice(0,block.index).trimEnd(),block:block[0]}
}
async function showDrawings(node){
  const value=node.textContent
  if(!value.includes('```luma-diagram')) return
  try{
    const {diagramPreview,diagramReader}=await import('/diagram.js')
    if(node.textContent!==value) return
    let at=0
    const parts=[]
    for(const match of value.matchAll(blockPattern)){
      const preview=diagramPreview(match[0])
      if(!preview) continue
      parts.push(value.slice(at,match.index),diagramReader(preview))
      at=match.index+match[0].length
      if(parts.length>=16) break
    }
    if(parts.length) node.replaceChildren(...parts,value.slice(at))
  }catch{ /* Source text is usable offline. */ }
}
export function workflowLibrary(host,{save,use,run,discover,notify,libraryHeader,libraryBlank,references}){
  const root=element('section',null,'wf-library')
  // Escape and backdrop clicks pause editing. Drafts belong only to this
  // library, workspace and version. Explicit Cancel and Save discard them.
  const drafts=new Map()
  const draftKey=(item,review=false)=>JSON.stringify([item?.id,item?.version,review])
  function resume(item,review){
    const key=draftKey(item,review),draft=drafts.get(key)
    drafts.delete(key)
    return draft
  }
  function keep(item,review,draft){
    drafts.set(draftKey(item,review),draft)
    notify('Draft kept here. Choose '+(review?'Run workflow':item?'Edit':'New workflow')+' to continue.')
  }
  const create=()=>visual && !drafts.get(draftKey())?.simple?flowDialog():edit()
  const top=libraryHeader('workflows',create),add=top.lastElementChild
  const hint=element('p',null,'library-info'),list=element('div',null,'wf-list')
  add.disabled=true
  root.append(top,hint,list)
  host.replaceChildren(root)
  let scope,stamp,editor,devices=[],visual=false
  function reset(){
    drafts.clear()
    if(editor){
      editor.close()
      editor.remove()
      editor=null
    }
    stamp=scope=undefined
    list.replaceChildren()
    top.after(hint)
    hint.textContent=''
    add.disabled=true
  }
  function routeSummary(plan,full=false){
    const route=element('ol',null,full?'wf-route wf-full':'wf-route')
    route.setAttribute('aria-label','Workflow steps')
    const names={human:'Human',luma:'Luma intelligence',result:'Result',phase:'Phase',
      rectangle:'Rectangle',circle:'Circle',ellipse:'Ellipse',diamond:'Diamond',text:'Text box'}
    let phase=0
    for(const [index,node] of plan.route.entries()){
      const device=devices.find(d=>d.id===node.machineId)
      const title=node.kind==='machine'?device?.name||node.text:node.kind==='phase'?'Phase '+(++phase):names[node.kind]
      const item=element('li',null,'wf-node wf-'+node.kind)
      if(full){
        if(node.label) item.append(element('small',node.label))
        if(node.incoming?.instructions) item.append(element('small','Handoff · '+node.incoming.instructions,'wf-handoff'))
        item.append(element('small','Node #'+(index+1),'wf-position'))
      }
      item.append(element('strong',title))
      if(node.kind==='machine' && !device?.online) item.append(element('small',device?'Offline':'Unavailable','wf-offline'))
      if(full){
        if(node.kind!=='machine' && node.text) item.append(element('span',node.text))
        if(node.instructions) item.append(element('span',node.instructions,'wf-instructions'))
        if(node.choice){
          const {id,model,effort,permission}=node.choice
          item.append(element('small',[id==='current'?'Current provider':id,model,effort,permission].filter(Boolean).join(' · ')))
        }else if(node.kind==='machine') item.append(element('small','Machine default'))
      }
      route.append(item)
    }
    return route
  }
  function savedExports(item){
    return exportControls(()=>({kind:'workflow',name:item.name,brief:item.prompt,graph:item.graph,devices}))
  }
  function canOpen(){
    if(!root.isConnected || add.disabled || document.querySelector('dialog[open]')) return false
    // The native close event runs later. An immediate reopen after Escape
    // must not wait for it or share the old form's label IDs.
    editor?.remove()
    return true
  }
  function flowDialog(item,review=false){
    if(!canOpen()) return
    const draft=resume(item,review)
    const dialog=editor=element('dialog',null,'wf-edit '+(review?'wf-review':'wf-builder'))
    const form=element('form'),head=element('div',null,'wf-top')
    const title=element('h2',review?'Run '+item.name+'?':item?'Edit workflow':'New workflow')
    title.id='wf-heading'
    dialog.setAttribute('aria-labelledby',title.id)
    head.append(title)
    form.append(head)
    const name=element('input'),brief=element('textarea'),canvas=element('div',null,'wf-map')
    const error=element('div',null,'wf-error'),footer=element('footer',null,'wf-actions wf-footer')
    const cancel=action('Cancel',()=>dialog.close())
    const submit=element('button',review?'Run in chat':'Save','wf-primary')
    const controller=new AbortController()
    let busy=false,view,dirty=!!draft
    const alert=message=>{error.textContent=message}
    error.setAttribute('role','alert')
    submit.type='submit'
    const field=(caption,control,limit,value='',placeholder='')=>{
      const label=element('label',caption)
      control.maxLength=limit
      control.value=value
      control.placeholder=placeholder
      control.autocomplete='off'
      control.dir='auto'
      label.append(control)
      return label
    }
    brief.rows=2
    if(review){
      const plan=workflowPlan(item.graph)
      // One-off run input stays in the chat, outside the saved workflow export.
      footer.append(savedExports(item))
      if(item.prompt) form.append(element('p',item.prompt,'wf-brief'))
      form.append(routeSummary(plan,true),
        field('Input for this run (optional)',brief,600,draft?.brief,'Add context for the phases…'),
        element('small','Each provider sees the route, its own instructions and the previous result. Your provider rates and limits apply.'))
      submit.disabled=plan.machines.some(id=>!devices.some(d=>d.id===id))
      if(submit.disabled) form.append(element('p','A machine is no longer linked. Edit the workflow to choose another machine.','wf-offline'))
      else if(plan.machines.some(id=>devices.some(d=>d.id===id && !d.online)))
        form.append(element('p','Luma will wait for you to reconnect the offline machine before starting.','wf-offline'))
    }else{
      if(!item) head.append(action('Instructions only',()=>{
        if(busy) return
        if(dirty) return alert('Choose Cancel to discard the current diagram before switching.')
        dialog.close()
        edit()
      }))
      const fields=element('div',null,'wf-fields')
      fields.append(field('Name',name,60,draft?.name??item?.name,'Weekly review'),
        field('Instructions for all phases (optional)',brief,600,draft?.brief??item?.prompt,'Shared context or constraints…'))
      brief.rows=1
      form.append(fields,canvas)
      canvas.setAttribute('aria-busy','true')
      canvas.textContent='Loading workflow…'
      submit.disabled=true
    }
    const confirmation=element('div',null,'wf-confirmation')
    confirmation.append(cancel,submit)
    footer.append(confirmation)
    const content=element('div',null,'wf-form-body')
    content.append(...form.children,error)
    form.append(content,footer)
    dialog.append(form)
    document.body.append(dialog)
    dialog.onclose=()=>{
      controller.abort()
      view?.dispose()
      dialog.remove()
      if(editor===dialog) editor=null
    }
    dialog.onkeydown=e=>e.stopPropagation()
    dialog.oncancel=e=>{
      if(busy) return e.preventDefault()
      if(dirty && !e.defaultPrevented) keep(item,review,{name:name.value,brief:brief.value,graph:view?.read()??draft?.graph})
    }
    const briefMentions=references && instructionMentions(brief,references)
    if(briefMentions){
      brief.closest('label').after(briefMentions.element)
      controller.signal.addEventListener('abort',briefMentions.dispose,{once:true})
    }
    const changed=()=>{dirty=true;alert('')}
    form.oninput=changed
    const configure=async(graph,id)=>{
      const target=workflowTarget(graph,id)
      const device=target && devices.find(d=>d.id===(target.kind==='machine'?target.machineId:'mac'))
      if(!device) return alert('Connect this phase to Luma or choose a machine first.')
      try{
        const {workflowProviderPicker}=await import('/agent-routing.js')
        if(!dialog.open || busy) return
        const node=graph.nodes.find(n=>n.id===id)
        return await workflowProviderPicker({target:device.id,machine:device.name,choice:node.choice,phone:['ios','android'].includes(device.platform),
          inherited:target!==node?target.choice:undefined,discover,signal:controller.signal})
      }catch{alert('Could not load AI settings. Reconnect and try again.')}
    }
    dialog.showModal()
    if(review) cancel.focus()
    else{
      name.focus()
      import('/workflow-canvas.js').then(({workflowCanvas})=>{
        if(!dialog.open) return
        view=workflowCanvas(canvas,{devices,graph:draft?.graph??item?.graph,onChange:changed,configure,references})
        footer.prepend(exportControls(()=>({
          kind:'workflow',name:name.value.trim(),brief:brief.value.trim(),graph:view.read(),devices
        })))
        canvas.removeAttribute('aria-busy')
        submit.disabled=false
      }).catch(()=>{canvas.textContent='Could not load the workflow. Reconnect and try again.'})
    }
    form.onsubmit=async e=>{
      e.preventDefault()
      if(busy || editor!==dialog || !dialog.open || !root.isConnected || submit.disabled) return
      if(!review && !name.value.trim()){alert('Name this workflow first.');return name.focus()}
      busy=submit.disabled=cancel.disabled=true
      form.inert=true
      try{
        const ref=item?{id:item.id,version:item.version}:{}
        if(review){
          const input=brief.value.trim()
          await run(workflowMessage(item.name,input),{...ref,input})
        }else{
          const {graph}=workflowPlan(view.read())
          const result=await save({op:'saveWorkflow',...ref,name:name.value.trim(),prompt:brief.value.trim(),graph})
          if(!result?.workflows?.some(w=>w.name===name.value.trim() && w.graph))
            throw Error('Reopen Workflows to check the saved diagram.')
          notify('Workflow saved')
        }
        dialog.close()
      }catch(e){alert(e.message||'Reconnect and review this workflow.')}
      finally{busy=submit.disabled=cancel.disabled=form.inert=false}
    }
  }
  function edit(item,remove=false){
    if(item?.graph && !remove) return flowDialog(item)
    if(!canOpen()) return
    const dialog=editor=element('dialog',null,'wf-edit')
    const form=element('form'),title=element('h2',remove?'Remove workflow?':item?'Edit workflow':'New workflow')
    title.id='wf-heading'
    dialog.setAttribute('aria-labelledby',title.id)
    form.append(title)
    const name=element('input'),prompt=element('textarea')
    const controller=new AbortController()
    const original=splitDrawing(item?.prompt)
    const draft=remove?null:resume(item)
    let block=draft?.block??original.block??''
    const combined=()=>[prompt.value.trim(),block].filter(Boolean).join('\n\n')
    if(remove) form.append(element('p','Remove “'+item.name+'”? Existing chats, goals and schedules keep their instructions.'))
    else{
      const field=(caption,control,limit,value,placeholder)=>{
        const label=element('label',caption)
        control.maxLength=limit
        control.value=value||''
        control.placeholder=placeholder
        control.autocomplete='off'
        control.dir='auto'
        label.append(control)
        form.append(label)
      }
      field('Name (optional)',name,60,draft?.name??item?.name,'Use the first line')
      field('Instructions',prompt,2000,draft?.prompt??original.text,'Review the brief, find open questions and end with next steps.')
      prompt.rows=7
      if(references){
        const mentions=instructionMentions(prompt,references)
        form.append(mentions.element)
        controller.signal.addEventListener('abort',mentions.dispose,{once:true})
      }
      const area=element('div',null,'wf-canvas'),preview=element('div'),bar=element('div',null,'wf-actions')
      const drop=action('Remove diagram',()=>{block='';paint()},'wf-remove')
      const draw=action('Add diagram',async()=>{
        if(busy || draw.disabled) return
        draw.disabled=true
        try{
          const {editDiagram}=await import('/diagram.js')
          if(!dialog.open) return
          const result=await editDiagram({block,devices,maxLength:2000-prompt.value.trim().length-(prompt.value.trim()?2:0),signal:controller.signal,references})
          if(result && dialog.open){block=result;paint();error.textContent=''}
        }catch{error.textContent='Could not open the diagram. Check the source or reconnect.'}
        finally{draw.disabled=false;if(dialog.open) draw.focus()}
      })
      function paint(){
        preview.textContent=block
        if(block) void showDrawings(preview)
        draw.textContent=block?'Edit diagram':'Add diagram'
        drop.hidden=!block
      }
      area.append(preview,bar)
      bar.append(draw,drop)
      form.append(area)
      paint()
      form.append(element('small','Each task gets an editable copy. Keep passwords and keys out of workflows.'))
    }
    const buttons=element('div',null,'wf-confirmation'),footer=element('footer',null,'wf-footer wf-actions'),error=element('p',null,'wf-error')
    error.setAttribute('role','alert')
    const submit=element('button',remove?'Remove':'Save',remove?'wf-remove':'wf-primary')
    submit.type='submit'
    const cancel=action('Cancel',()=>dialog.close())
    buttons.append(cancel,submit)
    const content=element('div',null,'wf-form-body')
    content.append(...form.children,error)
    footer.append(buttons)
    form.append(content,footer)
    dialog.append(form)
    document.body.append(dialog)
    dialog.onclose=()=>{controller.abort();dialog.remove();if(editor===dialog) editor=null}
    dialog.onkeydown=e=>e.stopPropagation()
    let busy=false
    dialog.oncancel=e=>{
      if(busy) return e.preventDefault()
      if(!remove && !e.defaultPrevented && (name.value!==(item?.name||'') || prompt.value!==original.text || block!==(original.block||'')))
        keep(item,false,{simple:true,name:name.value,prompt:prompt.value,block})
    }
    form.onsubmit=async e=>{
      e.preventDefault()
      if(busy || editor!==dialog || !dialog.open || !root.isConnected) return
      if(!remove && combined().length>2000){
        error.textContent='Shorten this workflow by '+(combined().length-2000)+' characters to fit its drawing.'
        return prompt.focus()
      }
      if(!remove && !combined()){
        error.textContent='Write the instructions first.'
        return prompt.focus()
      }
      const ref=item?{id:item.id,version:item.version}:{}
      cancel.disabled=submit.disabled=busy=true
      name.readOnly=prompt.readOnly=true
      try{
        const result=await save(remove?{op:'removeWorkflow',...ref}:{op:'saveWorkflow',...ref,name:name.value.trim()||(!prompt.value.trim() && block?'Diagram':''),prompt:combined()})
        if(editor!==dialog) return
        if(!result?.workflows) throw Error('Refresh Workflows to check whether this change was saved.')
        dialog.close()
        notify(remove?'Workflow removed':'Workflow saved')
      }catch(e){
        if(editor===dialog) error.textContent=e.message||'Reconnect before saving changes.'
      }finally{
        cancel.disabled=submit.disabled=busy=false
        name.readOnly=prompt.readOnly=false
      }
    }
    dialog.showModal()
    ;(remove?cancel:prompt).focus()
  }
  function render(rows,key,enabled,state){
    if(scope!==key || !Array.isArray(rows) && (editor || drafts.size)) reset()
    scope=key
    visual=state?.agent?.visualWorkflows===true
    devices=diagramDevices(state)
    const localCount=Number.isSafeInteger(state?.localWorkflowCount)?state.localWorkflowCount:0
    const next=JSON.stringify([enabled,visual,localCount,devices.map(d=>[d.id,d.name,d.online]),rows?.map(r=>[r.id,r.version])])
    if(stamp===next) return
    stamp=next
    if(drafts.size){
      const keys=new Set([draftKey(),...rows.flatMap(item=>[draftKey(item),draftKey(item,true)])])
      for(const key of drafts.keys()) if(!keys.has(key)) drafts.delete(key)
    }
    add.disabled=!Array.isArray(rows)
    hint.textContent=add.disabled?'Open this page on the coordinator or in its linked owner workspace.':
      (visual?'Connect phases to machines, then run the workflow in chat.':'Type @ in chats, notes, goals or schedules to use a workflow.')+(enabled?'':' Choose a provider in Settings to run tasks.')
    list.replaceChildren()
    top.after(hint)
    list.parentNode.querySelector('.wf-local')?.remove()
    if(add.disabled) return
    if(localCount>0){
      const local=element('p',localCount+(localCount===1?' workflow is':' workflows are')+
        ' stored on the coordinator only. To share them, open Luma on that computer, then choose Review sync → Sync to my account.','meta')
      list.before(local)
      local.classList.add('wf-local')
    }
    if(!rows.length){
      const empty=libraryBlank('workflows',create)
      empty.classList.add('wf-empty')
      hint.remove()
      list.append(empty)
    }
    for(const item of rows){
      const card=element('article'),heading=element('h3',item.name)
      card.dataset.workflow=item.id
      const detail=element('details'),body=element('p',item.prompt)
      body.dir=heading.dir='auto'
      if(item.prompt.includes('```luma-diagram')) void showDrawings(body)
      detail.append(element('summary','View instructions'),body)
      const controls=element('div',null,'wf-actions')
      if(item.graph){
        const plan=workflowPlan(item.graph)
        card.append(heading,routeSummary(plan))
        if(item.prompt) card.append(detail)
        if(enabled && visual) controls.append(action('Run workflow',()=>flowDialog(item,true),'wf-primary'))
      }else if(enabled){
        for(const [kind,title] of [['chat','Use in chat'],['goal','New goal'],['schedule','Schedule']])
          controls.append(action(title,()=>{
            try{
              const {text,block}=splitDrawing(item.prompt)
              if(kind==='chat' && block) use(kind,text,block)
              else use(kind,item.prompt)
            }catch(error){notify(error.message,true)}
          },kind==='chat'?'wf-use':''))
      }
      const editButton=action('Edit',()=>edit(item))
      editButton.dataset.edit=''
      controls.append(editButton,action('Remove',()=>edit(item,true),'wf-remove'))
      if(item.graph) controls.append(savedExports(item))
      else card.append(heading,detail)
      card.append(controls)
      list.append(card)
    }
  }
  function reveal(id){
    const card=Array.from(list.children).find(c=>c.dataset.workflow===id)
    if(card?.querySelector('.wf-route')){card.querySelector('.wf-actions [data-edit]').click();return true}
    const detail=card?.querySelector('details')
    if(!detail) return false
    detail.open=true
    detail.querySelector('summary').focus({preventScroll:true})
    card.scrollIntoView({block:'nearest'})
    return true
  }
  return {render,reset,reveal}
}

// Mentions are explicitly selected, immutable copies. No name lookup at send
// time, no resolution of pasted text, no recursive expansion of notes or AI output.
// Keep the snapshot readable in plain text receipts and older clients.
const separator='\n\nLuma references\n'
export const referenceMarker=/@(Workflow|Goal|Schedule|Note|Chat|Machine|Tool|Diagram|Beam)\[([^\]\r\n]{1,96})\]/gu
const headline=value=>Array.from(String(value||'').trim().split(/\r?\n/)[0]
  .replace(/\p{C}/gu,' ').replaceAll('[','(').replaceAll(']',')').replace(/\s+/g,' ').trim()).slice(0,46).join('')
export const universeReference=/@Universe\[([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|system)(?:;([^;\]\r\n]{1,960});([^;\]\r\n]{1,960}))?\]/gu
export const universeReferences=text=>{
  const value=String(text||'')
  const ids=[...value.matchAll(universeReference)].map(match=>match[1])
  if(/(^|\s)@System(?:$|[\s.,!?])/i.test(value)) ids.push('system')
  return [...new Set(ids)]
}
function decodeLabel(value){
  try{return decodeURIComponent(value||'')}catch{return ''}
}
const revisionSuffix=/;v=([a-zA-Z0-9_-]{43})$/
export const noteRevisions=text=>[...new Set([...requestText(String(text||'')).matchAll(referenceMarker)]
  .filter(match=>match[1]==='Note').map(match=>revisionSuffix.exec(match[2])?.[1]).filter(Boolean))]
function byRevision(item){
  return item.kind==='Note' && /^[a-zA-Z0-9_-]{43}$/.test(item.version) && (item.text.length>10000 || item.attachments?.length)
}
export function referenceLabel(match){
  if(match[1]==='Note') return '@'+match[2].replace(revisionSuffix,'').replace(/^@/,'')
  if(!match[0].startsWith('@Universe[')) return '@'+match[2]
  return '@'+(decodeLabel(match[2]) || (match[1]==='system'?'System':'Universe entry'))+(match[3]?' · '+decodeLabel(match[3]):'')
}
export function universeReferenceHref(match){
  const scope=/ · ([a-z0-9]{8})$/i.exec(decodeLabel(match[3]))?.[1]
  return (location.pathname.startsWith('/workspace')?'/workspace':'')+'/universes/'+match[1]+(scope?'?space='+scope:'')
}
const referencePart=value=>encodeURIComponent(Array.from(String(value).toWellFormed().trim()).slice(0,80).join(''))
  .replace(/[!*'()_~]/g,char=>'%'+char.charCodeAt(0).toString(16))
function token(row){
  if(byRevision(row)) return '@Note['+row.name.slice(0,49)+';v='+row.version+']'
  if(row.kind==='Beam') return '@Beam['+row.name+']'
  if(row.kind==='Universe'){
    const label=row.universe && [row.name,row.universe].map(referencePart)
    return '@Universe['+row.id+(label && label.every(Boolean)?';'+label.join(';'):'')+']'
  }
  return '@'+row.kind+'['+row.name+']'
}
export function referencePrompt(text){
  if(typeof text!=='string') return false
  const i=text.indexOf(separator)
  if(i<1) return false
  const first=text.slice(i+separator.length).split('\n',1)[0]
  return first.endsWith(' →') && /^@(Workflow|Goal|Schedule|Note|Chat|Machine|Tool|Diagram)\[[^\]\r\n]{1,96}\] →$/u.test(first) &&
    text.slice(0,i).includes(first.slice(0,-2))
}
export const requestText=text=>referencePrompt(text)?text.slice(0,text.indexOf(separator)):text
export const promptLimit=text=>referencePrompt(text)?48*1024:2000

function diagramDevices(state){
  return (state?.devices||[]).filter(d=>d.platform!=='web' && !d.shared && d.accountId==='owner')
}

let workspaceReferences
// Only the two authenticated shells install this handler. Keep private deep
// links in the current history so the dashboard keeps its in-memory session.
export function bindReferenceNavigation(references){
  workspaceReferences=references
  document.addEventListener('click',event=>{
    const link=event.target.closest?.('a.ne-reference,a.lm-mark,.lm-inspect a,.lm-preview a')
    if(!link || event.defaultPrevented || event.button!==0) return
    const url=new URL(link.href)
    if(url.origin!==location.origin || !/^\/(workspace\/)?(universes\/[a-z0-9-]+|notes\/[a-f0-9-]+|remotes\/beams)$/.test(url.pathname)) return
    event.preventDefault()
    event.stopPropagation()
    for(const panel of document.querySelectorAll('dialog[open]:is(.nl-preview,.lm-inspect,.lm-preview)')) panel.close()
    history.pushState(null,'',url.pathname+url.search)
    window.dispatchEvent(new PopStateEvent('popstate'))
  },true)
}

export function referenceSource(state,loadNotes,searchUniverse){
  const source=()=>{
    const s=state()
    if(!s || s.account?.id!=='owner' || !s.agent?.canConfigure) return []
    const rows=[]
    function add(kind,item,title,text,detail=''){
      const name=headline(title)
      if(!name || !text?.trim() || !item.id) return
      rows.push({kind,id:item.id,name,text,detail})
    }
    rows.push({kind:'Beam',id:'beam',name:'Beam',text:'Use the connected Beam profile.',detail:'Browser capability'})
    for(const beam of s.beams||[]) add('Beam',beam,beam.name,'Use this Beam profile.','Connected browser profile')
    for(const w of s.workflows||[]){
      let prompt=w.prompt||''
      if(w.graph) try{
        const {route}=workflowPlan(w.graph)
        prompt=[prompt,...route.map(node=>[node.label,node.text,node.instructions].filter(Boolean).join(' · '))]
          .filter(Boolean).join('\n')
      }catch{}
      add('Workflow',w,w.name,prompt)
    }
    for(const chat of source.chats?.()||[]){
      const text=chat.items.map(item=>[(item.role||'User')+' · '+requestText(item.text||''),
        item.reply?'Luma · '+item.reply:''].filter(Boolean).join('\n')).join('\n')
      add('Chat',chat,chat.title||text,text,s.archivedChatIds?.includes(chat.id)?'Archived':'Conversation')
    }
    for(const d of s.devices||[]){
      if(d.online && d.platform!=='web' && d.capabilities?.length)
        add('Machine',d,d.name,'Use this selected machine for device actions.',
          'Run on '+[d.shared&&d.accountName,d.name,d.platform].filter(Boolean).join(' · '))
    }
    for(const g of s.goals||[]) if(g.owner===s.self && g.mode==='agent')
      add('Goal',g,g.brief,'Status · '+g.state+'\n'+g.brief,g.state)
    for(const s1 of s.schedules||[]) if(s1.owner===s.self && s1.template?.mode==='agent'){
      const detail=[s1.status,s1.cadence,s1.timeZone].filter(Boolean).join(' · ')
      add('Schedule',s1,s1.name||s1.template.brief,detail+'\n'+s1.template.brief,detail)
    }
    if(s.agent.enabled) for(const id of s.agent.tools||[]){
      const label=s.agent.toolNames?.[id]||id.replace(/[._-]/g,' ')
      add('Tool',{id},label,'Use '+id+' if available and appropriate for this task.',id)
    }
    return rows
  }
  // Diagrams can show an offline machine. Only the owner can add paired
  // machines, and only the label and artwork belong in the saved drawing.
  source.devices=()=>{
    const s=state()
    return s?.account?.id==='owner'?diagramDevices(s).map(({name,platform})=>({name,platform})):[]
  }
  source.allowed=()=>state()?.account?.id==='owner' && !!state()?.agent?.canConfigure
  if(loadNotes){
    source.notes=async(query,signal,diagrams=false)=>{
      if(!source.allowed()) return []
      const rows=[],seen=new Set()
      for(let page=0;;page++){
        const result=await loadNotes({op:'list',noteQuery:diagrams?'luma-diagram':query,notePage:page},signal)
        if(!source.allowed() || signal.aborted) return []
        const before=seen.size
        for(const n of result.notes||[]){
          if(!n.id || seen.has(n.id)) continue
          seen.add(n.id)
          const name=headline(n.text.replace(universeReference,(...parts)=>referenceLabel(parts)).replace(referenceMarker,'@$2').replace(/^\s*\x60{3}luma-diagram/,'Diagram'))||headline(n.attachments?.[0]?.name)||'Untitled note'
          const detail=[n.draft?'Draft':'Published',n.excerpt?'':n.text.length.toLocaleString()+' characters',
            (n.updatedAt||n.createdAt||'').slice(0,10)].filter(Boolean).join(' · ')
          const row={kind:'Note',id:n.id,name,text:n.text,detail,version:n.version,excerpt:n.excerpt,attachments:n.attachments}
          if(!diagrams){rows.push(row);continue}
          const full=await source.resolve(row,signal)
          for(const [i,match] of [...full.text.matchAll(blockPattern)].entries()){
            const label=name+' · Diagram '+(i+1)
            if((label+' '+match[0]).toLowerCase().includes(query.toLowerCase()))
              rows.push({kind:'Diagram',id:n.id,name:label,text:match[0],detail})
          }
        }
        if(seen.size===before || !result.totalNotes || seen.size>=result.totalNotes) break
      }
      return rows
    }
    source.resolve=async(item,signal)=>{
      if(!source.allowed()) throw Error('Reopen your workspace to use this note.')
      if(item.excerpt){
        const {note}=await loadNotes({op:'draft',id:item.id},signal)
        if(!source.allowed() || !note || note.id!==item.id || note.version!==item.version)
          throw Error('This note changed. Select its latest version.')
        item={...item,text:note.text,excerpt:false}
      }
      if(!item.text && item.attachments?.length)
        return {...item,text:'Attached files: '+item.attachments.map(file=>file.name).join(', ')}
      return item
    }
  }
  if(searchUniverse) source.universe=async(query,signal)=>{
    if(!source.allowed()) return []
    const entries=await searchUniverse(query,signal)
    if(signal.aborted || !source.allowed()) return []
    return entries.map(row=>({kind:'Universe',id:row.id,name:headline(row.title),universe:row.universe,
      detail:[row.kind,row.universe].filter(Boolean).join(' · '),text:''}))
  }
  return source
}

// Keep a long note out of the conversation flow. The exact same plain text
// sent to the provider remains available in the transcript on demand.
export function referenceReceipt(node){
  if(!node || !referencePrompt(node.textContent)) return markReferences(node)
  const full=node.textContent,brief=requestText(full)
  node.textContent=brief
  markReferences(node)
  const panel=element('details',null,'lm-receipt')
  panel.append(element('summary','Included references'),
    element('div',full.slice(brief.length+separator.length)))
  panel.lastChild.tabIndex=0
  void showDrawings(panel.lastChild)
  node.append(panel)
  return node
}
function activeTokens(raw){
  // A saved snapshot may itself be the starting point of a new schedule.
  // Its existing prompt and all quoted text remain literal.
  if(referencePrompt(raw)) return []
  return [...new Set([...raw.matchAll(referenceMarker),...raw.matchAll(universeReference)].map(m=>m[0]))]
}

export function expandReferences(raw,bindings,checkLength=true){
  const selected=activeTokens(raw).filter(key=>!key.startsWith('@Universe[') && !key.startsWith('@Beam['))
  if(!selected.length) return raw
  const contents=selected.map(key=>{
    const item=bindings.get(key)
    if(!item || token(item)!==key) throw Error('Choose '+key+' from the @ menu to include it, or remove the marker.')
    return key+' →\n'+(byRevision(item)?'Read the selected note revision and its attachments.':item.text)
  })
  const prompt=raw.trimEnd()+separator+contents.join('\n\n')
  const over=checkLength?prompt.length-promptLimit(prompt):0
  if(over>0) throw Error('Shorten the prompt or remove a reference. It is '+over.toLocaleString()+' characters over the limit.')
  return prompt
}

// Only decorate literal text. Never turn a prompt, note, or model reply into HTML.
export function markReferences(node){
  if(!node || node.childElementCount || !node.textContent.includes('@')) return node
  const value=node.textContent,parts=[]
  let cursor=0
  for(const match of [...value.matchAll(referenceMarker),...value.matchAll(universeReference)].sort((a,b)=>a.index-b.index)){
    const id=match[0].startsWith('@Universe[')?match[1]:''
    const link=element(id?'a':'strong',referenceLabel(match),'lm-mark')
    if(id) link.href=universeReferenceHref(match)
    parts.push(value.slice(cursor,match.index),link)
    cursor=match.index+match[0].length
  }
  if(cursor) node.replaceChildren(...parts,value.slice(cursor))
  return node
}

function referenceDestination(row){
  const prefix=location.pathname.startsWith('/workspace')?'/workspace':''
  if(row.kind==='Universe') return universeReferenceHref([...token(row).matchAll(universeReference)][0])
  if(row.kind==='Beam') return prefix+'/remotes/beams'
  if(row.kind==='Note' && /^[a-f0-9-]{36}$/i.test(row.id))
    return prefix+'/notes/'+row.id
}

export async function inspectReference(match,references=workspaceReferences){
  const dialog=element('dialog',null,'lm-refs lm-inspect')
  const body=element('p','Loading…')
  window.LumaModal.header(dialog,referenceLabel(match))
  const controller=new AbortController()
  dialog.append(body)
  document.body.append(dialog)
  dialog.onclose=()=>{controller.abort();dialog.remove()}
  dialog.showModal()
  try{
    let href
    if(match[0].startsWith('@Universe[')){
      href=universeReferenceHref(match)
      body.textContent=match[1]==='system'?'Luma Intelligence guidance on features and how to use them.':'Open the entry to view its contents.'
    }else{
      const revision=match[1]==='Note' && revisionSuffix.exec(match[2])?.[1]
      const rows=match[1]==='Note'?await references?.notes?.(revision?'':match[2],controller.signal):references?.()
      const matches=rows?.filter(row=>row.kind===match[1] && (revision?row.version===revision:row.name===match[2]))||[]
      const row=matches.length===1?matches[0]:undefined
      if(row){
        href=referenceDestination(row)
        body.textContent=(row.excerpt?await references.resolve(row,controller.signal):row).text
      }else body.textContent=matches.length?'Multiple matches. Choose the original again.':'This reference is unavailable.'
    }
    if(href){
      const link=element('a','Open original')
      link.href=href
      dialog.append(link)
    }
  }catch{body.textContent='This reference is unavailable.'}
}

export function instructionMentions(field,references){
  return mentionField(field,{references,chooseReference(from,to,value,item){
    const addition=item?.text && !byRevision(item) && item.kind!=='Beam'?value+'\n'+item.text+'\n':value
    const size=field.value.length-(to-from)+addition.length
    if(field.maxLength>0 && size>field.maxLength){
      field.setCustomValidity('The selected reference does not fit in this instruction.')
      field.reportValidity()
      field.setCustomValidity('')
      return
    }
    field.setRangeText(addition,from,to,'end')
    field.dispatchEvent(new InputEvent('input',{bubbles:true}))
  }})
}
export function mentionField(field,{references,machine,buttonHost,enabled=()=>true,checkLength=true,inlineSearch=false,anchor,chooseReference,searchKind=''}={}){
  const root=element('div',null,'lm-refs')
  const chips=element('div',null,'lm-chips'),feedback=element('div',null,'lm-status')
  const preview=element('div',null,'lm-preview'),menu=element('div',null,'lm-menu')
  const target=()=>anchor?.()||(chips.hasAttribute('contenteditable')?chips:field)
  let drawing,drawController
  if(buttonHost){
    drawing=action('',()=>draw(),'lm-trigger lm-draw')
    drawing.title='Draw a diagram'
    drawing.setAttribute('aria-label',drawing.title)
    drawing.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" stroke-linejoin="round"><rect x="3" y="3" width="9" height="7" rx="2"/><path d="M7 10v6q0 2 2 2h4m-3-3 3 3-3 3"/><rect x="14" y="14" width="7" height="7" rx="2"/></svg>'
    buttonHost.append(drawing)
  }
  const trigger=action(buttonHost?'@':'@ Reference',()=>open(),'lm-trigger')
  trigger.setAttribute('aria-label','Add reference')
  trigger.title='Add a reference'
  feedback.setAttribute('role','status')
  preview.hidden=menu.hidden=true
  menu.id='lm-'+crypto.randomUUID()
  menu.setAttribute('role','listbox')
  menu.setAttribute('aria-label','Luma references')
  if(inlineSearch) menu.classList.add('lm-inline-menu')
  else if(typeof menu.showPopover==='function') menu.popover='manual'
  ;(buttonHost||root).append(trigger)
  root.append(chips,preview,feedback,menu)
  const events=new AbortController(),on=(node,type,fn,capture=false)=>node.addEventListener(type,fn,{signal:events.signal,capture})
  let snapshots=new Map(),shown,previousKeys,range,items=[],index=0,search,delay,frame,watch,composing=false
  const available=()=>!!references && (!references.allowed || references.allowed()) && enabled()
  const option=id=>machine && (machine.options?[...machine.options].some(o=>!o.disabled && o.value===id):machine.allows(id))
  const currentMachine=()=>machine?.options?machine.value:machine?.current()
  function read(){
    const prompt=expandReferences(field.value,snapshots,checkLength)
    if(prompt!==field.value){
      if(!available()) throw Error('Reconnect to the owner workspace to use references.')
      for(const key of activeTokens(field.value)){
        const item=snapshots.get(key)
        if(!item) continue
        if(item.kind==='Machine' || item.kind==='Tool'){
          if(!references().some(r=>r.kind===item.kind && r.id===item.id && r.name===item.name))
            throw Error('This '+item.kind.toLowerCase()+' is unavailable. Remove it or choose another.')
          if(item.kind==='Machine' && (!option(item.id) || currentMachine()!==item.id))
            throw Error('Run on must match the mentioned machine. Choose it again or remove the reference.')
        }
      }
    }
    return prompt
  }
  function close(){
    if(!range && !watch) return
    search?.abort()
    clearTimeout(delay)
    cancelAnimationFrame(frame)
    watch?.abort()
    watch=range=undefined
    if(menu.popover && menu.matches(':popover-open')) menu.hidePopover()
    menu.hidden=true
    menu.replaceChildren()
    items=[]
    for(const attr of ['aria-activedescendant','aria-controls','aria-autocomplete']) target().removeAttribute(attr)
    trigger.setAttribute('aria-expanded','false')
  }
  function addDiagram(block){
    if(!block || !available() || field.disabled || field.readOnly) return
    let n=1
    while(snapshots.has('@Diagram[Drawing '+n+']')) n++
    const start=field.selectionStart
    range={from:start,to:field.selectionEnd,raw:field.value}
    insert({id:crypto.randomUUID(),name:'Drawing '+n,kind:'Diagram',text:block})
  }
  async function draw(key){
    if(drawController || !available() || field.disabled || field.readOnly) return
    close()
    const before=field.value,row=snapshots.get(key)
    const controller=drawController=new AbortController()
    try{
      const {editDiagram}=await import('/diagram.js')
      const block=await editDiagram({block:row?.text,devices:references?.devices?.(),maxLength:5000,signal:controller.signal,references})
      if(!block || controller.signal.aborted || !field.isConnected || field.value!==before || !available()) return
      if(!row) return addDiagram(block)
      const next=new Map(snapshots).set(key,{...row,text:block})
      expandReferences(before,next,checkLength)
      snapshots=next
      show(key)
    }catch(e){feedback.textContent=e.message||'Could not open the drawing.'}
    finally{if(drawController===controller) drawController=null}
  }
  function show(key){
    preview.replaceChildren()
    shown=key
    preview.hidden=!key
    if(!key) return
    const row=snapshots.get(key)
    const bar=element('div',null,'lm-preview-head')
    bar.append(element('strong',row.kind+' · '+row.name),action('Remove',()=>{
      const value=field.value
      show()
      field.value=value.split(key).join('')
      changed(value.indexOf(key))
    },'lm-remove'))
    const hint=row.kind==='Universe'?'The runtime opens this entry when the task runs.':row.kind==='Machine'?'Selected as the task destination.':
      row.kind==='Workflow'?'These instructions will be included.':
      row.kind==='Tool'?'This requests the tool within its existing permissions.':
      'This copy will be included in the prompt.'
    const body=element('p',row.kind==='Universe'?row.detail:row.text)
    body.tabIndex=0
    const href=referenceDestination(row)
    if(href){
      const open=element('a','Open')
      open.href=href
      bar.append(open)
    }
    if(row.kind==='Diagram') bar.append(action('Edit',()=>draw(key)))
    preview.append(bar,body,element('small',hint))
    void showDrawings(body)
  }
  // Keep the native form field as the serialized value. The editing surface
  // uses atomic buttons, with the caret measured in serialized offsets.
  function serialize(node){
    if(node.nodeType===3) return node.data
    if(node.dataset?.marker) return node.dataset.marker
    if(node.nodeName==='BR') return '\n'
    return Array.from(node.childNodes,serialize).join('')
  }
  function caret(){
    const selection=getSelection()
    if(!selection.rangeCount || !chips.contains(selection.anchorNode)) return
    const range=selection.getRangeAt(0)
    const offset=(node,index)=>{
      const prefix=document.createRange()
      prefix.selectNodeContents(chips)
      prefix.setEnd(node,index)
      return serialize(prefix.cloneContents()).length
    }
    return [offset(range.startContainer,range.startOffset),offset(range.endContainer,range.endOffset)]
  }
  function place(at){
    chips.focus({preventScroll:true})
    let i=0
    for(const child of chips.childNodes){
      const length=serialize(child).length
      if(at<=length){
        if(child.nodeType===3) getSelection().collapse(child,at)
        else getSelection().collapse(chips,i+(at?1:0))
        return
      }
      at-=length
      i++
    }
    getSelection().collapse(chips,i)
  }
  function paint(){
    if(anchor || inlineSearch) return
    const raw=field.value,focused=document.activeElement===field || document.activeElement===chips
    const keys=activeTokens(raw)
    if(shown && !keys.includes(shown)) show()
    const signature=JSON.stringify([raw,keys.map(k=>snapshots.has(k))])
    if(previousKeys===signature) return
    previousKeys=signature
    if(!keys.length){
      const was=chips.isContentEditable
      chips.removeAttribute('contenteditable')
      chips.removeAttribute('role')
      chips.removeAttribute('aria-label')
      chips.replaceChildren()
      field.classList.remove('lm-storage')
      if(was && focused) field.focus({preventScroll:true})
      return
    }
    field.classList.add('lm-storage')
    chips.setAttribute('contenteditable','plaintext-only')
    chips.setAttribute('role','textbox')
    chips.setAttribute('aria-label',field.getAttribute('aria-label')||field.placeholder||'Message')
    if(serialize(chips)===raw && [...chips.querySelectorAll('.lm-chip')].length===[...raw.matchAll(referenceMarker),...raw.matchAll(universeReference)].length) return
    const parts=[]
    let cursor=0
    for(const match of [...raw.matchAll(referenceMarker),...raw.matchAll(universeReference)].sort((a,b)=>a.index-b.index)){
      if(match.index<cursor) continue
      const key=match[0],row=snapshots.get(key)
      parts.push(raw.slice(cursor,match.index))
      const chip=action('',()=>{
        close()
        if(row) show(shown===key?undefined:key)
        else inspectReference(match,references)
      },'lm-chip')
      chip.contentEditable='false'
      chip.dataset.marker=key
      const universe=key.startsWith('@Universe[')
      chip.append(element('span',universe?'Universe':match[1]),element('strong',referenceLabel(match).slice(1)))
      chip.title='Review '+referenceLabel(match)
      parts.push(chip)
      cursor=match.index+key.length
    }
    chips.replaceChildren(...parts,raw.slice(cursor))
    if(focused) place(field.selectionStart)
  }
  on(chips,'input',event=>{
    event.stopPropagation()
    const at=caret()
    field.value=serialize(chips)
    if(at) field.setSelectionRange(...at)
    field.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:event.isComposing}))
  })
  on(chips,'keydown',event=>{
    const at=caret()
    if(!at) return
    field.setSelectionRange(...at)
    keydown(event)
    if(event.defaultPrevented || event.isComposing) return
    if(event.key==='Enter'){
      const send=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,shiftKey:event.shiftKey,
        ctrlKey:event.ctrlKey,metaKey:event.metaKey})
      if(!field.dispatchEvent(send)) event.preventDefault()
      else{
        event.preventDefault()
        document.execCommand('insertText',false,'\n')
      }
    }
  })
  function refresh(){
    const ok=available()
    trigger.hidden=inlineSearch || !!anchor || !ok || field.readOnly || field.disabled || referencePrompt(field.value)
    if(drawing) drawing.hidden=trigger.hidden
    root.hidden=!ok && !snapshots.size
    if(range && (!ok || field.readOnly || field.disabled || !field.isConnected)) close()
    paint()
  }
  function restore(saved){
    drawController?.abort()
    close()
    show()
    feedback.textContent=''
    snapshots=new Map(saved)
    refresh()
  }
  function changed(at){
    target().focus({preventScroll:true})
    field.setSelectionRange(at,at)
    field.dispatchEvent(new Event('input',{bubbles:true}))
  }
  async function insert(item){
    if(item.kind==='Note' && !item.search && references.resolve){
      const at=range
      try{
        item=await references.resolve(item,events.signal)
        if(range!==at || events.signal.aborted) return
      }catch(err){feedback.textContent=err.message;return}
    }

    if(!range || range.raw!==field.value || !available() || field.readOnly || field.disabled) return close()
    if(item.search){
      const {from,to}=range
      close()
      if(!chooseReference || inlineSearch) field.setRangeText('@note ',from,to,'end')
      if(chooseReference && !inlineSearch) chooseReference(from,to,'@note ')
      else changed(from+6)
      return
    }
    const {from,to}=range,raw=field.value
    close()
    if(chooseReference){
      const marker=token(item)
      if(!anchor && !inlineSearch) snapshots.set(marker,item)
      return chooseReference(from,to,marker+' ',item)
    }
    let key=token(item)
    const old=snapshots.get(key)
    if(old && (old.id!==item.id || old.text!==item.text)){
      let n=2,next
      do{next={...item,name:item.name+' · '+n++}}while(snapshots.has(token(next)))
      item=next
      key=token(item)
    }
    const left=raw.slice(0,from),right=raw.slice(to)
    const part=(/\S$/.test(left)?' ':'')+key+(/^[\s.,?!]/.test(right)?'':' ')
    const next=left+part+right
    const nextMap=new Map(snapshots).set(key,item)
    try{
      if(referencePrompt(raw)) throw Error('Start a fresh prompt to add more references to this saved copy.')
      if(field.maxLength>0 && next.length>field.maxLength) throw Error('Shorten your message before adding this reference.')
      const used=activeTokens(next)
      if(used.filter(k=>nextMap.get(k)?.kind==='Machine').length>1)
        throw Error('Choose one destination per task. Remove the first machine to switch.')
      if(used.every(k=>k.startsWith('@Universe[')||nextMap.has(k))) expandReferences(next,nextMap,checkLength)
      if(item.kind==='Machine' && !option(item.id)) throw Error('This machine is no longer available.')
    }catch(e){feedback.textContent=e.message;return}
    snapshots=nextMap
    field.value=next
    if(item.kind==='Machine'){
      if(machine.options){
        machine.value=item.id
        machine.dispatchEvent(new Event('change',{bubbles:true}))
      }else machine.select(item.id)
    }
    changed(left.length+part.length)
    feedback.textContent=item.kind==='Machine'?'Run on · '+item.name:
      item.kind==='Note'?item.attachments?.some(f=>['audio','video'].includes(f.kind))?'Includes the note, recordings, saved transcripts and other attachments.':item.attachments?.length?'Includes the note and its attachments.':'Note text will be included in the prompt.':''
  }
  function position(){
    if(inlineSearch || !range || menu.hidden) return
    if(!field.isConnected || !target().getClientRects().length) return close()
    const selection=anchor && target()!==field && getSelection()
    const caret=selection?.rangeCount && target().contains(selection.anchorNode) && selection.getRangeAt(0).getBoundingClientRect()
    const box=caret?.height?caret:target().getBoundingClientRect(),viewport=window.visualViewport
    const x=viewport?.offsetLeft||0,y=viewport?.offsetTop||0
    const w=viewport?.width||innerWidth,h=viewport?.height||innerHeight
    const width=Math.min(w-24,Math.max(Math.min(300,w-24),Math.min(424,box.width)))
    const above=box.top-y-18,below=y+h-box.bottom-18,up=above>below
    menu.style.width=width+'px'
    menu.style.maxHeight=Math.max(72,Math.min(320,up?above:below))+'px'
    menu.style.left=Math.max(x+12,Math.min(box.left,x+w-width-12))+'px'
    menu.style.top=Math.max(y+8,Math.min(y+h-menu.offsetHeight-8,up?box.top-menu.offsetHeight-8:box.bottom+8))+'px'
  }
  function highlight(next){
    index=next
    const option=menu.children[index]
    if(!option || !items.length) return
    for(const node of menu.children) node.setAttribute('aria-selected',String(node===option))
    target().setAttribute('aria-activedescendant',option.id)
    option.scrollIntoView({block:'nearest'})
  }
  function present(rows,message){
    if(!range) return
    items=rows
    menu.replaceChildren()
    target().removeAttribute('aria-activedescendant')
    for(const [i,row] of rows.entries()){
      const entry=element('div',null,'lm-option')
      entry.setAttribute('role','option')
      entry.id=menu.id+'-'+i
      entry.append(element('span',row.kind),element('strong',row.name))
      if(row.detail||row.text) entry.append(element('small',row.detail||row.text))
      entry.onmousedown=e=>e.preventDefault()
      entry.onclick=()=>insert(row)
      menu.append(entry)
    }
    if(!items.length) menu.append(element('p',message||'No matches. Try @note or another name.'))
    menu.hidden=false
    if(menu.popover && !menu.matches(':popover-open')) menu.showPopover()
    target().setAttribute('aria-controls',menu.id)
    target().setAttribute('aria-autocomplete','list')
    trigger.setAttribute('aria-expanded','true')
    position()
    highlight(0)
    frame=requestAnimationFrame(position)
  }
  function suggest(from,to,query){
    close()
    if(!available() || !field.isConnected || !root.isConnected || field.readOnly || field.disabled || referencePrompt(field.value)) return
    show()
    range={from,to,raw:field.value}
    watch=new AbortController()
    const listen=(host,name,fn)=>host?.addEventListener(name,fn,{signal:watch.signal,capture:true})
    if(!inlineSearch){
      listen(document,'pointerdown',e=>{if(!menu.contains(e.target) && e.target!==trigger) close()})
      listen(document,'focusin',e=>{if(e.target!==target() && !menu.contains(e.target)) close()})
      listen(window,'resize',position)
      listen(window.visualViewport,'resize',position)
      listen(document,'scroll',e=>{if(e.target!==menu) position()})
    }
    const filter=query.trimStart().toLowerCase()
    const diagram=/^diagrams?(?:\s+(.*))?$/u.exec(filter)
    const note=diagram || /^notes?(?:\s+(.*))?$/u.exec(filter)
    if(references.notes && note){
      present([],'Searching Notes…')
      const controller=search=new AbortController()
      delay=setTimeout(async()=>{
        try{
          const rows=await references.notes(note[1]||'',controller.signal,!!diagram)
          if(!controller.signal.aborted && field.isConnected) present(rows,'No matching notes. Try a word from the note.')
        }catch{if(!controller.signal.aborted && field.isConnected) present([],'Reconnect and try searching Notes again.')}
      },220)
      return
    }
    const candidates=references().filter(r=>r.kind!=='Machine'||!!chooseReference||option(r.id))
    if(references.notes) candidates.splice(Math.min(2,candidates.filter(r=>r.kind==='Workflow').length),0,
      {kind:'Note',name:'Search Notes',detail:'Type @note and a word from your note',search:true})
    const terms=filter.split(/\s+/)
    const category=['workflow','machine','goal','schedule','tool','chat','beam'].find(k=>terms[0]===k || terms[0]===k+'s')
    if(category) terms.shift()
    const matches=candidates.filter(r=>(!category || r.kind.toLowerCase()===category) &&
      terms.every(term=>(r.kind+' '+r.name+(r.kind==='Tool'?' '+r.id:'')).toLowerCase().includes(term)))
    const universe=/^universes?(?:\s+(.*))?$/u.exec(filter)
    if(references.universe && (!category || universe)){
      const controller=search=new AbortController()
      if(universe) present([],'Searching Universe…')
      else present(matches)
      delay=setTimeout(async()=>{
        try{
          const rows=await references.universe(universe?.[1]??(universe?'':filter),controller.signal)
          if(!controller.signal.aborted && field.isConnected)
            present(universe?rows:[...matches,...rows],universe?'No matching entries in available universes.':undefined)
        }catch{if(!controller.signal.aborted && universe) present([],'Could not search Universes. Try again.')}
      },220)
    }else present(matches)
  }
  function open(kind=''){
    target().focus()
    suggest(field.selectionStart,field.selectionEnd,kind)
  }
  function change(event){
    feedback.textContent=''
    if(shown){
      show()
      for(const b of chips.children) b.setAttribute('aria-expanded','false')
    }
    paint()
    if(composing || event.isComposing || document.activeElement!==target()) return close()
    if(inlineSearch){
      if(field.value.startsWith('@Universe[')) return close()
      return suggest(0,field.value.length,[searchKind,field.value].filter(Boolean).join(' '))
    }
    if(!field.value.includes('@') || field.value.slice(0,field.selectionStart).endsWith('@Beam ')) return close()
    const {selectionStart:from,selectionEnd:to}=field
    const match=from===to && /(?:^|[\s(])@([^@\r\n[\]]{0,112})$/u.exec(field.value.slice(0,to))
    if(match) suggest(to-match[1].length-1,to,match[1])
    else close()
  }
  on(field,'input',change)
  on(field,'compositionstart',()=>{composing=true;close()})
  on(field,'compositionend',e=>{composing=false;change(e)})
  const keydown=e=>{
    if(e.isComposing || composing) return
    if(!chooseReference && !range && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !field.readOnly &&
       e.key==='Backspace' && field.selectionStart===field.selectionEnd){
      const end=field.selectionStart,before=field.value.slice(0,end)
      for(const key of snapshots.keys()){
        const length=before.endsWith(key)?key.length:before.endsWith(key+' ')?key.length+1:0
        if(!length) continue
        e.preventDefault()
        field.setRangeText('',end-length,end,'end')
        changed(end-length)
        return
      }
    }
    if(!range || inlineSearch && e.key==='Escape') return
    if(!inlineSearch && ['Tab','ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return close()
    if(!['ArrowDown','ArrowUp','Enter','Escape'].includes(e.key) || e.shiftKey) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if(e.key==='Escape') return close()
    if(e.key==='Enter'){
      if(items[index]) insert(items[index])
      else close()
    }else if(items.length) highlight((index+(e.key==='ArrowDown'?1:-1)+items.length)%items.length)
  }
  on(field,'keydown',keydown,true)
  if(anchor) on(anchor(true),'keydown',keydown,true)
  refresh()
  return {element:root,open,close,read,refresh,restore,addDiagram,snapshot:()=>new Map(snapshots),
    dispose(){field.classList.remove('lm-storage');drawController?.abort();drawing?.remove();events.abort();close();snapshots.clear();trigger.remove();root.remove()}}
}

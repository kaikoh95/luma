// Copy instructions into the brief, so each run or schedule owns the exact
// text the user saw. Editing a workflow later never changes an existing task.
export function workflowPicker(items,field){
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

export function workflowLibrary(host,{save,use,notify,portal=false}){
  const root=element('section',null,'wf-library')
  const top=element('div',null,'wf-row')
  const add=action('New workflow',()=>edit(),'wf-primary')
  top.append(element(portal?'h1':'h2','Workflows'),add)
  const hint=element('p'),list=element('div',null,'wf-list')
  root.append(top,hint,list)
  host.replaceChildren(root)
  let scope,stamp,editor
  function reset(){
    if(editor){
      editor.close()
      editor.remove()
      editor=null
    }
    stamp=scope=undefined
    list.replaceChildren()
    hint.textContent=''
    add.disabled=true
  }
  function edit(item,remove=false){
    if(editor || document.querySelector('dialog[open]') || !root.isConnected || add.disabled) return
    const dialog=editor=element('dialog',null,'wf-edit')
    const form=element('form'),title=element('h2',remove?'Remove workflow?':item?'Edit workflow':'New workflow')
    title.id='wf-heading'
    dialog.setAttribute('aria-labelledby',title.id)
    form.append(title)
    const name=element('input'),prompt=element('textarea')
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
      field('Name (optional)',name,60,item?.name,'Use the first line')
      field('Instructions',prompt,2000,item?.prompt,'Review the brief, find open questions and end with next steps.')
      prompt.rows=7
      prompt.required=true
      form.append(element('small','Each task gets an editable copy. Keep passwords and keys out of workflows.'))
    }
    const buttons=element('div',null,'wf-actions'),error=element('p',null,'wf-error')
    error.setAttribute('role','alert')
    const submit=element('button',remove?'Remove':'Save workflow',remove?'wf-remove':'wf-primary')
    submit.type='submit'
    const cancel=action('Cancel',()=>dialog.close())
    buttons.append(submit,cancel)
    form.append(error,buttons)
    dialog.append(form)
    document.body.append(dialog)
    dialog.onclose=()=>{dialog.remove();if(editor===dialog) editor=null}
    dialog.onkeydown=e=>e.stopPropagation()
    let busy=false
    dialog.oncancel=e=>{if(busy) e.preventDefault()}
    form.onsubmit=async e=>{
      e.preventDefault()
      if(busy || editor!==dialog || !dialog.open || !root.isConnected) return
      if(!remove && !prompt.value.trim()){
        error.textContent='Write the instructions first.'
        return prompt.focus()
      }
      const ref=item?{id:item.id,version:item.version}:{}
      cancel.disabled=submit.disabled=busy=true
      name.readOnly=prompt.readOnly=true
      try{
        const result=await save(remove?{op:'removeWorkflow',...ref}:{op:'saveWorkflow',...ref,name:name.value,prompt:prompt.value})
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
  function render(rows,key,enabled){
    if(scope!==key || !Array.isArray(rows) && editor) reset()
    scope=key
    const next=JSON.stringify([enabled,rows?.map(r=>r.version)])
    if(stamp===next) return
    stamp=next
    add.disabled=!Array.isArray(rows)
    hint.textContent=add.disabled?'Open this page on the coordinator or in its linked owner workspace.':
      'Save instructions once and add a brief for each chat, goal or schedule.'+(enabled?'':' Enable Agent in Settings to run tasks.')
    list.replaceChildren()
    if(add.disabled) return
    if(!rows.length){
      const empty=element('div',null,'wf-empty')
      empty.append(element('strong','Start with a task you repeat'),element('p','Try a weekly review, a research brief or a meeting follow-up.'))
      list.append(empty)
    }
    for(const item of rows){
      const card=element('article'),heading=element('h3',item.name)
      const detail=element('details'),body=element('p',item.prompt)
      body.dir=heading.dir='auto'
      detail.append(element('summary','View instructions'),body)
      const controls=element('div',null,'wf-actions')
      if(enabled){
        for(const [kind,title] of [['chat','Use in chat'],['goal','New goal'],['schedule','Schedule']])
          controls.append(action(title,()=>{
            try{use(kind,item.prompt)}catch(error){notify(error.message,true)}
          },kind==='chat'?'wf-use':''))
      }
      controls.append(action('Edit',()=>edit(item)),action('Remove',()=>edit(item,true),'wf-remove'))
      card.append(heading,detail,controls)
      list.append(card)
    }
  }
  return {render,reset}
}

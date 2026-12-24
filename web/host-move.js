import {movePlan} from '/host-plan.js'

let instance=0
function node(tag,cls,text){
  const el=document.createElement(tag)
  if(cls) el.className='hm-'+cls
  if(text) el.textContent=text
  if(tag==='button') el.type='button'
  return el
}
function docs(value){
  try{
    const u=new URL(value)
    if(u.origin==='https://github.com' && !u.username && !u.password && !u.search &&
        /^\/[\w.-]+\/[\w.-]+\/blob\/main\/docs\/[\w.-]+\.md$/.test(u.pathname)) return u.href
  }catch{}
}

// What the owner reads before anything starts (docs/move-coordinator.md): one line for each consequence.
// The two lines on agents stand only where an agent connection exists.
export function reviewLines({agents=false}={}){
  return [
    'Your Constellation is offline until the new computer starts.',
    'Only one copy may ever run at a time.',
    'Local Universes and their keys stay on the old computer.',
    'Unsaved drafts and unattached recordings stay on their devices.',
    'The old computer stops being the coordinator.',
    'Paired machines sign in again where they must.',
    ...(agents?['Agent connections stay suspended until you grant them again.',
      'Hosted agent connections need a new sign-in.']:[]),
    'What waits for a press has to be closed first.'
  ]
}

// This view only prepares a plan. It never connects to the proposed machine. Change coordinator shows the review
// first and the plan only after the red last step.
export function hostMove(host,{kind='coordinator',current='',machines=[],portalOrigin='',close,local=false,status,agents=false}={}){
  const id='hm-'+(++instance)+'-'
  const root=node('div'),tabs=node('div','tabs'),panel=node('div','panel')
  root.className='host-move'
  tabs.setAttribute('role','tablist')
  tabs.setAttribute('aria-label','What to move')
  panel.id=id+'plan'
  panel.setAttribute('role','tabpanel')
  const modes=['coordinator','portal']
  let disposed=false,revision=0,reading=false,copying=false,stage='review'
  const currentPlan=n=>!disposed && n===revision && root.isConnected && host.contains(root)
  const buttons=modes.map((value,i)=>{
    const button=node('button','tab',i?'Move portal':'Change coordinator')
    button.id=id+value
    button.setAttribute('role','tab')
    button.setAttribute('aria-controls',panel.id)
    button.onclick=()=>choose(value)
    tabs.append(button)
    return button
  })
  tabs.onkeydown=e=>{
    const index=buttons.indexOf(e.target)
    if(index<0 || e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return
    const next=e.key==='Home'?0:e.key==='End'?1:['ArrowLeft','ArrowRight'].includes(e.key)?1-index:-1
    if(next<0) return
    e.preventDefault()
    choose(modes[next])
    buttons[next].focus()
  }

  const intro=node('div','intro'),source=node('div','source'),warning=node('div','warning')
  const chosen=node('div','source'),review=node('ul','review'),question=node('h3','question')
  review.setAttribute('aria-label','Before you change coordinator')
  review.append(...reviewLines({agents}).map(line=>node('li',null,line)))
  const picker=node('div','target'),label=node('label','label'),machine=node('select','machine')
  label.htmlFor=machine.id=id+'machine'
  machine.autocomplete='off'
  for(const name of machines.map(m=>m?.name).filter(n=>typeof n==='string' && n.trim()))
    machine.add(new Option(name,String(machine.length+1)))
  machine.add(new Option('Another computer','',true,true))
  const customLabel=node('label','label','Computer name (optional)'),custom=node('input','custom')
  customLabel.htmlFor=custom.id=id+'custom'
  custom.autocomplete='off'
  custom.spellcheck=false
  custom.maxLength=48
  custom.placeholder='A short display name'
  picker.append(label,machine,customLabel,custom)

  const check=node('button','readiness','Check readiness'),readout=node('div','readout')
  readout.setAttribute('role','status')
  check.onclick=async()=>{
    const n=revision
    if(!currentPlan(n) || check.hidden || reading) return
    reading=true
    check.setAttribute('aria-disabled','true')
    readout.textContent='Checking this computer…'
    try{
      const result=await status()
      if(!currentPlan(n)) return
      if(typeof result?.ready!=='boolean' || !Array.isArray(result.checks) ||
        !result.checks.every(row=>typeof row?.ok==='boolean' && typeof row.label==='string')) throw Error()
      const list=node('ul','checks')
      for(const {ok,label} of result.checks){
        const li=node('li')
        li.append(node('span',ok?'ok':'attention',ok?'Ready':'Review'),node('span',null,label))
        list.append(li)
      }
      readout.replaceChildren(node('b',null,result.ready?'Ready to proceed':'Review before moving'),list)
    }catch{
      if(currentPlan(n)) readout.textContent='Couldn’t check readiness. Try again on the current computer.'
    }finally{
      if(currentPlan(n)){
        reading=false
        check.removeAttribute('aria-disabled')
      }
    }
  }

  const tools=node('div','tools'),all=node('button','all','Copy all prompts'),steps=node('ol','steps')
  tools.append(node('h3',null,'Move plan'),all)
  const footer=node('div','footer'),guide=node('a','guide','Read the guide ↗'),done=node('button','close','Done')
  guide.target='_blank'
  guide.rel='noopener noreferrer'
  const cancel=node('button','cancel','Cancel'),next=node('button','continue','Continue'),confirm=node('button','confirm')
  cancel.onclick=done.onclick=()=>{if(!disposed) close?.()}
  // Cancel has the focus at the last step, never the red button.
  next.onclick=()=>{if(disposed) return;stage='confirm';update();cancel.focus()}
  confirm.onclick=()=>{if(disposed) return;stage='plan';update();buttons[0].focus()}
  footer.append(guide,cancel,next,confirm,done)
  const announce=()=>{
    const box=node('div','feedback')
    box.setAttribute('role','status')
    return box
  }
  const allFeedback=announce()
  const fallback=node('pre','prompt')
  fallback.tabIndex=0
  fallback.hidden=true
  panel.append(intro,source,chosen,picker,review,question,warning,check,readout,tools,allFeedback,fallback,steps,footer)
  root.append(tabs,panel)
  host.replaceChildren(root)

  function copyAction(button,feedback,text,preview){
    const n=revision
    button.onclick=async()=>{
      if(!currentPlan(n) || copying || !text) return
      const controls=root.querySelectorAll('.hm-copy,.hm-all')
      fallback.hidden=true
      fallback.textContent=''
      for(const el of root.querySelectorAll('.hm-feedback')) el.replaceChildren()
      for(const el of controls) el.setAttribute('aria-disabled','true')
      copying=true
      try{
        await navigator.clipboard.writeText(text)
        if(currentPlan(n)) feedback.textContent=preview?'Prompt copied.':'All prompts copied.'
      }catch{
        if(!currentPlan(n)) return
        feedback.textContent='Copy unavailable. Select the text below to copy it manually.'
        if(preview) preview.open=true
        else{
          fallback.textContent=text
          fallback.hidden=false
        }
      }finally{
        if(currentPlan(n)){
          copying=false
          for(const el of controls) el.removeAttribute('aria-disabled')
        }
      }
    }
  }
  function update(){
    if(disposed) return
    revision++
    copying=reading=false
    all.removeAttribute('aria-disabled')
    check.removeAttribute('aria-disabled')
    const portal=kind==='portal',at=portal?'plan':stage,planned=at==='plan'
    check.hidden=portal || !planned || !local || typeof status!=='function'
    // The destination is chosen in the review, so the red button and the plan name the same one.
    picker.hidden=at==='confirm' || !portal && planned
    review.hidden=at!=='review'
    question.hidden=confirm.hidden=at!=='confirm'
    next.hidden=at!=='review'
    cancel.hidden=planned
    done.hidden=!planned
    warning.hidden=tools.hidden=steps.hidden=readout.hidden=!planned
    custom.hidden=customLabel.hidden=!!machine.value
    const target=machine.value?machine.selectedOptions[0].text:custom.value.trim()||'Another computer'
    const plan=movePlan({kind,current,target,portalOrigin})
    intro.textContent=plan.intro
    warning.textContent=plan.warning||''
    source.replaceChildren()
    chosen.replaceChildren()
    if(!portal && at!=='review') chosen.append('New coordinator',node('bdi',null,target))
    const to='Change coordinator to '+(target==='Another computer'?'another computer':target)
    question.textContent=to+'?'
    confirm.textContent=to
    if(!portal && current) source.append('Current coordinator',node('bdi',null,current))
    if(portal && portalOrigin) source.append('Keep this address',node('bdi',null,portalOrigin))
    label.textContent=portal?'New portal host':'New coordinator'
    const href=docs(plan.guide)
    guide.hidden=!href
    if(href) guide.href=href
    else guide.removeAttribute('href')
    allFeedback.replaceChildren()
    fallback.hidden=true
    fallback.textContent=''
    readout.replaceChildren()
    steps.replaceChildren()
    for(const [i,step] of plan.steps.entries()){
      const li=node('li'),head=node('div','step'),title=node('h4',null,step.title),body=node('div','body',step.body)
      const button=node('button','copy','Copy prompt'),feedback=announce(),preview=node('details','preview')
      title.id=id+'title-'+i
      button.setAttribute('aria-describedby',title.id)
      const text=node('pre','prompt',step.prompt)
      text.tabIndex=0
      const summary=node('summary',null,'View prompt')
      summary.setAttribute('aria-describedby',title.id)
      preview.append(summary,text)
      head.append(node('span','where',step.label),button)
      li.append(head,title,body,feedback,preview)
      copyAction(button,feedback,step.prompt,preview)
      steps.append(li)
    }
    copyAction(all,allFeedback,plan.steps.map(s=>s.prompt).join('\n\n'))
  }
  function choose(next){
    if(disposed) return
    kind=next==='portal'?'portal':'coordinator'
    buttons.forEach((button,i)=>{
      const on=modes[i]===kind
      button.setAttribute('aria-selected',String(on))
      button.tabIndex=on?0:-1
      if(on) panel.setAttribute('aria-labelledby',button.id)
    })
    update()
  }
  machine.onchange=update
  custom.oninput=update
  choose(kind)
  return {dispose(){
    disposed=true
    custom.value=''
    root.replaceChildren()
    root.remove()
  }}
}

import {movePlan} from '/host-plan.js'
import {openBackupForm} from './backup.js'

const GUIDE='https://github.com/kaikoh95/luma/blob/main/docs/move-coordinator.md'
const INTRO='Change which computer keeps your Constellation. Exactly one computer writes at every moment.'
const FAILED='That did not work. Nothing was lost. Try again.'
const SAYS={
  blocked:'Finish or stop what is running first, then try again. A card that waits for a press counts.',
  not_blank:'This Luma already holds data. Only a new, empty Luma takes a move or a backup.',
  move_needs_portal:'Moving needs a portal account. Without one, use a backup.',
  portal_offline:'The portal cannot be reached. Try again when this computer is online.',
  not_chosen:'Switch backups on in Storage first.',
  backup_failed:'The backup could not be made. Nothing was changed.',
  folder_missing:'That folder is not there. Give its full path.',
  invalid_input:'Check the code and the folder.',
  no_move:'That folder holds no move.'
}

let instance=0
function node(tag,cls,text){
  const el=document.createElement(tag)
  if(cls) el.className='hm-'+cls
  if(text) el.textContent=text
  if(tag==='button') el.type='button'
  return el
}
// The caption stands before its control; the box gives the control the look of every field.
function boxed(control){
  const box=node('div')
  box.className='field'
  box.append(control)
  return box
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
    'Luma is offline until the new computer starts.',
    'Only one copy may ever run.',
    'Notes, chats, recordings, workflows, Universes, people and settings move with it.',
    'Unsaved drafts and unattached recordings stay on this device.',
    'The old computer stops.',
    'Each phone and computer pairs once more.',
    ...(agents?['Agent connections stay suspended until you grant them again.',
      'Hosted agent connections need a new sign-in.']:[]),
    'Anything that waits for a press has to be closed first.'
  ]
}

// This view only prepares a plan. It never connects to the proposed machine. Change coordinator shows the review
// first and the plan only after the red last step.
export function hostMove(host,{kind='coordinator',current='',machines=[],portalOrigin='',close,local=false,call,recordings,agents=false}={}){
  const id='hm-'+(++instance)+'-'
  const root=node('div'),tabs=node('div','tabs'),panel=node('div','panel')
  root.className='host-move'
  tabs.setAttribute('role','tablist')
  tabs.setAttribute('aria-label','What to move')
  panel.id=id+'plan'
  panel.setAttribute('role','tabpanel')
  const modes=['coordinator','portal']
  let disposed=false,revision=0,busy=false,copying=false,stage='review'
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
  picker.append(label,boxed(machine),customLabel,boxed(custom))

  const act=node('div','act'),elsewhere=node('div','elsewhere')
  const bring=node('button','bring','Bring Luma to this computer'),reopen=node('button','reopen','Open a backup here')
  elsewhere.append(bring,reopen)
  bring.onclick=()=>{if(disposed) return;stage='bring';update()}
  reopen.onclick=()=>{if(disposed) return;stage='open';update()}

  // Each device that came by name, with the paired devices of the same account that it may be.
  const again=node('div','again')
  function drawWaiting(answer){
    if(disposed) return
    again.replaceChildren()
    if(!answer?.waiting?.length) return
    again.append(node('h3',null,'Devices to pair again'),node('p',null,'Pair each one, then say which it is. It gets its rights back.'))
    for(const was of answer.waiting){
      const paired=answer.devices.filter(d=>d.accountId===was.accountId)
      const pick=node('select','pick'),title=node('label','label',was.name),told=node('p','told')
      pick.id=title.htmlFor=id+'was-'+was.id
      told.setAttribute('role','status')
      for(const d of paired) pick.add(new Option(d.name,d.id))
      const give=node('button','match','This is it')
      give.disabled=!paired.length
      give.onclick=async()=>{
        try{ drawWaiting(await call('move.match',{device:pick.value,was:was.id})) }
        catch{ if(!disposed) told.textContent=FAILED }
      }
      again.append(title,pick,give,told)
    }
  }
  if(local && call) Promise.resolve(call('move.waiting',{})).then(drawWaiting,()=>{})

  const field=(name,text)=>{
    const input=node('input',name),title=node('label','label',text)
    input.id=title.htmlFor=id+name
    input.autocomplete='off'
    input.spellcheck=false
    return {input,all:[title,boxed(input)]}
  }
  // One press at a time. What a door refuses is said in words, and nothing of it is shown as it came.
  const press=(name,text,told,run)=>{
    const button=node('button',name,text)
    button.onclick=async()=>{
      const n=revision
      if(!currentPlan(n) || busy) return
      busy=true
      button.setAttribute('aria-disabled','true')
      told.textContent='Working…'
      try{
        const said=await run()
        if(!currentPlan(n)) return
        told.textContent=said?.ok===false?SAYS[said.code]??FAILED:said?.text??''
      }catch(error){
        if(currentPlan(n)) told.textContent=SAYS[error?.code??error?.message]??FAILED
      }finally{
        busy=false
        button.removeAttribute('aria-disabled')
      }
    }
    return button
  }
  const said=()=>{
    const box=node('p','told')
    box.setAttribute('role','status')
    return box
  }
  const actions={
    move(){
      if(!local || !call){
        act.append(node('p',null,'Open Luma on the computer that is the coordinator now and choose Change coordinator there.'))
        return
      }
      const kept=node('ul','kept'),code=field('code','Code that the new computer shows'),
        folder=field('folder','Folder that both computers can reach, as a full path'),told=said()
      const n=revision
      Promise.resolve(recordings?.()).then(takes=>{
        if(!currentPlan(n) || !takes?.length) return
        kept.append(...takes.map(take=>node('li',null,'Stays on this device: '+take.title)))
      },()=>{})
      act.append(
        node('p',null,'On the new computer, open Luma, choose Change coordinator, then “Bring Luma to this computer”. Each phone and computer pairs once more.'),
        kept,...code.all,...folder.all,
        press('go','Move now',told,async()=>{
          const answer=await call('move.prepare',{code:code.input.value.trim(),folder:folder.input.value.trim()})
          return answer.ok?{text:'Everything is in “'+answer.name+'”. Finish on the new computer, then quit Luma here. To call the move off, quit Luma, open it again and choose “This computer stays”.'}:answer
        }),
        node('p',null,'Without a portal account: switch backups on, retire this computer, then open the backup on the new one.'),
        press('retire','Back up and retire this computer',told,async()=>{
          const answer=await call('move.retire',{})
          return answer.ok?{text:'This computer no longer writes. Open the backup on the new computer, then quit Luma here.'}:answer
        }),
        told)
    },
    bring(){
      const shown=node('pre','prompt'),folder=field('folder','Folder that the old computer wrote, as a full path'),told=said()
      shown.tabIndex=0
      shown.hidden=true
      act.append(
        press('offer','Show this computer’s code',told,async()=>{
          const answer=await call('move.offer',{})
          if(!answer.ok) return answer
          shown.textContent=answer.code
          shown.hidden=false
          return {text:'Enter this code on the old computer, then give the folder it wrote.'}
        }),
        shown,...folder.all,
        press('go','Bring it here',told,async()=>{
          const answer=await call('move.accept',{folder:folder.input.value.trim()})
          return answer.ok?{text:'It is here. Quit Luma and open it again. Then pair each phone and computer once more.'}:answer
        }),
        told)
    },
    open(){
      act.append(openBackupForm({document,open:asked=>call('backup.open',asked)}),
        node('p',null,'After the backup is open, quit Luma and open it again.'))
    }
  }

  const tools=node('div','tools'),all=node('button','all','Copy all prompts'),steps=node('ol','steps')
  tools.append(node('h3',null,'Move plan'),all)
  const footer=node('div','footer'),guide=node('a','guide','Read the guide ↗'),done=node('button','close','Done')
  footer.setAttribute('data-actions','')
  guide.setAttribute('data-side','')
  guide.target='_blank'
  guide.rel='noopener noreferrer'
  const cancel=node('button','cancel','Cancel'),next=node('button','continue','Continue'),confirm=node('button','confirm')
  for(const button of [next,confirm,done]) button.classList.add('primary')
  cancel.onclick=done.onclick=()=>{if(!disposed) close?.()}
  // Cancel has the focus at the last step, never the red button.
  next.onclick=()=>{if(disposed) return;stage='confirm';update();cancel.focus()}
  confirm.onclick=()=>{if(disposed) return;stage='move';update();buttons[0].focus()}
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
  panel.append(intro,source,chosen,picker,review,question,warning,act,elsewhere,again,tools,allFeedback,fallback,steps,footer)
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
    copying=false
    all.removeAttribute('aria-disabled')
    const portal=kind==='portal',at=portal?'plan':stage,acting=['move','bring','open'].includes(at)
    // The destination is chosen in the review, so the red button names the same one.
    picker.hidden=!portal && at!=='review'
    review.hidden=at!=='review'
    question.hidden=confirm.hidden=at!=='confirm'
    next.hidden=at!=='review'
    cancel.hidden=portal || acting
    done.hidden=!portal && !acting
    elsewhere.hidden=again.hidden=at!=='review' || !local || !call
    act.hidden=!acting
    warning.hidden=tools.hidden=steps.hidden=!portal
    custom.hidden=customLabel.hidden=!!machine.value
    const target=machine.value?machine.selectedOptions[0].text:custom.value.trim()||'Another computer'
    const plan=portal?movePlan({target,portalOrigin}):{intro:INTRO,warning:'',guide:GUIDE,steps:[]}
    intro.textContent=plan.intro
    warning.textContent=plan.warning||''
    source.replaceChildren()
    chosen.replaceChildren()
    if(!portal && (at==='confirm' || at==='move')) chosen.append('New coordinator',node('bdi',null,target))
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
    steps.replaceChildren()
    act.replaceChildren()
    if(acting) actions[at]()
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

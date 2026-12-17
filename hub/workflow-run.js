import {randomUUID} from 'node:crypto'
import {workflowMessage,workflowPlan} from '../web/workflow-plan.js'
import {referencePrompt,expandReferences} from '../web/workflows.js'
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'
import {workflowsFor} from './agent-goals.js'
import {sensitive} from './agent-handoffs.js'
import {checkDelegate,checkLuma} from './luma-agent.js'

// Route numbers match the run review. Only structure crosses between
// machines. Other steps' prompts and provider choices stay with their owners.
function position(route,index){
  return route.map(({kind},i)=>{
    const part='#'+(i+1)+' '+kind
    return i===index?'['+part+']':part
  }).join(' → ')
}

function stepMessage(step,previous=''){
  const refs=new Map()
  function reference(name,text,kind='Workflow'){
    const marker='@'+kind+'['+name+']'
    refs.set(marker,{kind,name,text})
    return marker
  }
  const task=step.header.length+step.prompt.length+2<=2000?step.prompt:reference('Step instructions',step.prompt)
  const text=[step.header,task,previous && reference('Previous result',previous,'Note')].filter(Boolean).join('\n\n')
  return refs.size?expandReferences(text,refs):text
}

// Only the owner can name an exact saved version in a fresh Luma chat.
// Neither natural language nor a pasted diagram is an execution token.
export function prepareWorkflow(hub,self,ref,text){
  const saved=workflowsFor(hub,self)?.find(w=>w.id===ref.id && w.version===ref.version)
  requireThat(saved?.graph,409,'Reopen Workflows and review the latest version before running it.')
  const input=ref.input||''
  requireThat(typeof input==='string' && input.length<=600 && input.isWellFormed() && !input.includes('\0') &&
    workflowMessage(saved.name,input)===text,400,'Check the workflow name and input.')
  const {steps,route}=workflowPlan(saved.graph)
  const common=[saved.prompt,input.trim()].filter(Boolean).join('\n')
  for(const s of steps){
    const human=s.kind==='human'
    const instructions=[...s.labels,s.text].join('\n')
    s.prompt=human?instructions:[common,s.machineInstructions,instructions].filter(Boolean).join('\n\n')
    requireThat(!sensitive(s.prompt) && !referencePrompt(s.prompt),400,'Leave credentials and nested references out of the workflow.')
    if(human) requireThat(s.prompt.length<=1000,400,'Shorten the Human question and its incoming instructions to 1,000 characters.')
    else{
      s.header='Workflow path: '+position(route,s.index)+'\nComplete only the bracketed step. Luma handles the next handoff.'
      try{stepMessage(s)}
      catch{throw new Problem(400,'Shorten the instructions or input for workflow node #'+(s.index+1)+'.')}
    }
    s.target=s.machine||baseId
  }
  return steps
}

function machine(hub,self,target){
  checkDelegate(hub,self,target)
  const device=hub.device(target,self)
  requireThat(!device.shared && device.accountId==='owner',403,'Choose a machine on your own account.')
  return device
}

function selected(hub,self,step){
  machine(hub,self,step.target)
  if(!step.pick) return
  const selection=hub.agent.chatSelection(self,step.target,step.pick)
  requireThat(selection.host===step.target,409,'The machine changed.')
  return selection
}
function defaultLabel(provider){
  const config=provider.options||{}
  const model=config.model||config.cliDefaults?.model
  const effort=config.effort||(model===config.cliDefaults?.model?config.cliDefaults?.effort:'')
  const mode=config.permissions?.chat||config.permissions?.default||config.cliDefaults?.permission||config.defaultPermission
  const permission=config.permissionModes?.find(m=>m.id===mode)?.label||mode
  return [provider.name,model,effort,permission].filter(Boolean).join(' · ')
}

// Only ask before a dispatch. A failure after dispatch is never retried.
// The approval names an exact provider on the original machine for one
// phase. Check the inventory again after the human has made a decision.
async function resolveStep(sessions,row,step,index,views,check){
  const {hub}=sessions,{self}=row,{target,choice}=step
  if(target===baseId && !choice) return
  // Keep the AI host chosen at preflight. A phone becoming unavailable
  // mid-workflow must not send its instructions to a different provider.
  const pinned=!!(choice || step.pick)
  if(step.pick){
    try{return selected(hub,self,step)}
    catch(error){if(!(error instanceof Problem)) throw error}
  }
  for(;;){
    check()
    const device=hub.device(target,self)
    requireThat(!device.shared && device.accountId==='owner' && device.platform!=='web',403,'Choose a machine on your own account.')
    // An action-only phone remains the destination. The coordinator
    // supplies reasoning unless an on-device choice was pinned.
    if(!pinned && ['android','ios'].includes(device.platform) && device.online &&
        device.capabilities.length && (step.coordinator || !hub.agent.chatHost(self,target))){
      step.coordinator=true
      return
    }
    let view=views?.get(target)
    if(!view && device.online && device.capabilities.length && (target===baseId || hub.agent.chatHost(self,target))){
      view=await hub.agent.chatProviders(self,target)
      check()
      if(view.host!==target) view=undefined
      else views?.set(target,view)
    }
    const review=(message,action)=>sessions.handoffs.request(row,{kind:'approval',machine:device.name,
      message:'Step '+(index+1)+' · '+message,action},sessions.signal())
    if(view){
      // A new name or provider revision cannot silently replace an earlier
      // selection after an approval or a long-running preceding step.
      if(!step.pick){
        step.pick={...(choice||{id:view.defaultProvider}),revision:view.revision}
        try{return selected(hub,self,step)}
        catch(error){if(!(error instanceof Problem)) throw error}
      }
      const provider=view.providers.find(p=>p.id===view.defaultProvider)
      if(provider){
        const pick={id:provider.id,revision:view.revision}
        const fallback={...step,pick}
        let valid
        try{valid=selected(hub,self,fallback)}
        catch(error){if(!(error instanceof Problem)) throw error}
        if(valid){
          await review('The selected AI settings are unavailable or have changed. Use the default on '+device.name+
            ' for this step only?'+(provider.external?' Your provider rates and limits apply.':''),
            'Use '+defaultLabel(provider).slice(0,480))
          check()
          step.pick=pick
          try{return selected(hub,self,step)}
          catch(error){if(!(error instanceof Problem)) throw error}
          views?.delete(target)
          continue
        }
      }
    }
    await review('Reconnect '+device.name+' and check Luma intelligence there. Approve to check again, or decline to stop.',
      'Check the same machine again')
    views?.delete(target)
    delete step.pick
  }
}

export async function runWorkflow(sessions,row,steps,allowed){
  const {hub}=sessions,{self}=row
  const engine={name:'Luma workflow',type:'command'}
  const agent=row.agent={startedAt:new Date().toISOString(),steps:[],stepCount:0,files:[],provider:allowed.name,
    goal:row.text,modelLed:true,autoSteps:true,rounds:0}
  const check=()=>{
    sessions.check()
    checkLuma(hub,self)
    requireThat(hub.agent.authorize(self).runRevision===allowed.runRevision,409,'Luma intelligence changed. Review this workflow.')
  }
  const progress=detail=>{check();sessions.mark(row,'running',detail);hub.save()}
  let output='',answer=''
  try{
    progress('Checking workflow settings')
    const views=new Map()
    for(const [i,step] of steps.entries()){
      if(step.kind!=='human') await resolveStep(sessions,row,step,i,views,check)
    }
    check()
    row.delegating=true
    for(const [i,step] of steps.entries()){
      const {kind,prompt,target}=step
      const human=kind==='human'
      const pick=human?undefined:await resolveStep(sessions,row,step,i,null,check)
      check()
      const title='Step '+(i+1)+' of '+steps.length+' · #'+(step.index+1)+' '+step.kind+' · '+(human?'Your input':machine(hub,self,target).name)
      const receipt={title,state:'running',detail:human?'Waiting for your answer':'Working',
        tool:human?'askUser':'agents.delegate',...(!human?{target}:{})}
      agent.steps.push(receipt)
      agent.stepCount++
      progress(title)
      if(human){
        const reply=await sessions.handoffs.request(row,{kind:'question',message:prompt},sessions.signal())
        check()
        answer=[answer,prompt+' '+reply.answer].filter(Boolean).join('\n')
        receipt.detail='Answered'
      }else{
        requireThat(!sensitive(output),409,'The last result may contain private information. Review it in the step chat.')
        // Results are prior context only. Never concatenate an agent's output
        // into the instructions, change the next target or forward a grant.
        let context=[answer?'Human input: '+answer:'',output?'Previous result: '+output:''].filter(Boolean).join('\n')
        // Even the smallest provider history window must fit the entire result.
        const referenceResult=context.length>580
        let text
        try{text=stepMessage(step,referenceResult?context:'')}
        catch{throw new Problem(409,'The last result is too long to pass on. Review it in the step chat.')}
        if(referenceResult){
          // The full result is already included in a bounded reference.
          context=''
        }
        const result=await sessions.ask(self,{chatId:randomUUID(),turnId:randomUUID(),text,
          target,context,agent:true,modelFirst:true},undefined,undefined,row,undefined,{selection:pick})
        check()
        const child=result.session
        requireThat(child?.state==='complete' && child.target===target && !child.agent?.resume &&
          !child.scheduleDraft && !result.failed && result.reply?.trim(),409,
          'Step '+(i+1)+' did not finish. Review its chat before running the workflow again.')
        output=result.reply
        answer=''
        receipt.detail='Finished'
      }
      receipt.state='done'
    }
    return {reply:output,engine,job:null}
  }catch(error){
    check()
    const last=agent.steps.at(-1)
    const reply=error instanceof Problem?error.message:'This workflow stopped. Review the last step before trying again.'
    if(last?.state==='running') Object.assign(last,{state:'failed',detail:'Stopped'})
    return {reply,failed:true,engine,job:null}
  }
}

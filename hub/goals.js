import {createAgentGoal,manageAgentGoal,changeWorkflow} from './agent-goals.js'
import {table,classicOffline} from './automations-classic.js'
import {baseId} from './coordinator.js'
import {markLocalGoal,markLocalNote} from './local-work.js'
import {replaceNoteText} from './note-files.js'
import {recordRun,activeRun} from './run-history.js'
import { randomUUID } from 'node:crypto'
import { requireThat, Problem, notesRefused } from './core.js'
import { replayCommand, canAutomate } from './requests.js'
import { plan, delayStep } from './planner.js'
import { checkLength } from './outline.js'
import {hubHelper} from './helper-calls.js'
import {requestFor} from './intelligence.js'
import {checkPlan,checkTarget,routing} from './destinations.js'

const stageNames = {draft:'Draft the requested text',check:'Check it against your brief',
  revise:'Revise the draft',save:'Save the final version to Luma Notes'}
const mark = (s,state,detail='') => Object.assign(s,{state,detail})
const terminal = g=>['cancelled','complete'].includes(g.state)

// A stop left this goal between a step and its job. It is never run a second time.
const interruptedText='Interrupted. Check the output before retrying.'
const interrupted=goal=>{
  if(goal.mode==='agent') return false
  const step=goal.steps[goal.index]
  return goal.state==='active' && step?.state==='running' && !step.jobId && !(step.kind==='wait' && Number.isFinite(step.until))
}

// Persist the next work item before any side effect. Never replay an indeterminate operation.
export class Goals {
  constructor(hub,start=true) {
    this.hub=hub
    this.inFlight=new Set()
    // At v1 nothing of today's start runs (Contract 5.18, 8): the first tick looks at the new rows.
    this.looked=start
    if(start) for(const goal of hub.data.goals) if(interrupted(goal)) this.block(goal,goal.steps[goal.index],interruptedText)
  }
  handle(input,owner=baseId,requestRoute,targets=[]) {
    let {op,id,brief,target=baseId,mode,index,autoRun}=input
    const hub=this.hub
    hub.identity(owner)
    if(op==='saveWorkflow' || op==='removeWorkflow') return changeWorkflow(hub,owner,input)
    if(op==='createAgent') return createAgentGoal(hub,owner,input)
    const t=table(hub,'goals',owner),goals=t.rows
    if(op==='fromJob' || op==='create') requireThat(!hub.agent?.canConfigure?.(owner),409,'Start a new Agent goal instead.')
    if(op==='fromJob') {
      const job=hub.data.jobs.find(j=>j.id===id && j.from===owner && j.status==='done')
      requireThat(job,404,'No matching completed request.')
      checkTarget(hub,owner,job.target,job.action)
      const line=replayCommand(job)
      const parsed=plan(line,hub.device(job.target,owner),hub.devices(owner))
      requireThat(line && !/[\r\n]|\s+then\s+/i.test(line) && job.action===parsed?.action && job.value===parsed?.value,400,'This action needs a new plan. Check its arguments and try again.')
      return this.handle({op:'create',mode:'routine',brief:line,target:job.target},owner)
    }
    if(op==='create') {
      requireThat(typeof brief==='string' && brief.trim() && brief.length<=1500,400,'Write a goal of up to 1,500 characters.')
      const device=hub.device(mode==='write'?owner:target,owner)
      const steps=[]
      if(mode==='write') {
        requireThat(hub.hasAI(owner),400,'Enable AI on the coordinator first.')
        for(const [kind,title] of Object.entries(stageNames)) steps.push({kind,title:kind==='save' && owner!==baseId?'Save the final draft in this goal':title,state:'queued',detail:''})
      } else {
        const route=requestRoute || routing(hub,owner,device)
        const lines=brief.split(/\n|,\s*then\s+|\s+then\s+/i).map(line=>line.trim()).filter(Boolean)
        requireThat(lines.length<=8 && lines.length,400,'Choose one to eight actions.')
        for(const line of lines) {
          const pause=delayStep(line)
          if(pause){
            requireThat(!pause.error,400,pause.error)
            steps.push(pause)
            continue
          }
          const explicit=targets[steps.length]
          const planner=explicit?routing(hub,owner,hub.device(explicit,owner),true):route
          const found=planner.parse(line)
          requireThat(found?.action,400,found?.reply || 'Unrecognized step “'+line+'”. Use a command from Actions, one per line.')
          const destination=planner.choose(found.action)
          const receiver=checkTarget(hub,owner,destination.id,found.action)
          const checked=plan(line,receiver,hub.devices(owner))
          requireThat(checked?.action===found.action && checked.value===found.value,409,'The destination changed. Review the plan and try again.')
          steps.push({kind:'action',title:found.summary,action:found.action,value:found.value,text:line,state:'queued',detail:'',
            ...(receiver.id!==target?{target:receiver.id}:{})})
        }
      }
      const recipients=new Set(steps.filter(s=>s.kind==='action').map(s=>s.target||target))
      if(recipients.size===1) target=[...recipients][0]
      requireThat(goals.filter(g=>!g.scheduleId && (g.owner||baseId)===owner).length<(owner===baseId?100:20),409,'Remove an old goal first.')
      const goal={id:randomUUID(),owner,mode:mode==='write'?'write':'routine',brief:brief.trim(),
        target:mode==='write'?owner:target,steps,index:0,state:'planned',createdAt:new Date().toISOString()}
      goals.unshift(goal)
      markLocalGoal(hub,owner,goal.id)
      return t.keep(()=>({goal}))
    }
    const goal=goals.find(g=>g.id===id && (g.owner||baseId)===owner)
    requireThat(goal,404,'Goal not found.')
    if(goal.mode==='agent') return manageAgentGoal(hub,goal,op,t)
    const step=goal.steps[goal.index]
    if(op==='start' && goal.state==='planned') {
      checkPlan(hub,owner,goal)
      const eligible=canAutomate(hub,owner,goal)
      requireThat(autoRun===undefined || typeof autoRun==='boolean',400,'Choose whether actions should run automatically.')
      requireThat(!autoRun || eligible,403,'Only eligible actions on your own devices can be approved together.')
      goal.autoRun=autoRun===undefined?eligible:autoRun
      goal.state='active'
    }
    else if(op==='retarget' && goal.state==='planned' && goal.mode==='routine') {
      const entry=Number.isInteger(index) && goal.steps[index]
      requireThat(entry?.kind==='action',400,'Select an action step.')
      const next=plan(entry.text,hub.device(target,owner),hub.devices(owner))
      requireThat(next?.action===entry.action && next?.value===entry.value,400,'That device cannot perform this step.')
      checkTarget(hub,owner,target,entry.action)
      entry.target=target
    } else if(op==='revise' && goal.mode==='write' && goal.state==='review') {
      if(goal.scheduleId) requireThat(!activeRun(goals,goal.scheduleId),409,'Finish or stop the current run before revising an earlier one.')
      requireThat(typeof brief==='string' && brief.trim() && brief.length<=700,400,'Give up to 700 characters of feedback.')
      goal.feedback=brief.trim()
      goal.steps[0].detail=goal.steps[2].detail
      goal.index=1
      for(const step of goal.steps.slice(1)) {
        delete step.attempts
        delete step.correction
        mark(step,'queued')
      }
      goal.state='active'
    } else if(op==='retry' && goal.state==='blocked') {
      checkPlan(hub,owner,goal,goal.index)
      goal.state='active'
      delete step.jobId
      delete step.attempts
      mark(step,'queued')
    } else if(op==='accept' && goal.state==='review') goal.state='complete'
    else if(op==='cancel' && !terminal(goal)) {
      hub.sessions?.stopWriting(goal.id)
      const job=hub.data.jobs.find(j=>j.id===step?.jobId)
      if(job?.status==='pending') Object.assign(job,{status:'cancelled',result:'Goal stopped.'})
      goal.state='cancelled'
      if(step) mark(step,'cancelled','Stopped. Actions already running may still finish.')
    } else if(op==='remove' && terminal(goal)) goals.splice(goals.indexOf(goal),1)
    else throw new Problem(409,'The goal has already changed. Check its latest status.')
    if(!goal.scheduleId && (op==='revise' || op==='retarget')) markLocalGoal(hub,owner,goal.id)
    if(!t.way) recordRun(hub.data,goal)
    return t.keep(()=>({goal}))
  }
  block(goal,step,message,t=table(this.hub,'goals')) {
    goal.state='blocked'
    mark(step,'blocked',message)
    if(!t.way) recordRun(this.hub.data,goal)
    return t.keep()
  }
  async tick() {
    if(this.inFlight.size>=4) return
    const hub=this.hub
    hub.maintain()
    if(classicOffline(hub) || this.looked===null) return
    if(!this.looked){
      this.looked=null
      try{
        const all=table(hub,'goals')
        for(const goal of all.rows) if(interrupted(goal)){
          goal.state='blocked'
          mark(goal.steps[goal.index],'blocked',interruptedText)
        }
        await all.keep()
        this.looked=true
      }catch(error){
        this.looked=false
        throw error
      }
    }
    // Waiting on a person shouldn't hold up other goals.
    const pick=g=>{
      if(g.mode==='agent' || g.state!=='active' || this.inFlight.has(g.id)) return false
      const step=g.steps[g.index]
      if(step.kind==='wait') return !step.until || Date.now()>=step.until
      if (step.jobId) return !hub.data.jobs.some(j=>j.id===step.jobId && ['pending','running'].includes(j.status))
      return !hub.thinking || step.kind==='action'
    }
    // With the new rows this is a copy, and each save hands the whole row back.
    const t=table(hub,'goals',null,pick),goal=t.rows.find(pick)
    if(!goal) return
    this.inFlight.add(goal.id)
    const step=goal.steps[goal.index]
    try {
      if(!step.jobId) checkPlan(hub,goal.owner||baseId,goal,goal.index)
      mark(step,'running')
      if(step.kind==='wait' && !step.until){
        step.until=Date.now()+Number(step.value)*1000
        step.detail='Resumes '+new Date(step.until).toLocaleString()
        await t.keep()
        return
      }
      await t.keep()
      if(step.kind==='action') {
        let job=hub.data.jobs.find(j=>j.id===step.jobId)
        if(!step.jobId) {
          const owner=goal.owner||baseId
          const device=hub.device(step.target||goal.target,owner)
          const proposal=plan(step.text,device,hub.devices(owner))
          if(!proposal || proposal.action!==step.action || proposal.value!==step.value)
            throw new Error('The device or request has changed. Check it before retrying.')
          job=(await hub.dispatch(owner,device,step.text,proposal,{step,automatic:goal.autoRun===true})).job
          if(goal.state!=='active' || t.stale(goal)){
            // The row that was stopped did not name this job yet.
            if(t.way && job?.status==='pending'){
              Object.assign(job,{status:'cancelled',result:'Goal stopped.'})
              hub.save()
            }
            return
          }
        }
        if(!job) throw new Error('Receipt unavailable. Check the device before retrying.')
        if(['pending','running'].includes(job.status)) {
          step.detail='Waiting for the receiving device.'
          await t.keep()
          return
        }
        if(job.status!=='done') throw new Error(job.result||'Step '+job.status+'. Check the device before retrying.')
        step.detail=job.result||'Received completion confirmation.'
      } else if(step.kind==='wait'){
        step.detail='Wait completed.'
      } else if(step.kind==='save') {
        const output=goal.steps[2].detail
        requireThat(output,400,'No revised draft was available.')
        const own=(goal.owner||baseId)===baseId,adapter=hub.adapters?.notes
        if(own && adapter!==undefined) {
          if(!adapter) throw notesRefused()
          await adapter.save(hub,{id:goal.id,text:output,source:baseId})
          step.detail='Saved in Luma Notes.'
        } else if(own) {
          // Revisions replace the text. Keep any files and pin the owner
          // added to the saved note while reviewing the previous draft.
          const index=hub.data.notes.findIndex(note=>note.id===goal.id)
          const now=new Date().toISOString()
          const saved=index<0?{id:goal.id,createdAt:now}:{...hub.data.notes.splice(index,1)[0],updatedAt:now}
          replaceNoteText(saved,output)
          hub.data.notes.unshift(saved)
          markLocalNote(hub,baseId,goal.id)
          step.detail='Saved in Luma Notes.'
        } else step.detail='Final draft saved in this goal.'
      } else {
        const setup=('AI is unavailable for this account.')
        const [draft,check]=goal.steps
        const context='Brief:\n'+goal.brief+'\n'
        const request=goal.feedback?'Requested changes: '+goal.feedback+'\n':''
        const prompts={
          draft:'Write the requested deliverable in full.\n'+context,
          check:'Review the draft against the brief. Identify omissions, unsupported claims and practical improvements in three short points.\n'+context+request+'Draft:\n'+draft.detail?.slice(0,2500),
          revise:'Produce the final deliverable only. Use the review to improve the draft and follow the original brief.\n'+context+request+'Draft:\n'+draft.detail?.slice(0,2500)+'\nReview:\n'+check.detail?.slice(0,1200)
        }
        const correction=step.correction?'\nRequired correction: '+step.correction:''
        // Contract 6.7: one call through the engine's port. The instruction is that of hub/intelligence.js:98.
        const prompt=requestFor({text:prompts[step.kind]+correction,context:'',capabilities:[]},'--write')
        const result=await hub.withModel(async()=>{
          const made=await hubHelper(hub,{self:goal.owner||baseId,purpose:'goal',
            input:{system:prompt.system||null,user:prompt.user}})
          if(made.ok) return {reply:made.value}
          return {error:made.code==='unsupported'?setup:'The model did not answer. Nothing was changed.'}
        })
        if(goal.state!=='active' || t.stale(goal)) return
        if(result?.error) throw new Error(result.error)
        if(typeof result.reply!=='string' || !result.reply.trim()) throw new Error('No usable output. Check the configured model and retry.')
        step.detail=result.reply.trim().slice(0,5000)
        if(step.kind==='revise') {
          const issue=checkLength(goal.brief,step.detail)
          if(issue) {
            step.correction=issue
            step.attempts=(step.attempts||0)+1
            if(step.attempts>=3) throw new Error('The draft missed the requested length after three attempts. '+issue)
            mark(step,'queued',issue+' Retrying…')
            await t.keep()
            return
          }
        }
      }
      if(goal.state==='active' && !t.stale(goal)) {
        step.state='done'
        if(++goal.index>=goal.steps.length) goal.state='review'
        if(!t.way) recordRun(hub.data,goal)
        await t.keep()
      }
    } catch(e) {
      if(goal.state==='active' && !t.stale(goal)) await this.block(goal,step,e.message,t)
    } finally { this.inFlight.delete(goal.id) }
  }
}

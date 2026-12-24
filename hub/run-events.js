// A short replay window for the visible chat. The persisted turn remains the
// source of truth. Never copy user input, step details, connector labels,
// machine names, responses or errors into this feed.
import {baseId} from './coordinator.js'
import {Problem,requireThat} from './core.js'

const working=state=>state==='running'||state==='queued'
const tools=new Map(Object.entries({
  'native.run':'Native agent',
  'live.tmux':'Session check','live.resources':'Resource check','live.model':'Model check','live.tools':'Tool availability',
  'files.list':'List files','files.write':'Save text','files.edit':'Edit text',
  'files.read':'Read text','files.search':'Search files','files.verify':'Verify file',
  'math.calculate':'Calculation','data.query':'Table query','machines.act':'Device action',
  'route':'Skill or connector','askUser':'Question','waitForUser':'Browser review','computer':'Computer review',
  'desktop.inspect':'App inspection','desktop.activate':'App control',
  'machines.inspect':'Machine check','apps.search':'App search','notes.search':'Note search',
  'notes.create':'Note','workflows.create':'Workflow','luma.navigate':'Page selection','agents.delegate':'Delegation',
  'schedules.list':'Schedule check','shortcuts.list':'Shortcut search'
}))
// Only the operation ID selects these labels. In particular, opening a
// page can start with an approval wait, and a search may find no matches.
const reader=new Map([
  ['inspect',['Check live tab','Checking visible content','Live tab checked','Live check stopped']],
  ['controls',['List controls','Checking available controls','Controls listed','Control check stopped']],
  ['scroll',['Scroll page','Scrolling the page','Page scrolled','Scrolling stopped']],
  ['click',['Click control','Reviewing a click','Control clicked','Click stopped']],
  ['manual',['Your button choice','Checking your button','Your button was clicked','Your click stopped']],
  ['fill',['Fill field','Reviewing text entry','Field filled','Text entry stopped']],
  ['select',['Choose option','Reviewing a selection','Option selected','Selection stopped']],
  ['open',   ['Open in Luma Browser','Preparing to open a page','Page opened','Page unavailable']],
  ['read',   ['Read text','Reading page text','Page text read','Text reading stopped']],
  ['links',  ['List links','Listing page links','Page links listed','Link listing stopped']],
  ['follow', ['Follow link','Following a link','Link followed','Navigation stopped']],
  ['handoff',['Review page','Preparing a page for review','Review acknowledged','Review stopped']],
  ['tabs',   ['List tabs','Listing tabs','Tabs listed','Tab listing stopped']],
  ['switch', ['Switch tabs','Switching tabs','Tab selected','Tab switch stopped']],
  ['close',  ['Close tab','Closing a tab','Tab closed','Tab closure stopped']],
  ['back',   ['Go back','Returning to the previous page','Returned to the previous page','Back navigation stopped']],
  ['find',   ['Find text','Searching this page','Page search complete','Page search stopped']]
])
export const readerTitle=op=>reader.get(op)?.[0]
function readerLabel(step){
  const labels=reader.get(step.browserOp)
  const index=step.state==='running'?1:step.state==='done'?2:step.state==='failed'?3:0
  return labels?{title:labels[0],detail:'Luma Browser · '+labels[index]}:{title:'Browser task',
    detail:'Browser task'+['',' started',' completed',' stopped'][index]}
}
// A linked owner can follow the operations without receiving the other
// sender's file names, connector titles, arguments, receipts or job IDs.
export function linkedSteps(steps){
  if(!Array.isArray(steps)) return []
  return steps.slice(-32).filter(s=>['running','done','failed'].includes(s?.state)).map(step=>{
    const label=step.tool==='browser'||step.tool==='liveBrowser'?readerLabel(step):
      {title:tools.get(step.tool)||'Tool'}
    return {...label,state:step.state,...(targetId(step.target)?{target:step.target}:{})}
  })
}
const progress=new Set(['Preparing the workspace','Checking missing deliverables','Running the selected agent',
  'Using a native tool','Reviewing tool results','Review the request on the paired machine',
  'Checking the result','Checking another route','Reviewing a failed step','Planning your request'])
export const retryLabel=seconds=>Number.isInteger(seconds) && seconds>=1 && seconds<=120?
  'Rate limited · waiting '+seconds+(seconds===1?' second':' seconds'):undefined
const targetId=value=>value===baseId || (typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value))

function progressLabel({state,agent,detail}){
  if(state==='queued') return 'Waiting for the model'
  if(progress.has(detail) || detail===retryLabel(agent.retrySeconds)) return detail
  if(Number.isSafeInteger(agent.rounds) && agent.rounds>0 && detail?.startsWith('Planning step '))
    return 'Planning step '+agent.rounds
}

// Only trusted operation IDs can describe an active step in its parent chat.
// A title, tool result or connector name might contain private information.
const activity=new Map(Object.entries({
  'files.list':'Listing files','files.read':'Reading a file','files.search':'Searching files',
  'files.write':'Saving a file','files.edit':'Editing a file','files.verify':'Verifying a file',
  'math.calculate':'Calculating','data.query':'Checking data','machines.act':'Preparing device action',
  'desktop.inspect':'Inspecting the current app','desktop.activate':'Using an app control',
  'machines.inspect':'Checking the machine','apps.search':'Looking for an app','notes.search':'Searching notes'
}))
export function delegateActivity(row,job){
  if(!row.agent) return
  if(job?.status==='running') return 'Running on the machine'
  if(job?.status==='pending') return 'Waiting for the machine'
  const step=row.agent.steps.at(-1)
  if(step?.state==='running'){
    if(step.tool==='browser'||step.tool==='liveBrowser') return reader.get(step.browserOp)?.[1]||'Using the browser'
    if(activity.has(step.tool)) return activity.get(step.tool)
  }
  return progressLabel(row)
}

class Feed {
  serial=0
  events=[]
  tools=new WeakMap()
  emit(kind,text,state,target){
    if(this.events.length===32) this.events.shift()
    this.events.push({seq:++this.serial,kind,text,state,...(targetId(target)?{target}:{})})
  }
  record(row,hub){
    const {state,agent}=row
    if(this.ended) return
    for(const step of agent.steps){
      if(this.tools.get(step)===step.state) continue
      this.tools.set(step,step.state)
      if(step.tool==='browser'||step.tool==='liveBrowser'){
        const state=step.state==='done'?'complete':step.state
        if(state==='running' || state==='complete' || state==='failed')
          this.emit('tool',readerLabel(step).detail,state,step.target)
        continue
      }
      const name=tools.get(step.tool)||'Tool'
      if(step.state==='running') this.emit('tool',step.tool==='machines.act'?'Preparing device action':name+' started','running',step.target)
      if(step.state==='done') this.emit('tool',name+' completed','complete',step.target)
      if(step.state==='failed') this.emit('tool',name+' stopped','failed',step.target)
    }
    if(row.delegating){
      this.delegates??=new Map()
      for(const child of hub.sessions.delegates(row)){
        if(this.delegates.get(child.turnId)===child.state) continue
        this.delegates.set(child.turnId,child.state)
        this.emit('progress','Delegated chat · '+child.detail,child.state,child.target)
      }
    }
    if(!working(state)){
      this.ended=true
      if(row.offerId) this.emit('terminal','Choose a machine in Constellation','review')
      else if(state==='complete') this.emit('terminal','Agent finished','complete')
      else if(state==='stopped') this.emit('terminal',agent.paused?'Agent paused':'Agent stopped','stopped')
      else this.emit('terminal','Agent needs attention','failed')
      return
    }
    // A pending action can change independently of the planner's last step.
    // A receipt is still visible here before the waiting worker resumes.
    const job=agent.pending && hub.data.jobs.find(j=>j.id===agent.pending && j.from===row.self)
    if(job){
      // Enqueue persists before the Agent binds its step and decides whether
      // a direct request already has approval. Avoid a phantom review prompt.
      const step=agent.steps.at(-1)
      if(job.status==='pending' && !job.approvedUntil && step?.tool==='machines.act' &&
        (!step.jobId || (this.jobId!==job.id && row.detail?.startsWith('Waiting for ')))) return
      this.jobId=job.id
      const key=job.id+job.status+!!job.approvedUntil
      if(this.job===key) return
      this.job=key
      const target=job.target
      if(job.status==='pending') this.emit('job',job.approvedUntil?'Approved. Waiting for the machine':'Waiting for approval','waiting',target)
      else if(job.status==='running') this.emit('job','Running on the machine','running',target)
      else if(job.status==='done') this.emit('job','Receipt received','complete',target)
      else this.emit('job','Device action stopped','failed',target)
      return
    }
    const label=progressLabel(row)
    if(label && label!==this.label) this.emit('progress',label,state)
    this.label=label
  }
}

export class RunEvents {
  feeds=new WeakMap()
  readers=new Set()
  constructor(sessions){this.sessions=sessions}
  serial(row){return this.feeds.get(row)?.serial||0}
  // Handoffs are transient. Wake readers even though no save is needed,
  // and never put a question, answer or browser destination in the feed.
  handoff(row,open,at){
    if(this.sessions.closed || !working(row.state) || !this.sessions.active.has(row)) return
    const detail=open?'Waiting for your input':'Review closed'
    this.sessions.mark(row,row.state,detail,at)
    if(!this.feeds.has(row)) this.feeds.set(row,new Feed())
    this.feeds.get(row).emit('progress',detail,open?'waiting':'running')
    if(row.parentTurnId){
      const parent=this.sessions.rows.find(r=>r.self===row.self && r.turnId===row.parentTurnId)
      if(parent && this.sessions.active.has(parent)) this.feeds.get(parent)?.record(parent,this.sessions.hub)
    }
    this.notify()
  }
  saved(){
    this.sessions.handoffs.revalidate()
    // Observe every committed transition, even when no client is listening.
    // Only active workers need tracking. Old rows fall out with chat history.
    for(const row of this.sessions.active.keys()) if(row.agent){
      if(!this.feeds.has(row)) this.feeds.set(row,new Feed())
      this.feeds.get(row).record(row,this.sessions.hub)
    }
    this.notify()
  }
  notify(){
    for(const reader of this.readers) reader.check()
  }
  async watch(self,chatId,turnId,after,signal){
    const sessions=this.sessions,{hub}=sessions
    const way=hub.adapters?.chat
    if(way!==undefined){
      if(!way) throw Object.assign(new Problem(503,'coordinator_offline'),{code:'coordinator_offline'})
      if(way.handles(hub,self,'watch',{chatId,turnId,after})) return way.watch(hub,self,{chatId,turnId,after},signal)
    }
    hub.maintain()
    const account=hub.identity(self).id
    const row=sessions.liveRows.find(r=>r.self===self && r.account===account && r.chatId===chatId && r.turnId===turnId)
    requireThat(row?.agent,404,'Agent turn unavailable.')
    const sender=hub.clipOwner(self)
    const authorize=()=>{
      requireThat(!signal?.aborted && !sessions.closed,409,'Progress stream closed.')
      requireThat(sender===hub.clipOwner(self) && hub.identity(self).id===account && hub.agent?.owner?.(self),
        403,'Agent access changed.')
      requireThat(sessions.liveRows.includes(row) && row.self===self && row.account===account &&
        row.chatId===chatId && row.turnId===turnId && row.agent,404,'Agent turn unavailable.')
      const devices=hub.devices(self)
      const allowed=(id,action)=>devices.some(d=>d.id===id && (!action || d.capabilities.includes(action)))
      requireThat(allowed(row.target) && (!row.requestedTarget || allowed(row.requestedTarget)),403,'Machine access changed.')
      for(const step of row.agent.steps){
        const job=step.jobId && hub.data.jobs.find(j=>j.id===step.jobId && j.from===self)
        if(step.target) requireThat(allowed(step.target,job?.action),403,'Machine access changed.')
      }
      const pending=row.agent.pending||row.jobId
      if(pending){
        const job=hub.data.jobs.find(j=>j.id===pending && j.from===self)
        requireThat(job && allowed(job.target,job.action),403,'Machine access changed.')
      }
    }
    authorize()
    if(working(row.state) && this.serial(row)===after){
      requireThat(this.readers.size<8 && [...this.readers].filter(r=>r.self===self).length<4,
        429,'Too many progress streams. Try again shortly.')
      let denied
      await new Promise(resolve=>{
        const finish=()=>{
          clearTimeout(timer)
          this.readers.delete(reader)
          signal?.removeEventListener('abort',finish)
          resolve()
        }
        const reader={self,check:()=>{
          try{
            authorize()
            if(working(row.state) && this.serial(row)===after) return
          }catch(error){denied=error}
          finish()
        }}
        const timer=setTimeout(finish,9000)
        this.readers.add(reader)
        signal?.addEventListener('abort',finish,{once:true})
      })
      if(denied) throw denied
      authorize()
    }
    const session=sessions.publicTurn(row),cursor=session.agent.serial
    const history=this.feeds.get(row)?.events||[]
    // A watch also carries a fresh public summary. Do not use a Reader
    // receipt or its original title as a second channel for page content.
    row.agent.steps.forEach((step,i)=>{
      if(step.tool==='browser'||step.tool==='liveBrowser') session.agent.steps[i]={...readerLabel(step),state:step.state,
        ...(targetId(step.target)?{target:step.target}:{})}
    })
    if(['browser','liveBrowser'].includes(row.agent.steps.at(-1)?.tool))
      session.detail=history.at(-1)?.text||'Browser task'
    const events=history.filter(e=>e.seq>after).map(e=>({...e}))
    return {session,events,cursor,ended:!working(session.state)}
  }
}

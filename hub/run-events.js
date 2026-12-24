// The words for the steps of an old turn. They hold no user input, step detail, connector label, machine name,
// response or error.
import {baseId} from './coordinator.js'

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

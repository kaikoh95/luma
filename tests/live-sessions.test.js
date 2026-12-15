import test from 'node:test'
import assert from 'node:assert/strict'
import {liveSessions} from '../web/live-sessions.js'
import icons from '../web/icons.js'
import {ChatSessions} from '../hub/sessions.js'

const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icon=name=>{
  assert.ok(Object.hasOwn(icons,name))
  return '<svg aria-hidden="true"></svg>'
}
const row=(chatId,state='running',extra={})=>({chatId,turnId:'turn-'+chatId,state,target:'mac',...extra})
const devices=[{id:'mac',name:'Studio',online:true},{id:'phone',name:'Pocket',online:true},
  {id:'shared',shared:true,name:'Tower',accountName:'Alex',online:false}]
const render=(sessions,extra={},history=sessions.map(s=>({id:s.chatId,title:'Chat '+s.chatId})))=>
  liveSessions({state:{self:'mac',chatSessions:sessions,devices,...extra},history,esc,icon})
const ids=html=>Array.from(html.matchAll(/data-id="([^"]+)"/g),match=>match[1])

test('renders nothing when idle, offline history alone, finished requests and terminal failures',()=>{
  assert.equal(render([]),'')
  assert.equal(render([row('dropped')],{},[]),'')
  assert.equal(render([row('old','complete'),row('old'),row('paused','stopped'),row('error','failed'),
    row('resolved','waiting',{jobId:'job'}),row('unknown','waiting',{goalId:'cleared'})],
    {jobs:[{id:'job',from:'mac',status:'done'}]}),'')
  assert.equal(liveSessions({state:{},history:[],esc,icon}),'')
})

test('agent proposals come first, link to the conversation and distinguish local, remote and approved requests',()=>{
  const sessions=[row('queued','queued',{detail:'Waiting for the model'}),
    row('approved','waiting',{jobId:'auto'}),row('local','waiting',{jobId:'here'}),
    row('agent','running',{agent:{pending:'agent-step',steps:[{title:'Device action',state:'running'}]}})]
  const jobs=[{id:'auto',from:'mac',target:'phone',action:'timer',status:'pending',approvedUntil:Date.now()+60000},
    {id:'agent-step',from:'mac',target:'shared',action:'shortcut',status:'pending',text:'Private command'},
    {id:'here',from:'mac',target:'mac',action:'note',status:'pending',value:'Private note'}]
  const html=render(sessions,{jobs})
  assert.deepEqual(ids(html),['agent','local','queued','approved'])
  assert.match(html,/Work in progress/)
  assert.match(html,/Alex · Tower · Offline · Agent proposal · Run shortcut · Review on device/)
  assert.match(html,/Studio · Save note · Review here/)
  assert.match(html,/Pocket · Start timer · Approved/)
  assert.match(html,/Studio · Waiting for the model/)
  assert.doesNotMatch(html,/Private|data-do="(?:run|approve|decline)"|<details/)
  assert.equal((html.match(/data-do="chat"/g)||[]).length,4)
  assert.equal((html.match(/aria-label="Open conversation,/g)||[]).length,4)
  jobs[1].status='running'
  assert.match(render(sessions,{jobs}),/Run shortcut · Awaiting receipt/)
  jobs[1].status='done'
  const after=render(sessions,{jobs})
  assert.doesNotMatch(after,/Run shortcut · Review on device/)
  assert.match(after,/Agent · Checking receipt/)
})

test('real chat summaries isolate senders and prefer the assigned machine, never job text or connector results',()=>{
  const session=(id,self,title)=>({...row(id),self,agent:{pending:'job-'+id,
    steps:[{state:'running',title,detail:'Hidden tool output',target:'phone',jobId:'job-'+id}]}})
  const hub={data:{chatRuns:[],
    goals:[],jobs:[{id:'job-mine',from:'mac',target:'phone',status:'pending',action:'launch'},
    {id:'job-other',from:'phone',target:'mac',status:'pending',action:'window',summary:'Their private instructions'}]}}
  const manager=new ChatSessions(hub,null)
  hub.data.chatRuns.push(session('mine','mac','Calculation'),session('other','phone','Someone else'))
  const extra={jobs:hub.data.jobs}
  const html=render(manager.list('mac'),extra,[{id:'mine',title:'My task'},{id:'other',title:'Someone else'}])
  assert.deepEqual(ids(html),['mine'])
  assert.match(html,/Pocket · Agent proposal · Open app/)
  assert.doesNotMatch(html,/Someone else|Hidden tool output|Their private instructions/)
  assert.equal(render([row('a','waiting',{jobId:'job-other'}),row('b','running',{self:'phone'}),
    row('c','failed',{goalId:'other-goal'})],{...extra,goals:[{id:'other-goal',state:'blocked',owner:'phone'}]}),'')
})

test('blocked plans, active goals, review handoffs and new agent steps use current information',()=>{
  const sessions=[row('agent','running',{agent:{steps:[{state:'done',title:'Old step'},
    {state:'running',title:'Verify file',target:'phone',detail:'Do not show this output'}]}}),
    row('goal','waiting',{goalId:'plan'}),row('blocked','failed',{goalId:'stuck'}),
    row('choice','review'),row('draft','review',{goalId:'writing'})]
  const goals=[{id:'plan',state:'active',index:1,steps:[{}, {title:'Pause for 2 minutes',target:'phone'}]},
    {id:'stuck',state:'blocked',index:0,steps:[{title:'Set volume',target:'missing'}]},
    {id:'writing',state:'review',mode:'write',steps:[]}]
  const html=render(sessions,{goals})
  assert.deepEqual(ids(html),['choice','draft','blocked','agent','goal'])
  assert.match(html,/Unavailable machine · Step 1 of 1 · Set volume/)
  assert.match(html,/Pocket · Step 2 of 2 · Pause for 2 minutes/)
  assert.match(html,/Pocket · Agent · Verify file/)
  assert.match(html,/Choose a machine/)
  assert.match(html,/Read the final draft/)
  assert.match(html,/<details data-key="live-more"><summary>Show 1 more conversation<\/summary>/)
  assert.doesNotMatch(html,/Old step|Do not show this/)
  goals[1].state='cancelled'
  assert.doesNotMatch(render(sessions,{goals}),/Set volume|<details/)
})

test('text and accessible labels escape untrusted names and step titles and ignore unconnected local transcripts',()=>{
  const title='<img src=x onerror="alert(1)"> & \'test\''
  const sessions=[row('x','running',{agent:{steps:[{state:'running',title:'<tool>'}]}})]
  const html=render(sessions,{devices:[{id:'mac',name:'<script>bad()'}]},[{id:'x',title},{id:'y',title:'Private'}])
  assert.doesNotMatch(html,/<(?:img|tool|script)|Private/)
  assert.ok(html.includes(esc(title)))
  assert.match(html,/&lt;tool&gt;/)
  assert.match(html,/&lt;script&gt;/)
  assert.equal(render(sessions,{},[{id:'x',title,self:'other'}]),'')
})

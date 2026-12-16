import test from 'node:test'
import assert from 'node:assert/strict'
import {liveSessions,resumableSession,waitingChats} from '../web/live-sessions.js'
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

function checkpoint(id='mine',phase='stopped'){
  const agent={resume:true,paused:phase==='stopped',steps:[{state:'done',detail:'Private observation'}]}
  const session=row(id,phase,{target:'phone',requestedTarget:'mac',agent,detail:'Private status'})
  const item={phase,agent:structuredClone(agent),turnId:session.turnId,received:true,target:'mac',
    text:'Private prompt',reply:'Private receipt'}
  const chat={id,title:'Title '+id,items:[item]}
  const state={self:'mac',account:{id:'owner',role:'owner'},agent:{enabled:true},
    devices:devices.map(d=>({...d,accountId:d.shared?'guest':'owner'})),chatSessions:[session]}
  return {state,session,chat,item,online:true}
}

test('current owner requests come first, oldest first, without prompt, site or step details',()=>{
  const entries=['approval','browser','question'].map((kind,i)=>{
    const entry=checkpoint(kind,'running')
    entry.item.received=false
    entry.session.updatedAt=new Date(30000-10000*i).toISOString()
    entry.session.agent={handoff:{id:'id-'+kind,kind,message:'Private prompt',origin:'https://private.invalid'},
      steps:[{title:'Private step',state:'running'}]}
    entry.chat.title='Private title'
    return entry
  })
  const {state}=entries[0]
  state.chatSessions=[row('other'),...entries.map(e=>e.session)]
  const args={state,history:[{id:'other',title:'Ordinary task'},...entries.map(e=>e.chat)],esc,icon,online:true}
  assert.deepEqual(waitingChats(args).map(h=>h.kind),['question','browser','approval'])
  const html=liveSessions(args)
  assert.deepEqual(ids(html),['question','browser','approval','other'])
  assert.match(html,/Agent has a question/)
  assert.match(html,/Your turn in the browser/)
  assert.match(html,/Agent needs approval/)
  assert.doesNotMatch(html,/private|https:|data-do="(?:approve|respond|decline)"/i)
  assert.doesNotMatch(liveSessions({...args,online:false}),/data-handoff/)
  entries[0].item.turnId='older'
  entries[1].session.sender='elsewhere'
  entries[2].session.agent.handoff.kind='other'
  assert.deepEqual(waitingChats(args),[])
  assert.deepEqual(ids(liveSessions(args)),['other'])
})

test('manual device waits show only the owner’s available device and a link to the exact chat',()=>{
  const {state,chat,item,session}=checkpoint('manual','running')
  state.agent.canConfigure=true
  item.received=false
  session.agent={handoff:{kind:'computer',id:'marker',message:'Private task',action:'Private instructions'}}
  const args={state,history:[chat],esc,icon,online:true}
  for(const platform of ['macos','windows','linux']){
    state.devices[1].platform=platform
    const html=liveSessions(args)
    assert.match(html,/Your turn on a device/)
    assert.match(html,/Pocket/)
    assert.match(html,/data-kind="computer"/)
    assert.doesNotMatch(html,/Private|Studio|respond|decline/i)
  }
  for(const change of [
    s=>s.agent.canConfigure=false,s=>s.agent.enabled=false,s=>s.account.id='guest',
    s=>s.devices[1].online=false,s=>s.devices[1].accountId='guest',s=>s.devices[1].shared=true,
    s=>s.devices[1].platform='web',s=>s.chatSessions[0].requestedTarget='other',
    s=>s.chatSessions[0].target='unknown',s=>s.chatSessions[0].sender='another'
  ]){
    const copy=structuredClone(state)
    change(copy)
    assert.deepEqual(waitingChats({...args,state:copy}),[])
    assert.equal(liveSessions({...args,state:copy}),'')
  }
})

test('resumable rows have a separate count and open just the original conversation for review',()=>{
  const entries=['stopped','failed','complete','failed'].map((phase,i)=>checkpoint('r'+i,phase))
  const {state}=entries[0]
  state.chatSessions=[...entries.map(e=>e.session),row('busy')]
  const history=[...entries.map(e=>e.chat),{id:'busy',title:'Still working'}]
  const html=liveSessions({state,history,esc,icon,online:true})
  assert.match(html,/Work in progress <span[^>]*>1<\/span>/)
  assert.match(html,/Ready to continue <span[^>]*>4<\/span>/)
  assert.match(html,/Paused · Studio/)
  assert.match(html,/Interrupted · Studio/)
  assert.match(html,/Verified · Studio/)
  assert.doesNotMatch(html,/Private|continue-agent|approve|Pocket/)
  assert.deepEqual(ids(html),['busy','r0','r1','r2','r3'])
  assert.equal((html.match(/data-do="chat"/g)||[]).length,5)
  assert.match(html,/data-key="ready-more"><summary>Show 1 more chat/)
  assert.equal(resumableSession(entries[0]),'mac')
  assert.doesNotMatch(liveSessions({state,history,esc,icon,online:true,busy:()=>true}),/Ready to continue/)
})

test('ordinary Stop, mismatched sender, stale turn, unconfirmed receipt and unavailable target cannot be continued',()=>{
  for(const mutate of [
    f=>f.online=false,f=>f.state.agent.enabled=false,f=>f.session.agent.resume=false,f=>f.item.agent.resume=false,
    f=>f.item.agent.paused=false,f=>f.session.agent.paused=false,f=>f.item.phase='running',f=>f.session.browserStart=true,
    f=>f.chat.self='other',f=>f.session.self='phone',f=>f.item.sender='phone',f=>f.item.accountId='other',
    f=>f.state.account.id='other',f=>f.state.account.role='member',f=>f.state.devices[0].online=false,
    f=>f.state.devices.shift(),f=>f.item.target='phone',f=>f.item.received=false,f=>f.item.text=' ',f=>f.item.reply='',
    f=>f.item.turnId='older',f=>f.chat.items.push({phase:'checking'}),f=>f.session.agent.pending='job',
    f=>f.item.agent.pending='job',f=>f.item.agent.steps[0].state='running',f=>f.session.jobId='j',
    f=>{f.item.agent.steps[0].jobId='j';f.state.jobs=[{id:'j',from:'mac',status:'pending'}]},
    f=>f.state.chatSessions.unshift(row(f.chat.id,'complete'))
  ]){
    const f=checkpoint()
    mutate(f)
    assert.equal(resumableSession(f),undefined,String(mutate))
    assert.doesNotMatch(liveSessions({...f,history:[f.chat],esc,icon}),/Ready to continue/,String(mutate))
  }
  const f=checkpoint()
  assert.equal(liveSessions({...f,history:[],esc,icon}),'')
  assert.equal(liveSessions({...f,history:[f.chat,f.chat],esc,icon}),'')
  f.chat.title='<b>Résumé</b>'
  f.state.devices[0].name='<script>'
  const only=liveSessions({...f,history:[f.chat],esc,icon})
  assert.match(only,/&lt;b&gt;Résumé/)
  assert.match(only,/&lt;script&gt;/)
  assert.doesNotMatch(only,/Work in progress|<script>|Private|<details/)
})

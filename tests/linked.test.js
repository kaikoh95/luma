// End-to-end local dashboards connected through a temporary loopback TLS hub.
// All native commands are captured in memory. Neither Mac uses installed apps.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import tls from 'node:tls'
import {start} from '../hub/server.js'

async function computers(t,assistAdapter=null,secondaryAdapter,preferences={}) {
  const root=mkdtempSync(join(tmpdir(),'luma-linked-'))
  const calls=[],servers=[]
  t.after(()=>{
    for(const server of servers.reverse()) server.close()
    rmSync(root,{recursive:true,force:true})
  })
  const startMac=async (name,options)=>{
    const app=await start({dir:join(root,name),port:0,lanPort:0,think:null,execute:null,hosts:()=>[],...options})
    servers.push(app)
    const request=(path,options={})=>fetch('http://127.0.0.1:'+app.port+'/v1/'+path,{
      ...options,headers:{Authorization:'Bearer '+app.token,...options.headers}
    })
    const api=async (path,data,status=200)=>{
      const response=await request(path,data===undefined?{}:{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)
      })
      const value=await response.json()
      assert.equal(response.status,status,path+' returned '+response.status)
      return value
    }
    return {api,request,hub:app.hub}
  }
  const primary=await startMac('primary',{assistAdapter,hosts:()=>[{name:'Fixture',host:'127.0.0.1'}]})
  const secondary=await startMac('secondary',{
    hostPlatform:'macos',
    assistAdapter:secondaryAdapter,
    catalog:{apps:['Safari','Calendar'],browsers:['Safari']},
    execute:async command=>{
      calls.push(command)
      if(command.action==='launch') return {ok:false,result:'Synthetic launch unavailable.'}
      return {ok:true,result:'Synthetic browser handoff.'}
    }
  })
  const {link}=await primary.api('invite',{accountId:'owner'})
  const invite=new URL(link)
  let port=new URL(invite.searchParams.get('url')).port
  const host='192.168.20.8'
  invite.searchParams.set('url','https://'+host+':'+port)
  // Keep the private-address parser and certificate pin active, with all sockets local.
  const connect=tls.connect
  t.mock.method(tls,'connect',opts=>{
    assert.equal(opts.host,host)
    assert.equal(String(opts.port),port)
    return connect({...opts,host:'127.0.0.1'})
  })
  const linked=(path,...rest)=>secondary.api('linked/'+path,...rest)
  Object.assign(secondary.hub.data.profile,preferences)
  const peer=await linked('pair',{name:'Studio Mac',link:invite.href})
  assert.equal(peer.host,host)
  assert.equal(peer.name,'Studio Mac')
  assert.ok(!('token' in peer))
  assert.equal((await linked('state')).self,peer.id)
  const ask=async text=>{
    const {job,reply}=await primary.api('ask',{text,target:peer.id})
    assert.ok(job,reply)
    assert.equal(job.target,peer.id)
    assert.equal(job.status,'pending')
    return job
  }
  const receipt=async job=>(await primary.api('state')).jobs.find(j=>j.id===job.id)
  const run=(job,edits={},expected=200)=>linked('jobs/'+job.id+'/resolve',
    {status:'running',action:job.action,value:job.value,...edits},expected)
  const pair=async accountId=>{
    const invite=new URL((await primary.api('invite',{accountId})).link)
    port=new URL(invite.searchParams.get('url')).port
    invite.searchParams.set('url','https://'+host+':'+port)
    return linked('pair',{name:'Replacement',link:invite.href})
  }
  return {primary,secondary,calls,peer,linked,ask,run,receipt,pair}
}

test('direct Mac capture binds future text and files to the current owner link and respects opt-outs',async t=>{
  const {primary,secondary,peer,linked,pair}=await computers(t)
  const capture=async()=>(await linked('state')).linkedCapture
  const initial=await capture()
  assert.equal(initial.id,peer.id)
  assert.equal(initial.auto,true)
  assert.equal(initial.autoMedia,true)
  assert.deepEqual(await capture(),initial)
  assert.ok(!(await secondary.api('state')).linkedMac.capture)
  const write=(automatic,status=200)=>linked('clipboard',{text:'Synthetic future copy',automatic},status)
  const upload=async({id,key})=>(await secondary.request('linked/clips',{method:'POST',body:'Synthetic text',
    headers:{'X-Luma-Linked-Device':id,'X-Luma-Capture':key,'X-Luma-Filename':'sample.txt','Content-Type':'text/plain'}})).status
  await write({...initial,id:'wrong'},409)
  await write({...initial,key:'wrong'},409)
  assert.equal(await upload({...initial,key:'wrong'}),409)
  assert.equal((await primary.api('state')).clips.length,0)
  await write(initial)
  assert.equal(await upload(initial),200)
  assert.deepEqual((await primary.api('state')).clips.map(c=>c.name||c.text),['sample.txt','Synthetic future copy'])
  assert.deepEqual((await secondary.api('state')).clips,[])
  const localCapture={...initial,auto:false}
  await linked('clipboard',{enabled:true,localCapture,retentionDays:30})
  const mediaOnly=await capture()
  assert.notEqual(mediaOnly.key,initial.key)
  assert.equal(mediaOnly.auto,false)
  assert.equal(mediaOnly.autoMedia,true)
  await write(mediaOnly,409)
  assert.equal(await upload(initial),409)
  await linked('clipboard',{enabled:true,localCapture},409)
  await linked('clipboard',{enabled:false})
  const off=await capture()
  assert.equal(off.autoMedia,false)
  assert.equal(await upload(mediaOnly),409)
  await linked('clipboard',{enabled:true})
  assert.equal((await capture()).autoMedia,false)
  await linked('unpair',{})
  const replacement=await pair('owner')
  const after=await capture()
  assert.notEqual(replacement.id,initial.id)
  await write(initial,409)
  await write({...initial,id:replacement.id},409)
  assert.equal(await upload(initial),409)
  assert.equal(await upload({...initial,id:replacement.id}),409)
  await linked('unpair',{})
  const {account}=await primary.api('accounts',{op:'create',name:'Guest'})
  await pair(account.id)
  assert.equal(await capture(),undefined)
  await write(after,409)
  assert.equal(await upload(after),409)
  assert.deepEqual((await linked('state')).clips,[])
})

test('a fresh Mac owner link preserves explicit local clipboard opt-outs',async t=>{
  const {linked}=await computers(t,null,undefined,{clipSync:false})
  const {clipSync,linkedCapture}=await linked('state')
  assert.equal(clipSync,false)
  assert.equal(linkedCapture.auto,false)
  assert.equal(linkedCapture.autoMedia,false)
  await linked('clipboard',{enabled:true,localCapture:{...linkedCapture,auto:true}})
  const next=(await linked('state')).linkedCapture
  assert.equal(next.auto,true)
  assert.equal(next.autoMedia,false)
})

test('a paired Mac requests and reviews one named button on its coordinator through the pinned link',async t=>{
  const screen=[]
  const signature='f'.repeat(64)
  const image='data:image/jpeg;base64,'+'a'.repeat(180000)
  const {primary,secondary,calls,peer,linked}=await computers(t,async command=>{
    screen.push(command)
    if(command.op==='frame') return {ok:true,image}
    if(command.op==='locate') return {ok:true,x:.2,y:.3,signature,application:'Fixture'}
    return {ok:true}
  })
  const request={op:'request',target:'mac'}
  assert.equal((await linked('state')).assistance.canRequest,false)
  await linked('assist',request,403)
  await primary.api('assist',{op:'access',accountId:'owner',allow:true})
  assert.equal((await linked('state')).assistance.namedButtons,true)
  const {session}=await linked('assist',request)
  assert.equal(session.sender,peer.id)
  const id=session.id
  await linked('assist',{op:'approve',id,agent:true},403)
  assert.deepEqual(screen,[])
  await primary.api('assist',{op:'approve',id,agent:true})
  assert.equal((await linked('assist',{op:'frame',id})).image,image)
  const chatId='private-screen'
  const {plan}=await linked('assist',{op:'plan',id,text:'Click “Compose”',target:'mac',chatId})
  const state=await linked('state'),[work]=state.metrics.sessions[0].work
  assert.equal(work.kind,'desktop')
  assert.equal(work.target,state.devices.find(d=>d.id==='mac').name)
  assert.deepEqual(screen.map(c=>c.op),['frame','locate'])
  await linked('assist',{op:'run',id,plan,target:peer.id,chatId},403)
  await linked('assist',{op:'run',id,plan,target:'mac',chatId})
  assert.deepEqual(screen.slice(2),[{op:'pressLabel',label:'Compose',signature}])
  await primary.api('assist',{op:'access',accountId:'owner',allow:false})
  await linked('assist',{op:'frame',id},403)
  assert.equal((await linked('state')).assistance.session,null)
  assert.deepEqual(calls,[])
  for(const {api} of [primary,secondary]){
    const state=await api('state')
    assert.deepEqual(state.jobs,[])
    assert.doesNotMatch(JSON.stringify(state),/Compose|data:image\/jpeg/)
  }
})

test('linked Mac confirms an incoming note once, relays receipts and sends a request back',async t=>{
  const {primary,secondary,calls,peer,linked,ask,run,receipt}=await computers(t)
  const note=await ask('Note Collect studio keys')
  const snapshot=await linked('state')
  assert.equal(snapshot.jobs[0].id,note.id)
  assert.equal((await secondary.api('state')).linkedMac.pending,1)
  assert.deepEqual((await secondary.api('state')).notes,[])
  await linked('jobs/'+note.id+'/resolve',{status:'done',result:'Skipped review'},400)
  assert.equal((await receipt(note)).status,'pending')
  const {job}=await run(note)
  assert.equal(job.status,'done')
  assert.equal(job.result,'Saved in Luma Notes.')
  assert.deepEqual(await receipt(note),job)
  await run(note,{},409)
  assert.deepEqual((await secondary.api('state')).notes.map(n=>n.text),['Collect studio keys'])
  assert.equal((await primary.api('state')).notes.length,0)
  assert.deepEqual(calls,[])
  const sent=await linked('ask',{text:'Note Reserve the gallery',target:'mac'})
  assert.equal(sent.job.from,peer.id)
  assert.equal(sent.job.status,'done')
  await primary.api('jobs/'+sent.job.id+'/resolve',{status:'running'},409)
  assert.equal((await linked('state')).jobs.find(j=>j.id===sent.job.id).status,'done')
  assert.deepEqual((await primary.api('state')).notes.map(n=>n.text),['Reserve the gallery'])
  await linked('unpair',{})
  assert.equal((await secondary.api('state')).linkedMac,null)
  assert.ok(!(await primary.api('state')).devices.some(d=>d.id===peer.id))
  await linked('state',undefined,409)
})

test('two simultaneous confirmations perform one simulated native handoff on the requested Mac',async t=>{
  const {secondary,ask,run,calls,receipt,linked}=await computers(t)
  const browser=await ask('Open Safari and go to https://example.com/gallery?view=art#top')
  assert.equal(browser.action,'browse')
  assert.deepEqual(JSON.parse(browser.value),{browser:'Safari',url:'https://example.com/gallery?view=art#top'})
  assert.deepEqual(calls,[])
  const route='linked/jobs/'+browser.id+'/resolve'
  const approve=()=>secondary.request(route,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({status:'running',action:browser.action,value:browser.value})})
  const responses=await Promise.all([approve(),approve()])
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409])
  await Promise.all(responses.map(r=>r.json()))
  const complete=await receipt(browser)
  assert.equal(complete.status,'done')
  assert.equal(complete.result,'Synthetic browser handoff.')
  await run(browser,{},409)
  const declined=await ask('Open Calendar')
  await linked('jobs/'+declined.id+'/resolve',{status:'declined'})
  assert.equal((await receipt(declined)).status,'declined')
  assert.deepEqual(calls,[{action:'browse',value:browser.value}])
})

test('mismatched review details never execute or leave a request running',async t=>{
  const {secondary,ask,run,receipt,calls}=await computers(t)
  for(const edit of [{action:'note'},{value:'Changed text'}]){
    const job=await ask('Open Calendar')
    await run(job,edit,409)
    assert.deepEqual(calls,[])
    assert.equal((await secondary.api('state')).notes.length,0)
    assert.equal((await receipt(job)).status,'pending','A mismatch leaves the original request available for review')
  }
})

test('a local helper failure reaches the sender and does not trigger an automatic retry',async t=>{
  const {ask,run,receipt,calls,linked}=await computers(t)
  const job=await ask('Open Calendar')
  const result=await run(job)
  assert.equal(result.job.status,'failed')
  assert.equal((await receipt(job)).result,'Synthetic launch unavailable.')
  await linked('state')
  await run(job,{},409)
  assert.deepEqual(calls,[{action:'launch',value:'Calendar'}])
})

test('linked clipboard transports raw PNG bytes and stays separate from the local Mac history',async t=>{
  const {primary,secondary,peer,linked}=await computers(t)
  await secondary.api('clipboard',{enabled:true})
  await secondary.api('clipboard',{text:'Only in the local account'})
  await primary.api('clipboard',{enabled:true})
  await linked('clipboard',{enabled:true})
  assert.deepEqual((await linked('state')).clips,[])
  const png=readFileSync(new URL('../web/orb.png',import.meta.url))
  const upload=await secondary.request('linked/clips',{method:'POST',body:png,
    headers:{'Content-Type':'image/png','X-Luma-Filename':'Gallery%20orb.png'}})
  assert.equal(upload.status,200)
  const {clip}=await upload.json()
  assert.equal(clip.from,peer.id)
  assert.equal(clip.kind,'image')
  assert.equal((await primary.api('state')).clips[0].id,clip.id)
  const file=await secondary.request('linked/clips/'+clip.id)
  assert.equal(file.status,200)
  assert.equal(file.headers.get('content-type'),'image/png')
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(png))
  assert.deepEqual((await secondary.api('state')).clips.map(c=>c.text),['Only in the local account'])
  // Keep the test endpoint available for the 401. Idle hubs close their last listener.
  await primary.api('invite',{accountId:'owner'})
  await primary.api('unpair',{id:peer.id})
  await linked('state',undefined,401)
  assert.equal((await secondary.api('state')).linkedMac,null)
})

test('a coordinator sees only opted-in paired desktops, relays one current frame and releases control on local stop',async t=>{
  const screen=[],image='data:image/jpeg;base64,'+'A'.repeat(528000)
  const {primary,secondary,peer,linked}=await computers(t,null,async cmd=>{
    screen.push(cmd)
    return cmd.op==='frame'?{ok:true,image}:{ok:true}
  })
  const viewer=data=>primary.api('assist',data)
  const host=data=>secondary.api('assist',data)
  const state=()=>primary.hub.assistance.status('mac')
  const link=secondary.hub.assistance.link
  const wait=async condition=>{
    for(let i=0;i<100 && !condition();i++) await new Promise(resolve=>setTimeout(resolve,20))
    assert.ok(condition())
  }
  assert.equal(state().targets.length,0)
  const start={op:'request',target:peer.id}
  await primary.api('assist',start,403)
  await linked('assist',{op:'host'},403)
  await host({op:'upstream',allow:true})
  await wait(()=>!link.busy && state().targets.length)
  assert.equal(state().targets[0].id,peer.id)
  assert.equal((await linked('state')).assistance.targets.length,0)
  const {session:{id,hosting}}=await viewer(start)
  assert.equal(hosting,false)
  await link.poll()
  assert.equal(secondary.hub.assistance.status('mac').session.hosting,true)
  await primary.api('assist',{op:'approve',id},403)
  await primary.api('assist',{op:'frame',id},403)
  assert.equal(screen.length,0)
  await host({op:'approve',id})
  await wait(()=>state().session?.active)
  const result=await viewer({op:'frame',id,frameTag:''})
  assert.equal(result.image.length,image.length)
  await viewer({op:'input',id,input:{op:'click',x:.65,y:.21}})
  assert.deepEqual(screen,[{op:'frame'},{op:'click',x:.65,y:.21}])
  const sent=[],send=link.send.bind(link)
  t.mock.method(link,'send',data=>{
    if(data.reply) sent.push(data.reply.result)
    return send(data)
  })
  await new Promise(resolve=>setTimeout(resolve,420))
  const identical=await viewer({op:'frame',id,frameTag:result.frameTag})
  assert.deepEqual(identical,{unchanged:true,frameTag:result.frameTag})
  assert.equal(sent.length,1)
  assert.equal(sent[0].unchanged,true)
  assert.equal(sent[0].image,undefined)
  await host({op:'stop',id})
  await wait(()=>!state().session)
  await primary.api('assist',{op:'input',id,input:{op:'key',key:'return'}},403)
  await host({op:'upstream',allow:false})
  await wait(()=>state().targets.length===0)
  for(const {hub} of [primary,secondary]){
    assert.deepEqual(hub.data.jobs,[])
    assert.doesNotMatch(readFileSync(hub.file,'utf8'),/data:image|0\.65/)
  }
})

test('a paired desktop revalidates a controls-only app task and sends no screenshots or control identifiers to the planner',async t=>{
  const trace=[],model=[],signature='8'.repeat(64),scope='9'.repeat(64)
  const adapter=async cmd=>{
    trace.push(cmd)
    if(cmd.op==='frame') return {ok:true,image:'data:image/jpeg;base64,TEST'}
    if(cmd.op==='inspect') return {ok:true,scope,application:'Studio',controls:[
      {role:'button',label:'Buy',signature:'1'.repeat(64)},
      {role:'tab',label:'Gallery',checked:trace.some(c=>c.op==='activate'),signature}]}
    assert.deepEqual(cmd,{op:'activate',scope,signature})
    return {ok:true}
  }
  const {primary,secondary,peer}=await computers(t,null,Object.assign(adapter,{automation:true}))
  const service=primary.hub.assistance
  const wait=async fn=>{
    for(let i=0;i<150 && !fn();i++) await new Promise(resolve=>setTimeout(resolve,20))
    assert.ok(fn())
  }
  const settings={enabled:true,runRevision:'fixture'}
  primary.hub.agent.state=()=>settings
  primary.hub.agent.callModel=async(_,provider,prompt)=>{
    model.push(JSON.parse(prompt.user))
    return {text:JSON.stringify(model.length===1?{tool:'activate',input:{ref:1}}:{tool:'finish',input:{}})}
  }
  await secondary.api('assist',{op:'upstream',allow:true})
  const link=secondary.hub.assistance.link
  await wait(()=>!link.busy && service.status('mac').targets.length)
  const {session:{id}}=await primary.api('assist',{op:'request',target:peer.id})
  await link.poll()
  assert.equal(secondary.hub.assistance.status('mac').automation,true)
  await secondary.api('assist',{op:'approve',id,automation:true,agent:true})
  await wait(()=>service.session?.active)
  assert.equal(service.session.automation,true)
  await primary.api('assist',{op:'frame',id})
  const chatId='334b03b5-5b4e-46bb-a49b-86e34da577cb'
  await primary.api('assist',{op:'goal',id,chatId,text:'Switch to Gallery'})
  await wait(()=>service.status('mac').session?.work?.stage==='complete')
  assert.deepEqual(trace.map(c=>c.op),['frame','inspect','inspect','activate','inspect','inspect'])
  assert.equal(model.length,2)
  assert.doesNotMatch(JSON.stringify(model),/signature|base64|Buy|scope/)
  assert.equal(model[1].controls[0].checked,true)
  await secondary.api('assist',{op:'upstream',allow:false})
  await wait(()=>!service.session)
})

test('a linked computer runs its own chosen goal provider, reports usage and stops advertising when disabled',async t=>{
  const {randomUUID}=await import('node:crypto')
  const {setTimeout:delay}=await import('node:timers/promises')
  const {primary,secondary,peer,linked}=await computers(t)
  const calls=[]
  for(const [machine,name] of [[primary,'Coordinator'],[secondary,'Peer']]){
    const {hub}=machine,none=async()=>[]
    const model={enabled:true,local:true,provider:'ollama',name}
    Object.assign(hub.agent,{scanWorkers:none,scanApps:none,scanCLI:none,scanInstalled:none})
    Object.assign(hub.ai,{
      agentModel:id=>id==='current'?model:{...model,name:'Peer override',model:'test',provider:'openai',local:false},
      info:()=>model,settings:async()=>({configs:machine===primary?{}:{openai:{}}}),
      discoverServers:async()=>({providers:[],servers:[]}),
      agentCompletion:async(id,prompt)=>{
        calls.push({name,id,goal:JSON.parse(prompt.user).goal})
        if(calls.length===1) return {text:JSON.stringify({tool:'askUser',input:{question:'Who is the audience?'},answer:''}),
          usage:{input:3,output:2}}
        assert(prompt.user.includes('Product team'))
        return {text:JSON.stringify({tool:'finish',input:{},answer:'Prepared on '+name}),usage:{input:11,output:4}}
      }
    })
  }
  const target=peer.id,read={op:'goalProviders',target}
  await primary.api('agent',read,409)
  await linked('agent',{op:'machinePoll'},403)
  await linked('host-goals',{id:target,enabled:true})
  const wait=async fn=>{
    for(let n=0;n<220;n++){
      if(fn()) return
      await delay(100)
    }
    assert.fail('The paired agent did not respond')
  }
  await wait(()=>primary.hub.agent.machines.hosts.has(target))
  const view=await primary.api('agent',read)
  assert.equal(view.defaultProvider,'current')
  assert.deepEqual(view.providers.map(p=>p.name),['Peer','Peer override'])
  const brief='Outline the meeting',requestId=randomUUID()
  const input={op:'createAgent',target,requestId,providerRevision:view.revision,revision:primary.hub.agent.revision,
    provider:'saved:openai',brief}
  const {goal}=await primary.api('goals',input)
  assert.equal((await primary.api('goals',input)).goal.id,goal.id)
  const local=primary.hub.sessions
  await wait(()=>local.handoffs.has(local.rows[0]))
  const question=local.handoffs.view(local.rows[0],true)
  assert.equal(question.message,'Who is the audience?')
  const report=async()=>(await primary.api('state')).metrics.sessions.find(row=>row.id===goal.chatId)
  const partial=await report()
  assert.equal(partial.input,3)
  assert.equal(partial.work[0].actor,'machine')
  assert.equal(partial.work[0].kind,'goal')
  await primary.api('sessions',{op:'respond',turnId:goal.turnId,chatId:goal.chatId,handoffId:question.id,
    decision:'answer',answer:'Product team'})
  await wait(()=>primary.hub.sessions.active.size===0)
  const status=await primary.api('sessions',{op:'status',turnId:goal.turnId,chatId:goal.chatId})
  assert.equal(status.result.reply,'Prepared on Peer')
  assert.equal(status.session.agent.usage.input,14)
  assert.equal(status.session.agent.host,target)
  const final=await report()
  assert.equal(final.work.length,1)
  assert.equal(final.work[0].requests,1)
  assert.equal(final.work[0].calls,2)
  assert.equal(final.work[0].input,14)
  assert.deepEqual(status.session.agent.execution,{model:'test'})
  assert.deepEqual(calls,Array(2).fill({name:'Peer',id:'saved:openai',goal:brief}))
  assert(!JSON.stringify(primary.hub.data).includes('Product team'))
  assert.equal(primary.hub.agent.settings().provider,'current')
  assert.equal(secondary.hub.agent.settings().provider,'current')
  await linked('host-goals',{id:target,enabled:false})
  await primary.api('agent',read,409)
  await primary.api('goals',{...input,requestId:randomUUID()},409)
})

test('linked chat provider runs on its chosen host with the chosen model, inherits chat context and fails closed on disconnect',async t=>{
  const {randomUUID,createHash}=await import('node:crypto')
  const {setTimeout:delay}=await import('node:timers/promises')
  const {primary,secondary,peer,linked}=await computers(t)
  const target=peer.id,calls=[]
  const none=async()=>[]
  const answer=text=>({text:JSON.stringify({tool:'finish',input:'{}',answer:text}),usage:{input:3,output:2}})
  for(const [machine,name] of [[primary,'Coordinator'],[secondary,'Peer']]){
    const {hub}=machine
    const model={enabled:true,local:true,provider:'ollama',name}
    Object.assign(hub.agent,{scanWorkers:none,scanApps:none,scanCLI:none,scanInstalled:none})
    Object.assign(hub.ai,{
      agentModel:()=>model,info:()=>model,settings:async()=>({configs:{}}),
      discoverServers:async()=>({providers:[],servers:[]}),
      agentCompletion:async(id,prompt)=>{
        calls.push({name,id,task:JSON.parse(prompt.user)})
        return answer('Response from '+name)
      }
    })
  }
  Object.assign(secondary.hub.agent,{
    scanWorkers:async()=>[{id:'worker:codex',kind:'worker',available:true,name:'Peer worker',external:true,
      path:'/private/bin/fixture',options:{models:['custom'],efforts:['low','high'],byModel:{custom:['high']},
        permissionModes:[{id:'read-only',label:'Read only'}],defaultPermission:'read-only',private:'secret value'}}],
    worker:async(id,prompt,signal,feature,permission,options)=>{
      calls.push({name:'Peer',id,task:JSON.parse(prompt.user),feature,options})
      return {...answer('Peer replied'),execution:{model:'remote-v2',reported:{model:true},private:'must not leak'}}
    }
  })
  const discover=()=>primary.api('agent',{op:'chatProviders',target})
  assert.equal((await discover()).host,'mac')
  await linked('host-goals',{id:target,enabled:true})
  const wait=async fn=>{
    for(let n=0;n<140;n++){
      if(fn()) return
      await delay(100)
    }
    assert.fail('The host did not respond')
  }
  await wait(()=>primary.hub.agent.machines.hosts.has(target))
  const view=await discover()
  assert.equal(view.host,target)
  assert.deepEqual(view.providers[1].options.models,['custom'])
  assert.doesNotMatch(JSON.stringify(view),/private|secret value/)
  const agentChoice={id:'worker:codex',revision:view.revision,model:'custom',effort:'high',permission:'read-only'}
  const chatId=randomUUID()
  const turn=extra=>({target,chatId,turnId:randomUUID(),agent:true,luma:true,modelFirst:true,text:'Continue',background:true,...extra})
  const first=await primary.api('ask',turn({text:'Check my notes'}))
  assert.equal(first.reply,'Response from Coordinator')
  await primary.api('ask',turn({agentChoice,attachments:[{name:'Private.txt',text:'Private file',
    sha256:createHash('sha256').update('Private file').digest('hex')}]}),400)
  await primary.api('ask',turn({agentChoice:{...agentChoice,effort:'low'}}),400)
  const next=turn({agentChoice})
  await primary.api('ask',next)
  await wait(()=>!primary.hub.sessions.active.size)
  const status=await primary.api('sessions',{op:'status',turnId:next.turnId,chatId})
  assert.equal(status.result.reply,'Peer replied')
  assert.equal(status.session.agent.usage.input,3)
  const snapshot={model:'remote-v2',effort:'high',permission:'read-only',reported:{model:true}}
  assert.deepEqual(status.session.agent.execution,snapshot)
  const metrics=(await primary.api('state')).metrics
  assert.deepEqual(metrics.sessions.find(row=>row.id===chatId).execution,snapshot)
  assert.equal(metrics.total.models.find(row=>row.provider==='paired').model,'Peer worker · remote-v2')
  assert.equal(status.session.agent.host,target)
  const [paired,local]=metrics.sessions.find(row=>row.id===chatId).work
  assert.equal(paired.target,primary.hub.device(target).name)
  assert.equal(paired.host,paired.target)
  assert.equal(paired.actor,'machine')
  assert.equal(paired.provider,'Peer worker')
  assert.deepEqual(paired.execution,snapshot)
  assert.equal(local.target,paired.target)
  assert.equal(local.host,primary.hub.device('mac').name)
  assert.equal(local.actor,'luma')
  assert(!JSON.stringify(primary.hub.data).includes('must not leak'))
  assert.equal(calls.length,2)
  assert.equal(calls[1].feature,'chat')
  assert.equal(calls[1].id,agentChoice.id)
  assert.match(calls[1].task.previousMessages,/Check my notes/)
  assert.deepEqual(calls[1].options,{model:'custom',effort:'high',permissions:{default:'read-only'}})
  assert(!JSON.stringify(secondary.hub.data).includes('Private file'))
  await linked('host-goals',{id:target,enabled:false})
  await primary.api('ask',turn({agentChoice}),409)
  assert.equal((await discover()).host,'mac')
  assert.equal(calls.length,2)
})

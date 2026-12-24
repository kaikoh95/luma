// The baseline's stage: today's real pages in a real browser, on this machine only.
// usage: node tests/baseline-stage-ui.js [name ...] runs the cases whose name holds
// one of the words, or all of them. Run after npm --prefix site run build.
// BASELINE_EVIDENCE=<folder> saves screenshots and a small JSON of facts there.
import assert from 'node:assert/strict'
import {execFile,fork} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import http from 'node:http'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import {profiles} from './baseline/profiles.js'
import {answerText} from './baseline/scripted-provider.js'

// One limit over all cases, so a run that hangs still ends and says where.
const LIMIT_MS=10*60*1000
const evidence=process.env.BASELINE_EVIDENCE
const here=new URL('.',import.meta.url)
const text=path=>readFileSync(new URL(path,here),'utf8')
const open=new Set()
let running='nothing'

// What a stage starts and makes, so a case can prove that close left nothing.
function tracker(){
  const seen={pids:[],dirs:[],facts:[]}
  const track=(kind,value)=>seen[kind+'s'].push(value)
  return {seen,track}
}
function alive(pid){
  try{process.kill(pid,0);return true}catch(error){return error.code!=='ESRCH'}
}
async function gone({pids,dirs}){
  for(let waited=0;pids.some(alive) && waited<3000;waited+=100) await delay(100)
  assert.deepEqual(pids.filter(alive),[],'a process outlived close')
  assert.deepEqual(dirs.filter(dir=>existsSync(dir)),[],'a folder outlived close')
}
const soon=(promise,ms,what)=>Promise.race([promise,delay(ms,null,{ref:false}).then(()=>{throw Error(what+' took more than '+ms+' ms')})])
async function stageOf(options,seam){
  // Imported here, so a missing or broken stage fails the case and not the runner.
  const {openStage}=await import('./baseline/stage.js')
  const stage=await openStage(options,seam)
  open.add(stage)
  return stage
}
async function shut(stage){
  open.delete(stage)
  await stage.close()
}

// The process IDs of this run's own children that are still there, but for ps itself.
const children=()=>new Promise((resolve,reject)=>{
  const list=execFile('ps',['-A','-o','pid=,ppid='],{timeout:5000},(error,stdout)=>error?reject(error):
    resolve(stdout.trim().split('\n').map(row=>row.trim().split(/\s+/).map(Number))
      .filter(([pid,parent])=>parent===process.pid && pid!==list.pid).map(([pid])=>pid)))
})

// Contract B's ranges: the round trip by 10 percent or 10 ms, a rate by 10 percent,
// the CPU factor by 15 percent.
function inRange(name,expected,measured){
  const off=Math.abs(measured-expected)
  return name==='rttMs'?off<=Math.max(expected*0.1,10):off<=expected*(name==='cpu'?0.15:0.1)
}
const slowed=(name,expected)=>expected>(name==='cpu'?1:0)
const expectedOf=({rttMs,downKbps,upKbps,cpuSlowdown})=>({rttMs,downKbps,upKbps,cpu:cpuSlowdown})
const spread=values=>{
  const sorted=values.toSorted((a,b)=>a-b),round=n=>Math.round(n*10)/10
  return {least:round(sorted[0]),middle:round(sorted[sorted.length>>1]),most:round(sorted.at(-1))}
}
// How far apart frames come on the page, with a small fixed element of the test's own.
async function frameGaps(page){
  const backToBack=await page.evaluate(async()=>{
    const mark=document.body.appendChild(document.createElement('div'))
    mark.style.cssText='position:fixed;left:0;top:0;width:4px;height:4px;background:#000'
    const times=[]
    for(let i=0;i<=30;i++) times.push(await new Promise(resolve=>requestAnimationFrame(time=>{
      mark.style.opacity=i%2?'1':'0.5'
      resolve(time)
    })))
    mark.remove()
    return times.slice(1).map((time,i)=>time-times[i])
  })
  const single=[]
  for(let i=0;i<12;i++){
    single.push(await page.evaluate(async()=>{
      const mark=document.body.appendChild(document.createElement('div'))
      mark.style.cssText='position:fixed;left:0;top:0;width:4px;height:4px;background:#000'
      const start=performance.timeOrigin+performance.now()
      const painted=await window.baselinePainted()
      mark.remove()
      return painted-start
    }))
    await delay(37)
  }
  return {backToBack:spread(backToBack),single:spread(single)}
}

const cases={
  // The workspace page opens signed in through the portal server with no intercepted request.
  async 'write-first'(){
    const {seen,track}=tracker()
    let stage
    try{
      stage=await stageOf({surface:'portal-web'},{coordinator:false,track})
      const {page}=stage
      assert.equal(page.url(),'https://luma.kaikoh.io/workspace')
      assert.equal(await page.evaluate(()=>isSecureContext),true)
      assert.equal(await page.locator('#connect').isVisible(),true,'the signed-in view is not showing')
      assert.equal(await page.locator('#signin').isVisible(),false)
      assert.equal(await page.locator('#account-name').textContent(),'owner@example.test')
      const pinned=JSON.parse(text('../node_modules/playwright-core/browsers.json')).browsers.find(b=>b.name==='chromium')
      assert.deepEqual(stage.browserInfo,{name:'chromium',version:pinned.browserVersion,headless:true})
      assert.equal(stage.standIn,'google-sign-in')

      const loaded=await stage.traffic()
      assert.ok(loaded.page.requests>5,'the portal process counted '+loaded.page.requests+' requests')
      assert.ok(loaded.page.signInReads>=2)
      assert.equal(loaded.page.refused,0)
      assert.ok(loaded.page.bytesUp>0 && loaded.page.bytesDown>loaded.page.bytesUp,'the link carried '+JSON.stringify(loaded.page))
      assert.deepEqual(loaded.coordinator,{requests:0,refused:0,transcriptWrites:0,stateWrites:0})

      // No request is answered by the harness: what the page fetches, the portal
      // process counts, and the bytes are the file's own.
      const file=readFileSync(new URL('../site/public/robots.txt',here))
      await stage.traffic()
      const bodies=await page.evaluate(()=>Promise.all(Array.from({length:5},async()=>{
        const response=await fetch('/robots.txt',{cache:'no-store'})
        return [response.status,Array.from(new Uint8Array(await response.arrayBuffer()))]
      })))
      const fetched=await stage.traffic()
      assert.equal(fetched.page.requests,5)
      for(const [status,bytes] of bodies){
        assert.equal(status,200)
        assert.ok(Buffer.from(bytes).equals(file),'the page did not get the file\'s own bytes')
      }
      assert.doesNotMatch(text('./baseline/stage.js'),/\.route\(|routeFromHAR|routeWebSocket|Fetch\.|\.clock\b|reducedMotion|emulateNetworkConditions/)

      if(evidence){
        // The owner's address sits in the account menu. Open it for the picture.
        await page.locator('#account-button').click()
        await page.screenshot({path:join(evidence,'write-first.png')})
      }
      await shut(stage)
      stage=null
      // The stage reports its connections when the page is ready and again when it closes.
      assert.ok(seen.facts.filter(fact=>fact.name==='connections').length>=2)
      for(const {name,value} of seen.facts){
        if(name!=='connections') continue
        assert.deepEqual(value.portal.hosts,{page:['luma.kaikoh.io'],relay:[]})
        assert.deepEqual(value.portal.peers,{page:['127.0.0.1'],relay:[]})
        assert.deepEqual(value.portal.outgoing,[])
        assert.deepEqual(value.link.peers,['127.0.0.1'])
        assert.ok(value.link.opened>0)
      }
      assert.ok(seen.pids.length>=3,'the stage tracked '+seen.pids.length+' processes')
      assert.equal(seen.dirs.length,1)
      // Both builds share one version. The program that runs is the full build's.
      const program=seen.facts.find(fact=>fact.name==='browser')?.value.program
      assert.equal(program,basename(chromium.executablePath()))
      assert.doesNotMatch(program,/headless.shell/i)
      await gone(seen)
      if(evidence) writeFileSync(join(evidence,'write-first.json'),JSON.stringify({
        address:'https://luma.kaikoh.io/workspace',browserInfo:{name:'chromium',version:pinned.browserVersion,headless:true},program,
        standIn:'google-sign-in',loaded,fetched,connections:seen.facts.at(-1).value,processes:seen.pids.length},null,2)+'\n')
    }finally{
      if(stage) await shut(stage)
    }
  },

  // The page links to the coordinator through the relay and the coordinator's own polling.
  async linked(){
    const {seen,track}=tracker(),text='# Field notes\n\nA heron stood in the shallows.'
    let stage
    try{
      stage=await stageOf({surface:'portal-web',notes:[{text}]},{track})
      const {page}=stage
      assert.equal(await page.locator('#connect').isVisible(),false)
      assert.ok(await page.locator('#target option').count()>0)
      assert.ok(Number.isFinite(stage.clockErrorMs) && stage.clockErrorMs<50,'the clocks differ by '+stage.clockErrorMs+' ms')
      console.log('  clockErrorMs '+stage.clockErrorMs.toFixed(2))
      assert.equal((await stage.sizes()).notes[0].characters,text.length)
      assert.equal(await stage.noteText(0),text)
      await stage.traffic()
      await stage.openNote(0)
      assert.equal(await page.evaluate(()=>document.activeElement?.isContentEditable || document.activeElement?.tagName==='TEXTAREA'),true,'the editor has no focus')
      await page.keyboard.type(' again')
      for(let waited=0;(await stage.noteText(0))===text && waited<15000;waited+=250) await delay(250)
      assert.match(await stage.noteText(0),/again/,'the typing did not reach the coordinator')
      const traffic=await stage.traffic()
      assert.ok(traffic.coordinator.requests>0 && traffic.coordinator.stateWrites>0,JSON.stringify(traffic))
      assert.equal(traffic.coordinator.refused,0)
      assert.ok(traffic.page.requests>0 && traffic.page.bytesUp>0 && traffic.page.bytesDown>0,JSON.stringify(traffic))
      if(evidence) await page.screenshot({path:join(evidence,'portal-note.png')})
      await shut(stage)
      stage=null
      const {portal}=seen.facts.findLast(fact=>fact.name==='connections').value
      assert.deepEqual(portal.peers,{page:['127.0.0.1'],relay:['::1']})
      assert.deepEqual(portal.hosts,{page:['luma.kaikoh.io'],relay:['luma.kaikoh.io']})
      assert.deepEqual(portal.outgoing,[])
      await gone(seen)
    }finally{
      if(stage) await shut(stage)
    }
  },

  // A message gets the scripted answer on both surfaces. Marks and traffic hold no planted word.
  async answer(){
    for(const surface of ['desktop-web','portal-web']){
      const {seen,track}=tracker(),planted='quokkaplanted'
      let stage
      try{
        let bearer
        stage=await stageOf({surface,notes:[{text:'A note about '+planted}]},{track,wrap:real=>(bearer=real?.token,real)})
        const {page}=stage,composer=surface==='desktop-web'?'#input':'#text'
        if(surface==='desktop-web'){
          assert.equal(stage.control,null)
          assert.equal(stage.standIn,null)
          assert.equal(await stage.checkControl(),null)
        }
        await stage.openChat()
        assert.equal(await page.evaluate(()=>'#'+document.activeElement?.id),composer)
        await stage.marks()
        await stage.polls()
        await stage.traffic()
        await page.keyboard.type('Say hello to the '+planted)
        await page.keyboard.press('Enter')
        await page.getByText(answerText).first().waitFor()
        await delay(2500)
        // The reference route: the desktop page's own turn carries the Luma flag.
        if(surface==='desktop-web') assert.equal(await page.evaluate(async bearer=>(await (await fetch('/v1/state',
          {headers:{Authorization:'Bearer '+bearer}})).json()).chatSessions[0]?.luma,bearer),true)
        const usage=await stage.usage()
        assert.ok(usage.calls>=1,JSON.stringify(usage))
        const marks=await stage.marks(),kinds=new Set(marks.map(mark=>mark.kind))
        for(const kind of ['ask','model-start','model-end','turn-stored','state-start','state-end']) assert.ok(kinds.has(kind),surface+' has no mark '+kind)
        const polls=await stage.polls()
        assert.ok(polls.length>0,surface+' saw no state read')
        assert.ok(polls.every(poll=>poll.end>poll.start),JSON.stringify(polls))
        const traffic=await stage.traffic()
        assert.ok(traffic.page.requests>0 && traffic.page.bytesUp>0 && traffic.page.bytesDown>0,JSON.stringify(traffic))
        assert.equal(traffic.page.refused,0)
        assert.ok(traffic.coordinator.stateWrites>0,JSON.stringify(traffic))
        if(surface==='desktop-web') assert.equal(traffic.page.signInReads,0)
        for(const [what,value] of [['marks',marks],['traffic',traffic],['polls',polls],['facts',seen.facts]])
          assert.ok(!JSON.stringify(value).includes(planted),what+' holds the planted word')
        console.log('  '+surface+': '+polls.length+' state reads, clockErrorMs '+stage.clockErrorMs.toFixed(2)+', traffic '+JSON.stringify(traffic))
        if(evidence) await page.screenshot({path:join(evidence,surface+'-answer.png')})
        await shut(stage)
        stage=null
        await gone(seen)
        assert.deepEqual(await children(),[],'a child process outlived close')
      }finally{
        if(stage) await shut(stage)
      }
    }
    await assert.rejects(stageOf({surface:'desktop-web',profile:'constrained'}),/only the profile none/)
  },

  // One note after another and then a new chat, on the desktop page, the portal page and the phone.
  async moving(){
    const notes=[{text:'# First\n\nalpha words'},{text:'# Second\n\nbravo words'}]
    for(const [surface,profile] of [['desktop-web','none'],['portal-web','none'],['portal-web','slow-mobile']]){
      let stage
      try{
        stage=await stageOf({surface,profile,notes},{})
        const {page}=stage,editor=page.locator('.ne-rich,.ne-draft').filter({visible:true}).first()
        for(const [i,word] of [[0,'alpha'],[1,'bravo'],[0,'alpha']]){
          await stage.openNote(i)
          assert.match(await editor.evaluate(e=>e.value??e.textContent),new RegExp(word),surface+' '+profile+' note '+i)
          assert.equal(await editor.evaluate(e=>e.contains(document.activeElement)),true,surface+' '+profile+' focus')
        }
        await stage.openChat()
        const composer=surface==='desktop-web'?'#input':'#text'
        assert.equal(await page.evaluate(()=>'#'+document.activeElement?.id),composer)
        assert.equal(await page.locator(composer).inputValue(),'')
        if(evidence) await page.screenshot({path:join(evidence,surface+'-'+profile+'-chat.png')})
        console.log('  '+surface+' '+profile+': two notes and a new chat')
      }finally{
        if(stage) await shut(stage)
      }
    }
  },

  // A state read that is still in flight when polls() is called is recognised by a later call.
  async polls(){
    let stage
    try{
      stage=await stageOf({surface:'portal-web'},{})
      const {page}=stage
      // Two finished state reads, left in the page until the test hands them to polls().
      const starts=[]
      let reads=[]
      for(const end=Date.now()+60000;reads.length<2;){
        assert.ok(Date.now()<end,'the page made no two state reads')
        await delay(500)
        const seen=await page.evaluate(()=>window.baselineReads.slice())
        starts.push(...(await stage.marks()).filter(mark=>mark.kind==='state-start').map(mark=>mark.at))
        reads=seen.filter(read=>starts.some(at=>at>=read.start && at<=read.response)).toSorted((a,b)=>a.response-b.response)
      }
      const [older,newer]=reads
      // As the page holds them while the others are still in flight: only these have finished.
      const finished=list=>page.evaluate(list=>window.baselineReads.splice(0,Infinity,...list),list)
      const found=async read=>(await stage.polls()).some(poll=>poll.start===read.start && poll.end===read.end)
      await finished([])
      await stage.polls()
      await finished([older])
      assert.equal(await found(older),true,'a read in flight during a call that found nothing was lost')
      await finished([newer])
      assert.equal(await found(newer),true)
      await finished([older])
      assert.equal(await found(older),true,'a read in flight during a call that found a later one was lost')
    }finally{
      if(stage) await shut(stage)
    }
  },

  // Measured controls are in range for each profile, and openStage throws when one is not.
  async controls(){
    const record={}
    for(const name of Object.keys(profiles)){
      const {seen,track}=tracker(),expected=expectedOf(profiles[name])
      let stage
      try{
        stage=await stageOf({surface:'portal-web',profile:name},{track})
        const {page,control}=stage
        const check=when=>{
          assert.deepEqual(Object.keys(control),['rttMs','downKbps','upKbps','cpu'])
          for(const [key,entry] of Object.entries(control)){
            assert.deepEqual(Object.keys(entry),key==='cpu'?['expected','asked','before','after']:['expected','before','after'])
            assert.equal(entry.expected,expected[key])
            const measured=entry[when]
            if(measured===null && !slowed(key,expected[key])) continue
            assert.ok(typeof measured==='number' && inRange(key,expected[key],measured),
              name+' '+key+' '+when+': expected '+expected[key]+', measured '+measured)
          }
          if(name==='slow-mobile') assert.ok(control.cpu.asked>1,'cpu.asked is '+control.cpu.asked)
          else assert.equal(control.cpu.asked,null)
        }
        check('before')
        for(const entry of Object.values(control)) assert.equal(entry.after,null)
        assert.equal(await stage.checkControl(),control)
        check('after')
        const [width,height]=profiles[name].viewport
        assert.deepEqual(page.viewportSize(),{width,height})
        assert.equal(await page.evaluate(()=>navigator.maxTouchPoints>0),profiles[name].touch)
        const show=n=>n===null?'null':Math.round(n*100)/100
        for(const [key,entry] of Object.entries(control))
          console.log('  '+name+' '+key+': expected '+entry.expected+', before '+show(entry.before)+', after '+show(entry.after)+
            (key==='cpu'?', asked '+show(entry.asked):''))
        const frames=await frameGaps(page)
        console.log('  '+name+' frame gaps in ms, 30 back to back: '+JSON.stringify(frames.backToBack)+
          ', 12 single changes to baselinePainted: '+JSON.stringify(frames.single))
        if(evidence) await page.screenshot({path:join(evidence,'controls-'+name+'.png')})
        record[name]={control:structuredClone(control),frames,
          measured:seen.facts.filter(fact=>fact.name==='control').map(fact=>fact.value)}
      }finally{
        if(stage) await shut(stage)
      }
      await gone(seen)
    }
    const link=({rttMs,downKbps,upKbps})=>({rttMs,downKbps,upKbps})
    for(const [name,seam,control] of [
      ['constrained',{link:{...link(profiles.constrained),rttMs:300}},'rttMs'],
      ['constrained',{link:{...link(profiles.constrained),downKbps:200}},'downKbps'],
      ['slow-mobile',{cpuRate:2},'cpu']]){
      const {seen,track}=tracker()
      let stage,error
      try{
        stage=await stageOf({surface:'portal-web',profile:name},{track,...seam})
      }catch(thrown){
        error=thrown
      }
      if(stage) await shut(stage)
      const message=String(error?.message??'openStage did not throw')
      assert.deepEqual(message.match(/control \w+ is out of range/g),['control '+control+' is out of range'],message)
      console.log('  '+name+' with '+JSON.stringify(seam)+' threw: '+message)
      assert.ok(seen.pids.length>=3,'the stage tracked '+seen.pids.length+' processes')
      assert.equal(seen.dirs.length,1)
      await gone(seen)
    }
    if(evidence) writeFileSync(join(evidence,'controls.json'),JSON.stringify(record,null,2)+'\n')
  },

  // A reply held one second arrives one round trip later on a slowed link.
  async 'held-reply'(){
    const HELD_MS=1000,NEAR_MS=50
    const server=http.createServer((request,response)=>setTimeout(()=>response.end('held'),HELD_MS))
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    const link=fork(fileURLToPath(new URL('./baseline/link-process.js',here)),[String(server.address().port)],
      {stdio:['ignore','inherit','inherit','ipc']})
    const left=new Promise(resolve=>link.once('exit',resolve)),answers=new Map,agents=[]
    let last=0
    const ready=new Promise(resolve=>link.on('message',message=>message.op==='ready'?resolve(message):answers.get(message.id)?.(message)))
    const ask=(op,more)=>soon(new Promise(resolve=>{
      answers.set(++last,resolve)
      link.send({id:last,op,...more})
    }),5000,'the link\'s answer to '+op)
    try{
      const {port}=await soon(ready,15000,'the link\'s start')
      const agent=()=>agents[agents.push(new http.Agent({keepAlive:true,maxSockets:1}))-1]
      // From the moment the request is handed over to the first byte of the answer.
      const send=agent=>soon(new Promise((resolve,reject)=>{
        const start=performance.now()
        const request=http.get({host:'127.0.0.1',port,path:'/',agent},response=>{
          const ms=performance.now()-start
          response.resume().on('end',()=>resolve({ms,warm:request.reusedSocket}))
        }).on('error',reject)
      }),10000,'a held reply')
      // A busy machine can make a reply late and never early. So no reply may come
      // early, and one of at most three must come on time.
      const near=async(connection,warm,ms,what)=>{
        const took=[]
        do{
          const got=await send(connection())
          assert.equal(got.warm,warm,what)
          took.push(got.ms)
          assert.ok(got.ms>=ms-NEAR_MS,what+' took '+got.ms.toFixed(1)+' ms, expected no less than '+(ms-NEAR_MS))
        }while(took.at(-1)>ms+NEAR_MS && took.length<3)
        console.log('  '+what+': '+took.map(ms=>ms.toFixed(1)).join(', ')+' ms, expected '+ms)
        assert.ok(took.at(-1)<=ms+NEAR_MS,what+' took '+took.map(ms=>ms.toFixed(1)).join(', ')+' ms, expected '+ms+' give or take '+NEAR_MS)
      }
      const set=rttMs=>ask('set',{profile:{rttMs,downKbps:0,upKbps:0}})
      const first=agent()
      await send(first)
      await near(()=>first,true,HELD_MS,'warm connection, round trip 0')
      await set(400)
      await near(()=>first,true,HELD_MS+400,'warm connection, round trip 400')
      // One round trip for the connection, one for the request and its answer.
      let second
      await near(()=>second=agent(),false,HELD_MS+800,'new connection, round trip 400')
      await near(()=>second,true,HELD_MS+400,'the same connection again')
      await set(0)
      await near(()=>second,true,HELD_MS,'round trip back to 0')
      await ask('close')
      await soon(left,3000,'the link\'s exit')
      assert.equal(alive(link.pid),false)
    }finally{
      for(const agent of agents) agent.destroy()
      server.close()
      server.closeAllConnections()
      // Only a link that stayed is stopped, by its own process ID.
      if(link.exitCode===null && link.signalCode===null) try{process.kill(link.pid,'SIGKILL')}catch{}
    }
  },

  // No other name resolves and nothing leaves loopback, on the portal surface.
  async 'loopback-only'(){
    const {seen,track}=tracker()
    // The net log is complete only after the browser has closed, so it lies outside the stage's folder.
    const folder=mkdtempSync(join(tmpdir(),'luma-baseline-net-log-')),file=join(folder,'net-log.json')
    let stage
    try{
      stage=await stageOf({surface:'portal-web'},{coordinator:false,track,netLog:file})
      await stage.page.reload()
      await stage.page.waitForSelector('#connect:not([hidden])')
      await delay(2000)
      await shut(stage)
      stage=null
      await gone(seen)

      // From the processes.
      const {portal,link}=seen.facts.findLast(fact=>fact.name==='connections').value
      assert.deepEqual(portal.outgoing,[])
      assert.deepEqual(portal.peers,{page:['127.0.0.1'],relay:[]})
      assert.equal(portal.listening?.page.address,'127.0.0.1')
      assert.equal(portal.listening.relay.address,'::1')
      assert.equal(link.listening?.address,'127.0.0.1')
      assert.deepEqual(link.peers,['127.0.0.1'])
      assert.deepEqual(link.targets,['127.0.0.1:'+portal.listening.page.port])

      // From the browser's net log. No address from it is printed or kept, only counts.
      const log=JSON.parse(readFileSync(file,'utf8')),types=log.constants.logEventTypes
      const of=name=>{
        assert.ok(Object.hasOwn(types,name),'the net log knows no event called '+name)
        return log.events.filter(event=>event.type===types[name])
      }
      const linkAt='127.0.0.1:'+link.listening.port
      const attempts=of('TCP_CONNECT_ATTEMPT').filter(event=>event.params?.address!==undefined)
      const elsewhere=attempts.filter(event=>event.params.address!==linkAt).length
      assert.ok(attempts.length>0,'the net log shows no connection attempt')
      assert.equal(elsewhere,0,elsewhere+' connection attempts did not go to the link')
      // Every lookup is for the mapped address or for the name the rule maps everything else to.
      const lookups=of('HOST_RESOLVER_MANAGER_REQUEST').filter(event=>event.params?.host!==undefined)
      const asked=event=>String(event.params.host).split('://').at(-1)
      const mapped=lookups.filter(event=>asked(event)===linkAt),nowhere=lookups.filter(event=>asked(event)==='~notfound')
      assert.ok(mapped.length>0)
      assert.equal(lookups.length-mapped.length-nowhere.length,0,'a lookup was for another name')
      const unresolved=new Set(log.events.filter(event=>event.params?.net_error===log.constants.netError.ERR_NAME_NOT_RESOLVED)
        .map(event=>event.source.id))
      assert.equal(nowhere.filter(event=>!unresolved.has(event.source.id)).length,0,'a lookup for no name did not fail')
      // The browser's own requests for other names end at the name, with no connection.
      const others=of('URL_REQUEST_START_JOB').filter(event=>event.params?.url && new URL(event.params.url).host!=='luma.kaikoh.io')
      assert.equal(others.filter(event=>!unresolved.has(event.source.id)).length,0,'a request for another name did not end at the name')
      // No DNS transaction, no system lookup, no UDP byte.
      const silent=Object.keys(types).filter(name=>
        /^DNS_TRANSACTION|^DOH_|^HOST_RESOLVER_(DNS|SYSTEM)_TASK|^HOST_RESOLVER_MANAGER_(JOB|CREATE_JOB|ATTEMPT)|^UDP_BYTES_|^UDP_(SEND|RECEIVE)_ERROR/.test(name))
      for(const name of ['DNS_TRANSACTION','DNS_TRANSACTION_QUERY','HOST_RESOLVER_SYSTEM_TASK','HOST_RESOLVER_DNS_TASK','HOST_RESOLVER_MANAGER_JOB',
        'UDP_BYTES_SENT','UDP_BYTES_RECEIVED']) assert.ok(silent.includes(name),name)
      for(const name of silent) assert.equal(of(name).length,0,name)
      // Known: before a lookup the browser asks the system for a route to one public
      // address. That is a UDP connect, which sends nothing.
      const routes=of('UDP_CONNECT').filter(event=>event.phase===log.constants.logEventPhase.PHASE_BEGIN).length
      const counts={connectionAttempts:attempts.length,connectionAttemptsElsewhere:elsewhere,lookupsOfTheMappedAddress:mapped.length,
        lookupsOfNoName:nowhere.length,requestsForOtherNames:others.length,udpConnectsThatSendNothing:routes,udpBytes:0,
        dnsTransactions:0,systemLookups:0}
      console.log('  net log: '+JSON.stringify(counts))
      if(evidence) writeFileSync(join(evidence,'connections.json'),JSON.stringify({processes:{portal,link},netLog:counts,
        eventsUsed:['TCP_CONNECT_ATTEMPT','HOST_RESOLVER_MANAGER_REQUEST','URL_REQUEST_START_JOB','UDP_CONNECT',...silent]},null,2)+'\n')
    }finally{
      if(stage) await shut(stage)
      rmSync(folder,{recursive:true,force:true})
    }
  },

  // The desktop page reaches its coordinator at 127.0.0.1 and nothing else.
  async 'loopback-desktop'(){
    const {seen,track}=tracker()
    const folder=mkdtempSync(join(tmpdir(),'luma-baseline-net-log-')),file=join(folder,'net-log.json')
    let stage
    try{
      stage=await stageOf({surface:'desktop-web'},{track,netLog:file})
      const at=new URL(stage.page.url()).host
      await delay(2000)
      await shut(stage)
      stage=null
      await gone(seen)
      const log=JSON.parse(readFileSync(file,'utf8')),types=log.constants.logEventTypes
      const of=name=>log.events.filter(event=>event.type===types[name])
      const attempts=of('TCP_CONNECT_ATTEMPT').filter(event=>event.params?.address!==undefined)
      assert.ok(attempts.length>0)
      assert.equal(attempts.filter(event=>event.params.address!==at).length,0,'a connection did not go to the coordinator')
      for(const name of ['DNS_TRANSACTION','HOST_RESOLVER_SYSTEM_TASK','HOST_RESOLVER_DNS_TASK','UDP_BYTES_SENT','UDP_BYTES_RECEIVED']){
        assert.ok(Object.hasOwn(types,name),name)
        assert.equal(of(name).length,0,name)
      }
      console.log('  desktop net log: '+attempts.length+' connection attempts, all to the coordinator')
    }finally{
      if(stage) await shut(stage)
      rmSync(folder,{recursive:true,force:true})
    }
  },

  // A slowed profile leaves the coordinator's own round trip unchanged.
  async 'coordinator-route'(){
    for(const profile of ['constrained','slow-mobile']){
      const {seen,track}=tracker()
      let stage
      try{
        stage=await stageOf({surface:'portal-web',profile},{track})
        const {portal,link}=seen.facts.findLast(fact=>fact.name==='connections').value
        // The coordinator reaches the portal on ::1, and the link forwards to the page's side only.
        assert.deepEqual(portal.peers.relay,['::1'])
        assert.deepEqual(link.targets,['127.0.0.1:'+portal.listening.page.port])
        // A request the way the coordinator goes, while the link is slowed.
        const times=[]
        for(let i=0;i<5;i++){
          const start=performance.now()
          await soon(new Promise((resolve,reject)=>http.get({host:'::1',port:portal.listening.relay.port,path:'/robots.txt',
            headers:{host:'luma.kaikoh.io'},agent:false},response=>{
              assert.equal(response.statusCode,200)
              response.resume().on('end',resolve)
            }).on('error',reject)),5000,'a request on the coordinator\'s way')
          times.push(performance.now()-start)
        }
        const quickest=Math.min(...times),slowed=stage.control.rttMs.before
        console.log('  '+profile+': the coordinator\'s way '+quickest.toFixed(1)+' ms, the page\'s link '+slowed.toFixed(1)+' ms')
        assert.ok(quickest<profiles[profile].rttMs/4,'the coordinator\'s way took '+quickest+' ms')
      }finally{
        if(stage) await shut(stage)
      }
    }
  },

  // close ends its child processes by their own IDs and removes the folders, also after a failure.
  async close(){
    const options={surface:'portal-web'}
    const left=seen=>{
      assert.ok(seen.pids.length>=3,'the stage tracked '+seen.pids.length+' processes')
      assert.equal(seen.dirs.length,1)
      return gone(seen).then(async()=>assert.deepEqual(await children(),[],'a child process outlived close'))
    }
    {
      const {seen,track}=tracker()
      const stage=await stageOf(options,{track})
      assert.deepEqual(seen.pids.filter(alive),seen.pids)
      assert.equal(existsSync(seen.dirs[0]),true)
      await shut(stage)
      await left(seen)
      // A second close is harmless.
      await stage.close()
    }
    {
      // A case that throws while the stage is open still closes it.
      const {seen,track}=tracker()
      const failing=async()=>{
        let stage
        try{
          stage=await stageOf(options,{track})
          throw Error('planted failure')
        }finally{
          if(stage) await shut(stage)
        }
      }
      await assert.rejects(failing(),/planted failure/)
      await left(seen)
    }
    {
      // openStage itself throws half-way, with everything already started.
      const {seen,track}=tracker()
      await assert.rejects(stageOf({...options,profile:'constrained'},{track,link:{rttMs:300,downKbps:400,upKbps:400}}),
        /control rttMs is out of range/)
      await left(seen)
    }
    {
      // An error from the coordinator's close leaves nothing else open, and comes out.
      const {seen,track}=tracker()
      const stage=await stageOf(options,{track,wrap:real=>({...real,async close(){
        await real.close()
        throw Error('planted close failure')
      }})})
      open.delete(stage)
      await assert.rejects(stage.close(),/planted close failure/)
      await left(seen)
    }
    {
      // A child that cannot answer the close message is stopped by its own process ID.
      // The stage starts the portal first, then the link.
      const {seen,track}=tracker()
      const stage=await stageOf(options,{track})
      process.kill(seen.pids[1],'SIGSTOP')
      const start=performance.now()
      await shut(stage)
      console.log('  close with a child that cannot answer took '+((performance.now()-start)/1000).toFixed(1)+' s')
      assert.ok(performance.now()-start>=3000,'close did not wait for the child')
      await left(seen)
    }
  },

  // The portal process's guard refuses whatever is not loopback, before anything is sent.
  async guard(){
    const code=`
      import dns from 'node:dns'
      import net from 'node:net'
      import {once} from 'node:events'
      const {guard}=await import(${JSON.stringify(new URL('./baseline/portal-process.js',here).href)})
      const outgoing=guard()
      const server=net.createServer(socket=>socket.end('here')).listen(0,'127.0.0.1')
      await once(server,'listening')
      const {port}=server.address()
      const near=await new Promise((resolve,reject)=>net.connect({host:'127.0.0.1',port}).on('data',data=>resolve(String(data))).on('error',reject))
      const start=performance.now()
      const far=await new Promise(resolve=>{
        const socket=net.connect({host:'192.0.2.1',port:9})
        socket.on('connect',()=>resolve({connected:true})).on('error',error=>resolve({error:error.message,written:socket.bytesWritten}))
        socket.write('planted')
      })
      const name=await new Promise(resolve=>dns.lookup('example.invalid',(error,address)=>resolve({error:error?.message,address})))
      const promised=await dns.promises.lookup('example.invalid').then(address=>({address}),error=>({error:error.message}))
      server.close()
      console.log(JSON.stringify({port,near,far,name,promised,outgoing,ms:performance.now()-start}))
    `
    const out=await new Promise((resolve,reject)=>execFile(process.execPath,['--input-type=module','-e',code],{timeout:20000},
      (error,stdout,stderr)=>error?reject(Error('the guard\'s child failed: '+(stderr||error.message).trim().split('\n').slice(0,6).join(' | '))):resolve(stdout)))
    const {port,near,far,name,promised,outgoing,ms}=JSON.parse(out)
    const refused=host=>'The baseline portal connects to this machine only, not to '+host
    assert.equal(near,'here','a connection to 127.0.0.1 must still work')
    assert.deepEqual(far,{error:refused('192.0.2.1'),written:0})
    assert.deepEqual(name,{error:refused('example.invalid')})
    assert.deepEqual(promised,{error:refused('example.invalid')})
    // Refused by the guard itself and at once: nothing waited for an answer from outside.
    assert.ok(ms<1000,'the refusals took '+ms+' ms')
    assert.deepEqual(outgoing,[{host:'127.0.0.1',port},{host:'192.0.2.1',port:9},
      {host:'example.invalid',port:null},{host:'example.invalid',port:null}])
  }
}

// Taken out of the arguments: a process that loads the product with two or more of them
// ends without a word (hub/beam-host.js:33-35).
const words=process.argv.splice(2)
const chosen=Object.keys(cases).filter(name=>!words.length || words.some(word=>name.includes(word)))
if(!chosen.length){
  console.log('no case matches '+words.join(' '))
  process.exit(1)
}
if(evidence) mkdirSync(evidence,{recursive:true})
const limit=setTimeout(async()=>{
  console.log('not ok - '+running+'\n  the run passed its limit of '+LIMIT_MS/60000+' minutes')
  await Promise.allSettled([...open].map(stage=>stage.close()))
  process.exit(1)
},LIMIT_MS)
let failed=0
for(const name of chosen){
  running=name
  const start=performance.now()
  try{
    await cases[name]()
    console.log('ok - '+name+' ('+((performance.now()-start)/1000).toFixed(1)+' s)')
  }catch(error){
    failed++
    console.log('not ok - '+name+'\n  '+String(error?.stack||error).replaceAll('\n','\n  '))
  }
}
clearTimeout(limit)
process.exit(failed?1:0)

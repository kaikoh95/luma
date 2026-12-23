// Time from sending a first message to the first painted answer text, on today's desktop page and
// portal. A scripted model stands in, so the figures show Luma's own time on this machine and
// nothing about a real model.
//
// The clock starts at the send press's own event timestamp in the page: the Enter key, or the
// press on the Send button on the touch profile, where the portal does not send on Enter
// (site/public/workspace-view.js:250).
//
// A turn's window for transcript-writes and sign-in-reads runs from the press until the turn's
// transcript writes have stopped, so it holds the state polls of that last quiet moment.
import {setTimeout as delay} from 'node:timers/promises'
import {profiles,pace} from './profiles.js'
import {answerText,spread} from './scripted-provider.js'

export const cases=['first-message']

const MESSAGE='hi'
const WARMUPS=3
// Over the 320 ms a turn may take before it goes on in the background, so a warm-up turn also
// goes through the progress stream.
const WARM_MS=1000
const GRACE_MS=320
// How long an answer may take beyond its model time before the turn is over the limit.
const LIMIT_MS={none:30000,constrained:60000,'slow-mobile':60000}
// The quiet time without a transcript write that ends a turn, and the longest wait for it.
const QUIET_MS=1000,QUIET_TRIPS=4,SETTLE_MS=15000

const pages=['desktop-web','portal-web']
const cell=(surface,profile,state,model,store='small')=>({surface,profile,state,model,store})
const cells=[
  ...pages.flatMap(surface=>['scripted-0','scripted-spread'].map(model=>cell(surface,'none','warm',model))),
  ...pages.map(surface=>cell(surface,'none','warm','scripted-spread','large')),
  ...['constrained','slow-mobile'].map(profile=>cell('portal-web',profile,'warm','scripted-spread')),
  cell('desktop-web','none','cold','scripted-spread'),
  ...Object.keys(profiles).map(profile=>cell('portal-web',profile,'cold','scripted-spread'))
]

// In the page, before the press: notes the press, the first painted progress label, the first
// painted reply and the requests the page started.
function watch({surface,touch,answer}){
  const portal=surface==='portal-web'
  const progress=portal?'#live-stage':'.progress-stage'
  const reply=portal?'#transcript .message.assistant':'.chat-turn .answer'
  if(document.querySelector(reply)) throw Error('the chat already holds a reply')
  const state=window.baselineTurn={requests:[],progress:null,answered:null}
  const done=Promise.withResolvers()
  state.done=done.promise
  const shows=(selector,test)=>[...document.querySelectorAll(selector)]
    .some(node=>node.getClientRects().length && test(node.textContent))
  let labelled=false,replied=false
  const look=()=>{
    if(state.sent===undefined || replied) return
    if(!labelled && shows(progress,text=>text.trim())){
      labelled=true
      window.baselinePainted().then(at=>state.progress=at)
    }
    if(shows(reply,text=>text.includes(answer))){
      replied=true
      window.baselinePainted().then(at=>{
        state.answered=at
        done.resolve()
      })
    }
  }
  const mutations=new MutationObserver(look)
  mutations.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true})
  const resources=new PerformanceObserver(list=>{
    for(const entry of list.getEntries())
      state.requests.push({path:new URL(entry.name).pathname,start:performance.timeOrigin+entry.startTime})
  })
  resources.observe({type:'resource'})
  const press=event=>{
    if(state.sent!==undefined) return
    if(touch?!event.target.closest?.('#send'):event.key!=='Enter') return
    state.sent=performance.timeOrigin+event.timeStamp
  }
  const type=touch?'pointerdown':'keydown'
  window.addEventListener(type,press,true)
  state.stop=()=>{
    mutations.disconnect()
    resources.disconnect()
    window.removeEventListener(type,press,true)
  }
}

// One turn in a new chat, from the press to the settled transcript.
async function takeTurn(stage,{surface,profile,limitMs}){
  const {page}=stage,{touch,rttMs}=profiles[profile]
  await stage.openChat()
  const input=page.locator(surface==='desktop-web'?'#input':'#text')
  await input.fill(MESSAGE)
  // Only what comes from here on belongs to the turn.
  await stage.marks()
  await stage.traffic()
  await page.evaluate(watch,{surface,touch,answer:answerText})
  if(touch) await page.locator('#send').tap()
  else await input.press('Enter')
  const answered=await Promise.race([page.evaluate(()=>window.baselineTurn.done).then(()=>true),
    delay(limitMs,false,{ref:false})])

  const marks=[],turn={signInReads:0,transcriptWrites:0,refused:0}
  const quiet=QUIET_MS+QUIET_TRIPS*rttMs,end=performance.now()+SETTLE_MS
  for(let last=performance.now();;){
    const traffic=await stage.traffic()
    turn.refused+=traffic.page.refused+traffic.coordinator.refused
    turn.signInReads+=traffic.page.signInReads
    turn.transcriptWrites+=traffic.coordinator.transcriptWrites
    marks.push(...await stage.marks())
    if(traffic.coordinator.transcriptWrites) last=performance.now()
    const stored=marks.some(mark=>mark.kind==='turn-stored')
    if(!answered || performance.now()>=end || stored && performance.now()-last>=quiet) break
    await delay(250)
  }
  const seen=await page.evaluate(()=>{
    const {sent,progress,answered,requests,stop}=window.baselineTurn
    stop()
    return {sent,progress,answered,requests,messages:document.querySelectorAll('#transcript .message.assistant,.chat-turn').length}
  })
  const {refused}=turn
  if(seen.sent===undefined) throw Error('the page saw no send press')
  const press=touch?'send':'enter'
  const progressMs=seen.progress===null?null:seen.progress-seen.sent
  if(!answered) return {answered,press,progressMs,firstMs:null,refused}

  const starts=marks.filter(mark=>mark.kind==='model-start'),ends=marks.filter(mark=>mark.kind==='model-end')
  if(!starts.length || starts.length!==ends.length) throw Error('the model calls of the turn are not marked')
  const modelMs=ends.reduce((sum,mark,i)=>sum+mark.at-starts[i].at,0)
  const stored=marks.find(mark=>mark.kind==='turn-stored')
  if(!stored) throw Error('the finished turn was not stored')
  const usage=await stage.usage()
  const after=surface==='portal-web'?seen.requests
    .filter(request=>request.start>stored.at && request.start<=seen.answered)
    .sort((a,b)=>a.start-b.start):[]
  return {answered,press,progressMs,firstMs:seen.answered-seen.sent,answeredAt:seen.answered,modelMs,
    modelEndAt:ends.at(-1).at,calls:usage.calls,input:usage.input,transcriptWrites:turn.transcriptWrites,
    signInReads:turn.signInReads,after,messages:seen.messages,refused}
}

// The series of one cell, filled turn by turn. A count series holds no model times.
function collect(wanted,warmups){
  const names=['progress-ms','first-output-ms','luma-added-ms','calls','meter-fallback-input','transcript-writes',
    'sign-in-reads',...(wanted.surface==='portal-web'?['requests-after-end']:[])]
  const series=new Map(names.map(measure=>[measure,{measure,unit:measure.endsWith('-ms')?'ms':'count',
    samples:[],delays:[],overLimit:0,harnessDrops:0,refused:0}]))
  const sample=(measure,value,modelMs)=>{
    const one=series.get(measure)
    one?.samples.push(value)
    if(one?.unit==='ms') one.delays.push(modelMs)
  }
  // An attempt that gave no sample. A turn that no label was due for is none of progress-ms.
  const left=(kind,planned,painted)=>{
    for(const one of series.values())
      if(one.measure!=='progress-ms' || painted===null && planned>GRACE_MS) one[kind]++
  }
  return {
    take(turn,planned){
      if(turn.refused) return left('refused',planned,null)
      if(!turn.answered){
        left('overLimit',planned,turn.progressMs)
        // The label was painted before the answer failed to come, so that figure is finished.
        if(turn.progressMs!==null) sample('progress-ms',turn.progressMs,planned)
        return
      }
      const {progressMs,firstMs,modelMs}=turn
      if(progressMs!==null) sample('progress-ms',progressMs,modelMs)
      sample('first-output-ms',firstMs,modelMs)
      sample('luma-added-ms',firstMs-modelMs,modelMs)
      sample('calls',turn.calls)
      // A turn whose row holds no input is no attempt of this measure.
      if(turn.input) sample('meter-fallback-input',turn.input)
      sample('transcript-writes',turn.transcriptWrites)
      sample('sign-in-reads',turn.signInReads)
      sample('requests-after-end',turn.after.length)
    },
    drop(planned){left('harnessDrops',planned,null)},
    series(sizes){
      const {surface,profile,state,model,store}=wanted
      return [...series.values()].flatMap(({delays,...one})=>{
        const attempts=one.samples.length+one.overLimit+one.harnessDrops+one.refused
        const unknown=!attempts && one.measure==='meter-fallback-input'
        if(!attempts && !unknown) return []
        return [{...one,surface,route:surface==='desktop-web'?'desktop-agent':'portal-agent',profile,state,attempt:'first',
          overlap:'none',case:cases[0],outcome:'complete',fixture:{name:'greeting',store,sizes},model,
          discarded:unknown?0:warmups,attempts,...(unknown?{unknown:true}:one.unit==='ms'?{delays}:{})}]
      })
    }
  }
}

// One cell: a warm one on one stage after its warm-up turns, a cold one on a new stage for each
// sample. times, warmTimes, limitMs, turn and inspect are seams for this piece's own test.
export async function measureCell(wanted,{attempts,openStage,times,warmTimes=Array(WARMUPS).fill(WARM_MS),limitMs,
  turn=takeTurn,inspect}){
  const {surface,profile,state,model,store}=wanted,cold=state==='cold'
  const count=cold?attempts.cold:attempts.turns
  times??=model==='scripted-0'?Array(count).fill(0):spread(count)
  const collected=collect(wanted,cold?0:WARMUPS)
  const turns=[],warm=[],stages=[]
  let clockErrorMs=0,startBytes,endBytes,started=-Infinity
  const limit=planned=>limitMs??planned+LIMIT_MS[profile]

  // Every request the page and the coordinator made while the stage was open goes into its note.
  async function open(model){
    const stage=await openStage({surface,profile,store,model})
    const total={page:{requests:0,refused:0},coordinator:{requests:0,refused:0}}
    const counted={...stage,async traffic(){
      const next=await stage.traffic()
      for(const side of ['page','coordinator']) for(const key of ['requests','refused']) total[side][key]+=next[side][key]
      return next
    }}
    try{
      await counted.traffic()
      startBytes??=(await stage.sizes()).stateBytes
    }catch(error){
      await stage.close()
      throw error
    }
    clockErrorMs=Math.max(clockErrorMs,stage.clockErrorMs)
    return {stage:counted,total}
  }
  // The portal's pace: the least time between two starts.
  async function take(stage,planned){
    if(surface==='portal-web' && !cold) await delay(Math.max(0,started+pace.turnMs-performance.now()))
    started=performance.now()
    return turn(stage,{surface,profile,limitMs:limit(planned)})
  }
  async function sample(stage,planned){
    try{
      const one=await take(stage,planned)
      turns.push(one)
      collected.take(one,planned)
      await inspect?.(stage,one)
    }catch(error){
      // A harness fault: counted and never taken again. The seam's own failures are not one.
      if(error.code==='ERR_ASSERTION') throw error
      collected.drop(planned)
    }
  }
  async function close({stage,total},run){
    try{
      await run(stage)
      endBytes=(await stage.sizes()).stateBytes
      // Before checkControl, whose probes take the page's own traffic out of the count with their own.
      await stage.traffic()
      const control=surface==='portal-web'?await stage.checkControl():null
      stages.push({surface,profile,standIn:stage.standIn,browser:stage.browserInfo,control,
        clockErrorMs:stage.clockErrorMs,...total})
    }finally{await stage.close()}
  }

  if(cold){
    for(const planned of times){
      let opened
      try{opened=await open({times:[planned]})}
      catch{
        collected.drop(planned)
        continue
      }
      await close(opened,stage=>sample(stage,planned))
    }
  }else{
    await close(await open({times:[...warmTimes,...times]}),async stage=>{
      for(const planned of warmTimes){
        // Thrown away whatever becomes of it, and counted in discarded.
        warm.push(await take(stage,planned).catch(()=>({answered:false,progressMs:null})))
      }
      for(let i=0;i<count;i++) await sample(stage,times[i%times.length])
    })
  }
  const sizes={stateBytesStart:startBytes??0,stateBytesEnd:endBytes??0}
  return {series:collected.series(sizes),stages,turns,warm,clockErrorMs}
}

export async function measure({attempts,only,openStage}={}){
  const result={series:[],missing:[],findings:[],stages:[]}
  if(only && !only.includes(cases[0])) return result
  openStage??=(await import('./stage.js')).openStage
  for(const wanted of cells){
    const {series,stages}=await measureCell(wanted,{attempts,openStage})
    result.series.push(...series)
    result.stages.push(...stages)
  }
  return result
}

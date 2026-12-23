// Typing and saving in short and very long notes, on today's real pages (Contracts A and B). Every number comes
// from real key presses and the pages' own labels, painted frames and requests. Saved means the rewrite returned,
// not that the disk has it. Everything here is warm: the note is already open.
import {setTimeout as delay} from 'node:timers/promises'
import {noteFixture} from './note-fixtures.js'
import {pace,profiles} from './profiles.js'

export const cases=['typing-start','typing-middle','typing-end','enter-middle','backspace-middle','typing-in-save',
  'save-auto','save-shortcut']

const SAVING='Saving…'
const WARMUP_KEYS=20,WARMUP_SAVES=2,IN_SAVE_PRESSES=40
// The longest save crosses the constrained link twice at about 7 s each way.
const SAVE_MS=90000
const OVERLAPS=['none','poll','save','any']
const pages=['desktop-web','portal-web'],slowed=['constrained','slow-mobile']
const now=()=>performance.now()

// The cells of a pass, in the order they run.
export function plan(){
  const cells=[]
  const add=(name,surface,profile,fixture,store='small')=>cells.push({case:name,surface,profile,fixture,store})
  for(const surface of pages){
    for(const fixture of ['note-1k','note-133k','note-266k'])
      for(const name of ['typing-start','typing-middle','typing-end']) add(name,surface,'none',fixture)
    for(const fixture of ['paragraph-100k','note-mixed']) add('typing-middle',surface,'none',fixture)
    for(const name of ['enter-middle','backspace-middle','typing-in-save']) add(name,surface,'none','note-266k')
  }
  for(const fixture of ['note-1k','note-266k']) add('typing-middle','portal-web','slow-mobile',fixture)
  add('typing-in-save','portal-web','constrained','note-266k')
  for(const fixture of ['note-1k','note-266k']){
    for(const surface of pages){
      for(const name of ['save-auto','save-shortcut']) add(name,surface,'none',fixture)
      add('save-shortcut',surface,'none',fixture,'large')
    }
    for(const profile of slowed) add('save-shortcut','portal-web',profile,fixture)
  }
  return cells
}

export function attemptsOfCells(attempts,cell){
  if(cell.case.startsWith('save-')) return attempts.saves
  if(cell.case==='typing-in-save' && cell.profile==='none') return Math.min(IN_SAVE_PRESSES,attempts.keys)
  return attempts.keys
}

// A save lasts from the label Saving to whatever label comes next.
export function savesFrom(labels){
  const saves=[]
  let open
  for(const {at,text,error=false} of labels){
    if(open && text!==SAVING){
      saves.push({start:open,end:at,text,failed:error})
      open=undefined
    }else if(!open && text===SAVING) open=at
  }
  if(open) saves.push({start:open,end:Infinity,text:'',failed:false})
  return saves
}

const meets=(from,to,intervals)=>intervals.some(interval=>from<=interval.end && to>=interval.start)

// The keys of a run as figures. inSave says which keys count as in a save: a key that met one between its
// press and its paint, or, for typing-in-save, a press made while the label read Saving.
export function typingRows(keys,{saves,polls=[],warmup=0,pressedIn=false}){
  const rows=[]
  let drops=0
  for(const {down,painted,handler} of keys.slice(warmup)){
    if(painted===null){
      drops++
      continue
    }
    const save=meets(down,pressedIn?down:painted,saves)
    // A key that meets a save is the save's, also when a long upload is itself reported as a state read.
    rows.push({paint:painted-down,handler,save,poll:!save && meets(down,painted,polls)})
  }
  return {rows,drops,discarded:Math.min(warmup,keys.length)}
}

const units={'key-to-paint-ms':'ms','key-handler-ms':'ms','save-wait-ms':'ms','save-round-trip-ms':'ms',
  'save-total-ms':'ms','state-write-ms':'ms','save-payload-bytes':'bytes','save-up-bytes':'bytes',
  'save-down-bytes':'bytes','state-bytes':'bytes','state-writes':'count','sign-in-reads':'count','mounted-rows':'count'}

function oneSeries(base,measure,samples,{overlap='any',discarded=0,overLimit=0,harnessDrops=0,refused=0}={}){
  const {case:name,surface,profile,fixture,outcome}=base
  return {measure,unit:units[measure],surface,route:'note-editor',profile,state:'warm',attempt:'first',overlap,case:name,
    outcome,fixture,model:'scripted-0',discarded,attempts:samples.length+overLimit+harnessDrops+refused,samples,
    overLimit,harnessDrops,refused}
}

// A series for every overlap, also one that no key met. A dropped or refused key has no overlap and is in any only.
export function typingSeries(base,rows,{drops=0,refused=0,discarded=0}={}){
  const keeps={none:row=>!row.save && !row.poll,poll:row=>row.poll,save:row=>row.save,any:()=>true}
  return ['key-to-paint-ms','key-handler-ms'].flatMap(measure=>OVERLAPS.map(overlap=>{
    const samples=rows.filter(keeps[overlap])
      .map(row=>measure==='key-to-paint-ms'?row.paint:row.handler).filter(Number.isFinite)
    const lost=measure==='key-to-paint-ms'?drops:drops+rows.filter(keeps[overlap]).length-samples.length
    return oneSeries(base,measure,samples,overlap==='any'?{overlap,discarded,harnessDrops:lost,refused}:{overlap,discarded})
  }))
}

export function judgeSave({failed,timedOut,refused,noteText,expected}){
  if(failed || refused) return 'refused'
  if(timedOut || noteText!==expected) return 'overLimit'
  return 'sample'
}

// On the desktop page a save is its own POST. The library's list read that follows a state read is not.
export function isSaveRequest({method,path,body}){
  if(method!=='POST' || path!=='/v1/organizer') return false
  const {op,kind}=JSON.parse(body)
  return kind==='notes' && (op==='create' || op==='edit')
}

// A portal save is one sign-in read and one relay request. Its bodies are sealed, so a window counts only
// when the page made nothing else in it.
export function onlyTheSave(requests){
  const made=requests.map(({method,path})=>method+' '+path).sort()
  return made.join()==='GET /api/session,POST /api/tasks'
}

export function expectedText(text,at,keys){
  let before=text.slice(0,at)
  for(const key of keys){
    if(key==='Backspace') before=before.slice(0,-1)
    else before+=key==='Enter'?'\n':key
  }
  return before+text.slice(at)
}

// ---- In the page ----

// Every key press with the browser's own time for it. From the page's input event for that key, where the text
// changes, the first frame painted after it: the browser delivers a key's text apart from its keydown, and a frame
// can fall between them. handler runs from the keydown until the page's own handling of the key is done, and holds
// no layout, paint or wait for a frame. It ends in a microtask, because the browser holds a task back until the next
// frame after an input. The labels of the save notice, and the browser's event timing as a check.
export function instrument(){
  if(window.baselineNotes) return
  const log=window.baselineNotes={keys:[],labels:[],events:[]}
  let typed
  addEventListener('keydown',event=>{
    if(['Meta','Control','Shift','Alt'].includes(event.key)) return
    const key={key:event.key,meta:event.metaKey||event.ctrlKey,down:performance.timeOrigin+event.timeStamp,
      painted:null,handler:null}
    log.keys.push(key)
    typed={key,start:performance.now()}
  },true)
  addEventListener('input',event=>{
    if(!typed) return
    const {key,start}=typed
    typed=undefined
    const done=()=>{key.handler=Math.max(key.handler??0,performance.now()-start)}
    // Where the editor sends the event itself, the microtask runs when its whole handler is done. Where the browser
    // sends it, the microtask runs before the target's own listeners, so a listener added behind them takes the time
    // too and the later of the two is kept.
    queueMicrotask(done)
    event.target.addEventListener('input',done,{once:true})
    window.baselinePainted().then(at=>{key.painted=at})
  },true)
  const notice=document.querySelector('.ne-sync')
  const read=()=>{
    const text=notice.textContent,last=log.labels.at(-1)
    if(last?.text===text) return
    log.labels.push({at:performance.timeOrigin+performance.now(),text,error:notice.classList.contains('ne-error')})
  }
  read()
  new MutationObserver(read).observe(notice,{childList:true,characterData:true,subtree:true,attributes:true})
  new PerformanceObserver(list=>{
    for(const {name,startTime,duration} of list.getEntries())
      if(name==='keydown') log.events.push({down:performance.timeOrigin+startTime,duration})
  }).observe({type:'event',durationThreshold:16})
}

const read=page=>page.evaluate(()=>window.baselineNotes)
// The caret goes where the fixture says, through the editor's own Markdown view: a long note mounts only the
// rows around its caret.
async function placeCaret(page,at){
  const toggle=page.locator('[data-format=source]').filter({visible:true})
  await toggle.click()
  await page.locator('.ne-draft').filter({visible:true}).evaluate((draft,at)=>{
    draft.focus()
    draft.setSelectionRange(at,at)
  },at)
  await toggle.click()
  await page.locator('.ne-rich').filter({visible:true}).focus()
  await page.evaluate(()=>window.baselinePainted())
}

// One key every keyMs on a fixed clock, sent without waiting for the page to handle the last one.
export async function typeOnClock(page,keys,keyMs=pace.keyMs){
  const pending=[],start=now()
  for(const [i,key] of keys.entries()){
    const wait=start+i*keyMs-now()
    if(wait>0) await delay(wait)
    pending.push(page.keyboard.press(key))
  }
  await Promise.all(pending)
  await page.evaluate(()=>window.baselinePainted())
}

const letters=(from,count)=>Array.from({length:count},(_,i)=>'abcdefghijklmnopqrstuvwxyz'[(from+i)%26])

// The note is saved and nothing more is due: the label says so, after any save the last key still owes.
async function settled(page,timeout=SAVE_MS){
  return page.waitForFunction(()=>{
    const last=window.baselineNotes.labels.at(-1)
    return last && (last.error || ['Saved','Draft saved','Published'].includes(last.text))
  },null,{timeout,polling:50}).then(()=>true,()=>false)
}

// ---- One opening of the stage ----

async function opening(cell,openStage){
  const made=noteFixture(cell.fixture)
  const stage=await openStage({surface:cell.surface,profile:cell.profile,store:cell.store,
    notes:[{text:made.text,...(made.recording?{recording:true}:{})}],model:{times:[0]}})
  const total={page:{requests:0,refused:0},coordinator:{requests:0,refused:0}}
  const traffic=async()=>{
    const seen=await stage.traffic()
    for(const side of ['page','coordinator']) for(const key of ['requests','refused']) total[side][key]+=seen[side][key]
    return seen
  }
  try{
    await traffic()
    await stage.openNote(0)
    await stage.page.evaluate(instrument)
    const text=made.text.replace(/\r\n?/g,'\n')
    const at=cell.case==='typing-start'?0:cell.case==='typing-end'?text.length:made.middle
    await placeCaret(stage.page,at)
    const sizes={characters:made.characters,lines:made.lines,stateBytesStart:(await stage.sizes()).stateBytes,stateBytesEnd:0}
    const base={case:cell.case,surface:cell.surface,profile:cell.profile,outcome:'complete',
      fixture:{name:cell.fixture,store:cell.store,sizes}}
    return {stage,page:stage.page,traffic,text,at,base,
      async finish(){
        sizes.stateBytesEnd=(await stage.sizes()).stateBytes
        await traffic()
        const control=await stage.checkControl()
        return {surface:cell.surface,profile:cell.profile,standIn:stage.standIn,browser:stage.browserInfo,
          control,clockErrorMs:stage.clockErrorMs,...total}
      }}
  }catch(error){
    await stage.close()
    throw error
  }
}

// ---- Typing ----

const keysFor=(name,from,count)=>name==='enter-middle'?Array(count).fill('Enter'):
  name==='backspace-middle'?Array(count).fill('Backspace'):letters(from,count)

async function typingCell(open,cell,target){
  const {page,stage}=open
  const inSave=cell.case==='typing-in-save',pressAfterSave=inSave && cell.profile==='none'
  const sent=[],indexes=[]
  // Types the keys that are samples, and keeps where each stands among the presses the page saw.
  const type=async keys=>{
    const from=(await read(page)).keys.length
    await typeOnClock(page,keys)
    sent.push(...keys)
    keys.forEach((_,i)=>indexes.push(from+i))
  }
  let extra=[],failed=false,warmup=WARMUP_KEYS
  // A state read is known only once it has finished, so the count waits for those still on their way.
  const readsLand=()=>delay(500+profiles[cell.profile].rttMs*2)
  const sampled=async()=>{
    await readsLand()
    const log=await read(page)
    const polls=await page.evaluate(()=>window.baselineReads.map(({start,end})=>({start,end})))
    return typingRows(indexes.map(i=>log.keys[i]),
      {saves:savesFrom(log.labels),polls,warmup,pressedIn:inSave})
  }
  if(pressAfterSave){
    warmup=WARMUP_SAVES
    for(let i=0;i<target+WARMUP_SAVES && !failed;i++){
      const [dirty,pressed]=letters(sent.length+extra.length,2)
      await page.keyboard.press(dirty)
      extra.push(dirty)
      const from=(await read(page)).keys.length
      // One key at once after the shortcut. The shortcut goes all the way up first, or the key would be sent
      // with Meta still held.
      await page.keyboard.press('Meta+s')
      await page.keyboard.press(pressed)
      // The shortcut's own press stands before the sample.
      indexes.push(from+1)
      sent.push(pressed)
      extra.push(null)
      failed=!await settled(page) || (await read(page)).labels.at(-1).error
    }
  }else{
    if(inSave){
      await page.keyboard.press('a')
      extra.push('a')
      await page.keyboard.press('Meta+s')
    }
    const spare=Math.ceil(target/20)
    let wanted=WARMUP_KEYS+target+spare
    // Until the target number of keys fall outside both a save and a state read, or, in a save, inside one.
    while(wanted>0 && sent.length<(WARMUP_KEYS+target)*8 && !failed){
      await type(keysFor(cell.case,sent.length+extra.length,wanted))
      const {rows}=await sampled()
      const have=rows.filter(row=>inSave?row.save:!row.save && !row.poll).length
      // A few over, for a read that was slower than the wait.
      wanted=have<target+spare?target+spare-have:0
      failed=(await read(page)).labels.some(label=>label.error)
    }
  }
  if(!failed) failed=!await settled(page)
  // What the note must hold, in the order the keys went: the extra keys went before the samples.
  const typed=pressAfterSave?sent.flatMap((key,i)=>[extra[i*2],key]):[...extra,...sent]
  const expected=expectedText(open.text,open.at,typed)
  const noteText=await stage.noteText(0)
  const mounted=await page.locator('.ne-rich .ne-line').count()
  // Read once, after the last key: a read still in flight would otherwise be lost.
  await readsLand()
  const polls=await stage.polls()
  const seen=await open.traffic()
  const log=await read(page)
  const result=typingRows(indexes.map(i=>log.keys[i]),{saves:savesFrom(log.labels),polls,warmup,pressedIn:inSave})
  const refusedRun=seen.coordinator.refused+seen.page.refused>0
  const base={...open.base,outcome:failed || noteText!==expected?'failed':'complete'}
  const series=typingSeries(base,refusedRun?[]:result.rows,
    {drops:result.drops,discarded:result.discarded,refused:refusedRun?result.rows.length:0})
  series.push(oneSeries(base,'mounted-rows',[mounted]))
  return series
}

// ---- Saving ----

async function saveCell(open,cell,count){
  const {page,stage,traffic}=open
  const auto=cell.case==='save-auto'
  const values={},counted={overLimit:0,refused:0}
  const add=(measure,value)=>(values[measure]??=[]).push(value)
  const desktop=cell.surface==='desktop-web'
  // Every request of the page that was under way at any time in the attempt's window.
  const underWay=new Set
  let inWindow=[],leftOut=0
  const onRequest=request=>{underWay.add(request);inWindow.push(request)}
  const onDone=request=>underWay.delete(request)
  page.on('request',onRequest)
  page.on('requestfinished',onDone)
  page.on('requestfailed',onDone)
  const told=request=>({method:request.method(),path:new URL(request.url()).pathname,body:request.postData()})
  let text=open.text,at=open.at,started=-Infinity,discarded=0,outcome='complete'
  for(let i=0;i<count+WARMUP_SAVES;i++){
    if(cell.surface==='portal-web'){
      const wait=started+pace.saveMs-now()
      if(wait>0) await delay(wait)
    }
    // Listed before the bytes are reset, so a request that ends meanwhile is in both or in neither.
    inWindow=[...underWay]
    await traffic()
    await stage.marks()
    const before=await read(page),[letter]=letters(i,1)
    started=now()
    await page.keyboard.press(letter)
    if(!auto) await page.keyboard.press('Meta+s')
    // The label reads Saved until the key is handled, so the wait is for this attempt's own save.
    const done=await page.waitForFunction(from=>{
      const labels=window.baselineNotes.labels.slice(from),saving=labels.findIndex(label=>label.text==='Saving…')
      return labels.some(label=>label.error) || saving>=0 && labels.length>saving+1
    },before.labels.length,{timeout:SAVE_MS,polling:50}).then(()=>true,()=>false)
    text=expectedText(text,at,[letter])
    at++
    const log=await read(page),save=savesFrom(log.labels.slice(before.labels.length)).at(-1)
    const marks=await stage.marks(),seen=await traffic()
    const verdict=judgeSave({failed:!!save?.failed,timedOut:!done,refused:seen.coordinator.refused+seen.page.refused,
      noteText:await stage.noteText(0),expected:text})
    if(verdict!=='sample'){
      // Never retried, and the case stops.
      if(i>=WARMUP_SAVES) counted[verdict]++
      else discarded++
      outcome=verdict==='refused'?'refused':'failed'
      break
    }
    if(i<WARMUP_SAVES){
      discarded++
      continue
    }
    const presses=log.keys.slice(before.keys.length)
    const typed=presses.find(key=>!key.meta).down,pressed=auto?typed:presses.find(key=>key.meta).down
    let writeStart,writes=0,stateBytes
    for(const mark of marks){
      if(mark.kind==='save-start') writeStart=mark.at
      if(mark.kind==='save-end' && writeStart!==undefined){
        writes+=mark.at-writeStart
        if(mark.note) stateBytes=mark.stateBytes
        writeStart=undefined
      }
    }
    if(auto) add('save-wait-ms',save.start-typed)
    add('save-round-trip-ms',save.end-save.start)
    add('save-total-ms',save.end-pressed)
    add('state-write-ms',writes)
    add('save-payload-bytes',Math.max(0,...inWindow.map(request=>request.postDataBuffer()?.length??0)))
    // The desktop page's own requests are counted, the portal's wire bytes only of a window with nothing else in it.
    if(desktop){
      const own=inWindow.filter(request=>isSaveRequest(told(request)))
      if(!own.length) leftOut++
      else{
        const sizes=await Promise.all(own.map(request=>request.sizes()))
        add('save-up-bytes',sizes.reduce((sum,size)=>sum+size.requestHeadersSize+size.requestBodySize,0))
        add('save-down-bytes',sizes.reduce((sum,size)=>sum+size.responseHeadersSize+size.responseBodySize,0))
      }
    }else if(onlyTheSave(inWindow.map(told))){
      add('save-up-bytes',seen.page.bytesUp)
      add('save-down-bytes',seen.page.bytesDown)
    }else leftOut++
    add('state-bytes',stateBytes??(await stage.sizes()).stateBytes)
    add('state-writes',seen.coordinator.stateWrites)
    add('sign-in-reads',seen.page.signInReads)
  }
  page.off('request',onRequest)
  page.off('requestfinished',onDone)
  page.off('requestfailed',onDone)
  const measures=['save-round-trip-ms','save-total-ms','state-write-ms','save-payload-bytes','save-up-bytes',
    'save-down-bytes','state-bytes','state-writes','sign-in-reads',...(auto?['save-wait-ms']:[])]
  // A byte series says how many samples were left out as its harnessDrops.
  return measures.map(measure=>oneSeries({...open.base,outcome},measure,values[measure]??[],
    {discarded,...counted,harnessDrops:['save-up-bytes','save-down-bytes'].includes(measure)?leftOut:0}))
}

// One cell on one opening of the stage. attempts is Contract A's.
export async function measureCell(cell,{attempts,openStage}){
  const open=await opening(cell,openStage)
  try{
    const count=attemptsOfCells(attempts,cell)
    const series=cell.case.startsWith('save-')?await saveCell(open,cell,count):await typingCell(open,cell,count)
    const note=await open.finish()
    return {series,stage:note}
  }finally{
    await open.stage.close()
  }
}

export async function measure({attempts,only,openStage}){
  openStage??=(await import('./stage.js')).openStage
  const series=[],stages=[]
  for(const cell of plan()){
    if(only && !only.includes(cell.case)) continue
    const result=await measureCell(cell,{attempts,openStage})
    series.push(...result.series)
    stages.push(result.stage)
  }
  return {series,missing:[],findings:[],stages}
}

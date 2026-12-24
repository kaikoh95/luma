// Measures today's Notes, Chats, Clipboard and Usage lists on the portal and on the desktop page, with step 1's
// stage from the checkout that is measured. Every fixture is made up. No target and no threshold is set here.
// usage: node tests/products/list-baseline.js --checkout <checkout> [--smoke] [--runs <n>]
// --smoke takes the small fixture and prints the record. Without it both sizes are taken and the record is written
// to tests/products/results/lists.json. The checkout's site has to be built.
// --runs is how often each list is opened cold, searched and appended to: 40 for a record, so that each of the three
// has a p95, and 3 for a smoke, which has no p95 for them. Warm scroll takes ten steps in each of at most 5 of those runs. Each figure says how
// many runs and samples stood behind it. The fixture is made once for each surface and size.
// idleFrameMs is the time between two animation frames of the page at rest, taken right before the lists. A time to
// paint that is about one or a few of those is mostly waiting for a frame, and not work of the list.
// fetchedItems counts every list that passes through JSON.parse or Response.json, also one that a page reads from
// its own store.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import {rank} from '../baseline/record.js'

const surfaces=['portal-web','desktop-web'],lists=['notes','chats','clipboard','usage']
const phases=['cold-open','warm-scroll','search','append']
const measures=['mountedRows','fetchedItems','bytes','longTasks','longTaskMs','inputToPaintMs','loadingTransitions']
// What is made for each size. The large store brings its own notes and chats on top of these.
const fixtures={small:{notes:12,chats:3,clips:60},large:{notes:12,chats:80,clips:300}}
const AGAIN_MS=61000
const RUNS=40,SMOKE_RUNS=3,SCROLL_RUNS=5,SCROLL_STEPS=10,FRAMES=60,WAIT_MS=20000

// ---- the record

const isObject=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const count=value=>Number.isFinite(value) && value>=0
const whole=value=>Number.isSafeInteger(value) && value>=0
const matches=pattern=>value=>typeof value==='string' && pattern.test(value)
const oneOf=allowed=>value=>allowed.includes(value)
// A check of a place: a function that says whether the value may stand there, or the fields of an object.
function walk(value,shape,place,problems){
  if(typeof shape==='function'){
    if(!shape(value)) problems.push(place+' is not allowed')
    return
  }
  if(!isObject(value)) return problems.push(place+' is not an object')
  // An unknown name is counted and never repeated: it could be a text of an item.
  if(Object.keys(value).some(key=>!Object.hasOwn(shape,key))) problems.push(place+' has a field that is not listed')
  for(const [key,inner] of Object.entries(shape)){
    if(!Object.hasOwn(value,key)) problems.push(place+'.'+key+' is missing')
    else walk(value[key],inner,place+'.'+key,problems)
  }
}
const spread={p50:count,p95:value=>value===null || count(value)}
const some=value=>whole(value) && value>0
const figures={runs:some,samples:some,...Object.fromEntries(measures.map(name=>[name,spread]))}
const size=value=>{
  if(value==='none') return true
  const problems=[]
  walk(value,figures,'figures',problems)
  return !problems.length
}

// The problems of a record, as places. A refused value is never repeated.
export function check(record){
  const sizes=record?.smoke===true?['small']:['small','large']
  const each=inner=>Object.fromEntries(sizes.map(name=>[name,inner]))
  const bySurface=inner=>each(Object.fromEntries(surfaces.map(surface=>[surface,inner])))
  const problems=[]
  walk(record,{
    version:oneOf([1]),
    smoke:oneOf([true,false]),
    build:{commit:matches(/^[0-9a-f]{40}$/),clean:oneOf([true,false])},
    machine:{chip:matches(/^Apple M[1-9]\d?( Pro| Max| Ultra)?$/),memoryGB:whole,os:matches(/^macOS \d+(\.\d+){0,2}$/)},
    runtime:{node:matches(/^\d+\.\d+\.\d+$/),browser:matches(/^\d+(\.\d+){3}$/)},
    fixture:bySurface({notes:whole,chats:whole,clips:whole,sessions:whole}),
    idleFrameMs:bySurface({samples:value=>whole(value) && value>=40,p50:count,p95:count}),
    rows:value=>Array.isArray(value)
  },'record',problems)
  if(!Array.isArray(record?.rows)) return problems
  const seen=new Set
  record.rows.forEach((row,i)=>{
    walk(row,{surface:oneOf(surfaces),list:oneOf(lists),phase:oneOf(phases),...each(size)},'record.rows.'+i,problems)
    seen.add(row?.surface+' '+row?.list+' '+row?.phase)
  })
  const wanted=surfaces.length*lists.length*phases.length
  if(record.rows.length!==wanted || seen.size!==wanted) problems.push('record.rows does not hold each row once')
  return problems
}

function summary(samples,runs){
  if(samples===null) return 'none'
  return {runs,samples:samples.length,...Object.fromEntries(measures.map(name=>{
    const {p50,p95}=rank(samples.map(sample=>sample[name]))
    return [name,{p50,p95}]
  }))}
}

const command=(file,args)=>execFileSync(file,args,{encoding:'utf8',timeout:10000}).trim()
const machine=()=>({
  chip:command('/usr/sbin/sysctl',['-n','machdep.cpu.brand_string']),
  memoryGB:Math.round(Number(command('/usr/sbin/sysctl',['-n','hw.memsize']))/2**30),
  os:'macOS '+command('/usr/bin/sw_vers',['-productVersion'])
})

// open measures one surface at one size. It is the browser's part, which a test replaces.
export async function run({checkout,smoke=false,out=fileURLToPath(new URL('./results/lists.json',import.meta.url)),
  runs=smoke?SMOKE_RUNS:RUNS,open=measureSurface}){
  if(!some(runs)) throw Error('runs is a whole number above 0')
  const git=(...args)=>command('git',['-C',checkout,...args])
  const before=git('status','--porcelain'),commit=git('rev-parse','HEAD')
  if(!smoke && before) throw Error('The measured checkout has changes. A recorded run takes a clean one.')
  const sizes=smoke?['small']:['small','large']
  const fixture={},idleFrameMs={},rows=new Map
  let browser
  for(const name of sizes) for(const surface of surfaces){
    const measured=await open({checkout,surface,size:name,runs})
    browser=measured.browser
    ;(fixture[name]??={})[surface]=measured.fixture
    const {p50,p95}=rank(measured.frames)
    ;(idleFrameMs[name]??={})[surface]={samples:measured.frames.length,p50,p95}
    for(const list of lists) for(const phase of phases){
      const key=surface+' '+list+' '+phase
      if(!rows.has(key)) rows.set(key,{surface,list,phase})
      rows.get(key)[name]=summary(measured.lists[list][phase],phase==='warm-scroll'?Math.min(runs,SCROLL_RUNS):runs)
    }
  }
  if(git('status','--porcelain')!==before) throw Error('git status of the measured checkout changed during the run.')
  const record={version:1,smoke,build:{commit,clean:!before},machine:machine(),
    runtime:{node:process.versions.node,browser},fixture,idleFrameMs,rows:[...rows.values()]}
  const problems=check(record)
  if(problems.length) throw Error('The record is refused:\n'+problems.join('\n'))
  if(!smoke){
    mkdirSync(resolve(out,'..'),{recursive:true})
    writeFileSync(out,JSON.stringify(record,null,1)+'\n')
  }
  return record
}

// ---- the browser's part

// Runs in the page, from the start of every load. It holds numbers only.
function probe(){
  const mine=window.listProbe={rows:'',items:{notes:0,chats:0,clipboard:0,usage:0},longTasks:[],transitions:0,loading:false,firstRows:null}
  function take(value,depth=0){
    if(Array.isArray(value)){
      // The desktop page keeps its chats as a list of {id, items}.
      if(value.length && value.every(chat=>typeof chat?.id==='string' && Array.isArray(chat.items))) mine.items.chats+=value.length
      return
    }
    if(!value || typeof value!=='object') return
    if(Array.isArray(value.notes)) mine.items.notes+=value.notes.length
    if(Array.isArray(value.clips)) mine.items.clipboard+=value.clips.length
    if(Array.isArray(value.metrics?.sessions)) mine.items.usage+=value.metrics.sessions.length
    // The portal's chats are one decrypted snapshot of messages.
    if(value.v===1 && Array.isArray(value.rows)) mine.items.chats+=new Set(value.rows.map(row=>row?.chat)).size
    if(depth<2) for(const inner of Object.values(value)) take(inner,depth+1)
  }
  const parse=JSON.parse,json=Response.prototype.json
  JSON.parse=function(...args){
    const value=parse.apply(this,args)
    take(value)
    return value
  }
  Response.prototype.json=async function(){
    const value=await json.call(this)
    take(value)
    return value
  }
  new PerformanceObserver(list=>mine.longTasks.push(...list.getEntries().map(entry=>entry.duration))).observe({type:'longtask'})
  const shown=el=>el.getClientRects().length>0
  mine.visible=selector=>[...document.querySelectorAll(selector)].filter(shown)
  function frame(){
    const loading=mine.visible('.luma-skeleton,[aria-busy=true]').length>0
    if(loading && !mine.loading) mine.transitions++
    mine.loading=loading
    if(mine.rows && mine.firstRows===null && mine.visible(mine.rows).length){
      mine.firstRows=0
      const channel=new MessageChannel
      channel.port1.onmessage=()=>mine.firstRows=performance.now()
      channel.port2.postMessage(0)
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

// Where each list is on each page of today.
// A query names the newest clip or chat: the clipboard's field searches the page it holds, and today's
// desktop page keeps the newest 35 chats alone.
function places(surface,size){
  const desktop=surface==='desktop-web'
  return {
    notes:{path:'notes',rows:'.note-library [data-note]',search:'.note-library input[type=search]',query:'walrus1',
      append:'.note-library .nl-pages button:last-child'},
    chats:{path:'chats',rows:'#chat-library li',search:'#chat-library input',query:'quokka'+(fixtures[size].chats-1),append:null},
    clipboard:{path:'clipboard',rows:desktop?'#clip-results>*':'.clip-row',query:'heron'+(fixtures[size].clips-1),
      search:desktop?'input[aria-label="Search clipboard"]':'input[aria-label="Search shared clips"]',
      append:desktop?'[data-do=files-more]':'.clip-pages button[aria-label=Older]'},
    usage:{path:'usage',rows:'.usage-log>details',search:desktop?'#usage-sessions input':'.usage-search input',query:'quokka'+(fixtures[size].chats-1),append:null}
  }
}

const words={notes:'walrus',chats:'quokka',clipboard:'heron'}
const text=(list,i)=>'Synthetic '+list+' '+words[list]+i

// Requests of the harness's own to the coordinator.
const client=co=>async(path,body)=>{
  const response=await fetch(co.url+path,{method:body?'POST':'GET',body:body && JSON.stringify(body),signal:AbortSignal.timeout(WAIT_MS),
    headers:{Authorization:'Bearer '+co.token,'Content-Type':'application/json'}})
  if(!response.ok) throw Error('the coordinator answered '+path+' with '+response.status)
  return response.json()
}

async function seed({stage,co,checkout,surface,size}){
  const {page}=stage
  const {answerText}=await import(pathToFileURL(join(checkout,'tests/baseline/scripted-provider.js')))
  const {pace}=await import(pathToFileURL(join(checkout,'tests/baseline/profiles.js')))
  const api=client(co)
  await api('/v1/clipboard',{enabled:true})
  for(let i=0;i<fixtures[size].clips;i++) await api('/v1/clipboard',{text:text('clipboard',i)})
  // A chat is sent from the page itself, because the page keeps its own history.
  for(let i=0;i<fixtures[size].chats;i++){
    const started=Date.now()
    await stage.openChat()
    await page.keyboard.insertText(text('chats',i))
    await page.keyboard.press('Enter')
    await page.getByText(answerText.slice(0,40)).filter({visible:true}).first().waitFor()
    // The portal limits how fast a page may start turns.
    if(surface==='portal-web') await delay(Math.max(0,pace.turnMs-(Date.now()-started)))
  }
}

// What the lists hold, read after the seeding. The notes and clips are the coordinator's, the large store's own
// among them. The chats and sessions are those that the page lists.
export async function heldItems(api,page){
  const state=await api('/v1/state')
  let clips=state.clips.length,cursor=state.clipCursor
  while(cursor){
    const next=await api('/v1/clipboard',{before:cursor})
    clips+=next.clips.length
    cursor=next.clipCursor
  }
  return {notes:state.notes.length,chats:page.chats,clips,sessions:page.sessions}
}

// A 429 leaves a list short or slow. Its samples are thrown away and it is taken once more, whole, when the
// portal's minute is over. A second one in the same list ends the run, so that no record mixes such samples in.
// take measures the list from its first cold open, and refused gives the number of 429 answers so far.
export async function takeList({list,take,refused,wait=delay,log=console.log}){
  for(let again=false;;again=true){
    const before=refused()
    try{
      const taken=await take()
      if(refused()===before) return taken
    }catch(error){
      if(refused()===before) throw error
    }
    if(again) throw Error('the list '+list+' was refused with 429 twice')
    log('429 while '+list+' was measured: its samples are dropped and it is taken again in '+AGAIN_MS/1000+' s')
    await wait(AGAIN_MS)
  }
}

export async function measureSurface({checkout,surface,size,runs}){
  const {openStage}=await import(pathToFileURL(join(resolve(checkout),'tests/baseline/stage.js')))
  let co
  const notes=Array.from({length:fixtures[size].notes},(_,i)=>({text:text('notes',i)}))
  const stage=await openStage({surface,store:size,notes},{wrap:coordinator=>co=coordinator})
  try{
    const {page}=stage
    // A refusal outside a list ends the run: none while seeding or on the idle page is taken again.
    let refused=0,accounted=0
    page.context().on('response',response=>{if(response.status()===429) refused++})
    const outside=()=>{
      if(refused>accounted) throw Error(refused-accounted+' requests were refused with 429 outside a list')
    }
    await seed({stage,co,checkout:resolve(checkout),surface,size})
    outside()
    const root=surface==='desktop-web'?co.url+'/':new URL('/workspace/',page.url()).href
    await page.addInitScript(probe)
    const cdp=await page.context().newCDPSession(page)
    await cdp.send('Network.enable')
    let bytes=0
    const sizing=new Set
    page.context().on('requestfinished',request=>{
      const sized=request.sizes().then(size=>{bytes+=size.responseHeadersSize+size.responseBodySize},()=>{})
        .finally(()=>sizing.delete(sized))
      sizing.add(sized)
    })
    // The rows as they stand, to tell when an action has changed them.
    const shownRows=selector=>page.evaluate(selector=>window.listProbe.visible(selector).map(row=>row.textContent).join('\n'),selector)
    // No loading indicator and unchanged rows for a quarter of a second.
    async function quiet(selector){
      let last,same=0
      for(const end=Date.now()+WAIT_MS;same<5;){
        if(Date.now()>end) throw Error('the list did not come to rest')
        const now=await shownRows(selector)
        same=now===last && !await page.evaluate(()=>window.listProbe.loading)?same+1:0
        last=now
        await delay(50)
      }
    }
    // Counts from here. The action, the wait and the paint are one call in the page, so no round trip of the
    // browser's protocol is in the time. A search and an append end only when the rows are other than before.
    async function measured(selector,act,arg){
      await Promise.all(sizing)
      bytes=0
      return page.evaluate(async({selector,act,arg,limit})=>{
        const mine=window.listProbe
        for(const key of Object.keys(mine.items)) mine.items[key]=0
        mine.longTasks.length=0
        mine.transitions=0
        const text=()=>mine.visible(selector).map(row=>row.textContent).join('\n')
        const before=text(),element=mine.visible(arg.selector)[0]
        const start=performance.now()
        if(act==='scroll'){
          let scroller=element
          while(scroller && !(scroller.scrollHeight>scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY)))
            scroller=scroller.parentElement
          scroller??=document.scrollingElement
          // Back to the top from the end, so that each step moves a list that can move.
          const end=scroller.scrollTop+scroller.clientHeight>=scroller.scrollHeight-1
          scroller.scrollTop=end?0:scroller.scrollTop+Math.round(scroller.clientHeight*0.8)
        }else{
          if(act==='type'){
            element.focus()
            element.value=arg.value
            element.dispatchEvent(new InputEvent('input',{bubbles:true}))
          }else element.click()
          while(mine.visible('.luma-skeleton,[aria-busy=true]').length || text()===before){
            if(performance.now()-start>limit) throw Error('the rows did not change')
            await new Promise(requestAnimationFrame)
          }
        }
        await window.baselinePainted()
        return performance.now()-start
      },{selector,act,arg,limit:WAIT_MS})
    }
    async function sample(list,selector,inputToPaintMs){
      await Promise.all(sizing)
      const seen=await page.evaluate(({selector,list})=>{
        const mine=window.listProbe
        return {mountedRows:mine.visible(selector).length,fetchedItems:mine.items[list],longTasks:mine.longTasks.length,
          longTaskMs:mine.longTasks.reduce((sum,ms)=>sum+ms,0),loadingTransitions:mine.transitions}
      },{selector,list})
      return {...seen,bytes,inputToPaintMs}
    }
    // The page at rest, with the probe's own frame loop as during the lists.
    await page.goto(root)
    await delay(3000)
    const frames=await page.evaluate(async count=>{
      const times=[]
      while(times.length<=count) times.push(await new Promise(requestAnimationFrame))
      return times.slice(1).map((time,i)=>time-times[i])
    },FRAMES)

    const result={},listed={chats:0,usage:0}
    for(const [list,place] of Object.entries(places(surface,size))){
      // The rows the probe waits for on the next load.
      const rowsScript=await page.addInitScript(rows=>window.listProbe.rows=rows,place.rows)
      async function take(){
        const found={'cold-open':[],'warm-scroll':[],search:[],append:place.append?[]:null}
        let rowsListed=0
        for(let i=0;i<runs;i++){
          await cdp.send('Network.clearBrowserCache')
          await page.goto('about:blank')
          await Promise.all(sizing)
          bytes=0
          await page.goto(root+place.path)
          await page.waitForFunction(()=>window.listProbe.firstRows>0)
          const first=await page.evaluate(()=>window.listProbe.firstRows)
          await quiet(place.rows)
          found['cold-open'].push(await sample(list,place.rows,first))
          rowsListed=Math.max(rowsListed,await page.locator(place.rows).count())

          for(let step=0;i<SCROLL_RUNS && step<SCROLL_STEPS;step++){
            const took=await measured(place.rows,'scroll',{selector:place.rows})
            found['warm-scroll'].push(await sample(list,place.rows,took))
          }

          const searched=await measured(place.rows,'type',{selector:place.search,value:place.query})
          await quiet(place.rows)
          found.search.push(await sample(list,place.rows,searched))

          if(!place.append) continue
          await measured(place.rows,'type',{selector:place.search,value:''})
          await quiet(place.rows)
          const appended=await measured(place.rows,'click',{selector:place.append})
          await quiet(place.rows)
          found.append.push(await sample(list,place.rows,appended))
        }
        return {found,rowsListed}
      }
      outside()
      const {found,rowsListed}=await takeList({list:surface+' '+list,take,refused:()=>refused})
      accounted=refused
      result[list]=found
      if(Object.hasOwn(listed,list)) listed[list]=rowsListed
      await rowsScript?.dispose?.()
    }
    const fixture=await heldItems(client(co),{chats:listed.chats,sessions:listed.usage})
    outside()
    return {browser:stage.browserInfo.version,lists:result,frames,fixture}
  }finally{await stage.close()}
}

if(import.meta.main){
  const {values}=parseArgs({options:{checkout:{type:'string'},smoke:{type:'boolean',default:false},runs:{type:'string'}}})
  if(!values.checkout) throw Error('usage: node tests/products/list-baseline.js --checkout <checkout> [--smoke] [--runs <n>]')
  const record=await run({checkout:resolve(values.checkout),smoke:values.smoke,
    ...(values.runs===undefined?{}:{runs:Number(values.runs)})})
  if(values.smoke){
    console.log(JSON.stringify(record))
    assert.equal(record.rows.length,32,'the smoke gives a record for each of 4 lists on 2 surfaces at cold open, warm scroll, search and append, with mounted rows, fetched items and bytes, long tasks, input to paint and loading transitions, p50 and p95')
    assert.deepEqual(check(record),[],'the record holds listed fields only: the check refuses an unknown field, a text of an item and a path of a home folder')
  }
  const runs=Math.max(...record.rows.map(row=>row.small==='none'?0:row.small.runs))
  console.log('list baseline: '+record.rows.length+' rows'+(values.smoke?' (smoke, nothing written)':' written')+
    (runs<RUNS?'. '+runs+' runs give no p95 of cold open, search or append':''))
}

// The note baselines on today's real pages in a real browser, on this machine only.
// usage: node tests/baseline-notes-ui.js [name ...] runs the cases whose name holds one of the words,
// or all of them. Run after npm --prefix site run build.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {attempts,validateOutput} from './baseline/record.js'
import {chromium} from 'playwright'
import {instrument,measure,measureCell} from './baseline/notes.js'
import {openStage} from './baseline/stage.js'

// One limit over all cases, so a run that hangs still ends and says where.
const LIMIT_MS=15*60*1000
let running='nothing'
const open=new Set()

// A stage with the case's own hands on it. hook(stage) may replace any of its functions.
function stageWith(hook){
  return async options=>{
    const stage=await openStage(options)
    open.add(stage)
    const wrapped={...stage}
    hook?.(wrapped,stage)
    const close=wrapped.close
    wrapped.close=async()=>{
      await close()
      open.delete(stage)
    }
    return wrapped
  }
}
const cell=(name,surface,profile,fixture,store='small')=>({case:name,surface,profile,fixture,store})
const of=(series,measure,overlap='any')=>series.find(s=>s.measure===measure && s.overlap===overlap)
const valid=result=>validateOutput({series:result.series,missing:[],findings:[],stages:[result.stage]})
const few={...attempts.smoke,keys:30,saves:3}
const median=values=>values.toSorted((a,b)=>a-b)[values.length>>1]

const cases={
  // Keys are real input, the note ends up holding exactly what was typed, and no warm-up key is in a series.
  async keys(){
    for(const [name,fixture] of [['typing-start','note-1k'],['typing-middle','note-266k'],['typing-end','note-mixed'],
      ['enter-middle','note-266k'],['backspace-middle','note-266k']]){
      const result=await measureCell(cell(name,'desktop-web','none',fixture),{attempts:few,openStage:stageWith()})
      valid(result)
      const paint=of(result.series,'key-to-paint-ms')
      assert.equal(paint.outcome,'complete',name+' did not hold what was typed')
      assert.equal(paint.discarded,20)
      assert.equal(paint.harnessDrops+paint.refused,0,name)
      assert.ok(of(result.series,'key-to-paint-ms','none').samples.length>=few.keys,name+' stopped short')
      // Every key sent is a warm-up or a sample.
      assert.equal(paint.attempts,paint.samples.length)
      console.log('  '+name+' '+fixture+': mounted rows '+of(result.series,'mounted-rows').samples[0])
    }
  },

  // A deliberate 60 ms block in the page shows in key-to-paint-ms and in the browser's event timing,
  // and the next keys still go out on time.
  async block(){
    let log
    const openBlocked=stageWith((wrapped,stage)=>{
      wrapped.openNote=async i=>{
        await stage.openNote(i)
        // Where the editor's own handlers are.
        await stage.page.locator('.ne-rich').filter({visible:true}).evaluate(editor=>editor.addEventListener('keydown',()=>{
          const end=performance.now()+60
          while(performance.now()<end);
        }))
      }
      wrapped.close=async()=>{
        log=await stage.page.evaluate(()=>window.baselineNotes)
        await stage.close()
      }
    })
    const result=await measureCell(cell('typing-middle','desktop-web','none','note-1k'),{attempts:few,openStage:openBlocked})
    for(const measure of ['key-to-paint-ms','key-handler-ms']){
      const {samples}=of(result.series,measure)
      assert.ok(Math.min(...samples)>=55,measure+' misses the block: '+Math.min(...samples))
    }
    // The block and nothing of the wait for a frame. A frame can fall between the keydown and the input, so the median.
    const handler=median(of(result.series,'key-handler-ms').samples)
    console.log('  key-handler-ms median '+handler)
    assert.ok(handler<80,'key-handler-ms holds more than the block: '+handler)
    assert.ok(log.events.length>0 && log.events.every(event=>event.duration>=48),'event timing misses the block')
    const gaps=log.keys.slice(1).map((key,i)=>key.down-log.keys[i].down).sort((a,b)=>a-b)
    const middle=gaps[gaps.length>>1]
    assert.ok(Math.abs(middle-100)<20,'keys went out '+middle+' ms apart')
  },

  // The same block in the page's input event, where the text changes. And a key whose text comes well after its
  // keydown: a frame painted in between is not the key's.
  async 'block-input'(){
    let split
    const openBlocked=stageWith((wrapped,stage)=>{
      wrapped.openNote=async i=>{
        await stage.openNote(i)
        await stage.page.locator('.ne-draft').evaluate(draft=>draft.addEventListener('input',()=>{
          const end=performance.now()+60
          while(performance.now()<end);
        }))
      }
      wrapped.close=async()=>{
        const {page}=stage,session=await page.context().newCDPSession(page)
        const send=event=>session.send('Input.dispatchKeyEvent',{key:'q',code:'KeyQ',windowsVirtualKeyCode:81,...event})
        await page.locator('.ne-rich').filter({visible:true}).focus()
        await send({type:'rawKeyDown'})
        await delay(300)
        await send({type:'char',text:'q'})
        await send({type:'keyUp'})
        await page.evaluate(()=>window.baselinePainted())
        split=await page.evaluate(()=>window.baselineNotes.keys.at(-1))
        await stage.close()
      }
    })
    const result=await measureCell(cell('typing-middle','desktop-web','none','note-1k'),{attempts:few,openStage:openBlocked})
    for(const measure of ['key-to-paint-ms','key-handler-ms']){
      const {samples}=of(result.series,measure)
      assert.ok(Math.min(...samples)>=55,measure+' misses the block: '+Math.min(...samples))
    }
    const handler=median(of(result.series,'key-handler-ms').samples)
    console.log('  key-handler-ms median '+handler)
    assert.ok(handler<80,'key-handler-ms holds more than the block: '+handler)
    assert.ok(split.painted-split.down>=300,'a frame before the text change counted: '+(split.painted-split.down))
    assert.ok(split.handler>=300,'the handler ended before the text change: '+split.handler)
  },

  // An input event that the browser dispatches itself, as in a plain text field: its listeners run one by one with
  // microtasks between them, so the page's own listener, which comes after the capture phase, is still counted.
  async 'block-native'(){
    const browser=await chromium.launch({channel:'chromium',headless:true})
    try{
      const page=await browser.newPage()
      await page.setContent('<div class="ne-sync">Saved</div><textarea></textarea>')
      await page.evaluate(()=>{
        window.baselinePainted=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(performance.now())))
        document.querySelector('textarea').addEventListener('input',()=>{
          const end=performance.now()+60
          while(performance.now()<end);
        })
      })
      await page.evaluate(instrument)
      await page.locator('textarea').focus()
      for(let i=0;i<5;i++){
        await page.keyboard.press('q')
        await delay(150)
      }
      const taken=await page.evaluate(()=>window.baselineNotes.keys.map(key=>key.handler))
      console.log('  key-handler-ms '+taken.map(ms=>Math.round(ms*10)/10).join(' '))
      assert.equal(taken.length,5)
      assert.ok(Math.min(...taken)>=55,'the page\'s own listener is not counted: '+Math.min(...taken))
      assert.ok(median(taken)<80,'key-handler-ms holds more than the block: '+median(taken))
    }finally{await browser.close()}
  },

  // Autosave differs from Cmd+S only by its pause: on the desktop page their bytes agree both ways.
  async bytes(){
    for(const fixture of ['note-1k','note-266k']){
      const seen={}
      for(const name of ['save-auto','save-shortcut']){
        const result=await measureCell(cell(name,'desktop-web','none',fixture),{attempts:{...few,saves:8},openStage:stageWith()})
        valid(result)
        for(const measure of ['save-up-bytes','save-down-bytes']){
          const series=of(result.series,measure)
          assert.equal(series.samples.length,8,name+' '+fixture+' '+measure)
          ;(seen[measure]??=[]).push(...series.samples)
        }
      }
      for(const [measure,values] of Object.entries(seen)){
        const spread=Math.max(...values)-Math.min(...values)
        // The dates and versions in a save differ by a few bytes.
        assert.ok(spread<200,fixture+' '+measure+' differs by '+spread)
        console.log('  '+fixture+' '+measure+': '+Math.min(...values)+' to '+Math.max(...values))
      }
    }
  },

  // A key during a save and a key during a state read get their labels. The desktop page reads its state
  // every few seconds. The portal page's longer pause starts again at each save, so typing there meets none.
  async overlap(){
    const read=await measureCell(cell('typing-middle','desktop-web','none','note-1k'),
      {attempts:{...few,keys:150},openStage:stageWith()})
    valid(read)
    assert.ok(of(read.series,'key-to-paint-ms','poll').samples.length>0,'no key in a state read')
    const saved=await measureCell(cell('typing-in-save','portal-web','constrained','note-1k'),
      {attempts:few,openStage:stageWith()})
    valid(saved)
    assert.ok(of(saved.series,'key-to-paint-ms','save').samples.length>=few.keys,'too few keys in a save')
    assert.equal(of(saved.series,'key-to-paint-ms').outcome,'complete')
  },

  // One key, then at once after Cmd+S. How many really fell inside is what the save series holds.
  async 'after-shortcut'(){
    const result=await measureCell(cell('typing-in-save','desktop-web','none','note-266k'),
      {attempts:{...few,keys:5},openStage:stageWith()})
    valid(result)
    assert.equal(of(result.series,'key-to-paint-ms').samples.length,5)
    assert.equal(of(result.series,'key-to-paint-ms').discarded,2)
    assert.equal(of(result.series,'key-to-paint-ms').outcome,'complete')
    console.log('  inside the save: '+of(result.series,'key-to-paint-ms','save').samples.length+' of 5')
  },

  // A save counts with its waits and its bytes, and its warm-ups are outside it.
  async save(){
    for(const surface of ['desktop-web','portal-web']){
      for(const name of ['save-auto','save-shortcut']){
        const result=await measureCell(cell(name,surface,'none','note-1k'),{attempts:few,openStage:stageWith()})
        valid(result)
        const total=of(result.series,'save-total-ms')
        assert.equal(total.outcome,'complete')
        assert.equal(total.samples.length,3)
        assert.equal(total.discarded,2)
        assert.equal(!!of(result.series,'save-wait-ms'),name==='save-auto')
        // The deliberate pause of autosave is in its wait.
        if(name==='save-auto') assert.ok(of(result.series,'save-wait-ms').samples.every(ms=>ms>1200))
        for(const measure of ['save-up-bytes','save-down-bytes','save-payload-bytes','state-bytes','state-writes'])
          assert.ok(of(result.series,measure).samples.every(value=>value>0),measure+' is empty')
        if(surface==='portal-web') assert.ok(of(result.series,'sign-in-reads').samples.every(value=>value>0))
        console.log('  '+surface+' '+name+': '+JSON.stringify(Object.fromEntries(result.series.map(s=>[s.measure,s.samples[0]]))))
      }
    }
  },

  // A refused save is counted, never retried, and its case stops.
  async refused(){
    let attemptsStarted=0
    const refusing=stageWith((wrapped,stage)=>{
      let calls=0
      wrapped.marks=async()=>{
        // Twice an attempt: the third attempt is the first measured one.
        if(calls%2===0){
          attemptsStarted++
          if(attemptsStarted===3) await stage.refuseNextSave()
        }
        calls++
        return stage.marks()
      }
    })
    const result=await measureCell(cell('save-shortcut','desktop-web','none','note-1k'),
      {attempts:{...few,saves:5},openStage:refusing})
    valid(result)
    const total=of(result.series,'save-total-ms')
    assert.equal(total.refused,1)
    assert.equal(total.samples.length,0)
    assert.equal(total.attempts,1)
    assert.equal(total.outcome,'refused')
    await delay(3000)
    assert.equal(attemptsStarted,3,'the case went on after the refusal')
  },

  // What measure returns for a limited run is in the format.
  async output(){
    const output=await measure({attempts:attempts.smoke,only:['enter-middle'],openStage:stageWith()})
    validateOutput(output)
    assert.equal(output.stages.length,2)
    assert.ok(output.series.every(s=>s.case==='enter-middle' && s.state==='warm'))
  }
}

const names=Object.keys(cases).filter(name=>!process.argv[2] || process.argv.slice(2).some(word=>name.includes(word)))
const limit=setTimeout(async()=>{
  console.error('over the overall limit of '+LIMIT_MS+' ms in '+running)
  await Promise.all([...open].map(stage=>stage.close()))
  process.exit(1)
},LIMIT_MS)
let failed=0
for(const name of names){
  running=name
  const start=Date.now()
  try{
    await cases[name]()
    console.log('ok '+name+' ('+Math.round((Date.now()-start)/1000)+' s)')
  }catch(error){
    failed++
    console.log('not ok '+name)
    console.log(error)
  }finally{
    await Promise.all([...open].map(stage=>stage.close()))
    open.clear()
  }
}
clearTimeout(limit)
console.log(names.length-failed+' of '+names.length+' cases passed')
process.exitCode=failed || !names.length?1:0

// Time to first output: the measuring module against the real pages.
// usage: node tests/baseline-first-output-ui.js [name ...] runs the cases whose name holds
// one of the words, or all of them. Run after npm --prefix site run build.
// BASELINE_EVIDENCE=<folder> saves two frames of one sample and a JSON of facts there.
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {answerText} from './baseline/scripted-provider.js'
import {attempts as planned,rank,validateOutput} from './baseline/record.js'

// One limit over all cases, so a run that hangs still ends and says where.
const LIMIT_MS=20*60*1000
const evidence=process.env.BASELINE_EVIDENCE
const open=new Set()
let running='nothing'

const load=()=>import('./baseline/first-output.js')
const few=n=>({...planned.smoke,turns:n,cold:n})
const seriesOf=(result,measure)=>result.series.find(s=>s.measure===measure)

// The real stage, with a hook that sees each one opened and the chats made on it.
async function stages(seen,hook){
  const {openStage}=await import('./baseline/stage.js')
  return async options=>{
    const stage=await openStage(options)
    open.add(stage)
    const close=stage.close,openChat=stage.openChat
    seen.opened=(seen.opened??0)+1
    stage.close=async()=>{open.delete(stage);await close()}
    stage.openChat=async()=>{seen.chats=(seen.chats??0)+1;await openChat()}
    await hook?.(stage)
    return stage
  }
}
async function cell(wanted,options){
  const {measureCell}=await load()
  return measureCell({state:'warm',profile:'none',store:'small',model:'scripted-spread',...wanted},options)
}

const cases={
  // A faulty turn is counted by its kind and never taken again. No browser.
  async faults(){
    const made={opened:0,turns:0}
    const fake=async()=>({
      browserInfo:{name:'chromium',version:'160.0.8195.19',headless:true},standIn:null,control:null,clockErrorMs:0,
      async sizes(){return {stateBytes:100}},async traffic(){return {page:{requests:0,refused:0},coordinator:{requests:0,refused:0}}},
      async close(){}
    })
    const ok={answered:true,progressMs:400,firstMs:900,modelMs:800,calls:1,input:12,transcriptWrites:0,signInReads:0,after:[],refused:0}
    const script=[ok,ok,ok,ok,{...ok,answered:false,firstMs:null},{...ok,refused:1},Error('harness'),ok]
    const result=await cell({surface:'desktop-web'},{attempts:few(5),openStage:fake,turn:async()=>{
      const next=script[made.turns++]
      if(next instanceof Error) throw next
      return next
    }})
    assert.equal(made.turns,8,'three warm-up turns and five attempts, none taken again')
    const first=seriesOf(result,'first-output-ms')
    assert.deepEqual([first.discarded,first.attempts,first.samples.length,first.overLimit,first.refused,first.harnessDrops],
      [3,5,2,1,1,1])
    validateOutput({series:result.series,missing:[],findings:[],stages:result.stages})
  },

  // Desktop: never timed before the model finished, a new chat and turn for each sample,
  // three discarded warm-up turns of which one went through the progress stream.
  async finished(){
    const seen={}
    const result=await cell({surface:'desktop-web'},{attempts:few(3),openStage:await stages(seen)})
    assert.equal(seen.chats,6,'one new chat for each warm-up turn and each sample')
    assert.equal(result.warm.length,3)
    assert.ok(result.warm.some(turn=>turn.progressMs!==null),'no warm-up turn painted a progress label')
    assert.equal(result.turns.length,3)
    for(const turn of result.turns){
      assert.ok(turn.answered,'a sample had no answer')
      assert.ok(turn.firstMs>=turn.modelMs,'first output '+turn.firstMs+' came before the model time '+turn.modelMs)
      assert.ok(turn.answeredAt>=turn.modelEndAt-result.clockErrorMs-1,'painted before the model finished')
      assert.equal(turn.press,'enter')
      assert.equal(turn.messages,1,'the chat held more than this turn')
      assert.equal(turn.calls,1)
    }
    const first=seriesOf(result,'first-output-ms'),added=seriesOf(result,'luma-added-ms')
    assert.equal(first.discarded,3)
    assert.equal(first.delays.length,3)
    added.samples.forEach((ms,i)=>assert.ok(Math.abs(ms-(first.samples[i]-first.delays[i]))<0.001))
  },

  // Portal: two model times after the held read began move the answer by their difference,
  // and two inside the read gap both wait for the next read. The held read begins near 1.8 s
  // here, and the page asks again no sooner than 1.3 s after that, so the late times are past 3.1 s.
  async reads(){
    const result=await cell({surface:'portal-web'},{attempts:few(4),times:[3500,4500,700,1100],openStage:await stages({})})
    const [late,later,early,earlier]=seriesOf(result,'first-output-ms').samples
    console.log('  first output ms for model times 3500, 4500, 700, 1100: '+
      [late,later,early,earlier].map(Math.round).join(', '))
    assert.ok(Math.abs((later-late)-1000)<250,'1000 ms more model time moved the answer by '+(later-late))
    assert.ok(Math.abs(earlier-early)<250,'400 ms inside the read gap moved the answer by '+(earlier-early))
    assert.ok(early-700>400,'no wait for the next read is shown')
    for(const turn of result.turns)
      console.log('  model '+Math.round(turn.modelMs)+', luma added '+Math.round(turn.firstMs-turn.modelMs)+
        ', after the run ended: '+(turn.after.map(request=>request.path).join(' ')||'nothing'))
  },

  // Where Enter does not send, the clock starts at the press on the Send button.
  async touch(){
    const result=await cell({surface:'portal-web',profile:'slow-mobile'},{attempts:few(1),times:[900],openStage:await stages({})})
    const [turn]=result.turns
    assert.equal(turn.press,'send')
    assert.ok(turn.answered && turn.firstMs>=900,JSON.stringify(turn))
  },

  // A slowed link moves the portal's answer by at least one round trip.
  async link(){
    const at=async profile=>{
      const result=await cell({surface:'portal-web',profile},{attempts:few(2),times:[0,0],openStage:await stages({})})
      assert.ok(result.stages[0].control.rttMs)
      return rank(seriesOf(result,'first-output-ms').samples).p50
    }
    const fast=await at('none'),slow=await at('constrained')
    console.log('  portal none '+Math.round(fast)+' ms, constrained '+Math.round(slow)+' ms')
    assert.ok(slow-fast>=400,'the slowed link moved the answer by '+(slow-fast)+' ms')
  },

  // A product that does not answer within the limit is over the limit.
  async 'over-limit'(){
    const result=await cell({surface:'desktop-web'},{attempts:few(1),times:[6000],warmTimes:[0,0,0],limitMs:1500,
      openStage:await stages({})})
    const first=seriesOf(result,'first-output-ms')
    assert.deepEqual([first.attempts,first.overLimit,first.samples.length],[1,1,0])
  },

  // The page's headline, after its own rounding, is the counted total.
  async headline(){
    const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1})
    for(const surface of ['desktop-web','portal-web']){
      let shown,counted
      await cell({surface},{attempts:few(1),times:[900],openStage:await stages({}),
        inspect:async stage=>{
          const {input,output}=await stage.usage()
          counted=input+output
          shown=await stage.page.evaluate(()=>[...document.querySelectorAll('.agent-brief span, .agent-usage, [data-usage], .run-usage, details summary')]
            .map(node=>node.textContent).filter(text=>/token/.test(text)))
        }})
      const wanted=surface==='portal-web'?compact.format(counted):new Intl.NumberFormat().format(counted)
      assert.ok(shown.some(text=>new RegExp('(?<![\\d,.])'+wanted.replace('.','\\.')+' tokens').test(text)),
        surface+' shows '+JSON.stringify(shown)+' for a counted total of '+counted)
    }
  },

  // Two frames of one sample: before and after the answer shows.
  async frames(){
    if(!evidence) return
    let taken
    await cell({surface:'portal-web'},{attempts:few(1),times:[4000],openStage:await stages({},stage=>{
      const openChat=stage.openChat
      let chats=0
      stage.openChat=async()=>{
        await openChat()
        if(++chats!==4) return
        taken=(async()=>{
          await stage.page.locator('#live-stage').filter({hasText:/\S/}).waitFor()
          await stage.page.screenshot({path:join(evidence,'before-answer.png')})
          await stage.page.locator('#transcript .message.assistant').filter({hasText:answerText}).waitFor()
          await delay(200)
          await stage.page.screenshot({path:join(evidence,'after-answer.png')})
        })()
      }
    })})
    await taken
  },

  // What measure() returns for a smoke run passes the format, for every cell.
  async smoke(){
    const {measure,cases:own}=await load()
    assert.deepEqual(own,['first-message'])
    const output=await measure({attempts:{...planned.smoke},openStage:await stages({})})
    validateOutput(JSON.parse(JSON.stringify(output)))
    const cells=new Set(output.series.map(s=>[s.surface,s.profile,s.state,s.model,s.fixture.store].join(' ')))
    assert.equal(cells.size,12,'cells: '+[...cells].join(' | '))
    for(const s of output.series){
      if(s.measure!=='first-output-ms') continue
      const {p50,max}=rank(s.samples,s.overLimit)
      console.log('  smoke '+[s.surface,s.profile,s.state,s.model,s.fixture.store].join(' ')+': p50 '+Math.round(p50)+
        ' max '+Math.round(max)+', dropped '+s.harnessDrops+', refused '+s.refused+', over-limit '+s.overLimit)
    }
    if(evidence) writeFileSync(join(evidence,'smoke-output.json'),JSON.stringify(output,null,1)+'\n')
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
    await Promise.allSettled([...open].map(stage=>stage.close()))
  }
}
clearTimeout(limit)
process.exit(failed?1:0)

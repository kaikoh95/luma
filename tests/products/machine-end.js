// The gain of the held poll (gate machine-poll): luma-added-ms of machine-run-workflow on the real clock.
//   node tests/products/machine-end.js [--smoke] [--before <checkout>]
// --before takes hub/engine-machine.js and hub/engine-executor.js of that checkout for a second series. Each series
// runs in a process of its own with a time limit. Everything is synthetic. A smoke run is no record.
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {rank} from '../baseline/record.js'

const self=fileURLToPath(import.meta.url)
const root=resolve(self,'../../..')
const SWAPPED=['hub/engine-machine.js','hub/engine-executor.js']
const NAME='machine-run-workflow'
// The flush that the simulated store waits for (Contract Z), as tests/simulator/timed.js takes it.
const flushMs=()=>{
  const {passes}=JSON.parse(readFileSync(join(root,'tests/baseline/results/step-2/flush.json'),'utf8'))
  return rank(passes.flatMap(pass=>pass.ways).filter(way=>way.way==='sqlite-fullfsync').map(way=>way.append.p50)).p50
}

async function series(attempts,before){
  if(before){
    const swap=new Map(SWAPPED.map(file=>[pathToFileURL(join(root,file)).href,join(before,file)]))
    registerHooks({load:(url,context,next)=>swap.has(url)
      ?{format:'module',source:readFileSync(swap.get(url),'utf8'),shortCircuit:true}:next(url,context)})
  }
  const {cases,side}=await import('../simulator/cases/machine.js')
  const {createStore}=await import('../simulator/store.js')
  const {realClock}=await import('../simulator/clock.js')
  const one=cases.find(found=>found.name===NAME), flush=flushMs(), samples=[]
  for(let i=0;i<attempts;i++){
    const outcome=await side(one,{clock:'real',store:createStore({clock:realClock(),flushMs:flush})})
    if(!outcome.completed || typeof outcome.ms?.added!=='number') throw new Error(NAME+' gave no time')
    samples.push(outcome.ms.added)
  }
  return {samples,flush}
}

function child(attempts,before){
  const done=spawnSync(process.execPath,[self,'--series',String(attempts),...before?[before]:[]],
    {cwd:root,encoding:'utf8',timeout:attempts*15000,killSignal:'SIGKILL'})
  if(done.status!==0) throw new Error('the series did not end: '+(done.error?.message??done.stderr.slice(-2000)))
  return JSON.parse(done.stdout.trim().split('\n').at(-1))
}

const args=process.argv.slice(2)
if(args[0]==='--series'){
  console.log(JSON.stringify(await series(Number(args[1]),args[2])))
  // Engines that a case closed still hold timers of the real clock.
  process.exit(0)
}
const smoke=args.includes('--smoke')
const at=args.indexOf('--before')
const before=at<0?null:resolve(args[at+1])
const attempts=smoke?1:40
const say=(label,{samples,flush})=>{
  const sorted=samples.toSorted((a,b)=>a-b)
  console.log(`luma-added-ms ${label}: ${Math.round(sorted[Math.ceil(sorted.length/2)-1])} (${NAME}, ${samples.length} `+
    `attempt(s), median, slowest ${Math.round(sorted.at(-1))}, flush ${flush.toFixed(1)} ms added${smoke?', smoke':''})`)
}
if(before) say('before',child(attempts,before))
say('this checkout',child(attempts))
if(!before) console.log('This is the figure of this checkout alone: no --before was given.')

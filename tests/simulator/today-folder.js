// The `today` of Contract 5.4's PROOF: today's hub, started over a folder in a child process, saved and ended.
// The code is that of the checkout given. The child has no home folder, network, helper, port 9043 or live portal,
// and it calls none of the three paths of today that run for real without an option of start().
import {execFileSync,spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fileURLToPath,pathToFileURL} from 'node:url'

const git=(dir,...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8',timeout:30000}).trim()

// Which code reads: that of LUMA_PREVIOUS_CHECKOUT, a folder with the code of main, else that of this checkout.
export function reader(env,here){
  const given=env.LUMA_PREVIOUS_CHECKOUT
  if(!given) return {checkout:here,commit:git(here,'rev-parse','HEAD'),says:'reader: this checkout'}
  if(git(given,'status','--porcelain')) throw Error('LUMA_PREVIOUS_CHECKOUT has a change: '+given)
  const commit=git(given,'rev-parse','HEAD'),main=git(here,'rev-parse','origin/main')
  if(commit!==main) throw Error('LUMA_PREVIOUS_CHECKOUT is at '+commit+', which is not origin/main '+main)
  return {checkout:given,commit,says:'reader: '+given+' at '+commit}
}

// today(dir) -> {state, prune()}: state is what the start loaded. prune() saves, which prunes, and ends the child.
export const todayOf=checkout=>async dir=>{
  const home=mkdtempSync(join(tmpdir(),'luma-today-home-'))
  // No argument after the script name: a beam host of today ends a process that has two.
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url)],{stdio:['pipe','pipe','pipe'],
    env:{PATH:process.env.PATH,HOME:home,TMPDIR:process.env.TMPDIR??tmpdir(),LUMA_HOME:dir,TODAY_CHECKOUT:checkout}})
  let errors=''
  child.stderr.on('data',part=>{errors=(errors+part).slice(-4000)})
  const ended=new Promise(resolve=>child.once('close',resolve))
  const limit=setTimeout(()=>child.kill('SIGKILL'),30000)
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const done=()=>{clearTimeout(limit);rmSync(home,{recursive:true,force:true})}
  async function answer(){
    // The product may print. The answers are the lines with the mark.
    for(;;){
      const {value,done:over}=await lines.next()
      if(over){
        await ended
        done()
        throw Error('today_failed: '+errors)
      }
      if(value.startsWith('today:')) return JSON.parse(value.slice(6))
    }
  }
  const {state}=await answer()
  return {state,async prune(){
    child.stdin.end('prune\n')
    await answer()
    await ended
    done()
  }}
}

async function run(){
  const {TODAY_CHECKOUT:checkout,LUMA_HOME:dir,HOME:home}=process.env
  globalThis.fetch=async()=>{throw Error('offline')}
  const {start}=await import(pathToFileURL(join(checkout,'hub','server.js')).href)
  const refuse=async()=>{throw Error('offline')}
  const app=await start({dir,hostPlatform:'macos',sample:()=>({cpuPercent:1,cores:8,memoryTotalBytes:16*2**30,
      memoryAvailableBytes:8*2**30,diskTotalBytes:512*2**30,diskAvailableBytes:256*2**30}),
    cloudSend:refuse,discoverOnLaunch:false,providerKey:async()=>({ok:false}),providerFetch:refuse,port:0,lanPort:0,
    releaseDir:join(home,'releases'),token:randomBytes(32).toString('base64url'),instance:null,linkKey:null,
    open:async()=>false,hosts:()=>[],execute:null,assistAdapter:null,think:null,catalog:{apps:[],browsers:[]},
    agentOptions:{scanWorkers:async()=>[],worker:refuse,taskRunner:refuse,fetcher:refuse}})
  const say=value=>process.stdout.write('today:'+JSON.stringify(value)+'\n')
  say({state:app.hub.data})
  await new Promise(resolve=>process.stdin.once('data',resolve))
  app.hub.save()
  app.close()
  process.stdout.write('today:{}\n',()=>process.exit(0))
}

if(process.argv[1]===fileURLToPath(import.meta.url)) await run()

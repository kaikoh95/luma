// A made-up program, a made-up adapter and a made-up find for tests/program-run.test.js. The program is a
// Node script in a new folder with a home of its own. Nothing here starts a program of the machine it runs on.
import {spawn} from 'node:child_process'
import {mkdir,mkdtemp,readdir,realpath,rm,writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// The scene is the first argument. Lines in and out are JSON.
const program=`
import {spawn} from 'node:child_process'
import {writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
const [scene,marker]=process.argv.slice(2)
const say=value=>process.stdout.write(JSON.stringify(value)+'\\n')
const report=text=>say({kind:'report',text,outcome:'reported'})
const lines=[]
const stay=()=>setInterval(()=>{},1000)
if(scene==='deaf' || scene==='child') process.on('SIGTERM',()=>{})
createInterface({input:process.stdin}).on('line',line=>{
  const got=JSON.parse(line)
  lines.push(line)
  if(got.t==='go') start()
  if(got.t==='answer'){
    if(got.decision==='approve') writeFileSync(marker,'done')
    report(got.decision)
  }
  if(got.t==='stop' && (scene==='obey' || scene==='child')) process.exit(0)
}).on('close',()=>{ if(!['deaf','linger','long','garbage'].includes(scene)) process.exit(0) })
function start(){
  if(scene==='tell'){ report(JSON.stringify({argv:process.argv.slice(2),env:process.env,cwd:process.cwd(),lines})) }
  if(scene==='ask') say({kind:'ask',text:'Run a command\\n/tmp: touch marker'})
  if(scene==='obey') { stay(); say({kind:'progress',text:'at work'}) }
  if(scene==='deaf') { stay(); say({kind:'progress',text:'at work'}) }
  if(scene==='child') {
    stay()
    const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);process.stdout.write('up')"],{stdio:['ignore','pipe','ignore']})
    child.stdout.once('data',()=>{ child.stdout.destroy(); child.unref(); say({kind:'progress',text:'child '+child.pid}) })
  }
  if(scene==='end') { process.stderr.write('canary-error-output\\n'); process.exit(0) }
  if(scene==='long') { stay(); process.stdout.write('x'.repeat(1048577)) }
  if(scene==='garbage') { stay(); process.stderr.write('canary-error-output\\n'); process.stdout.write('no\\nstill no\\nnot this either\\n') }
  if(scene==='linger') { stay(); report('done') }
}
`

export const help='Usage: made [options]\n  --ask\n'

// A clock whose sleeps pass ten times as fast. It keeps what was asked for and how many timers are live.
export function quickClock(){
  const live=new Set(), asked=[]
  const port={
    now:()=>Date.now(),
    sleep(ms,signal){
      asked.push(ms)
      if(signal?.aborted) return Promise.resolve()
      return new Promise(resolve=>{
        const done=()=>{ clearTimeout(timer); live.delete(timer); signal?.removeEventListener('abort',done); resolve() }
        const timer=setTimeout(done,ms/10)
        live.add(timer)
        signal?.addEventListener('abort',done,{once:true})
      })
    },
    every(ms,fn){
      const timer=setInterval(fn,ms/10)
      live.add(timer)
      return ()=>{ clearInterval(timer); live.delete(timer) }
    },
    live:()=>live.size,
    asked
  }
  return port
}

// The adapter of the made-up program, in the form of ADAPTER of Contract 5.19.
export function madeAdapter(scene,marker){
  return {
    id:'codex', asking:['ask-first'], asks:text=>text.includes('--ask'),
    open({launch}){
      let prompts=0
      return {
        args:[scene,marker],
        first:[JSON.stringify({t:'goal',text:launch.goal}),
          ...launch.inputs.map(input=>JSON.stringify({t:'input',text:input.name+'\n'+input.text})),
          JSON.stringify({t:'go'})],
        line(text){
          const got=JSON.parse(text)
          if(got.kind==='ask') return {events:[{type:'prompt',prompt:'prompt_'+(++prompts),text:got.text,choices:[],expires:0}],write:[],done:false}
          if(got.kind==='report') return {events:[{type:'report',text:got.text,outcome:got.outcome,files:[]}],write:[],done:true}
          return {events:[{type:'progress',text:got.text}],write:[],done:false}
        },
        answer:({prompt,decision})=>[JSON.stringify({t:'answer',prompt,decision})],
        stop:()=>[JSON.stringify({t:'stop'})]
      }
    }
  }
}

// The folder, the home with a sign-in file, the find and a spawn that counts and keeps the process IDs.
export async function madeWorld(){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'luma-run-program-')))
  const home=join(dir,'home'), script=join(dir,'made.mjs'), marker=join(dir,'marker')
  await mkdir(join(home,'.made'),{recursive:true})
  await writeFile(join(home,'.made','sign-in.json'),'{}')
  await writeFile(script,program)
  const pids=[]
  const found={file:process.execPath,script,help}
  let finds=0
  const world={
    dir,home,marker,pids,
    finds:()=>finds,
    answer:async()=>({...found}),
    find:async id=>{ finds++; return world.answer(id) },
    spawn:(...args)=>{ const child=spawn(...args); if(child.pid) pids.push(child.pid); return child },
    marked:()=>existsSync(marker),
    homeFiles:async()=>(await readdir(home,{recursive:true})).sort(),
    // Only the groups that this world started, each by its ID.
    async remove(){
      for(const pid of pids) try{ process.kill(-pid,'SIGKILL') }catch{}
      await rm(dir,{recursive:true,force:true})
    }
  }
  return world
}

// The crash gate (Luma-v1/03-Execution.md, "Delegated machine tasks"): a fake sleeping provider, launched as the hub
// launches a provider (hub/agent-cli.js:129), watched after the process that launched it is killed. No real provider
// and no product file. Importing this runs nothing.
import {execFileSync,spawn} from 'node:child_process'
import {appendFileSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync,writeSync} from 'node:fs'
import {cpus,release,tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'

const self=fileURLToPath(import.meta.url)
const lifeMs=30000,everyMs=100,marker='fake provider output'
const launch='a node starter spawns a fake node child: detached, stdin and stdout piped, stderr ignored, no shell'
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const alive=pid=>{
  try{process.kill(pid,0);return true}catch(error){return error.code!=='ESRCH'}
}

// The fake provider. Its note file holds what it saw, and it ends by itself if the runner dies.
function child(note){
  const see=row=>appendFileSync(note,JSON.stringify({at:Date.now(),...row})+'\n')
  process.stdin.on('end',()=>see({stdin:'ended'})).on('error',()=>{}).resume()
  setInterval(()=>{
    let code='ok'
    try{writeSync(1,marker+'\n')}catch(error){code=error.code}
    see({write:code})
  },everyMs)
  setTimeout(()=>process.exit(),lifeMs)
}

// Stands in for the hub: launches the child, reads its output and tells the runner how much it has read.
function starter(note){
  const provider=spawn(process.execPath,[self,'child',note],
    {shell:false,detached:true,windowsHide:true,stdio:['pipe','pipe','ignore']})
  process.stdout.write(`child ${provider.pid}\n`)
  let lines=0
  createInterface({input:provider.stdout}).on('line',()=>process.stdout.write(`lines ${++lines}\n`))
  setTimeout(()=>process.exit(),lifeMs)
}

async function stop(pid){
  if(alive(pid)) try{process.kill(pid,'SIGKILL')}catch(error){if(error.code!=='ESRCH') throw error}
  for(let i=0;i<500&&alive(pid);i++) await sleep(10)
  return !alive(pid)
}

export async function run({smoke=false,started}={}){
  const dir=mkdtempSync(join(tmpdir(),'luma-crash-')),note=join(dir,'note')
  let hub,pid,closed,read=0
  try{
    hub=spawn(process.execPath,[self,'starter',note],{cwd:dir,stdio:['ignore','pipe','ignore']})
    closed=new Promise(resolve=>hub.on('close',resolve))
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('the fake launch did not start')),10000)
      const fail=error=>{clearTimeout(timer);reject(error)}
      hub.on('error',fail).on('exit',()=>fail(Error('the starter ended early')))
      createInterface({input:hub.stdout}).on('line',line=>{
        const [word,value]=line.split(' ')
        if(word==='child') pid=Number(value)
        else read=Number(value)
        if(pid&&read>=3){clearTimeout(timer);resolve()}
      })
    })
    await started?.({starter:hub.pid,child:pid})
    hub.kill('SIGKILL')
    await closed
    const stoppedAt=Date.now(),starterGone=!alive(hub.pid)
    await sleep(smoke?1000:10000)
    const survivedStarter=alive(pid),watchedMs=Date.now()-stoppedAt
    const childGone=await stop(pid)
    const rows=readFileSync(note,'utf8').trim().split('\n').map(line=>JSON.parse(line))
    const writes=rows.filter(row=>row.write),after=writes.filter(row=>row.at>stoppedAt)
    // Only the folder the launch ran in is looked at; the note is the fake's own.
    const outputFiles=readdirSync(dir,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile()).
      map(entry=>join(entry.parentPath,entry.name)).filter(file=>file!==note&&readFileSync(file,'utf8').includes(marker))
    return {version:1,kind:'crash',smoke,date:new Date().toISOString(),
      ranOn:{chip:cpus()[0].model,os:process.platform==='darwin'
        ?'macOS '+execFileSync('sw_vers',['-productVersion'],{encoding:'utf8',timeout:5000}).trim()
        :process.platform+' '+release(),node:process.versions.node,provider:'fake',launch},
      stopped:[{what:'starter',how:'SIGKILL to its process ID',gone:starterGone},
        {what:'fake child',how:'SIGKILL to its process ID after the watch',gone:childGone}],
      child:{survivedStarter,watchedMs,stdin:rows.some(row=>row.stdin)?'ended':'open',
        stdoutWrite:after.find(row=>row.write!=='ok')?.write??(after.length?'ok':'not observed')},
      // A line tried counts whether or not the write succeeded.
      left:{linesReadByStarter:read,linesTriedByChild:writes.length,linesTriedAfterStop:after.length,
        outputFilesOnDisk:outputFiles.length},
      missing:[{what:'a real provider',why:'the gate runs a fake child only, with no paid call'},
        {what:'windows',why:process.platform==='win32'?'the gate is written for a POSIX launch and is not checked on Windows'
          :'the gate was not run on Windows'}]}
  }finally{
    if(hub?.pid){
      hub.kill('SIGKILL')
      await closed
    }
    if(pid) await stop(pid)
    rmSync(dir,{recursive:true,force:true})
  }
}

function closedList(value,at,names){
  if(!value||typeof value!=='object'||Array.isArray(value)) throw Error(at+' is not an object')
  for(const name of Object.keys(value)) if(!names.includes(name)) throw Error(`${at} does not list ${name}`)
  for(const name of names) if(!Object.hasOwn(value,name)) throw Error(`${at} has no field ${name}`)
}

export function validate(record){
  closedList(record,'crash',['version','kind','smoke','date','ranOn','stopped','child','left','missing'])
  closedList(record.ranOn,'ranOn',['chip','os','node','provider','launch'])
  closedList(record.child,'child',['survivedStarter','watchedMs','stdin','stdoutWrite'])
  closedList(record.left,'left',['linesReadByStarter','linesTriedByChild','linesTriedAfterStop','outputFilesOnDisk'])
  for(const row of record.stopped) closedList(row,'stopped',['what','how','gone'])
  for(const row of record.missing) closedList(row,'missing',['what','why'])
  if(record.version!==1||record.kind!=='crash'||typeof record.smoke!=='boolean') throw Error('not a crash record')
  if(record.stopped.map(row=>row.what).join()!=='starter,fake child') throw Error('stopped names the wrong processes')
  if(record.missing.map(row=>row.what).join()!=='a real provider,windows') throw Error('missing names the wrong rows')
  return record
}

export function asRecorded(record){
  validate(record)
  if(record.smoke) throw Error('a smoke record is not the recorded one')
  return record
}

export async function write(smoke){
  const record=validate(await run({smoke}))
  const folder=new URL('./results/step-2/',import.meta.url)
  mkdirSync(folder,{recursive:true})
  writeFileSync(new URL('crash.json',folder),JSON.stringify(record,null,2)+'\n')
  return record
}

if(process.argv[1]&&realpathSync(process.argv[1])===self){
  const [mode,note]=process.argv.slice(2)
  if(mode==='child') child(note)
  else if(mode==='starter') starter(note)
  else if(mode==='smoke'||mode==='record') await write(mode==='smoke')
  else{
    console.error('usage: node tests/baseline/crash.js smoke|record')
    process.exitCode=1
  }
}

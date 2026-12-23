// The command line of the step 1 baseline: it takes a pass, checks a record and compares builds. record.js holds the
// format. Nothing printed here repeats an error's message, a tool's output or a path outside the checkout. Only the lines
// of a FormatError are printed in full, because they name places and counts and never a value.

import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {accessSync,appendFileSync,constants,existsSync,mkdirSync,readdirSync,readFileSync,realpathSync,rmSync,statSync,
  writeFileSync} from 'node:fs'
import {loadavg} from 'node:os'
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {inspect} from 'node:util'
import {attempts,check,compare,fixedMissing,FormatError,kindOf,modules,rank,serialise,validate,validateOutput}
  from './record.js'

const usage=`node tests/baseline/run.js <command>
  record [folder]                 take one full pass and write it to <folder>/<commit>-<pass>.json. Default folder: tmp/baseline
  check <file>                    say, phrase by phrase of step 1, whether a record covers it
  compare <passes> [-- <passes>]  show the passes of one build, or the change between two builds beside their spread
  smoke                           take a few samples of everything and estimate a full pass
<passes> is a folder of records, or the record files themselves.`

const checkout=fileURLToPath(new URL('../..',import.meta.url)).replace(/\/$/,'')
const passFolder='tmp/baseline',lastErrorFile=passFolder+'/last-error.txt'

const withDefaults=({root=checkout,...rest})=>({root,
  exec:(file,args)=>execFileSync(file,args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}),
  loads:loadavg,print:line=>console.log(line),now:()=>new Date(),...rest})

// The path from the checkout, or null for a path outside it.
function insideOf(root,path){
  const from=relative(root,path)
  return from==='..'||from.startsWith('..'+sep)||isAbsolute(from)?null:from
}

// The path with every link followed. The part of it that is not there yet is added as it was given.
function realOf(path){
  try{return realpathSync(path)}catch{return join(realOf(dirname(path)),basename(path))}
}

// Node names a package, or the path it looked for when the package is installed by half. Null when neither gives a
// name.
function packageName(text){
  const inside=text.split('node_modules/').at(-1),name=inside.split('/').slice(0,inside.startsWith('@')?2:1).join('/')
  return /^(@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/.test(name)?name:null
}

// What a missing package, file or browser asks of the reader, or null when the error is none of these.
function plainWords(root,name,error){
  const notFound=error?.code==='ERR_MODULE_NOT_FOUND',message=String(error?.message)
  const [,needed,importer]=notFound&&/^Cannot find package '(.+)' imported from (.+)$/m.exec(message)||[]
  if(needed){
    const forSite=insideOf(root,importer)?.startsWith('site/'),called=packageName(needed)
    return name+' needs '+(called?'the package '+called+', which':'a package that')+' is not installed. Run npm ci'
      +(forSite?' --prefix site.':'.')
  }
  const path=notFound&&String(error.url).startsWith('file:')?fileURLToPath(error.url)
    :error?.code==='ENOENT'?error.path:null
  const missing=typeof path==='string'&&isAbsolute(path)?insideOf(root,path):null
  if(missing!==null){
    if(/^site\/node_modules(\/|$)/.test(missing)) return name+' needs the packages of the site. Run npm ci --prefix site.'
    if(missing==='site/public/auth-client.js') return name+' needs the built site. Run npm --prefix site run build.'
    if(notFound) return name+' needs '+missing+', which is not in this checkout.'
  }
  if(message.includes('Executable doesn\'t exist')){
    return name+': The pinned Chromium is not installed. Run npx playwright install chromium.'
  }
  return null
}

// The frames of an error inside the checkout, as path:line. The message is taken out first: it is part of the stack.
function framesOf(root,error){
  const starts=[pathToFileURL(root).href+'/',root+'/']
  const lines=String(error?.stack).replace(String(error?.message),'').split('\n')
  return lines.filter(line=>/^\s+at /.test(line)).flatMap(line=>{
    const start=starts.find(text=>line.includes(text))
    return start?/^[^\s()]+?:\d+/.exec(line.slice(line.indexOf(start)+start.length))??[]:[]
  })
}

function keepError(root,name,error){
  try{
    appendFileSync(join(root,lastErrorFile),name+'\n'+inspect(error,{depth:5,maxStringLength:null})+'\n\n')
    return 'The whole error is in '+lastErrorFile
  }catch{
    return 'The whole error could not be written to '+lastErrorFile
  }
}

// The module that is being imported or measured, and whether an error that nothing caught arrived meanwhile. script
// tells of both, because main cannot see such an error, nor the end of the process.
const atWork={name:null,uncaught:false}
const uncaughtEarlier=new Error('An error that nothing caught was thrown while the module ran')
async function during(name,act){
  Object.assign(atWork,{name,uncaught:false})
  try{
    const result=await act()
    // Node reports a rejected promise that nobody awaits only after the promises that are ready have run.
    await new Promise(setImmediate)
    if(atWork.uncaught) throw uncaughtEarlier
    return result
  }finally{
    atWork.name=null
  }
}

const wordOr=(value,shape,other)=>typeof value==='string'&&shape.test(value)?value:other
function explain({root,print},name,error){
  if(error instanceof FormatError){
    if(error.cause) keepError(root,name,error.cause)
    print(name+': refused')
    for(const line of error.message.split('\n')) print('  '+line)
    return
  }
  if(error===uncaughtEarlier) return print(name+': an error that nothing caught was thrown while it ran.')
  const kept=keepError(root,name,error),frames=framesOf(root,error)
  const what=[wordOr(error?.name,/^[A-Z][A-Za-z]*Error$/,'Error'),wordOr(error?.code,/^[A-Z_]+$/,'')]
    .filter(word=>word).join(' ')
  print(plainWords(root,name,error)??name+' failed: '+what+(frames.length?' at '+frames.join(', '):'')+'. '+kept)
}

const hashOf=folder=>(existsSync(folder)?readdirSync(folder):[]).filter(name=>name.endsWith('.js')).sort()
  .reduce((hash,name)=>hash.update(JSON.stringify([name,readFileSync(join(folder,name),'utf8')])),createHash('sha256'))
  .digest('hex')

// A stamp is refused with a FormatError, because its lines are safe to print: a field and a tool, never what the tool said.
export async function stamp(world){
  const {root,exec}=withDefaults(world)
  const refused=(field,source,cause,words)=>
    Object.assign(new FormatError([field+' cannot be read from '+source,...(words?[words]:[])]),{cause})
  const read=async(field,source,get)=>{
    let value
    try{value=await get()}catch(error){throw refused(field,source,error,plainWords(root,source,error))}
    if(value===null) throw refused(field,source)
    return value
  }
  const ask=(field,file,args,parse)=>read(field,basename(file),()=>parse(exec(file,args).trim()))
  // The whole text must fit. Nothing is cut out of a longer one.
  const whole=shape=>text=>typeof text==='string'&&shape.test(text)?text:null
  const memory=text=>/^[1-9]\d*$/.test(text)&&Number.isInteger(text/2**30)?text/2**30:null
  const power=text=>{
    const [line,...others]=text.split('\n').filter(entry=>entry.includes('Now drawing from'))
    const source=others.length?null:/^Now drawing from '(AC|Battery|UPS) Power'$/.exec(line)?.[1]
    return source?source==='AC'?'mains':'battery':null
  }
  const flag=text=>text==='true'?true:text==='false'?false:null
  const version=/^(0|[1-9]\d?)(\.(0|[1-9]\d{0,2})){2}$/
  return {
    build:{
      commit:await ask('build.commit','git',['rev-parse','HEAD'],whole(/^[0-9a-f]{40}$/)),
      clean:await ask('build.clean','git',['status','--porcelain','--untracked-files=normal'],text=>text===''),
      app:await read('build.app','package.json',
        ()=>whole(version)(JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version)),
      assets:await read('build.assets','site/server.js',async()=>
        whole(/^[0-9a-f]{16}$/)((await import(pathToFileURL(join(root,'site','server.js')).href)).assets().version)),
      harness:hashOf(join(root,'tests','baseline'))},
    machine:{
      chip:await ask('machine.chip','/usr/sbin/sysctl',['-n','machdep.cpu.brand_string'],
        whole(/^Apple M[1-9]\d?( Pro| Max| Ultra)?$/)),
      memoryGB:await ask('machine.memoryGB','/usr/sbin/sysctl',['-n','hw.memsize'],memory),
      os:'macOS '+await ask('machine.os','/usr/bin/sw_vers',['-productVersion'],
        whole(/^(0|[1-9]\d?)(\.(0|[1-9]\d{0,2})){1,2}$/)),
      power:await ask('machine.power','/usr/bin/pmset',['-g','batt'],power),
      lowPower:await ask('machine.lowPower','/usr/bin/osascript',['-l','JavaScript','-e',
        'ObjC.import("Foundation"); $.NSProcessInfo.processInfo.isLowPowerModeEnabled'],flag)},
    node:process.versions.node}
}

const sum=(list,read)=>list.reduce((total,item)=>total+read(item),0)
const largest=(list,read)=>list.reduce((most,item)=>Math.max(most,read(item)),0)

// The series by run of attempts: every series of one run reports another figure of the same attempts.
const runsOf=series=>[...Map.groupBy(series,
  s=>[s.case,s.surface,s.profile,s.state,s.fixture.name,s.fixture.store,s.model].join(' ')).values()]

function runOf(series,pace){
  const [first]=series,kind=kindOf(first),cold=first.state==='cold',portal=first.surface==='portal-web'
  const paced=cold?0:{keys:pace?.keyMs,turns:portal&&pace?.turnMs,saves:portal&&pace?.saveMs}[kind]||0
  const made=largest(series,s=>s.attempts),warmup=largest(series,s=>s.discarded)
  const each=Math.max(paced,largest(series,s=>s.unit==='ms'&&Number.isFinite(s.p50)?s.p50:0))
  const full=made*attempts.pass[kind]/attempts.smoke[kind]
  return {kind,cold,made,each,added:full-made,inSmoke:warmup+made,inPass:warmup+full}
}

// The time of a full pass of one module, from its smoke run. The time no figure explains is opening pages or work on each
// attempt, and one run cannot tell which: least takes it for openings, most for work on each attempt.
export function estimate(series,took,pace){
  const runs=runsOf(series).map(group=>runOf(group,pace)).filter(run=>run.made)
  if(!runs.length) return {least:took,most:took}
  const rest=Math.max(0,took-sum(runs,run=>run.inSmoke*run.each)),cold=runs.filter(run=>run.cold)
  const opening=rest/(runs.length-cold.length+sum(cold,run=>run.made))
  const least=took+sum(runs,run=>run.added*run.each)+opening*sum(cold,run=>run.added)
  const others=runs.filter(run=>run.kind!=='keys')
  const growth=largest(others.length?others:runs,run=>run.inPass/run.inSmoke)
  return {least,most:Math.max(least,sum(runs,run=>run.inPass*run.each)+rest*growth)}
}

const moduleOrder=['first-output.js','notes.js','turn.js'],needProfiles=['first-output.js','notes.js']
const throughJSON=value=>JSON.parse(JSON.stringify(value??null))

function wrongExport(name,module){
  if(typeof module.measure!=='function') return name+' does not export measure.'
  if(module.cases===undefined) return name+' does not export cases.'
  const own=Array.isArray(module.cases)&&module.cases.every(entry=>modules[name].cases.includes(entry))
  return own?null:name+' exports cases the contract does not list for it.'
}

// Every module that is there is imported, so that all that is wrong with them is printed at once.
async function loadModules(world){
  const {root,print}=world,folder=join(root,'tests','baseline'),ready=[]
  const has=name=>existsSync(join(folder,name))
  let failed=false
  const load=async name=>{
    try{return await during(name,()=>import(pathToFileURL(join(folder,name)).href))}catch(error){
      explain(world,name,error)
      failed=true
      return null
    }
  }
  const shared=has('profiles.js')?await load('profiles.js'):null
  if(!shared){
    print('profiles.js '+(has('profiles.js')?'could not be loaded':'is not in this checkout')+', so '
      +needProfiles.join(' and ')+' are left out.')
  }
  for(const name of moduleOrder){
    if(needProfiles.includes(name)&&!has('profiles.js')) continue
    if(!has(name)){
      print(name+' is not in this checkout. Its figures are left out.')
      continue
    }
    const module=await load(name),wrong=module&&wrongExport(name,module)
    if(wrong){
      print(wrong)
      failed=true
    }else if(module&&(shared||!needProfiles.includes(name))) ready.push({name,measure:module.measure})
  }
  return {ready,failed,profiles:throughJSON(shared?.profiles),pace:shared?.pace}
}

// What a run starts from. The product ends a process that imports it with two or more arguments, and prints nothing
// (hub/beam-host.js:33-35), so the arguments go before the stamp imports site/server.js and before any module is loaded.
async function begin(world,plan){
  process.argv.splice(2)
  const date=world.now().toISOString(),loadBefore=world.loads()
  return {plan,date,loadBefore,stamp:await stamp(world),...await loadModules(world)}
}

function recordOf(world,run,outputs,pass=0){
  const {build,machine,node}=run.stamp,all=key=>outputs.flatMap(({output})=>output[key]),stages=all('stages')
  // Two modules may both name one cut.
  const cuts=new Map(all('missing').map(row=>[JSON.stringify(Object.entries(row).sort()),row]))
  return {version:1,build,machine,runtime:{node,browser:stages[0]?.browser??null},
    run:{date:run.date,pass,attempts:run.plan,loadBefore:run.loadBefore,loadAfter:world.loads()},
    profiles:run.profiles,series:all('series'),missing:[...fixedMissing,...cuts.values()],findings:all('findings'),stages}
}

function acceptedOutput(name,given){
  const output=throughJSON(given)
  validateOutput(output)
  const foreign=output.series.flatMap((s,i)=>
    modules[name].cases.includes(s.case)?[]:['series['+i+'].case belongs to another module'])
  if(foreign.length) throw new FormatError(foreign)
  return {...output,series:output.series.map(s=>({...s,...rank(s.samples,s.overLimit)}))}
}

const differing=(before,now)=>['build','machine'].flatMap(part=>Object.keys(before[part])
  .filter(key=>before[part][key]!==now[part][key]).map(key=>part+'.'+key))

// Runs the modules in turn and gives what they returned, or null when the run is void. A pass is void at the first module
// that fails. A smoke run goes on without it.
async function measureAll(world,run,goesOn){
  const {print,now}=world,outputs=[]
  let failed=run.failed
  // The stamp and the profiles are held to the format before the first module takes its time.
  validate(recordOf(world,run,outputs))
  for(const {name,measure} of run.ready){
    print(name+' starts')
    try{
      const start=now(),given=await during(name,()=>measure({attempts:{...run.plan}})),took=now()-start
      const entry={name,took,output:acceptedOutput(name,given)}
      validate(recordOf(world,run,[...outputs,entry]))
      outputs.push(entry)
      print(name+' is done: '+count(entry.output.series.length,'series','series')+' in '+timeIn(took)(took))
    }catch(error){
      explain(world,name,error)
      if(!goesOn) return null
      failed=true
    }
    // Read once more when it cannot be read: one failed reading is no sign that the build or the machine changed.
    const changed=differing(run.stamp,await stamp(world).catch(()=>stamp(world)))
    if(changed.length){
      print('The build or the machine changed while '+name+' ran, so nothing is written: '+changed.join(', '))
      return null
    }
  }
  return {outputs,failed}
}

function whyNotRecorded({root,exec,print},run,folder){
  const {build,machine}=run.stamp,reasons=[]
  if(!build.clean){
    const paths=exec('git',['status','--porcelain','--untracked-files=normal']).trim().split('\n').length
    reasons.push('git names '+count(paths,'changed or new path')+'. See them with git status --short.')
  }
  if(machine.power==='battery') reasons.push('This Mac runs on battery power. Connect it to mains power.')
  if(machine.lowPower) reasons.push('Low Power Mode is on. Turn it off.')
  if(!run.ready.length&&!run.failed) reasons.push('No measuring module can run in this checkout.')
  const inside=insideOf(realOf(root),realOf(folder))
  // A file is asked about and not the folder: a rule such as tmp/ does not match a folder that is not there yet.
  if(inside!==null&&!isIgnored(exec,join(inside,build.commit+'-1.json'))){
    reasons.push('Write passes to tmp/baseline and copy them in after the last one, because a new file there would make '
      +'the next pass a changed checkout.')
  }else if(!canBeWritten(folder)) reasons.push('The folder for the pass cannot be written.')
  for(const reason of reasons) print(reason)
  return run.failed||reasons.length>0
}
// Asked of the folder, or of the nearest one above it that is there, and nothing is made: a record that refuses leaves
// nothing behind. What this cannot see, such as a full disk, is met after the pass, which then goes to tmp/baseline.
function canBeWritten(folder){
  try{
    accessSync(folder,constants.W_OK|constants.X_OK)
    return statSync(folder).isDirectory()
  }catch(error){
    return error.code==='ENOENT'&&dirname(folder)!==folder&&canBeWritten(dirname(folder))
  }
}
function isIgnored(exec,path){
  try{
    exec('git',['check-ignore','-q',path])
    return true
  }catch(error){
    if(error.status===1) return false
    throw error
  }
}

// Writes the pass under its first free number. A module may have removed the folder, so it is made again.
function writePass(world,run,outputs,folder){
  const fileOf=pass=>join(folder,run.stamp.build.commit+'-'+pass+'.json')
  mkdirSync(folder,{recursive:true})
  let pass=1
  while(existsSync(fileOf(pass))) pass++
  const file=fileOf(pass),record=recordOf(world,run,outputs,pass)
  writeFileSync(file,serialise(record),{flag:'wx'})
  return {file,record}
}

async function recordCommand(world,[given]){
  const {root,print}=world,usual=join(root,passFolder),folder=given===undefined?usual:resolve(given)
  const run=await begin(world,attempts.pass)
  if(whyNotRecorded(world,run,folder)) return 1
  const measured=await measureAll(world,run,false)
  if(!measured) return 1
  let written,moved=false
  try{written=writePass(world,run,measured.outputs,folder)}catch(error){
    if(folder===usual) throw error
    written=writePass(world,run,measured.outputs,usual)
    moved=true
    keepError(root,'record',error)
  }
  const file=shownPath(root,written.file)
  if(moved) print('The pass could not be written to '+shownPath(root,folder)+'. It is in '+file+'.')
  else{
    print('Written: '+file)
    print('To take this pass again, delete this file first. Its number is then used again.')
  }
  printCoverage(print,written.record)
  return moved?1:0
}

async function smokeCommand(world){
  const {root,print}=world,file=join(root,passFolder,'smoke.json')
  rmSync(file,{force:true})
  const run=await begin(world,attempts.smoke),measured=await measureAll(world,run,true)
  if(!measured) return 1
  const {outputs,failed}=measured,record=recordOf(world,run,outputs)
  writeFileSync(file,serialise(record))
  print('Written: '+shownPath(root,file))
  const {phrases}=printCoverage(print,record)
  printEstimates(print,outputs,run.pace)
  // check says "no series" only of a module that gave some, so a module that is not there does not fail the run.
  const gap=phrases.some(({short})=>short.some(line=>line.startsWith('no series: ')))
  return failed||gap||outputs.some(({output})=>!output.series.length)?1:0
}

function printEstimates(print,outputs,pace){
  if(!outputs.length) return
  const say=(what,{least,most})=>{
    const inUnit=timeIn(least)
    print(what+': about '+inUnit(least)+', at most '+inUnit(most).split(' ')[0])
  }
  const times=outputs.map(({name,output,took})=>({name,...estimate(output.series,took,pace)}))
  const total=passes=>({least:passes*sum(times,time=>time.least),most:passes*sum(times,time=>time.most)})
  print('A full pass, estimated from this run')
  for(const time of times) say('  '+time.name,time)
  say('  In total',total(1))
  say('  Three passes',total(3))
}

const figure=value=>value.toLocaleString('en-US')
const count=(n,one,many=one+'s')=>figure(n)+' '+(n===1?one:many)
// Gives the writer of a time in the unit that suits the length given.
const timeIn=length=>time=>length<120000?count(Math.round(time/1000),'second'):count(Math.round(time/60000),'minute')
const shownPath=(root,path)=>insideOf(root,path)??basename(path)

function summary({build,run,series}){
  const loads=list=>list.map(load=>load.toFixed(2)).join(' '),total=key=>figure(sum(series,s=>s[key]))
  const touched=series.filter(s=>s.harnessDrops||s.refused||s.overLimit).length
  // A value left out is counted in each series that lacks it. A warm-up attempt is counted once for its run.
  const warmUps=sum(runsOf(series),run=>largest(run,s=>s.discarded))
  return [(run.pass?'Pass '+run.pass:'Smoke run')+' of '+build.commit.slice(0,7)+', '+run.date,
    'Load '+loads(run.loadBefore)+' before, '+loads(run.loadAfter)+' after',
    'Left out: '+total('harnessDrops')+' dropped, '+total('refused')+' refused, '+total('overLimit')+' over-limit, in '
      +figure(touched)+' of '+figure(series.length)+' series. '+figure(warmUps)+' warm-up attempts']
}

function range(values){
  const [least,most]=[Math.min(...values),Math.max(...values)].map(figure)
  return least===most?least:least+' to '+most
}
// One line for all openings of one surface and profile. Their controls share what was expected.
function openingLine(notes){
  const [{surface,profile,control}]=notes
  const seen=(key,...fields)=>notes.flatMap(note=>fields.map(field=>note.control[key][field])).filter(value=>value!==null)
  const link=(words,key,[beside,after]=['',''])=>{
    const measured=seen(key,'before','after'),{expected}=control[key]
    // The contract writes a link that is not slowed as 0, which would read as no link at all.
    if(!expected) return words+' not slowed'+(measured.length?', '+range(measured)+' measured':'')
    return words+' '+figure(expected)+(measured.length?beside+', '+range(measured)+after:'')
  }
  const spelled=[' expected',' measured'],asked=control?seen('cpu','asked'):[]
  const links=control?[link('Round trip','rttMs',spelled),link('Down','downKbps'),link('Up','upKbps'),
    link('CPU','cpu',spelled)+(control.cpu.expected>1?', asked '+range(asked):'')]:[]
  return [surface+' '+profile+', '+count(notes.length,'opening'),...links,
    'Clock error at most '+figure(largest(notes,note=>note.clockErrorMs))+' ms'].join('. ')
}

function phraseLines({phrase,needed,found,short}){
  return [phrase+': '+(short.length?'short':'covered')+(needed?', '+found+' of '+needed+' cells':''),
    ...short.slice(0,20).map(line=>'  '+line),...(short.length>20?['  and '+(short.length-20)+' more']:[])]
}
const cutLine=row=>'  '+[row.need+':',row.part,row.case,row.surface,row.profile,row.store].filter(word=>word).join(' ')

// Prints the summary of a record and what check says of it, and gives back what check returned.
// A finding and, under it, the inputs it names. A list that holds no case has no line.
function findingLines({key,result,cases,largest,reached,sized,paths}){
  const inputs=entries=>entries.map(entry=>entry.case+' '+figure(entry.input)).join(', ')
  const under=[['largest meter-fallback-input',largest?inputs([largest]):'none'],['reached 12,500',inputs(reached)],
    ['sized, never counted',inputs(sized)],['usage report reached the run\'s input',paths.join(', ')]]
  return [key+': '+result+', '+count(cases.length,'case'),
    ...under.filter(([,held])=>held).map(([what,held])=>'  '+what+': '+held)]
}
function printCoverage(print,record){
  const result=check(record),{phrases,cuts,fixed,whole,standIns}=result,{findings,stages}=record
  const short=phrases.filter(entry=>entry.short.length).length
  const lines=[...summary(record),
    ...findings.flatMap(findingLines),
    ...[...Map.groupBy(stages,note=>note.surface+' '+note.profile).values()].map(openingLine),
    ...standIns.map(({note,surface,profile,standIn})=>
      'Stage note '+note+' of '+stages.length+': '+surface+' '+profile+' was served by '+standIn),
    ...phrases.flatMap(phraseLines),
    'Cut by a module: '+cuts.length,...cuts.map(cutLine),
    ...(whole.length?['With no series at all: '
      +whole.map(({kind,name,module})=>'the '+kind+' '+name+(module?' of '+module:'')).join(', ')]:[]),
    'Not measured in step 1: '+fixed.length,
    ...Object.entries(Object.groupBy(fixed,row=>row.need))
      .map(([need,rows])=>'  '+need+': '+rows.map(row=>row.part).join(', ')),
    short?'This record is short in '+count(short,'phrase')+' of '+phrases.length+'.':'This record covers step 1.']
  for(const line of lines) print(line)
  return result
}

// Its refusals are fixed words, because an error of JSON.parse repeats a piece of the text.
function readRecord(root,file){
  const refused=words=>new FormatError([words,'The file: '+shownPath(root,file)])
  let text
  try{text=readFileSync(file,'utf8')}catch{throw refused('That file cannot be read.')}
  try{return {text,record:JSON.parse(text)}}catch{throw refused('That file is not JSON.')}
}

function checkCommand({root,print},[file]){
  const {text,record}=readRecord(root,resolve(file))
  // A second copy of a key is lost in parsing and would still be public.
  if(text!==serialise(record)) throw new FormatError(['That file is not laid out the way run.js writes a record.'])
  return printCoverage(print,record).passed?0:1
}

// The passes an argument stands for. A folder stands for its passes in the order of their numbers.
function passesOf(path){
  if(!statSync(path,{throwIfNoEntry:false})?.isDirectory()) return {files:[path],commits:[]}
  const names=readdirSync(path).map(name=>/^([0-9a-f]{40})-(\d+)\.json$/.exec(name)).filter(match=>match)
    .sort((a,b)=>a[2]-b[2])
  return {path,files:names.map(([name])=>join(path,name)),commits:[...new Set(names.map(([,commit])=>commit))]}
}

function compareCommand(world,args){
  const {root,print}=world,split=args.indexOf('--')
  const sides=(split<0?[args]:[args.slice(0,split),args.slice(split+1)])
    .map(side=>side.map(path=>passesOf(resolve(path))))
  const [before,after=[]]=sides.map(side=>side.flatMap(({files})=>files.map(file=>readRecord(root,file).record)))
  if(!before.length||split>=0&&!after.length) throw new FormatError(['There is no pass to compare on one side.'])
  let compared
  try{compared=compare(before,after)}catch(error){
    explain(world,'compare',error)
    for(const {path,commits:[first,...others]} of sides.flat()) for(const other of others){
      const passes=commit=>shownPath(root,path)+'/'+commit+'-*.json'
      print('Compare two builds with: node tests/baseline/run.js compare '+passes(first)+' -- '+passes(other))
    }
    return 1
  }
  for(const line of [...before,...after].flatMap(summary)) print(line)
  print('With two passes the middle value is the smaller of the two.')
  for(const row of compared.rows) print(rowLine(row))
  for(const {cell,only} of compared.oneSided) print('Only '+only+': '+cell)
  print('Cells with no value in any pass: '+figure(compared.empty))
  return 0
}

const passValue=value=>value===null?'-':typeof value==='number'?figure(value):value
function changeWords({change,within}){
  if(change===0) return 'same'
  if(within) return 'no larger than the spread'
  if(Number.isFinite(change)) return 'change '+change.toLocaleString('en-US',{signDisplay:'always'})
  return change>0?'to over-limit':'from over-limit'
}
function rowLine(row){
  const {cell,unit,figure:name,before,after,change,spread,outcome}=row
  const values=side=>side.map(passValue).join(' ')
  const sides=(b,a)=>after.length?'before '+values(b)+' | after '+values(a):values(b)
  return [cell+' | '+name+' '+unit,sides(before,after),...(change===null?[]:[changeWords(row)]),
    ...(spread===null?[]:['spread '+(Number.isFinite(spread)?figure(spread):'over-limit')]),
    ...(outcome?['outcome '+sides(outcome.before,outcome.after)]:[])].join(' | ')
}

const commands={record:recordCommand,smoke:smokeCommand,check:checkCommand,compare:compareCommand}
function misused(name,rest){
  if(!Object.hasOwn(commands,name)||rest.some(arg=>arg.startsWith('-')&&!(name==='compare'&&arg==='--'))) return true
  return name==='check'?rest.length!==1:name==='compare'&&!rest.length
}

export async function main(args,world={}){
  const full=withDefaults(world),{root,print}=full,[name,...rest]=args
  if(misused(name,rest)){
    print(usage)
    return 1
  }
  try{
    mkdirSync(join(root,passFolder),{recursive:true})
    writeFileSync(join(root,lastErrorFile),'')
    return await commands[name](full,rest)
  }catch(error){
    explain(full,name,error)
    return 1
  }
}

// It never ends the process: the children a module started would outlive the run.
export function leftOpen(print,wait=10000){
  setTimeout(()=>{
    const kinds=[...new Set(process.getActiveResourcesInfo())].join(', ')
    print('The run is over, but something a module started is still open: '+kinds)
  },wait).unref()
}

// main as a process of its own, with what only the process can tell: an error that nothing caught, and an end before
// main returned. Without these listeners Node would print such an error's message and absolute paths.
export async function script(args,world={}){
  const full=withDefaults(world),{print}=full
  let result,uncaught=false,stopped=false
  process.on('exit',()=>{
    const when=atWork.name?'while '+atWork.name+' ran':'before the run was over'
    if(result===undefined) print('The process ended '+when+'. Nothing was written.')
    // Decided here and not where main returns, because what a module left behind may end the process with code 0, and
    // an error that nothing caught may arrive after main returned. Such an error always ends the command with 1.
    process.exitCode=uncaught||stopped?1:result??1
  })
  // A library may take these signals itself, close what it opened and let the pass go on.
  for(const signal of ['SIGTERM','SIGHUP']) process.on(signal,()=>{
    stopped=true
    process.exit(1)
  })
  for(const event of ['uncaughtException','unhandledRejection']) process.on(event,error=>{
    uncaught=atWork.uncaught=true
    explain(full,atWork.name??args[0],error)
  })
  // Set before main, because Node warns with an absolute path when a run never settles and no code is set.
  process.exitCode=1
  result=await main(args,full)
  leftOpen(print)
}

if(import.meta.main) await script(process.argv.slice(2))

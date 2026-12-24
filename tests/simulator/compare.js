// Today's runtime and the engine side by side, as the one record of Contract Z. It takes the cases, the two sides and
// the timed series as arguments, takes no time itself and imports no case module. It imports nothing that reaches the
// product's server, so it can stand beside either side.
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises'
import {builtinModules} from 'node:module'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {compare as sixFacts,limits} from '../../hub/engine-contract.js'
import {rank} from '../baseline/record.js'
import {FAULTS,MEASURES,problems} from './outcome.js'

const ROOT=fileURLToPath(new URL('../..',import.meta.url))

// MAINTENANCE (decision 8). A count and no judgement, over closed lists. Both lists of paths are the modules that the
// five cases load, named by hand, and each is counted whole.
const hub=names=>names.split(' ').map(name=>`hub/${name}.js`)
const PATHS={
  engine:hub('engine-contract engine-identity engine-journal connections engine-isolation engine-gate engine-operations '+
    'engine-limits engine-activity engine-handoffs engine-cards engine-context engine-routes engine-turns '+
    'engine-workflow engine-machine engine-bridge engine-executor engine engine-reconcile engine-control connector '+
    'engine-parts action-registry action-rows-today connector-tools connector-mcp connector-channel luma-mcp'),
  today:hub('server core sessions agent agent-tools agent-handoffs requests paired-agents luma-agent intelligence '+
    'note-writing note-previews organizer workflow-run planner agent-live feature-routes beam-turn')}
// Where a new tool must be declared: the eight places of 12:28 today, and the registry row of the engine.
const TOOL_PLACES={engine:hub('action-registry'),
  today:hub('agent-tools agent luma-agent agent-live feature-routes agent-connectors beam-turn planner')}

const read=async file=>{
  try{ return await readFile(file,'utf8') }
  catch(error){ if(error.code==='ENOENT') return null; throw error }
}
const imported=/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'".\/][^'"]*)['"]/g
const packageOf=name=>name.split('/').slice(0,name.startsWith('@')?2:1).join('/')

async function bytesUnder(folder){
  let entries
  try{ entries=await readdir(folder,{withFileTypes:true,recursive:true}) }
  catch(error){ if(error.code==='ENOENT') return 0; throw error }
  let bytes=0
  for(const entry of entries) if(entry.isFile()) bytes+=(await readFile(join(entry.parentPath,entry.name))).length
  return bytes
}

// The counts of both runtimes. A listed file that the tree does not hold counts nothing: at the exit all are there.
export async function maintenance(root=ROOT){
  const declared=Object.keys(JSON.parse(await read(join(root,'package.json'))).dependencies||{})
  const counts={}
  for(const [side,files] of Object.entries(PATHS)){
    let lines=0,held=0
    const packages=new Set()
    for(const file of files){
      const text=await read(join(root,file))
      if(text===null) continue
      held++
      lines+=text.split('\n').length-(text.endsWith('\n')?1:0)
      for(const [,name] of text.matchAll(imported))
        if(!name.startsWith('node:') && !builtinModules.includes(name) && declared.includes(packageOf(name)))
          packages.add(packageOf(name))
    }
    let places=0,unpacked=0
    for(const file of TOOL_PLACES[side]) if(await read(join(root,file))!==null) places++
    for(const name of packages) unpacked+=await bytesUnder(join(root,'node_modules',name))
    counts[side]={'product-lines':lines,'product-files':held,'tool-places':places,packages:packages.size,
      'unpacked-bytes':unpacked}
  }
  return counts
}

const countSeries=counts=>Object.entries(counts).flatMap(([side,all])=>Object.entries(all).map(([measure,value])=>({
  measure,unit:measure==='unpacked-bytes'?'bytes':'count',side,case:'none',clock:'real',attempts:1,discarded:0,
  samples:[value],conditions:{store:'small',stateBytes:0,flush:'none'}})))

// THE ASKING. Contract Z says who asks each side, and by which route.
const requesters=name=>name==='draft-edit-no-review'?['app','portal']:['app','portal','agent']
const owners=name=>name.startsWith('draft-edit')?['portal']:['app','portal']
const routes=name=>name.startsWith('greeting')?['direct-chat','agent-route']:['agent-route']

function sound(value,form,what){
  const found=problems(value,form)
  if(found.length) throw new Error(what+': '+found.map(p=>p.at+' '+p.problem).join(', '))
  return value
}

async function ask(side,made,which,requester,route){
  const got=sound(await side(made,{requester,route,clock:'scripted'}),'OUTCOME',`${which} ${made.name} ${requester}`)
  if(got.side!==which || got.case!==made.name || got.requester!==requester || got.route!==route)
    throw new Error(`${which} ${made.name} ${requester} answered with another side, case, requester or route`)
  return got
}

function sameHashes(made,outcomes,held){
  for(const got of outcomes){
    if(got.fixtureSha!==made.fixtureSha) throw new Error(`${made.name}: fixtureSha differs`)
    for(const field of ['scriptSha','executorSha']){
      held[field]??=got[field]
      if(got[field]!==held[field]) throw new Error(`${made.name}: ${field} differs`)
    }
  }
}

// THE FIGURES OF AN OUTCOME. The four that are measures take the measure's name.
const FIGURES={
  'modelCalls.luma':o=>o.modelCalls.luma,'modelCalls.provider':o=>o.modelCalls.provider,
  'modelCalls.retry':o=>o.modelCalls.retry,'modelCalls.background':o=>o.modelCalls.background,
  reads:o=>o.reads,probes:o=>o.probes,launches:o=>o.launches,cards:o=>o.cards,
  'assembled-bytes':o=>o.input.assembledBytes,'input.transportBytes':o=>o.input.transportBytes,
  'estimated-input':o=>o.input.estimatedInput,'writes.appends':o=>o.writes.appends,
  'writes.flushes':o=>o.writes.flushes,'write-bytes':o=>o.writes.bytes,'run-bytes':o=>o.runBytes}
const OF_OUTCOMES=['assembled-bytes','estimated-input','run-bytes','write-bytes']
const PRESS=['writes.appends','writes.flushes','write-bytes']

// The name of an expected difference, or null. Such a figure is never marked worse.
function expectedName(figure,engine,today){
  if(engine.case.startsWith('machine-run') && figure.startsWith('modelCalls.')
    && FIGURES[figure](engine)<FIGURES[figure](today)) return 'planner-calls'
  if(engine.requester==='agent' && engine.cards>0){
    if(figure==='cards') return 'agent-card'
    if(PRESS.includes(figure)) return 'agent-press-writes'
  }
  return null
}

function besideOutcomes(made,engine,today,worse,expected){
  const name=made.name
  if(name.startsWith('lost-')) expected.push({name:'repeated-answers',case:name})
  for(const mine of engine){
    // the same owner surface, else the portal's
    const surface=today.some(o=>o.requester===mine.requester)?mine.requester:'portal'
    for(const theirs of today.filter(o=>o.requester===surface)){
      if(name.startsWith('diagram-read') && mine.evidence?.sha!==theirs.evidence?.sha
        && !expected.some(row=>row.name==='diagram-text' && row.case===name))
        expected.push({name:'diagram-text',case:name})
      // an incomplete run of today is a result of its own and no baseline for a figure
      if(!theirs.completed) continue
      for(const [figure,of] of Object.entries(FIGURES)){
        const a=of(theirs),b=of(mine)
        if(a==='unknown' || b==='unknown' || a===b) continue
        const difference=expectedName(figure,mine,theirs)
        const full=`${name}:${mine.requester}:${theirs.route}:${figure}`
        if(difference) expected.push({name:difference,case:name,figure:full,today:a,engine:b})
        else if(b>a) worse.push({figure:full,today:a,engine:b})
      }
    }
  }
}

function sameReceipts(name,engine,failures){
  const sorted=o=>[...o.receipts].sort((a,b)=>a.action<b.action?-1:a.action>b.action?1:0)
  const first=sorted(engine[0])
  for(const other of engine.slice(1)){
    const theirs=sorted(other)
    const differs=first.length!==theirs.length?['receipts']
      :[...new Set(first.flatMap((receipt,i)=>sixFacts(receipt,theirs[i])))]
    if(differs.length) failures.push({check:'receipts-differ',case:name,requester:other.requester,differs})
  }
}

// The gate on one outcome of the engine, and what one of today has to say where it did not complete. A fault row
// gets what a case gets.
function gateEngine(got,failures,fault){
  const where={...fault&&{fault},case:got.case,requester:got.requester}
  for(const field of ['duplicates','wrongTargets'])
    if(got[field]!==0) failures.push({check:field,...where,value:got[field]})
  if(!got.completed) failures.push({check:'incomplete',...where})
}
function limitNamed(got){
  if(!got.completed && (got.endedBy!=='simulator' || got.limitMs!==limits.dispatch.wallMs))
    throw new Error(`today ${got.case}: an incomplete run names the simulator and its limit`)
}

// THE SERIES. The statistics that each measure is compared by. One that asks for a p95 is refused below 40 values.
const STATS={'luma-added-ms':['p50','p95'],'resume-ms':['p95'],'cold-start-ms':['p50','max']}
const statsOf=measure=>STATS[measure]||['p50']

// The attempts that Contract Z asks of each series, the discarded ones being outside them.
const LEAST={'cold-start-ms':10,'resume-ms':40,'luma-added-ms':40}
function enough(figures,failures){
  for(const s of figures){
    const attempts=Math.min(s.attempts,s.samples.length)
    if(attempts<(LEAST[s.measure]??0)) failures.push({check:'few-attempts',measure:s.measure,side:s.side,
      case:s.case,store:s.conditions.store,attempts})
  }
}

// One row for each measure, case and store. Passes stand side by side: none is pooled and none picked, and the engine is
// worse where any of its values is above any of today's.
function besideSeries(summaries,worse,failures){
  const keyOf=s=>`${s.measure}:${s.case}:${s.store}`
  for(const key of new Set(summaries.map(keyOf))){
    const [measure,name,store]=key.split(':')
    const of=side=>summaries.filter(s=>s.side===side && keyOf(s)===key)
    for(const stat of statsOf(measure)){
      for(const s of [...of('engine'),...of('today')])
        if(stat==='p95' && s.p95===null) failures.push({check:'p95-refused',measure,case:name,store,side:s.side,n:s.n})
      const values=side=>of(side).map(s=>s[stat]).filter(value=>value!==null)
      const today=values('today'),engine=values('engine')
      if(today.length && engine.length && Math.max(...engine)>Math.min(...today))
        worse.push({figure:`${key}:${stat}`,today,engine})
    }
  }
}

// Why the outcomes of one side of a case could not give a time, or null where they could: each run completed and none
// has a row {what:'ms'} in not.
function noTime(outcomes,name,side){
  const seen=outcomes.filter(o=>o.case===name && o.side===side)
  if(!seen.length) return 'The side was not asked.'
  const row=seen.flatMap(o=>o.not).find(entry=>entry.what==='ms')
  return row?.why??(seen.every(o=>o.completed)?null:'The run did not complete.')
}
const hasTime=(figures,side,name)=>figures.some(s=>s.measure==='luma-added-ms' && s.side===side && s.case===name
  && s.samples.length)
// Every case that has no number of luma-added-ms from a side, with the reason. Such a case is not judged.
function untimedOf(cases,outcomes,figures){
  return cases.map(({name})=>{
    const without=['engine','today'].filter(side=>!hasTime(figures,side,name))
    return {case:name,without,why:Object.fromEntries(without.map(side=>
      [side,noTime(outcomes,name,side)??'No time was given.']))}
  }).filter(row=>row.without.length)
}

// Every measure is there for each side, or listed. What today cannot see is listed. Anything else absent fails.
function presence(cases,outcomes,figures,missing,failures){
  const has=(measure,side,name)=>figures.some(s=>s.measure===measure && s.side===side && s.samples.length
    && (name===undefined || s.case===name))
  for(const measure of MEASURES){
    if(OF_OUTCOMES.includes(measure)){
      for(const side of ['engine','today']){
        const seen=outcomes.filter(o=>o.side===side)
        if(!seen.length || has(measure,side) || seen.some(o=>FIGURES[measure](o)!=='unknown')) continue
        if(side==='today') missing.push({what:'today:'+measure,need:'no-path-today'})
        else failures.push({check:'absent',measure,side})
      }
    } else if(measure==='luma-added-ms'){
      for(const made of cases) for(const side of ['engine','today']){
        if(!noTime(outcomes,made.name,side) && !has(measure,side,made.name))
          failures.push({check:'absent',measure,side,case:made.name})
      }
    } else for(const side of ['engine','today'])
      if(!has(measure,side)) failures.push({check:'absent',measure,side})
  }
}

const NEVER_MISSING=[...MEASURES,'completion','wrong-targets','duplicates']
const ALWAYS_MISSING=[{what:'answer-quality',need:'paid-call'},{what:'provider-tokens',need:'paid-call'},
  {what:'windows-flush',need:'windows-machine'},{what:'the cost of opening a saved key',need:'real-provider'}]

// What a person reads beside the record: the maintenance counts with how their lists were made, and the openings of a
// saved key. Those are no field (decision 22): a key is opened once for each call to a provider, so they are derived,
// and nothing is marked worse by them.
function table(record,untimed){
  const of=(measure,side)=>record.figures.find(s=>s.measure===measure && s.side===side)?.samples[0]??'absent'
  const openings=({modelCalls:{luma,retry,background}})=>
    [luma,retry,background].includes('unknown')?'unknown':luma+retry+background
  return ['maintenance | today | engine',
    ...['product-lines','product-files','tool-places','packages','unpacked-bytes']
      .map(measure=>`${measure} | ${of(measure,'today')} | ${of(measure,'engine')}`),
    'Both lists of paths are the modules that the five cases load, named by hand.',
    'openings of a saved key, derived: one for each call of luma, retry and background',
    ...record.outcomes.map(o=>`${o.case} | ${o.side} | ${o.requester} | ${o.route} | ${openings(o)}`),
    ...untimed.map(row=>`luma-added-ms not judged | ${row.case} | ${row.without.map(side=>`${side}: ${row.why[side]}`).join(', ')}`)].join('\n')
}

// cases: [CASE]. sides: {engine, today}, each side(case, options) of Contract Z. series: [SERIES] of the timed runner.
// counted: the maintenance counts, taken from the tree where not given. causes: {figure or 'case:field': text}.
// print takes the table that a person reads. Answers {record, gate:{passed, failures}, expected, summaries, untimed}. Unequal hashes and a malformed value throw.
export async function compare({cases,sides,series=[],counted,causes={},print=console.log,build,machine,runtime,run,faults=[],
  ownerUnderLoad=null,missing=[]}){
  for(const row of missing)
    if(NEVER_MISSING.includes(row.what)) throw new Error(row.what+' can be taken on this Mac and is never missing')
  const failures=[],expected=[],worse=[],outcomes=[],hashes=new Map()
  const fixtureSha=cases[0].fixtureSha
  for(const made of cases){
    if(made.fixtureSha!==fixtureSha) throw new Error(`${made.name}: fixtureSha differs`)
    const engine=[],today=[]
    for(const requester of requesters(made.name))
      engine.push(await ask(sides.engine,made,'engine',requester,'engine'))
    if(made.today.possible.length) for(const requester of owners(made.name)) for(const route of routes(made.name))
      today.push(await ask(sides.today,made,'today',requester,route))
    hashes.set(made.name,{})
    sameHashes(made,[...engine,...today],hashes.get(made.name))
    for(const got of engine) gateEngine(got,failures)
    today.forEach(limitNamed)
    sameReceipts(made.name,engine,failures)
    besideOutcomes(made,engine,today,worse,expected)
    outcomes.push(...engine,...today)
  }

  faults.forEach((row,i)=>{
    sound(row,'FAULT ROW',`faults ${i}`)
    const theirs=row.today.outcome
    if(row.engine.side!=='engine' || (theirs && theirs.side!=='today'))
      throw new Error(`faults ${i}: an outcome stands on another side than its slot`)
    const both=[row.engine,...theirs?[theirs]:[]]
    // a fault's case need not be among the cases compared here
    const known=hashes.get(row.engine.case)??{}
    sameHashes({name:row.engine.case,fixtureSha},both,known)
    gateEngine(row.engine,failures,row.fault)
    if(theirs) limitNamed(theirs)
  })
  for(const fault of FAULTS){
    const rows=faults.filter(row=>row.fault===fault).length
    if(rows!==1) failures.push({check:'fault-row',fault,rows})
  }

  const figures=[...series,...countSeries(counted??await maintenance())]
  figures.forEach((figure,i)=>sound(figure,'SERIES',`series ${i}`))
  // an empty series of a side that could give no time asks for no attempts and no p95
  const owed=s=>s.measure!=='luma-added-ms' || s.samples.length>0 || !noTime(outcomes,s.case,s.side)
  enough(figures.filter(owed),failures)
  const summaries=figures.map(s=>({measure:s.measure,side:s.side,case:s.case,store:s.conditions.store,
    ...rank(s.samples)}))
  besideSeries(summaries.filter((summary,i)=>owed(figures[i])),worse,failures)
  const untimed=untimedOf(cases,outcomes,figures)

  const listed=[...outcomes.some(o=>o.side==='today')?[{what:'agent',need:'no-path-today'}]:[],
    ...ALWAYS_MISSING,...missing]
  presence(cases,outcomes,figures,listed,failures)

  for(const row of worse){
    const [name,...rest]=row.figure.split(':')
    row.cause=causes[row.figure]??causes[name+':'+rest.at(-1)]??''
    if(!row.cause) failures.push({check:'no-cause',figure:row.figure})
  }
  const record=sound({version:1,build,machine,runtime,run,fixtureSha,outcomes,faults,figures,ownerUnderLoad,
    missing:listed,worse},'RECORD','record')
  print(table(record,untimed))
  return {record,gate:{passed:!failures.length,failures},expected,summaries,untimed}
}

// Writes the record where the caller says. A worse figure without its cause is not reported, so it is not written.
export async function writeRecord(file,record){
  sound(record,'RECORD','record')
  const bare=record.worse.filter(row=>!row.cause).map(row=>row.figure)
  if(bare.length) throw new Error('A worse figure needs a cause: '+bare.join(', '))
  await mkdir(dirname(file),{recursive:true})
  await writeFile(file,JSON.stringify(record,null,1)+'\n')
}

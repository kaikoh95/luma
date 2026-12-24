// The list baseline's record and its rules, with a made-up measurement in place of the browser.
// The browser's own part is the smoke: tests/products/list-baseline.js --smoke --checkout <checkout>.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {check,heldItems,run,takeList} from './products/list-baseline.js'

const lists=['notes','chats','clipboard','usage'],surfaces=['portal-web','desktop-web']
const phases=['cold-open','warm-scroll','search','append']
const measures=['mountedRows','fetchedItems','bytes','longTasks','longTaskMs','inputToPaintMs','loadingTransitions']

const sample=n=>Object.fromEntries(measures.map((name,i)=>[name,n+i]))
// What the list of each surface holds after the seeding. Today's desktop page keeps the newest 35 chats alone.
const holds=(surface,size)=>size==='small'?{notes:12,chats:3,clips:60,sessions:3}:
  {notes:629,chats:surface==='desktop-web'?35:80,clips:300,sessions:160}
// What one surface at one fixture size gives back. Chats and Usage have no append of their own.
const measured=({surface,size})=>({browser:'160.0.8195.19',fixture:holds(surface,size),
  frames:Array.from({length:40},(_,i)=>i<36?16:50),
  lists:Object.fromEntries(lists.map(list=>[list,Object.fromEntries(phases.map(phase=>
    [phase,phase==='append' && (list==='chats' || list==='usage')?null:[sample(1),sample(9),sample(5)]]))]))})

// A checkout of its own: an empty repository with one commit.
function checkout(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-list-baseline-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8',timeout:10000,
    env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null'}}).trim()
  git('init','-q')
  writeFileSync(join(dir,'a.txt'),'a\n')
  git('add','a.txt')
  git('-c','user.name=Test','-c','user.email=test@example.test','commit','-q','-m','one')
  return {dir,git,commit:git('rev-parse','HEAD'),out:join(dir,'..',dir.split('/').at(-1)+'.json')}
}
const written=(t,path)=>t.after(()=>rmSync(path,{force:true}))

test('the smoke gives a record for each of 4 lists on 2 surfaces at cold open, warm scroll, search and append, with mounted rows, fetched items and bytes, long tasks, input to paint and loading transitions, p50 and p95',async t=>{
  const {dir,out}=checkout(t),asked=[]
  written(t,out)
  const record=await run({checkout:dir,smoke:true,out,open:async options=>{
    asked.push(options.surface+' '+options.size)
    return measured(options)
  }})
  assert.deepEqual(asked.toSorted(),['desktop-web small','portal-web small'])
  const keys=surfaces.flatMap(surface=>lists.flatMap(list=>phases.map(phase=>surface+' '+list+' '+phase)))
  assert.deepEqual(record.rows.map(row=>row.surface+' '+row.list+' '+row.phase).toSorted(),keys.toSorted())
  for(const row of record.rows){
    if(row.phase==='append' && (row.list==='chats' || row.list==='usage')){
      assert.equal(row.small,'none','a list with no append says none and gives no number')
      continue
    }
    assert.equal(row.small.samples,3)
    // Three samples rank a p50 and no p95, which needs 40.
    assert.deepEqual(row.small.mountedRows,{p50:5,p95:null})
    assert.deepEqual(Object.keys(row.small).toSorted(),['runs','samples',...measures].toSorted())
    assert.equal(row.large,undefined)
  }
  assert.equal(existsSync(out),false,'a smoke writes no record file')
})

test('the record holds listed fields only: the check refuses an unknown field, a text of an item and a path of a home folder',async t=>{
  const {dir,out}=checkout(t)
  written(t,out)
  const good=await run({checkout:dir,smoke:true,out,open:async options=>measured(options)})
  assert.deepEqual(check(good),[])
  const refused=change=>{
    const record=structuredClone(good)
    change(record)
    const problems=check(record)
    assert.notEqual(problems.length,0)
    return problems.join('\n')
  }
  const secret='Buy oat milk before the review'
  for(const change of [
    record=>record.note=secret,
    record=>record.machine.host='x',
    record=>record.rows[0].title=secret,
    record=>record.rows[0].small.query=secret,
    record=>record.rows[0].small.bytes.text=secret,
    record=>record.rows[0].list=secret,
    record=>record.machine.chip=secret,
    record=>record.build.commit=secret,
    record=>record.fixture.small['portal-web'].notes=secret,
    record=>record.runtime.browser=secret,
    record=>record.rows[0].small.bytes.p50=secret,
    record=>record.machine.os=join(homedir(),'notes'),
    record=>record.runtime.node='/Users/someone/node',
    record=>record.rows[0].small.fetchedItems='/home/someone/items',
    record=>delete record.rows[0].small.longTasks,
    record=>record.rows.pop(),
    record=>delete record.idleFrameMs.small['desktop-web'],
    record=>record.idleFrameMs.small['portal-web'].samples=39,
    record=>delete record.rows[0].small.runs
  ]) assert.doesNotMatch(refused(change),/oat milk|someone/,'a refusal names the place and never the value')
})

test('without --smoke it writes tests/products/results/lists.json, names chip, memory, OS version, commit and fixture size, and refuses a checkout with changes',async t=>{
  const {dir,out,commit}=checkout(t),asked=[]
  written(t,out)
  const open=async options=>{
    asked.push(options.surface+' '+options.size)
    return measured(options)
  }
  await run({checkout:dir,out,open})
  assert.deepEqual(asked.toSorted(),['desktop-web large','desktop-web small','portal-web large','portal-web small'])
  const record=JSON.parse(readFileSync(out,'utf8'))
  assert.match(record.machine.chip,/^Apple M/)
  assert.ok(record.machine.memoryGB>0)
  assert.match(record.machine.os,/^macOS \d/)
  assert.deepEqual(record.build,{commit,clean:true})
  assert.deepEqual(record.fixture.large,{'portal-web':holds('portal-web','large'),'desktop-web':holds('desktop-web','large')})
  assert.equal(record.rows.length,32)
  assert.equal(record.rows[0].large.samples,3)
  const source=readFileSync(new URL('./products/list-baseline.js',import.meta.url),'utf8')
  assert.match(source,/new URL\('\.\/results\/lists\.json',import\.meta\.url\)/)

  rmSync(out)
  writeFileSync(join(dir,'b.txt'),'b\n')
  await assert.rejects(run({checkout:dir,out,open}),/checkout has changes/)
  assert.equal(existsSync(out),false)
})

test('git status of the measured checkout is the same before and after',async t=>{
  const {dir,git,out}=checkout(t)
  written(t,out)
  const status=()=>git('status','--porcelain')
  const before=status()
  await run({checkout:dir,smoke:true,out,open:async options=>measured(options)})
  assert.equal(status(),before)
  await assert.rejects(run({checkout:dir,smoke:true,out,open:async options=>{
    writeFileSync(join(dir,'left-behind'),'')
    return measured(options)
  }}),/git status of the measured checkout changed/)
})

test('the fixture size is what the coordinator and the page hold, also the notes and clips that were not handed in',async()=>{
  const clips=n=>Array.from({length:n},(_,i)=>({id:'clip-'+i})),asked=[]
  const api=async(path,body)=>{
    asked.push(body?.before??path)
    if(path==='/v1/state') return {notes:Array(629).fill({}),clips:clips(50),clipCursor:'first'}
    return body.before==='first'?{clips:clips(50),clipCursor:'second'}:{clips:clips(7)}
  }
  assert.deepEqual(await heldItems(api,{chats:35,sessions:160}),{notes:629,chats:35,clips:107,sessions:160})
  assert.deepEqual(asked,['/v1/state','first','second'])
})

test('a recorded run takes 40 runs and a smoke 3, warm scroll never more than 5, and the record says how many stood behind each figure',async t=>{
  const {dir,out}=checkout(t),asked=[]
  written(t,out)
  const open=async options=>{
    asked.push(options.runs)
    return measured(options)
  }
  for(const [options,runs] of [[{},40],[{smoke:true},3],[{runs:2},2]]){
    asked.length=0
    const record=await run({checkout:dir,out,open,...options})
    rmSync(out,{force:true})
    assert.deepEqual([...new Set(asked)],[runs])
    for(const row of record.rows) if(row.small!=='none')
      assert.equal(row.small.runs,row.phase==='warm-scroll'?Math.min(runs,5):runs)
  }
})

test('the record holds the time between two frames of the idle page for each surface and size, p50 and p95',async t=>{
  const {dir,out}=checkout(t)
  written(t,out)
  const record=await run({checkout:dir,out,open:async options=>measured(options)})
  for(const size of ['small','large']) for(const surface of surfaces)
    assert.deepEqual(record.idleFrameMs[size][surface],{samples:40,p50:16,p95:50})
})

test('a list that met a 429 is thrown away and taken once more, whole, after 61 s. A second 429 in the same list ends the run with nothing written',async t=>{
  // Each take says how many refusals come while it runs, and whether it then fails of its own.
  function list(...takes){
    const seen={taken:0,waited:[],lines:[],refused:0}
    const options={list:'portal-web clipboard',refused:()=>seen.refused,
      wait:async ms=>seen.waited.push(ms),log:line=>seen.lines.push(line),
      take:async()=>{
        const {refusals=0,fails}=takes[seen.taken++]
        seen.refused+=refusals
        if(fails) throw Error(fails)
        return 'take '+seen.taken
      }}
    return {seen,options}
  }
  const clean=list({})
  assert.equal(await takeList(clean.options),'take 1')
  assert.deepEqual([clean.seen.waited,clean.seen.lines],[[],[]])

  // A 429 throws the take away, also where the list then never came.
  for(const first of [{refusals:1},{refusals:3,fails:'the rows did not change'}]){
    const again=list(first,{})
    assert.equal(await takeList(again.options),'take 2')
    assert.deepEqual(again.seen.waited,[61000])
    assert.equal(again.seen.lines.length,1)
    assert.match(again.seen.lines[0],/portal-web clipboard/)
  }
  // A failure with no 429 is not taken again.
  const broken=list({fails:'the rows did not change'})
  await assert.rejects(takeList(broken.options),/rows did not change/)
  assert.equal(broken.seen.taken,1)

  for(const second of [{refusals:1},{refusals:1,fails:'the rows did not change'}]){
    const twice=list({refusals:1},second)
    const {dir,out}=checkout(t)
    written(t,out)
    await assert.rejects(run({checkout:dir,out,open:async()=>takeList(twice.options)}),/429/)
    assert.equal(twice.seen.taken,2)
    assert.equal(existsSync(out),false)
  }
})

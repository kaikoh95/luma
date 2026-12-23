// The list baseline's record and its rules, with a made-up measurement in place of the browser.
// The browser's own part is the smoke: tests/products/list-baseline.js --smoke --checkout <checkout>.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {check,run} from './products/list-baseline.js'

const lists=['notes','chats','clipboard','usage'],surfaces=['portal-web','desktop-web']
const phases=['cold-open','warm-scroll','search','append']
const measures=['mountedRows','fetchedItems','bytes','longTasks','longTaskMs','inputToPaintMs','loadingTransitions']

const sample=n=>Object.fromEntries(measures.map((name,i)=>[name,n+i]))
// What one surface at one fixture size gives back. Chats and Usage have no append of their own.
const measured=({size})=>({browser:'160.0.8195.19',
  fixture:size==='small'?{notes:12,chats:3,clips:12,sessions:3}:{notes:617,chats:80,clips:120,sessions:160},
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
    assert.deepEqual(Object.keys(row.small).toSorted(),['samples',...measures].toSorted())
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
    record=>record.fixture.small.notes=secret,
    record=>record.runtime.browser=secret,
    record=>record.rows[0].small.bytes.p50=secret,
    record=>record.machine.os=join(homedir(),'notes'),
    record=>record.runtime.node='/Users/someone/node',
    record=>record.rows[0].small.fetchedItems='/home/someone/items',
    record=>delete record.rows[0].small.longTasks,
    record=>record.rows.pop()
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
  assert.deepEqual(record.fixture.large,{notes:617,chats:80,clips:120,sessions:160})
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

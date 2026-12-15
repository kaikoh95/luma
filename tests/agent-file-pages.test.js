import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {agentTools} from '../hub/agent-tools.js'

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-file-pages-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const tools=agentTools(dir),owner={self:'mac',chatId:randomUUID()}
  const run=(id,input,options)=>tools.run(owner,id,input,options)
  const save=(name,text)=>run('files.write',{name,text})
  return {tools,owner,run,save}
}

async function pages(run,id,input,budget,expected){
  const key=id==='files.list'?'files':'matches',rows=[]
  let next,count=0
  do{
    const {text,detail}=await run(id,next===undefined?input:{...input,offset:next},{budget})
    assert.ok(text.length<=budget && text.isWellFormed())
    const page=JSON.parse(text)
    assert.equal(page.offset,rows.length)
    assert.equal(page.total,expected.length)
    assert.ok(page[key].length>0)
    rows.push(...page[key])
    assert.equal(detail,(page.offset+1)+'–'+rows.length+' of '+expected.length)
    next=page.nextOffset
    assert.equal(next,rows.length<expected.length?rows.length:undefined)
    count++
  }while(next!==undefined)
  assert.deepEqual(rows,expected)
  return count
}

test('both model budgets exhaust file metadata in stable order while direct lists stay arrays',async t=>{
  const {tools,owner,run,save}=fixture(t)
  for(let i=15;i>=0;i--) await save('report '+i+' '+'x'.repeat(75)+'.md','🌱 '+i)
  const expected=await tools.files(owner)
  for(const options of [undefined,{budget:4096}]){
    assert.deepEqual(JSON.parse((await run('files.list',{},options)).text),expected)
    await assert.rejects(run('files.list',{offset:0},options),{status:400})
  }
  assert.ok(await pages(run,'files.list',{},1250,expected)>1)
  assert.equal(await pages(run,'files.list',{},5200,expected),1)
  for(const id of ['files.list','files.search']) assert.match(tools.catalog.find(t=>t.id===id).description,/offset\?.*nextOffset/)
})

test('search pages count matching lines once across mixed line endings and files, including a final unterminated line',async t=>{
  const {run,save}=fixture(t),expected=[]
  for(const name of ['a.md','b.txt']){
    const lines=['','ignore']
    for(let i=0;i<30;i++){
      const snippet='Found '+i+' found '+'"\\🌱'.repeat(28)
      lines.push(snippet)
      expected.push({name,line:lines.length,snippet})
      if(i%3===0) lines.push('')
    }
    await save(name,lines.map((line,i)=>(i?['\r','\r\n','\n'][i%3]:'')+line).join(''))
  }
  const input={query:'FOUND'}
  const legacy=JSON.parse((await run('files.search',input)).text)
  assert.ok(legacy.length>0 && legacy.length<=20)
  assert.deepEqual(legacy,expected.slice(0,legacy.length))
  for(const budget of [1250,5200]){
    assert.ok(await pages(run,'files.search',input,budget,expected)>1)
    await pages(run,'files.search',{...input,name:'b.txt'},budget,expected.slice(30))
  }
})

test('search uses literal Unicode matches in original text, preserving full queries and both snippet boundaries',async t=>{
  const {run,save}=fixture(t)
  const literal='[a|b].*?({^$})/\\+',x128='a'.repeat(128)
  const line='İ'.repeat(250)+'🍐'+'a'.repeat(19)+literal+'b'.repeat(139-literal.length)+'🍐'
  await save('a.txt',line+'\n'+'İ'.repeat(230)+x128+'\n'+'unrelated')
  for(const [query,wanted] of [[literal.toUpperCase(),literal],[x128,x128]]){
    const page=JSON.parse((await run('files.search',{query},{budget:1250})).text)
    assert.equal(page.total,1)
    const [{snippet}]=page.matches
    assert.ok(snippet.includes(wanted) && snippet.isWellFormed() && snippet.length<=160)
    assert.doesNotMatch(snippet,/�/)
  }
})

test('large line counts support late pages, reject stale offsets and validate arguments before scanning',async t=>{
  const {run,save}=fixture(t)
  await save('a.md','x\n'.repeat(32768))
  const last=await run('files.search',{query:'x',offset:32767},{budget:1250})
  assert.deepEqual(JSON.parse(last.text),{offset:32767,total:32768,matches:[{name:'a.md',line:32768,snippet:'x'}]})
  for(const [id,input,total] of [['files.list',{},1],['files.search',{query:'x'},32768]]){
    for(const offset of [null,'0',-1,0.5,total,total+1])
      await assert.rejects(run(id,{...input,offset},{budget:1250}),{status:400})
    await assert.rejects(run(id,{...input,budget:5200},{budget:1250}),{status:400})
    await assert.rejects(run(id,{...input,offset:0}),{status:400})
  }
})

test('only filtered text from the current sender and chat is visible on model pages',async t=>{
  const {tools,owner,run,save}=fixture(t)
  await save('a.md','password: private-marker')
  const options={budget:1250}
  for(const other of [{...owner,self:randomUUID()},{...owner,chatId:randomUUID()}])
    await tools.run(other,'files.write',{name:'other.md',text:'private-marker'})
  const list=JSON.parse((await run('files.list',{},options)).text)
  assert.deepEqual(list.files.map(f=>f.name),['a.md'])
  const none=await run('files.search',{query:'private-marker'},options)
  assert.equal(none.detail,'No matches')
  assert.deepEqual(JSON.parse(none.text),{matches:[],offset:0,total:0})
  const visible=JSON.parse((await run('files.search',{query:'password'},options)).text)
  assert.equal(visible.matches[0].snippet,'password: [redacted]')
  await assert.rejects(run('files.search',{query:'private-marker',name:'other.md'},options),{status:404})
})

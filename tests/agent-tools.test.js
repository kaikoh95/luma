import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,randomUUID} from 'node:crypto'
import {copyFileSync,existsSync,linkSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,
  rmSync,statSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {agentTools} from '../hub/agent-tools.js'

const sha=text=>createHash('sha256').update(text).digest('hex')
const one={self:'mac',chatId:randomUUID()},other={...one,self:randomUUID()},next={...one,chatId:randomUUID()}
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-tools-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const root=join(dir,'agent-workspaces'),tools=agentTools(dir)
  const run=(id,input={},options)=>tools.run(one,id,input,options)
  const save=(name,text)=>run('files.write',{name,text})
  const path=()=>join(root,readdirSync(root)[0])
  return {dir,root,tools,run,save,path}
}
const error=status=>e=>{
  assert.equal(e.status,status)
  assert.doesNotMatch(e.message,/do-not-display|luma-tools-|\/Users\/|\.tmp\b|\.workspace\b/)
  return true
}

test('catalog is explicit and closed, and unsupported operations or identities never create workspaces',async t=>{
  const {tools,root,run}=fixture(t)
  assert.deepEqual(tools.catalog.map(r=>r.id),['files.list','files.write','files.edit','files.read','files.search','files.verify','math.calculate','data.query'])
  assert.ok(tools.catalog.every(r=>r.name && r.description.includes('{') && Object.keys(r).length===3))
  for(const arg of [null,[],1,'text',{path:'other'},JSON.parse('{"__proto__":{}}')])
    await assert.rejects(run('files.list',arg),error(400))
  for(const scope of [null,{}, {...one,self:'../bad'}, {...one,chatId:'../other'}, {...one,self:''}])
    await assert.rejects(tools.run(scope,'files.list',{}),error(400))
  for(const id of ['unsupported','files.remove','toString','constructor'])
    await assert.rejects(run(id),error(400))
  assert.deepEqual(await tools.files(one),[])
  assert.equal(existsSync(root),false)
})

test('UTF-8 metadata, paging, literal search, creation, digest-checked replacement and unique edits',async t=>{
  const {tools,run,save}=fixture(t)
  const name='Notes 你好.md',text='Hi 🌱\nA literal .* here\nhello\nHello'
  const {artifact}=await save(name,text)
  assert.deepEqual(artifact,{name,size:Buffer.byteLength(text),sha256:sha(text)})
  assert.deepEqual(await tools.files(one),[artifact])
  assert.deepEqual(JSON.parse((await run('files.list')).text),[artifact])
  assert.equal((await run('files.read',{name,offset:3,limit:2})).text,'🌱')
  await assert.rejects(run('files.read',{name,offset:4}),error(400))
  await assert.rejects(run('files.read',{name,limit:4097}),error(400))
  assert.deepEqual(JSON.parse((await run('files.search',{query:'.*'})).text),[{name,line:2,snippet:'A literal .* here'}])
  assert.equal(JSON.parse((await run('files.search',{query:'HELLO',name})).text).length,2)
  await assert.rejects(save(name,'new'),error(409))
  for(const find of ['does not exist','ello'])
    await assert.rejects(run('files.edit',{name,find,replace:'new'}),error(409))
  const edit=await run('files.edit',{name,find:'Hi',replace:'$&',sha256:artifact.sha256})
  assert.equal(await tools.read(one,name),'$&'+text.slice(2))
  await assert.rejects(run('files.verify',{name,sha256:artifact.sha256}),error(409))
  await assert.rejects(run('files.edit',{name,find:'Hello',replace:'bye',sha256:artifact.sha256}),error(409))
  await assert.rejects(run('files.write',{name,text,sha256:artifact.sha256}),error(409))
  const latest=await run('files.write',{name,text:'Done',sha256:edit.artifact.sha256})
  assert.deepEqual((await run('files.verify',{name,sha256:sha('Done')})).artifact,latest.artifact)
  assert.equal(await tools.read(one,name),'Done')
})

test('same filenames stay private per sender and chat across restarts and forget',async t=>{
  const {tools,dir,root}=fixture(t)
  const name='plan.txt'
  for(const [i,ctx] of [one,other,next].entries()) await tools.run(ctx,'files.write',{name,text:'version '+i})
  const restored=agentTools(dir)
  for(const [i,ctx] of [one,other,next].entries()) assert.equal(await restored.read(ctx,name),'version '+i)
  const paths=readdirSync(root)
  assert.equal(paths.length,3)
  assert.ok(paths.every(p=>!p.includes(name) && !p.includes(one.chatId)))
  if(process.platform!=='win32'){
    assert.equal(statSync(root).mode&0o777,0o700)
    for(const p of paths) assert.equal(statSync(join(root,p)).mode&0o777,0o600)
  }
  await tools.forget(one)
  await restored.forget(one)
  await assert.rejects(restored.read(one,name),error(404))
  assert.equal(await tools.read(other,name),'version 1')
  assert.deepEqual(await tools.files(one),[])
  assert.deepEqual(JSON.parse((await tools.run(next,'files.search',{query:'version 1'})).text),[])
})

test('literal artifact names cannot traverse a directory or name a device or executable',async t=>{
  const {tools,save,dir,root}=fixture(t)
  for(const name of ['../do-not-display.txt','..\\one.txt','nested/file.txt','file:///x.txt','C:\\test.txt',
    join(dir,'target.txt'),'.config.json','one..two.md','a.%2f.txt','a:b.csv','NUL.txt','con.txt','a.txt ',
    'a.txt\u0000','a\u202e.md','test.js','a'.repeat(110)+'.txt','x.txt\n',null]){
    await assert.rejects(save(name,'x'),error(400))
    await assert.rejects(tools.read(one,name),error(400))
  }
  await assert.rejects(save('x.txt','\ud800'),error(400))
  await assert.rejects(save('x.txt','hello\u0000'),error(400))
  assert.ok(!existsSync(root))
})

test('a linked workspace directory or substituted record cannot be read, replaced or removed',async t=>{
  const {tools,save,dir,root,path}=fixture(t)
  const outside=join(dir,'other')
  mkdirSync(outside)
  symlinkSync(outside,root,process.platform==='win32'?'junction':'dir')
  await assert.rejects(save('a.txt','hello'),error(503))
  assert.deepEqual(readdirSync(outside),[])
  unlinkSync(root)
  await save('a.txt','hello')
  const file=path(),external=join(outside,'do-not-display.json')
  renameSync(file,external)
  const original=readFileSync(external)
  for(const link of process.platform==='win32'?[linkSync]:[linkSync,symlinkSync]){
    link(external,file)
    for(const operation of [tools.files(one),tools.read(one,'a.txt'),save('b.txt','bad'),tools.forget(one)])
      await assert.rejects(operation,error(503))
    assert.deepEqual(readFileSync(external),original)
    unlinkSync(file)
  }
  if(process.platform!=='win32'){
    renameSync(root,root+'-old')
    symlinkSync(outside,root)
    await assert.rejects(save('x.md','test'),error(503))
    assert.deepEqual(readFileSync(external),original)
  }
})

test('corrupt, oversized or copied records fail closed without exposing content',async t=>{
  const {tools,save,root,path}=fixture(t)
  await save('one.txt','do-not-display')
  const first=path()
  await tools.run(other,'files.write',{name:'a.md',text:'isolated'})
  const second=readdirSync(root).map(n=>join(root,n)).find(n=>n!==first)
  copyFileSync(first,second)
  await assert.rejects(tools.files(other),error(503))
  for(const invalid of ['not valid JSON','x'.repeat(600000)]){
    writeFileSync(second,invalid)
    await assert.rejects(tools.files(other),error(503))
  }
  assert.equal(await tools.read(one,'one.txt'),'do-not-display')
})

test('byte, file count, total size, preview and sender quotas are enforced before commit',async t=>{
  const {tools,run,save,dir}=fixture(t)
  const large='🌱'.repeat(16384)
  for(let i=0;i<4;i++) await save(i+'.txt',large)
  await assert.rejects(save('large.txt',large+'a'),error(413))
  await assert.rejects(save('extra.md','x'),error(413))
  assert.equal((await run('files.read',{name:'0.txt'})).text.length,4096)
  assert.equal(await agentTools(dir).read(one,'0.txt'),large)
  await tools.forget(one)
  for(let i=0;i<16;i++) await save(i+'.txt','abc\n'.repeat(100))
  assert.equal(JSON.parse((await run('files.search',{query:'a'})).text).length,20)
  await assert.rejects(save('extra.txt',''),error(413))
  assert.equal((await tools.files(one)).length,16)
  for(let i=1;i<64;i++) await tools.run({...one,chatId:randomUUID()},'files.write',{name:'a.txt',text:'x'})
  await assert.rejects(tools.run(next,'files.write',{name:'a.txt',text:'x'}),error(413))
  await tools.run(other,'files.write',{name:'a.txt',text:'other sender'})
  await tools.forget(one)
  await tools.run(next,'files.write',{name:'a.txt',text:'room again'})
})

test('cancellation, concurrent writes and forget cannot replay or partially commit',async t=>{
  const {tools,run,save,root}=fixture(t)
  const options={signal:AbortSignal.abort(new Error('do-not-display'))}
  await assert.rejects(run('math.calculate',{expression:'1'},options),error(409))
  await save('a.txt','first')
  const controller=new AbortController()
  const pending=run('files.edit',{name:'a.txt',find:'first',replace:'late'},{signal:controller.signal})
  await Promise.resolve()
  controller.abort(new Error('do-not-display'))
  await assert.rejects(pending,error(409))
  assert.equal(await tools.read(one,'a.txt'),'first')
  const same=await Promise.allSettled([save('b.txt','one'),save('b.txt','two')])
  assert.equal(same[0].status,'fulfilled')
  assert.equal(same[1].reason.status,409)
  assert.equal(await tools.read(one,'b.txt'),'one')
  await Promise.all([save('c.txt','one'),save('d.txt','two'),tools.forget(one)])
  assert.deepEqual(readdirSync(root),[])
})

test('recognized sensitive content is filtered before storage and search, including combined edits',async t=>{
  const {tools,save,run,path}=fixture(t)
  const name='report.md'
  const raw=['Bearer do-not-display','api_key=do-not-display','password: "do-not-display"',
    'Invite 0123-4567-89AB-CDEF-GHJK-MNPQ or 0123456789abcdefghjkmnpq',
    'Keep the ID 11111111-2222-3333-4444-555555555555',
    'luma://pair?code=do-not-display','-----BEGIN PRIVATE KEY-----\ndo-not-display\n-----END PRIVATE KEY-----'].join('\n')
  const {artifact}=await save(name,raw)
  const filtered=await tools.read(one,name)
  assert.ok(filtered.includes('Invite [redacted] or [redacted]') && !filtered.includes('do-not-display'))
  assert.ok(filtered.includes('Keep the ID 11111111-2222-3333-4444-555555555555'))
  assert.equal(artifact.sha256,sha(filtered))
  await save('form.csv','name,password\nAnn,do-not-display\n')
  await save('form.json','[{"id":1,"access_token":"do-not-display"}]')
  await save('combine.txt','part=do-not-display')
  await run('files.edit',{name:'combine.txt',find:'part',replace:'secret'})
  assert.deepEqual(JSON.parse((await run('files.search',{query:'do-not-display'})).text),[])
  assert.ok(!readFileSync(path(),'utf8').includes('do-not-display'))
})

test('calculator supports precedence and right-associative powers, rejecting nonfinite or nonnumeric formulas',async t=>{
  const {run,root}=fixture(t)
  for(const [expression,result] of [['(12 + 8) * 0.25','5'],['2^3^2','512'],['-2^2','-4'],['2^-3','0.125'],['1.2e3 / 10 % 11','10']])
    assert.equal((await run('math.calculate',{expression})).text,result)
  for(const expression of ['',1,null,'1/0','2^99999','value + 1','1,2','2 2','(1+2','2**3','1+'.repeat(130)+'1'])
    await assert.rejects(run('math.calculate',{expression}),error(400))
  assert.ok(!existsSync(root))
})

test('CSV rows support quoted commas, newlines, escaped quotes, exact filters, numeric sorting and JSON output',async t=>{
  const {save,run,tools}=fixture(t)
  const name='work.csv'
  await save(name,'name,team,cost\r\n"First, ""draft""",A,2\r\n"Line\nbreak",A,10\r\nSkip,B,200\r\n')
  const options={name,where:{column:'team',equals:'A'},sort:'cost',descending:true,select:['name','cost']}
  const expected=[{name:'Line\nbreak',cost:'10'},{name:'First, "draft"',cost:'2'}]
  assert.deepEqual(JSON.parse((await run('data.query',options)).text),expected)
  assert.deepEqual(JSON.parse((await run('data.query',{...options,limit:1})).text),expected.slice(0,1))
  const saved=await run('data.query',{...options,saveAs:'out.json'})
  assert.equal(saved.artifact.sha256,sha(JSON.stringify(expected)))
  assert.deepEqual(JSON.parse(await tools.read(one,'out.json')),expected)
  await assert.rejects(run('data.query',{...options,saveAs:'out.json'}),error(409))
  for(const [aggregate,value] of [['sum',12],['mean',6],['min',2],['max',10],['count',2]]){
    const report=await run('data.query',{name:'out.json',aggregate,...aggregate==='count'?{}:{column:'cost'}})
    assert.deepEqual(JSON.parse(report.text),[{[aggregate]:value}])
  }
})

test('query projection rejects ambiguous input, nested records and unsupported fields and escapes spreadsheet formulas',async t=>{
  const {save,run,tools}=fixture(t)
  const name='rows.json'
  await save(name,JSON.stringify([{item:'=1+1',n:10},{item:'x,y',n:-3}]))
  await run('data.query',{name,select:['item','n'],saveAs:'safe.csv'})
  assert.equal(await tools.read(one,'safe.csv'),"item,n\n'=1+1,10\n\"x,y\",-3\n")
  for(const fields of [{sort:'missing'},{where:{column:'n',greater:1}},{select:['n','n']},{aggregate:'sum',column:'item'},
    {limit:-1},{limit:1.5},{aggregate:'count',select:['n']},{saveAs:'x.txt'},{expression:'value'}])
    await assert.rejects(run('data.query',{name,...fields}),error(400))
  for(const [i,raw] of ['[]','[{"a":{}}]','[{"a":1},{"b":2}]','[{"__proto__":"bad"}]','invalid'].entries()){
    const file=i+'.json'
    await save(file,raw)
    if(!i) assert.equal((await run('data.query',{name:file})).text,'[]')
    else await assert.rejects(run('data.query',{name:file}),error(400))
  }
  for(const [i,raw] of ['x,x\na,b','x,y\n1','header\n"unterminated','header\n"quoted"extra'].entries()){
    const file=i+'.csv'
    await save(file,raw)
    await assert.rejects(run('data.query',{name:file}),error(400))
  }
})

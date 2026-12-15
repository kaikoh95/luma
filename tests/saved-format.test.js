import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {agentTools,safeArtifactName,validateSavedFormat} from '../hub/agent-tools.js'
import {Problem} from '../hub/core.js'

const sha=text=>createHash('sha256').update(text).digest('hex')
const jsonMessage='Save one complete JSON value. Check quotes, brackets and trailing commas.'
const csvMessage='Save at least one CSV row with equal field counts. Quote fields containing commas or line breaks and double any embedded quotes.'
const problem=(status,message)=>err=>err instanceof Problem && err.status===status && (!message || err.message===message)

test('safe artifact names use the existing rules and format checks ignore other extensions',()=>{
  for(const name of ['表 1.CSV','café.Json','Report-2.md','notes.txt','x'.repeat(92)+'.csv'])
    assert.equal(safeArtifactName(name),name)
  for(const name of ['../report.json','folder/a.csv','nul.txt','a..b.csv','hidden.exe','e\u0301.md','x'.repeat(93)+'.csv',
    'sk-0123456789.csv','\nfoo.md',undefined,null,{}])
    assert.equal(safeArtifactName(name),undefined)
  for(const name of ['draft.json.md','doc.txt','test.csvx','json',null])
    assert.equal(validateSavedFormat(name,null),null)
})

test('saved JSON accepts any complete value with an optional BOM, without leaking syntax errors',()=>{
  for(const text of ['null','true','false','-1.4e+12','""','"🌱"','[]','{}','\uFEFF \r\n{"a":[null,{"nested":[1,2]}]}\n'])
    assert.equal(validateSavedFormat('result.JsOn',text),'json')
  for(const text of ['','\uFEFF','\uFEFF\uFEFF{}','{"a":1,}','true false','["private marker"', '{"private marker": [redacted]}'])
    assert.throws(()=>validateSavedFormat('file.json',text),problem(400,jsonMessage))
})

test('CSV permits headerless, wide and long records with exact quote and row boundaries',()=>{
  for(const text of ['a','""','\uFEFF"first, row","multi\r\nline"\r\n"a""b",\r\n','1,1\n2,3','a,\rb,',',\n,',
    '"""\n"""\r\nx','a,b\n'.repeat(1002),','.repeat(65536)])
    assert.equal(validateSavedFormat('table.CsV',text),'csv')
  for(const text of ['','\uFEFF \r\n','x,y\n1','1\n2,3','a,b\n\n','a"b,c','"private marker','"a"b,c',
    '"a" ,b','"a""','1,"two\nthree"\n4','"'.repeat(65535)])
    assert.throws(()=>validateSavedFormat('table.csv',text),problem(400,csvMessage))
})

test('format validation uses the same 64 KiB UTF-8 and text constraints as the workspace',()=>{
  const exact='"'+'🌱'.repeat(16383)+'ab"'
  assert.equal(validateSavedFormat('a.json',exact),'json')
  for(const name of ['a.json','a.csv']){
    assert.throws(()=>validateSavedFormat(name,exact+' '),problem(413))
    for(const text of ['\u0000','\ud800',undefined,42]) assert.throws(()=>validateSavedFormat(name,text),problem(400))
  }
})

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-format-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const tools=agentTools(dir),context={self:'mac',chatId:randomUUID()}
  const run=(id,input,options)=>tools.run(context,id,input,options)
  return {dir,run,tools,context}
}
const checked={verifyFormat:true}

test('a requested save is checked after redaction, before any workspace or replacement is committed',async t=>{
  const {dir,run,context,tools}=fixture(t)
  const name='result.json'
  // A numeric sensitive value becomes an unquoted redaction marker.
  await assert.rejects(run('files.write',{name,text:'{"password":123}'},checked),problem(400,jsonMessage))
  await assert.rejects(run('files.write',{name:'bad.csv',text:'a,b\n1'},checked),problem(400,csvMessage))
  assert.deepEqual(readdirSync(dir),[])

  const stored='{"password":"[redacted]"}'
  const {artifact,text}=await run('files.write',{name,text:'{"password":"example"}'},checked)
  assert.deepEqual(artifact,{name,size:Buffer.byteLength(stored),sha256:sha(stored)})
  assert.match(text,/redacted/)
  await assert.rejects(run('files.write',{name,text:'[',sha256:artifact.sha256},checked),problem(400,jsonMessage))
  await assert.rejects(run('files.edit',{name,find:'}',replace:''},checked),problem(400,jsonMessage))
  assert.deepEqual(await agentTools(dir).files(context),[artifact])
  assert.equal(await tools.read(context,name),stored)
  await run('files.edit',{name,find:'}',replace:',"ok":true}'},checked)
  assert.equal(JSON.parse(await tools.read(context,name)).ok,true)
})

test('drafts, explicit imports, reads and query restrictions stay independent of final-save validation',async t=>{
  const {run,context,tools}=fixture(t)
  await run('files.write',{name:'draft.json',text:'{'})
  await run('files.edit',{name:'draft.json',find:'{',replace:'['},{verifyFormat:'true'})
  assert.equal((await run('files.read',{name:'draft.json'},checked)).text,'[')
  const text='1,2\n3'
  await tools.importFile(context,{name:'input.csv',base64:Buffer.from(text).toString('base64'),sha256:sha(text)},()=>{})
  assert.equal(await tools.read(context,'input.csv'),text)
  await run('files.write',{name:'no-header.csv',text:'1,1\n2,3'},checked)
  await assert.rejects(run('data.query',{name:'no-header.csv'},checked),problem(400))
  await run('files.write',{name:'rows.csv',text:'id,note\n1,"alpha, beta"'},checked)
  const {artifact}=await run('data.query',{name:'rows.csv',saveAs:'export.json'},checked)
  assert.equal(artifact.name,'export.json')
  assert.deepEqual(JSON.parse(await tools.read(context,artifact.name)),[{id:'1',note:'alpha, beta'}])
})

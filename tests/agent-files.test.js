import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {fileList,validFile,verifyFile,prepareImport,importRequest,verifyImport} from '../web/agent-files.js'

function record(name,text=''){
  const sha256=createHash('sha256').update(text).digest('hex')
  return [{name,size:Buffer.byteLength(text),sha256},{name,text,sha256}]
}

test('chat files use natural name order, preserve display spelling and ignore case and accents in queries',()=>{
  const a=record('résumé 2.MD')[0],b=record('Résumé 10.txt')[0],c=record('15日.csv')[0]
  const list=[b,c,a]
  assert.deepEqual(fileList(list,' RESUME '),[a,b])
  assert.deepEqual(fileList(list,'日'),[c])
  assert.deepEqual(fileList(list,'absent'),[])
  assert.deepEqual(list,[b,c,a])
  assert.deepEqual(fileList([{...a,text:'unrequested'}]),[a])
  assert.deepEqual(fileList([]),[])
})
test('a manifest is checked before filtering, including duplicate entries, name and storage limits',()=>{
  const row=record('ok.csv')[0]
  const bad=[null,undefined,false,{},new Array(2),[row,row],[row,{...row,name:'bad.pdf'}],
    Array.from({length:17},(_,i)=>({...row,name:i+'.md'})),
    Array.from({length:5},(_,i)=>({...row,name:i+'.md',size:i===4?1:65536}))]
  for(const list of bad) assert.throws(()=>fileList(list,'absent'),/file list could not be verified/i)
  for(const name of ['','../a.txt','a/1.txt','a..b.md','.env','con.txt','AUX .md','x.exe','résume\u0301.txt',
    '📷.json','y'.repeat(93)+'.csv','日'.repeat(31)+'.csv','a.txt\n','a\u202eb.txt'])
    assert.equal(validFile({...row,name}),false,name)
  for(const size of ['0',NaN,Infinity,-1,0.5,65537]) assert.equal(validFile({...row,size}),false)
  for(const sha256 of [null,[row.sha256],'b'.repeat(63),'x'.repeat(64)]) assert.equal(validFile({...row,sha256}),false)
  const full=Array.from({length:4},(_,i)=>({...row,name:'日'.repeat(30)+i+'.csv',size:65536}))
  assert.deepEqual(fileList(full),full)
})

test('verification covers exact UTF-8 bytes, empty files and the full size limit',async()=>{
  for(const text of ['','a\r\nb\tc\n','こんにちは 🎨','𐐁'.repeat(16384)]){
    const [meta,value]=record('新しい.json',text)
    assert.equal(await verifyFile(meta,value),text)
  }
})

test('edits, wrong replies, corrupted bytes and control characters invalidate a preview',async()=>{
  const [meta,value]=record('notes.md','é')
  for(const v of [null,{}, {...value,name:'two.md'}, {...value,sha256:'0'.repeat(64)},
    {...value,text:'ab'}, {...value,text:'€'}, {...value,text:null}])
    await assert.rejects(verifyFile(meta,v),/changed|could not be verified/i)
  for(const text of ['a\u0000','a\u202eb','\ud800','\udc00','a'.repeat(65537)])
    await assert.rejects(verifyFile(...record('test.txt',text)),/changed/)
})

test('import review binds the exact UTF-8 bytes and name to a minimal request and receipt',async()=>{
  const chatId=crypto.randomUUID(),turnId=crypto.randomUUID(),revision=crypto.randomUUID()
  for(const text of ['','\ufeffcol1,col2\r\n一,é\r\n','🌏'.repeat(4096)]){
    const source=new File([text],'re\u0301sume\u0301.Csv',{type:'text/csv',lastModified:99})
    const [file]=record('résumé.Csv',text)
    const copy=await prepareImport(source)
    assert.deepEqual(copy,{...file,base64:Buffer.from(text).toString('base64')})
    const data=importRequest({...copy,source,unexpected:'extra'},chatId,turnId,revision)
    assert.deepEqual(data,{op:'import',name:file.name,sha256:file.sha256,chatId,turnId,revision,base64:copy.base64})
    assert.ok(Buffer.byteLength(JSON.stringify(data))<=23040)
    assert.deepEqual(verifyImport(copy,{file:{...file,text}}),file)
    for(const wrong of [null,{},file,{file:null},{file:{...file,size:-1}},{file:{...file,name:'other.Csv'}},
      {file:{...file,sha256:'a'.repeat(64)}},{file:{...file,size:file.size+1}}]){
      assert.throws(()=>verifyImport(copy,wrong),/Refresh Chat files/)
    }
  }
})

test('import rejects unsupported data before a request without disclosing file contents',async()=>{
  let read=false
  const tooBig={name:'a.txt',size:16385,arrayBuffer(){read=true}}
  await assert.rejects(prepareImport(tooBig),/16 KiB/)
  for(const name of ['bad.html','file.md.zip','nul.json','secret\u202e.txt','../a.txt','d'.repeat(94)+'.csv'])
    await assert.rejects(prepareImport({...tooBig,name,size:12}),/filename/)
  assert.equal(read,false)
  for(const bytes of [Uint8Array.of(0xc0,0x80),Uint8Array.of(0xff,0xfe),'binary\x00value','hidden\u2066value'])
    await assert.rejects(prepareImport(new File([bytes],'draft.txt')),/UTF-8/)
  await assert.rejects(prepareImport({name:'test.csv',size:1,arrayBuffer(){throw Error('private path')}}),/^Error: Could not read the file\. Choose it again\.$/)
  await assert.rejects(prepareImport({name:'test.csv',size:1,arrayBuffer(){return new ArrayBuffer(2)}}),/file changed/)
})

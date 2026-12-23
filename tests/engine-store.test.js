// The container of the journal (Contract 4A). Every store is synthetic and lies in a temporary folder of its own.
// A killed process does not prove a power cut, and nothing here claims more than the kill.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {chmodSync,copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync,statSync,truncateSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {DatabaseSync} from 'node:sqlite'
import {after,test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {openStore} from '../hub/engine-store.js'
import {realStore,synthetic} from './simulator/real-store.js'
import {conformance} from './simulator/store.js'

const childFile=fileURLToPath(new URL('./simulator/store-child.js',import.meta.url))
const folders=[], children=new Set()
after(()=>{
  for(const child of children) child.kill('SIGKILL')
  for(const folder of folders) rmSync(folder,{recursive:true,force:true})
})
const folder=()=>{ const made=mkdtempSync(join(tmpdir(),'luma-store-')); folders.push(made); return made }
const fresh=()=>join(folder(),'engine.db')
const at=(file,extra={})=>openStore({file,...synthetic,...extra})
const entry=(seq,extra={})=>({v:1,seq,at:seq,type:'event',name:'synthetic',value:seq,...extra})
const note=(id,value={})=>({table:'notes',id,value:{id,...value}})
const bytes=file=>[file,file+'-wal'].map(path=>existsSync(path)?readFileSync(path):null)
// Said as a yes or no: a diff of two whole files takes minutes to build.
const same=(left,right,what)=>assert.ok(left.equals(right),what)
const read=store=>{ const opened=store.open(); store.close(); return opened }

// A child over the file. until(line) resolves with all its lines so far, kill() ends it and answers every line.
function start(file,mode,count=0){
  const child=spawn(process.execPath,[childFile,file,mode,String(count)],{stdio:['pipe','pipe','inherit']})
  children.add(child)
  const lines=[], waiting=[]
  const reader=createInterface({input:child.stdout})
  reader.on('line',line=>{
    lines.push(line)
    for(const wait of [...waiting]) if(wait.word===line) wait.done()
  })
  const closed=new Promise(resolve=>child.on('close',resolve)).then(()=>{
    children.delete(child)
    for(const wait of [...waiting]) wait.fail()
  })
  return {
    until:word=>new Promise((resolve,reject)=>{
      if(lines.includes(word)) return resolve(lines)
      waiting.push({word,done:()=>resolve(lines),fail:()=>reject(new Error('the child ended before '+word))})
    }),
    async kill(){ child.kill('SIGKILL'); await closed; return lines }
  }
}

test('conformance passes over it',async()=>{
  const dir=folder()
  let made=0
  await conformance(()=>at(join(dir,'engine-'+(made++)+'.db')))
})

test('a second handle and a second process get writer_held, and the next one opens after a kill',async()=>{
  const file=fresh(), child=start(file,'hold')
  await child.until('open')
  assert.throws(()=>at(file).open(),{message:'writer_held'})
  await child.kill()
  const first=at(file)
  first.open()
  assert.throws(()=>at(file).open(),{message:'writer_held'})
  assert.throws(()=>first.open(),{message:'writer_held'})
  first.close()
  read(at(file))
  // A store that stood before it was opened is held in the same way.
  const again=start(file,'hold')
  await again.until('open')
  assert.throws(()=>at(file).open(),{message:'writer_held'})
  await again.kill()
  read(at(file))
})

test('40 kills of a child, by its process ID, at random moments: no acknowledged append is missing and no append is half there',async()=>{
  const file=fresh()
  let acked=0, stand=0
  for(let round=0;round<40;round++){
    const child=start(file,'churn')
    await child.until('opening')
    // A busy machine may not let the child append at all, so every odd round waits for an append and not for time.
    if(round%2) await child.until('ack '+(stand+1+(round>>1)%5))
    await new Promise(resolve=>setTimeout(resolve,Math.random()*(round%2?20:80)))
    for(const line of await child.kill()) if(line.startsWith('ack ')) acked=Math.max(acked,Number(line.slice(4)))
    const {entries,tables}=read(at(file))
    const appends=entries.length/2
    stand=appends
    assert.ok(Number.isInteger(appends),'round '+round+': half an append')
    assert.ok(appends>=acked,'round '+round+': '+acked+' were acknowledged and '+appends+' stand')
    assert.deepEqual(entries.map(e=>e.seq),Array.from({length:entries.length},(_,i)=>i+1))
    assert.equal(tables.notes.size,entries.length)
    for(let n=1;n<=appends;n++) assert.ok(tables.notes.has('a-'+n) && tables.notes.has('b-'+n),'rows of append '+n)
  }
  assert.ok(acked>40,'the child got to append: '+acked)
})

test('a -wal file cut at 40 lengths opens as a clean prefix or is refused',async()=>{
  const file=fresh(), child=start(file,'rows',60)
  await child.until('written')
  await child.kill()
  const length=statSync(file+'-wal').size
  let prefixes=0, longest=0
  for(let i=0;i<40;i++){
    const copy=fresh()
    for(const suffix of ['','-wal','-open']) copyFileSync(file+suffix,copy+suffix)
    truncateSync(copy+'-wal',Math.floor(length*i/39))
    let opened
    try{ opened=read(at(copy)) }
    catch(error){ assert.match(error.message,/^store_(damaged|key|missing)$/); continue }
    const {entries,tables}=opened
    assert.deepEqual(entries.map(e=>e.seq),Array.from({length:entries.length},(_,n)=>n+1))
    assert.deepEqual([...tables.notes.keys()].sort(),entries.map(e=>'note-'+(e.seq-1)).sort())
    prefixes++
    longest=Math.max(longest,entries.length)
  }
  assert.ok(prefixes>0)
  assert.equal(longest,60,'the whole -wal opens with all of it')
})

test('a flipped bit, a wrong key, a newer format and a file moved from another store each give their code and the file keeps its bytes',async()=>{
  const filled=async(extra={})=>{
    const file=fresh(), store=at(file,extra)
    store.open()
    await store.append({entries:[entry(1)],changes:[note('note-1')],flush:true})
    store.close()
    return file
  }
  const refused=(file,code,extra={})=>{
    const before=bytes(file)
    assert.throws(()=>at(file,extra).open(),{message:code})
    same(bytes(file)[0],before[0],code+': the file')
    if(before[1]?.length) same(bytes(file)[1],before[1],code+': the -wal')
  }

  for(const table of ['log','item','meta']){
    const file=await filled()
    const db=new DatabaseSync(file)
    const {sealed}=db.prepare('SELECT sealed FROM '+table+' LIMIT 1').get()
    db.close()
    const raw=readFileSync(file), where=raw.indexOf(Buffer.from(sealed))
    assert.ok(where>0)
    raw[where+14]^=1
    writeFileSync(file,raw)
    refused(file,table==='meta'?'store_key':'store_damaged')
  }
  const broken=await filled()
  writeFileSync(broken,Buffer.concat([Buffer.alloc(100,1),readFileSync(broken).subarray(100)]))
  refused(broken,'store_damaged')

  refused(await filled(),'store_key',{key:randomBytes(32)})

  const newer=await filled()
  const db=new DatabaseSync(newer)
  db.exec('PRAGMA user_version=2')
  db.close()
  refused(newer,'store_newer')

  const moved=await filled(), other=await filled({id:'11111111-1111-4111-8111-111111111111'})
  copyFileSync(other,moved)
  refused(moved,'store_key')
})

test('a wrong key on a store whose process was killed leaves the file and its -wal as they were, and the right key then opens it with nothing lost',async()=>{
  const file=fresh(), child=start(file,'rows',20)
  await child.until('written')
  await child.kill()
  const before=bytes(file)
  assert.ok(before[1].length>0)
  assert.throws(()=>at(file,{key:randomBytes(32)}).open(),{message:'store_key'})
  const [main,wal]=bytes(file)
  same(main,before[0],'the file')
  assert.ok(wal,'the -wal stands')
  same(wal,before[1],'the -wal')
  const {entries,tables}=read(at(file))
  assert.equal(entries.length,20)
  assert.equal(tables.notes.size,20)
})

test('a planted word is in neither file',async()=>{
  const file=fresh(), store=at(file), word='Quillwort'+randomBytes(8).toString('hex')
  store.open()
  await store.append({entries:[entry(1,{value:word})],changes:[note('note-in-clear',{body:{text:word}})],flush:true})
  const open=bytes(file)
  assert.ok(open[1].length>0)
  assert.ok(Buffer.concat(open).includes('note-in-clear'),'an opaque ID stands in clear')
  assert.ok(!Buffer.concat(open).includes(word))
  store.close()
  assert.ok(!readFileSync(file).includes(word))
})

test('fill refuses a store that holds anything, and snapshot then fill gives equal texts',async()=>{
  const from=at(fresh())
  from.open()
  await from.append({entries:[entry(1),entry(2)],changes:[note('b'),note('a'),{table:'chats',id:'c',value:{id:'c'}}],flush:true})
  await from.append({entries:[entry(3)],changes:[],flush:false})
  const snapshot=from.snapshot()
  assert.deepEqual(snapshot.log,[{seq:1,text:JSON.stringify([entry(1),entry(2)])},{seq:3,text:JSON.stringify([entry(3)])}])
  assert.deepEqual(snapshot.items.map(row=>[row.table,row.id]),[['chats','c'],['notes','a'],['notes','b']])
  assert.equal(snapshot.items[0].text,'{"id":"c"}')
  assert.throws(()=>from.fill(snapshot),{message:'store_exists'})

  const file=fresh(), into=at(file,{id:'22222222-2222-4222-8222-222222222222'})
  into.open()
  assert.equal(into.fill(snapshot),undefined)
  assert.deepEqual(into.snapshot(),snapshot)
  assert.throws(()=>into.fill({log:[],items:[]}),{message:'store_exists'})
  into.close()
  assert.equal(read(at(file,{id:'22222222-2222-4222-8222-222222222222'})).entries.length,3)

  const rowsOnly=at(fresh())
  rowsOnly.open()
  await rowsOnly.append({entries:[],changes:[note('a')],flush:true})
  assert.throws(()=>rowsOnly.fill(snapshot),{message:'store_exists'})
  rowsOnly.close()
  from.close()
})

test('a store of 3,000 rows whose process was killed and whose -wal is taken away answers store_missing. After a kill, a clean close and a failed append with its close and open it opens',async()=>{
  const file=fresh(), child=start(file,'rows',3000)
  await child.until('written')
  await child.kill()
  const kept=fresh()
  for(const suffix of ['','-wal','-open']) copyFileSync(file+suffix,kept+suffix)

  unlinkSync(file+'-wal')
  const before=readFileSync(file)
  assert.throws(()=>at(file).open(),{message:'store_missing'})
  same(readFileSync(file),before,'the file')
  assert.ok(!existsSync(file+'-wal'),'judged before SQLite touches the file')

  const store=at(kept)
  assert.equal(store.open().entries.length,3000)
  store.close()
  assert.ok(!existsSync(kept+'-open'))
  assert.equal(store.open().tables.notes.size,3000)
  // The entry number stands already, so the append fails after its row was written.
  await assert.rejects(store.append({entries:[entry(1)],changes:[note('extra')],flush:true}))
  store.close()
  const again=store.open()
  assert.equal(again.entries.length,3000)
  assert.ok(!again.tables.notes.has('extra'),'all of an append or nothing')
  store.close()
})

test('an open that fails on a killed store does not make the next one say that a -wal was taken away',async()=>{
  const file=fresh(), child=start(file,'rows',20)
  await child.until('written')
  await child.kill()
  // The mark cannot be written again, so the open fails after the writer has had the file.
  chmodSync(file+'-open',0o400)
  assert.throws(()=>at(file).open(),{code:'EACCES'})
  assert.equal(read(at(file)).entries.length,20)
})

test('the holder is the handle, a copy is a closed store, and about names who made the file',async()=>{
  const file=fresh(), store=at(file)
  assert.throws(()=>store.snapshot(),{message:'store_closed'})
  store.open()
  assert.equal(statSync(file).mode&0o777,0o600)
  assert.ok(existsSync(file+'-open'))
  await store.append({entries:[entry(1)],changes:[],flush:true})
  const open=store.copy()
  assert.throws(()=>store.copy(file),{message:'store_exists'})
  store.close()
  await assert.rejects(store.append({entries:[entry(2)],changes:[]}),{message:'store_closed'})
  for(const call of ['snapshot','about']) assert.throws(()=>store[call](),{message:'store_closed'})
  const named=fresh()
  store.copy(named)
  assert.equal(statSync(named).mode&0o777,0o600)
  for(const copy of [open,at(named)]) assert.deepEqual(read(copy).entries,[entry(1)])
  const elsewhere=at(named,{machine:'m-9',program:'9.9.9'})
  elsewhere.open()
  assert.deepEqual(elsewhere.about(),{id:synthetic.id,machine:synthetic.machine,program:synthetic.program})
  elsewhere.close()
})

test('the test wrapper counts, gives the appends as lines, and keeps an unflushed commit over crash()',async()=>{
  const store=realStore({dir:folder(),key:synthetic.key})
  store.open()
  await store.append({entries:[entry(1)],changes:[note('a')],flush:true})
  await store.append({entries:[entry(2)],flush:false})
  const lines=[{entries:[entry(1)],changes:[note('a')]},{entries:[entry(2)],changes:[]}].map(line=>JSON.stringify(line)+'\n').join('')
  assert.equal(store.bytes().toString(),lines)
  assert.deepEqual(store.counts(),{appends:2,flushes:1,bytes:Buffer.byteLength(lines)})
  assert.throws(()=>store.fault({at:1,when:'before'}),{message:'not_here'})
  store.crash()
  await assert.rejects(store.append({entries:[entry(3)]}),{message:'store_closed'})
  assert.equal(store.open().entries.length,2)
  store.close()
  const copy=store.copy()
  assert.equal(copy.bytes().toString(),lines)
  assert.equal(copy.open().entries.length,2)
  copy.close()
  await conformance(()=>realStore({dir:folder(),key:synthetic.key}))
})

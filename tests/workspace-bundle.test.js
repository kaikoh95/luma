import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,open,readFile,writeFile,readdir,rm,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as vault from '../web/workspace-crypto.js'
import {writeBundle,readBundle} from '../hub/workspace-bundle.js'
import {mergeText} from '../web/workspace-merge.js'

const utf8=text=>new TextEncoder().encode(text)
const account='0b8e6c1a-2f4d-4a7b-9c11-5d2e8f3a6b01'
const workspace='7c1d9e2f-8a3b-4c5d-9e6f-1a2b3c4d5e6f'

async function folder(t){
  const dir=await mkdtemp(join(tmpdir(),'luma-bundle-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}

// Every file below dir with its bytes, so that "nothing is written" can be compared.
async function snapshot(dir){
  const found={}
  for(const entry of await readdir(dir,{recursive:true,withFileTypes:true})){
    const path=join(entry.parentPath,entry.name)
    found[path.slice(dir.length)]=entry.isFile()?(await readFile(path)).toString('base64'):'dir'
  }
  return found
}

const rows=[
  {table:'notes',id:'note-1',revision:2,text:JSON.stringify({text:'one\r\ntwo'})},
  {table:'notes',id:'note-2',revision:1,text:JSON.stringify({text:'café'.normalize('NFC')})},
  {table:'notes',id:'note-3',revision:1,text:JSON.stringify({text:'café'.normalize('NFD')})},
  {table:'log',id:'1',revision:0,text:'{"seq":1}'},
  {table:'host',id:'operation',revision:0,text:'"synthetic-operation-secret"'}
]

async function source(id,parts,missing=[]){
  const whole=Buffer.concat(parts)
  const got=[]
  for(let i=0;i<parts.length;i++) got.push(missing.includes(i)?null:await vault.raw(parts[i]))
  return {file:id,size:whole.length,raw:await vault.raw(whole),pieces:parts.length,got,read:async index=>parts[index]}
}
const parts=()=>[Buffer.alloc(1000,1),Buffer.alloc(1000,2),Buffer.alloc(10,3)]

async function fixture(t,{files,list=rows}={}){
  const root=await folder(t)
  const dir=join(root,'bundle')
  const key=await vault.newKey()
  const device=await vault.deviceKeys({extractable:false})
  const input={dir,head:{workspace,account,keyVersion:3,purpose:'backup'},rows:list,
    files:files??[await source('file-a',parts())],unresolved:[{table:'notes',id:null,place:'luma.json',code:'invalid_input'}],
    key,recipients:[device.publicKey],inventory:{epoch:4,machine:null,seq:1}}
  const open=(more={})=>readBundle({dir,publicKey:device.publicKey,privateKey:device.privateKey,...more})
  return {root,dir,key,device,input,open}
}

const records=async dir=>(await readFile(join(dir,'records'),'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line))
const save=(dir,lines)=>writeFile(join(dir,'records'),lines.map(line=>JSON.stringify(line)+'\n').join(''))
const flip=text=>{const bytes=Buffer.from(text,'base64url'); bytes[20]^=1; return bytes.toString('base64url')}

test('a text with CRLF, NFC and NFD comes back with the same bytes, and raw tells the two spellings apart',async t=>{
  const f=await fixture(t)
  await writeBundle(f.input)
  const read=await f.open()
  const back=read.rows()
  assert.equal(back.length,rows.length)
  for(const row of rows){
    const found=back.find(item=>item.table===row.table && item.id===row.id)
    assert.deepEqual(Buffer.from(found.text),Buffer.from(row.text))
    assert.equal(found.revision,row.revision)
  }
  assert.notEqual(await vault.raw(utf8(rows[1].text)),await vault.raw(utf8(rows[2].text)))
  assert.deepEqual(read.key,f.key)
  assert.deepEqual(await read.file('file-a'),new Uint8Array(Buffer.concat(parts())))
  assert.deepEqual(read.inventory.counts,{notes:3,log:1,host:1})
})

test('a changed byte, two swapped boxes, a missing piece, one row too many, a wrong count and a wrong recipient are each named and nothing is written',async t=>{
  const damaged=async(change,expected,opening={})=>{
    const f=await fixture(t)
    const {bundle}=await writeBundle(f.input)
    await change(f,bundle)
    const before=await snapshot(f.root)
    const want=typeof expected==='function'?expected(bundle):expected
    await assert.rejects(f.open(opening),error=>{
      assert.equal(error.message,want.message)
      assert.deepEqual(error.place,want.place)
      return true
    })
    assert.deepEqual(await snapshot(f.root),before)
  }
  const at=(...place)=>({message:'bundle_damaged',place})

  await damaged(async f=>{
    const lines=await records(f.dir); lines[0].box=flip(lines[0].box); await save(f.dir,lines)
  },at('notes','note-1'))
  await damaged(async f=>{
    const path=join(f.dir,'chunks','file-a','1'); const bytes=await readFile(path); bytes[40]^=1; await writeFile(path,bytes)
  },at('file-a',1))
  await damaged(async f=>{
    const lines=await records(f.dir); const box=lines[0].box; lines[0].box=lines[1].box; lines[1].box=box; await save(f.dir,lines)
  },at('notes','note-1'))
  await damaged(async f=>{ await rm(join(f.dir,'chunks','file-a','2')) },at('file-a',2))
  await damaged(async f=>{
    const lines=await records(f.dir); await save(f.dir,lines.slice(1))
  },at('notes','note-1'))
  await damaged(async f=>{
    const lines=await records(f.dir); await save(f.dir,[...lines,{...lines[0],id:'note-9'}])
  },at('notes','note-9'))
  await damaged(async f=>{
    const lines=await records(f.dir); await save(f.dir,[...lines,lines[0]])
  },at('notes','note-1'))
  await damaged(async(f,bundle)=>{
    const place=[account,workspace,'inventory',bundle,0,3]
    const path=join(f.dir,'inventory')
    const inventory=JSON.parse(new TextDecoder().decode(await vault.open(f.key,place,Buffer.from(await readFile(path,'utf8'),'base64url'))))
    inventory.counts.notes=2
    const box=await vault.seal(f.key,place,utf8(JSON.stringify(inventory)))
    await writeFile(path,Buffer.from(box).toString('base64url'))
  },at('notes',null))

  const other=await vault.deviceKeys({extractable:false})
  await damaged(async()=>{},{message:'no_recipient',place:undefined},{publicKey:other.publicKey,privateKey:other.privateKey})
})

test('the head of a bundle must agree with the bound data',async t=>{
  for(const [change,message] of [[{account:workspace},'bundle_damaged'],[{epoch:9},'bundle_damaged'],
    [{keyVersion:2},'bundle_damaged'],[{bundle:'another'},'bundle_damaged'],[{v:2},'bundle_newer']]){
    const f=await fixture(t)
    await writeBundle(f.input)
    const path=join(f.dir,'head.json')
    await writeFile(path,JSON.stringify({...JSON.parse(await readFile(path,'utf8')),...change}))
    await assert.rejects(f.open(),{message})
  }
})

test('the recovery secret opens the envelope, any other does not',async()=>{
  const key=await vault.newKey()
  const {publicKey,secret}=await vault.recoveryKeys()
  assert.equal(secret.length,43)
  const envelope=await vault.wrap({key,keyVersion:2,workspace,recipient:publicKey})
  const privateKey=await vault.recoveryKey({publicKey,secret})
  assert.deepEqual(await vault.unwrap({envelope,workspace,publicKey,privateKey}),key)

  const other=await vault.recoveryKeys()
  const attempt=async input=>vault.unwrap({envelope,workspace,publicKey,
    privateKey:await vault.recoveryKey(input)})
  await assert.rejects(attempt({publicKey,secret:other.secret}),{message:'box_refused'})
  await assert.rejects(attempt(other),{message:'box_refused'})
  await assert.rejects(attempt({publicKey,secret:'short'}),{message:'box_refused'})
  await assert.rejects(vault.unwrap({envelope,workspace:account,publicKey,privateKey}),{message:'box_refused'})
})

test('a private key as PKCS8 bytes opens the envelope as the CryptoKey does',async()=>{
  const key=await vault.newKey()
  const device=await vault.deviceKeys({extractable:true})
  const envelope=await vault.wrap({key,keyVersion:1,workspace,recipient:device.publicKey})
  const pkcs8=Buffer.from(await crypto.subtle.exportKey('pkcs8',device.privateKey))
  const open=privateKey=>vault.unwrap({envelope,workspace,publicKey:device.publicKey,privateKey})
  assert.deepEqual(await open(pkcs8),key)
  assert.deepEqual(await open(device.privateKey),key)
})

test('a box opens only at its own place',async()=>{
  const key=await vault.newKey()
  const place=[account,workspace,'notes','note-1',1,1]
  const box=await vault.seal(key,place,utf8('hello'))
  assert.equal(box.length,12+5+16)
  assert.equal(new TextDecoder().decode(await vault.open(key,place,box)),'hello')
  await assert.rejects(vault.open(key,[account,workspace,'notes','note-1',2,1],box),{message:'box_refused'})
  assert.equal(vault.canonical({b:['é'.normalize('NFD')],a:1}),'{"a":1,"b":["'+'é'.normalize('NFD')+'"]}')
})

test('a file with a missing middle piece goes in and comes back with the same got, and a piece that got names and the folder lacks is bundle_damaged while it was written does not bear its name',async t=>{
  const file=await source('file-b',parts(),[1])
  const f=await fixture(t,{files:[file]})
  await writeBundle(f.input)
  const read=await f.open()
  assert.deepEqual(read.inventory.files,[['file-b',file.size,file.raw,3,file.got]])
  assert.deepEqual(read.piece('file-b',0),new Uint8Array(parts()[0]))
  assert.equal(read.piece('file-b',1),null)
  assert.deepEqual(read.piece('file-b',2),new Uint8Array(parts()[2]))
  await assert.rejects(read.file('file-b'),{message:'file_incomplete',place:['file-b',1]})
  await rm(join(f.dir,'chunks','file-b','2'))
  await assert.rejects(f.open(),error=>error.message==='bundle_damaged' && error.place[1]===2)

  const lacking=await source('file-b',parts())
  lacking.read=async index=>{ if(index===1) throw Error('gone'); return parts()[index] }
  const g=await fixture(t,{files:[lacking]})
  await assert.rejects(writeBundle(g.input),{message:'gone'})
  await assert.rejects(stat(g.dir),{code:'ENOENT'})
})

test('a bundle that was cut off while it was written does not bear its name',async t=>{
  const file=await source('file-a',parts())
  const cut={...file,read:async index=>{ if(index===2) throw Error('cut'); return parts()[index] }}
  const f=await fixture(t,{files:[cut]})
  await assert.rejects(writeBundle(f.input),{message:'cut'})
  await assert.rejects(stat(f.dir),{code:'ENOENT'})
  const kept=await readFile(join(f.dir+'.part','chunks','file-a','0'))
  await writeFile(join(f.dir+'.part','chunks','file-a','1'),'half a piece')
  await writeBundle({...f.input,files:[file]})
  assert.deepEqual(await readFile(join(f.dir,'chunks','file-a','0')),kept)
  assert.deepEqual(await (await f.open()).file('file-a'),new Uint8Array(Buffer.concat(parts())))
  await assert.rejects(stat(f.dir+'.part'),{code:'ENOENT'})
})

test('a piece kept from an earlier try is flushed again before the bundle takes its name',async t=>{
  const file=await source('file-a',parts())
  const cut={...file,read:async index=>{ if(index===2) throw Error('cut'); return parts()[index] }}
  const f=await fixture(t,{files:[cut]})
  await assert.rejects(writeBundle(f.input),{message:'cut'})
  const {ino}=await stat(join(f.dir+'.part','chunks','file-a','0'))
  const probe=await open(join(f.root,'probe'),'w')
  const handles=Object.getPrototypeOf(probe)
  await probe.close()
  const real=handles.sync,flushed=[]
  t.mock.method(handles,'sync',async function(){
    flushed.push({ino:(await this.stat()).ino,named:await stat(f.dir).then(()=>true,()=>false)})
    return real.call(this)
  })
  await writeBundle({...f.input,files:[file]})
  assert.ok(flushed.some(item=>item.ino===ino && !item.named))
})

test('a dir that stands already is bundle_exists, and nothing is written or left behind',async t=>{
  const f=await fixture(t)
  await writeBundle(f.input)
  const before=await snapshot(f.root)
  await assert.rejects(writeBundle({...f.input,rows:rows.slice(1)}),{message:'bundle_exists'})
  assert.deepEqual(await snapshot(f.root),before)
})

test('two rows with the same table and ID are invalid_input before anything is written',async t=>{
  const f=await fixture(t,{list:[...rows,{...rows[0],revision:3}]})
  await assert.rejects(writeBundle(f.input),{message:'invalid_input'})
  assert.deepEqual(await readdir(f.root),[])
})

test('the purpose and the time of a head are bound by the inventory',async t=>{
  for(const change of [{purpose:'move'},{madeAt:1},{epoch:9}]){
    const f=await fixture(t)
    await writeBundle(f.input)
    const read=await f.open()
    assert.equal(read.inventory.purpose,'backup')
    assert.equal(read.inventory.madeAt,read.head.madeAt)
    const path=join(f.dir,'head.json')
    await writeFile(path,JSON.stringify({...read.head,...change}))
    await assert.rejects(f.open(),{message:'bundle_damaged',place:['head',null]})
  }
})

test('a source that does not match its got is not written',async t=>{
  const file=await source('file-a',parts())
  const wrong={...file,read:async()=>Buffer.alloc(1000,9)}
  const f=await fixture(t,{files:[wrong]})
  await assert.rejects(writeBundle(f.input),{message:'bundle_damaged'})
  await assert.rejects(stat(f.dir),{code:'ENOENT'})
  const escaping=await fixture(t,{files:[{...file,file:'../out'}]})
  await assert.rejects(writeBundle(escaping.input),{message:'bundle_damaged'})
})

// Lines with their own ends, counted as the module counts them (no empty tail).
const linesOf=text=>text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g)??[]
const counts=text=>{
  const map=new Map()
  for(const line of linesOf(text)) map.set(line,(map.get(line)??0)+1)
  return map
}

test('20,000 random triples merge to the same text in both orders, and no line of either side is lost where ok is true',()=>{
  let seed=0x5eed
  const random=limit=>{
    seed=(seed+0x6d2b79f5)|0
    let t=Math.imul(seed^(seed>>>15),1|seed)
    t=(t+Math.imul(t^(t>>>7),61|t))^t
    return (((t^(t>>>14))>>>0)/4294967296*limit)|0
  }
  const words=['a','b','c','d','e','f','','','x','x','```','~~~','````','```js']
  const ends=['\n','\n','\n','\r\n','\r']
  const line=()=>words[random(words.length)]+ends[random(ends.length)]
  const document=()=>{
    const lines=Array.from({length:random(14)},line)
    // Sometimes the last line has no terminator.
    if(lines.length && !random(4)) lines[lines.length-1]=lines.at(-1).replace(/[\r\n]+$/,'')
    return lines
  }
  const edit=base=>{
    const lines=[...base]
    for(let n=random(3);n>=0;n--){
      const at=random(lines.length+1)
      lines.splice(at,random(3),...Array.from({length:random(3)},line))
    }
    return lines
  }
  let merged=0,refused=0,both=0
  for(let i=0;i<20_000;i++){
    const lines=document()
    const base=lines.join(''),mine=edit(lines).join(''),theirs=edit(lines).join('')
    const context=JSON.stringify({i,base,mine,theirs})
    const result=mergeText(base,mine,theirs)
    assert.deepEqual(mergeText(base,theirs,mine),result,context)
    if(!result.ok){
      assert.deepEqual(result,{ok:false},context)
      refused++
      continue
    }
    merged++
    if(base!==mine && base!==theirs) both++
    const got=counts(result.text),was=counts(base),a=counts(mine),b=counts(theirs)
    for(const key of new Set([...got.keys(),...was.keys(),...a.keys(),...b.keys()])){
      assert.equal(got.get(key)??0,(a.get(key)??0)+(b.get(key)??0)-(was.get(key)??0),`${JSON.stringify(key)} ${context}`)
    }
  }
  assert.ok(merged>1000,`merged ${merged}`)
  assert.ok(both>500,`merged with two edits ${both}`)
  assert.ok(refused>1000,`refused ${refused}`)
})

test('two edits in one fenced block are not merged',()=>{
  const base='top\n```\none\ntwo\nthree\n```\nend\n'
  const mine=base.replace('one','ONE'),theirs=base.replace('three','THREE')
  assert.deepEqual(mergeText(base,mine,theirs),{ok:false})
  // Unclosed fence: it runs to the end, and an appended line is inside it.
  const open='```\none\ntwo\nthree\n'
  assert.deepEqual(mergeText(open,open.replace('one','ONE'),open+'four\n'),{ok:false})
  // A fence that only one side adds still widens that side.
  const plain='a\nb\nc\nd\ne\n'
  assert.deepEqual(mergeText(plain,'```\n'+plain,plain.replace('c','C')),{ok:false})
})

test('disjoint edits are merged',()=>{
  assert.deepEqual(mergeText('a\nb\nc\n','A\nb\nc\n','a\nb\nC\n'),{ok:true,text:'A\nb\nC\n'})
  const fenced='a\nb\n```\nc\n```\nd\n'
  assert.deepEqual(mergeText(fenced,fenced.replace('a','A'),fenced.replace('d','D')),
    {ok:true,text:'A\nb\n```\nc\n```\nD\n'})
})

test('adjacent edits are not merged',()=>{
  assert.deepEqual(mergeText('a\nb\nc\n','A\nb\nc\n','a\nB\nc\n'),{ok:false})
  assert.deepEqual(mergeText('a\n','a\nx\n','a\ny\n'),{ok:false})
  assert.deepEqual(mergeText('a\nb\nc\n','A\nb\nc\n','A\nb\nc\n'),{ok:false})
})

test('each line keeps its own end',()=>{
  assert.deepEqual(mergeText('a\r\nb\r\nc\r\n','A\r\nb\r\nc\r\n','a\r\nb\r\nC\r\n'),{ok:true,text:'A\r\nb\r\nC\r\n'})
  assert.deepEqual(mergeText('a\nb\n\nc\n','a\rb\n\nc\n','a\nb\n\nC\n'),{ok:true,text:'a\rb\n\nC\n'})
})

test('a side equal to base gives the other side',()=>{
  assert.deepEqual(mergeText('a\n','a\n','b\n'),{ok:true,text:'b\n'})
  assert.deepEqual(mergeText('a\n','b\n','a\n'),{ok:true,text:'b\n'})
})

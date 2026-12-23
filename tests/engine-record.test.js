import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { machineId } from '../hub/engine-identity.js'
import { openRecord } from '../hub/engine-record.js'
import { openTombstones } from '../hub/engine-tombstones.js'
import { hostSecrets } from '../hub/host-secrets.js'

const names=['machine','operation','store','host','transport','workspace.1']

function folder(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-record-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

// The port as plain data. After `left` writes it fails, which is a start that was cut.
function memory(values=new Map(),left=Infinity){
  return {
    values,
    get:async name=>values.get(name)??null,
    async set(name,value){
      if(left--<=0) throw new Error('cut')
      values.set(name,value)
    }
  }
}

const file=(dir,name)=>join(dir,name)
const snapshot=dir=>Object.fromEntries(readdirSync(dir,{recursive:true}).sort()
  .filter(name=>statSync(join(dir,name)).isFile()).map(name=>[name,readFileSync(join(dir,name)).toString('hex')]))
const start=(dir,secrets,more={})=>openRecord({dir,secrets,program:'1.0.0',...more})

async function refuses(dir,secrets,code,more){
  const before=snapshot(dir), values=secrets.values && new Map(secrets.values)
  await assert.rejects(start(dir,secrets,more),{message:code})
  assert.deepEqual(snapshot(dir),before,code+' changed a file')
  if(values) assert.deepEqual(secrets.values,values,code+' changed a secret')
}

test('a first start mints one ID, a second one reads the same, and the ID stands in none of host.json, tombstones',async t=>{
  const dir=folder(t)
  const first=await start(dir,hostSecrets({dir}))
  const second=await start(dir,hostSecrets({dir}))
  assert.equal(machineId(first.machine).ok,true)
  assert.equal(second.machine,first.machine)
  assert.equal(second.storeId,first.storeId)
  for(const name of ['host.json','tombstones'])
    assert.equal(readFileSync(file(dir,name),'utf8').includes(first.machine),false,name)
})

test('a new record has the fields, the keys and the public keys of the contract',async t=>{
  const dir=folder(t), secrets=memory()
  const record=await start(dir,secrets)
  const saved=JSON.parse(readFileSync(file(dir,'host.json'),'utf8'))
  assert.deepEqual(saved,{v:1,storeId:record.storeId,made:false,program:'1.0.0',workspace:null,account:null,epoch:0,
    keyVersion:1,phase:'active',transfer:null,statement:null,pending:[],portalRead:null,backups:[]})
  if(process.platform!=='win32'){
    assert.equal(statSync(file(dir,'host.json')).mode&0o777,0o600)
    assert.equal(statSync(file(dir,'tombstones')).mode&0o777,0o600)
  }
  for(const name of ['operation','store']) assert.equal(record.secret(name).length,32,name)
  const host=createPrivateKey({key:record.secret('host'),format:'der',type:'pkcs8'})
  assert.equal(host.asymmetricKeyType,'ed25519')
  assert.equal(record.hostKey,createPublicKey(host).export({format:'der',type:'spki'}).toString('base64'))
  const transport=createPrivateKey({key:record.secret('transport'),format:'der',type:'pkcs8'})
  const {x,y}=createPublicKey(transport).export({format:'jwk'})
  assert.equal(transport.asymmetricKeyDetails.namedCurve,'prime256v1')
  assert.equal(record.transportKey,Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),
    Buffer.from(y,'base64url')]).toString('base64url'))
})

test('a first start that is cut after each write goes on and ends with one ID',async t=>{
  // cuts between two secrets
  for(let written=0;written<names.length;written++){
    const dir=folder(t), values=new Map()
    await assert.rejects(start(dir,memory(values,written)),{message:'cut'})
    const kept=values.get('machine')
    const record=await start(dir,memory(values))
    if(kept) assert.equal(record.machine,kept)
    assert.equal((await start(dir,memory(values))).machine,record.machine)
    assert.deepEqual([...values.keys()],names)
  }
  // cuts after the last secret, after tombstones and after host.json
  for(const gone of [['host.json','tombstones'],['host.json'],[]]){
    const dir=folder(t), secrets=memory()
    const {machine}=await start(dir,secrets)
    for(const name of gone) unlinkSync(file(dir,name))
    const values=new Map(secrets.values)
    assert.equal((await start(dir,secrets)).machine,machine,gone.join())
    assert.deepEqual(secrets.values,values)
    assert.equal(existsSync(file(dir,'tombstones')),true)
  }
})

test('each missing or damaged file gives its own error and no file is changed',async t=>{
  const made=async()=>{
    const dir=folder(t), secrets=memory()
    const record=await start(dir,secrets)
    record.update({made:true})
    return {dir,secrets}
  }
  let {dir,secrets}=await made()
  unlinkSync(file(dir,'host.json'))
  writeFileSync(file(dir,'engine.db'),'synthetic')
  await refuses(dir,secrets,'host_record_missing')
  await refuses(dir,secrets,'host_record_missing',{incoming:true})
  unlinkSync(file(dir,'tombstones'))
  await refuses(dir,secrets,'host_record_missing')

  for(const text of ['','{"v":1','null','{"v":2}']){
    ;({dir,secrets}=await made())
    writeFileSync(file(dir,'host.json'),text)
    await refuses(dir,secrets,'host_record_damaged')
  }

  ;({dir,secrets}=await made())
  unlinkSync(file(dir,'tombstones'))
  await refuses(dir,secrets,'tombstones_missing')

  ;({dir,secrets}=await made())
  writeFileSync(file(dir,'tombstones'),'not a line\n{"connection":"c-1"}\n')
  const before=snapshot(dir)
  assert.throws(()=>openTombstones({file:file(dir,'tombstones')}),{message:'tombstones_damaged'})
  assert.deepEqual(snapshot(dir),before)

  for(const name of names){
    ;({dir,secrets}=await made())
    secrets.values.delete(name)
    await refuses(dir,secrets,'host_secret_missing')
  }

  // a tombstones file alone is only a cut-off start when it is empty and the machine secret stands
  ;({dir,secrets}=await made())
  unlinkSync(file(dir,'host.json'))
  await refuses(dir,memory(),'host_record_missing')

  // any byte in it, a cut line too, and it is no cut-off start
  writeFileSync(file(dir,'tombstones'),'{')
  await refuses(dir,secrets,'host_record_missing')

  // an empty one with the machine secret there is taken
  writeFileSync(file(dir,'tombstones'),'')
  assert.equal((await start(dir,secrets)).machine,secrets.values.get('machine'))
})

test('a lower epoch is refused',async t=>{
  const dir=folder(t), secrets=memory()
  const record=await start(dir,secrets)
  record.update({epoch:5})
  const before=snapshot(dir)
  assert.throws(()=>record.update({epoch:4,account:'acct-1'}),{message:'epoch_falls'})
  assert.deepEqual(snapshot(dir),before)
  assert.equal(record.epoch,5)
  assert.equal(record.account,null)
  record.update({epoch:5,account:'acct-1'})
  const again=await start(dir,secrets)
  assert.equal(again.epoch,5)
  assert.equal(again.account,'acct-1')
})

test('a tombstone file with a cut last line opens, one with a damaged middle line does not',t=>{
  const dir=folder(t), path=file(dir,'tombstones')
  writeFileSync(path,'{"connection":"c-1"}\n{"connec')
  let tombstones=openTombstones({file:path})
  assert.deepEqual(tombstones.list(),['c-1'])
  assert.equal(readFileSync(path,'utf8'),'{"connection":"c-1"}\n')
  tombstones.add(['c-2','c-1','c-2'])
  assert.equal(readFileSync(path,'utf8'),'{"connection":"c-1"}\n{"connection":"c-2"}\n')
  assert.equal(tombstones.has('c-2'),true)
  assert.equal(tombstones.has('c-3'),false)
  tombstones.close()
  tombstones=openTombstones({file:path})
  assert.deepEqual(tombstones.list(),['c-1','c-2'])
  tombstones.close()
  for(const line of ['{"connec','{"connection":7}','']){
    writeFileSync(path,'{"connection":"c-1"}\n'+line+'\n{"connection":"c-2"}\n')
    assert.throws(()=>openTombstones({file:path}),{message:'tombstones_damaged'},line)
  }
})

test('the rows of host.json hold no secret: a search for each value in clear, base64 and hex',async t=>{
  const dir=folder(t), secrets=hostSecrets({dir})
  const record=await start(dir,secrets)
  await record.keys.next()
  record.update({made:true})
  const text=readFileSync(file(dir,'host.json'),'utf8')+readFileSync(file(dir,'tombstones'),'utf8')
  for(const name of [...names,'workspace.2']){
    const value=await secrets.get(name)
    const bytes=name==='machine' ? Buffer.from(value) : Buffer.from(value,'base64')
    for(const form of [value,bytes.toString('latin1'),bytes.toString('base64'),bytes.toString('base64url'),bytes.toString('hex')])
      assert.equal(text.includes(form),false,name)
  }
})

test('keys: version 1 is there after a first start, next() raises it, a stop between the secret and host.json leaves the old one current',async t=>{
  const dir=folder(t), secrets=memory()
  const record=await start(dir,secrets)
  const one=record.keys.current()
  assert.equal(one.version,1)
  assert.equal(one.key.length,32)
  const two=await record.keys.next()
  assert.equal(two.version,2)
  assert.notDeepEqual(two.key,one.key)
  assert.deepEqual(record.keys.current(),two)
  assert.deepEqual(record.keys.at(1),one.key)
  assert.equal(record.keys.at(3),null)
  record.update({made:true})
  // the secret is kept and the process ends before host.json
  await secrets.set('workspace.3',Buffer.alloc(32,7).toString('base64'))
  const again=await start(dir,secrets)
  assert.deepEqual(again.keys.current(),two)
  assert.deepEqual(again.keys.at(1),one.key)
  const three=await again.keys.next()
  assert.equal(three.version,3)
  assert.deepEqual((await start(dir,secrets)).keys.current(),three)
})

test('keep, load and secret hold other names',async t=>{
  const dir=folder(t), secrets=memory()
  const record=await start(dir,secrets)
  assert.equal(record.secret('workspace.4'),null)
  assert.equal(await record.load('workspace.4'),null)
  await record.keep('workspace.4',Buffer.alloc(32,4))
  record.update({keyVersion:4})
  assert.deepEqual(record.keys.current(),{version:4,key:Buffer.alloc(32,4)})
  const again=await start(dir,secrets)
  assert.deepEqual(again.secret('workspace.4'),Buffer.alloc(32,4))
})

test('incoming with a tombstones file that stands keeps its lines. Without incoming it is host_record_missing',async t=>{
  const dir=folder(t), secrets=memory()
  writeFileSync(file(dir,'tombstones'),'{"connection":"c-1"}\n')
  await refuses(dir,secrets,'host_record_missing')
  const record=await start(dir,secrets,{incoming:true})
  assert.equal(record.phase,'incoming')
  assert.equal(readFileSync(file(dir,'tombstones'),'utf8'),'{"connection":"c-1"}\n')
})

test('another program than that of host.json changes nothing in it',async t=>{
  const dir=folder(t), secrets=memory()
  await start(dir,secrets)
  const before=snapshot(dir)
  const record=await start(dir,secrets,{program:'2.0.0'})
  assert.equal(record.program,'1.0.0')
  assert.deepEqual(snapshot(dir),before)
})

test('the secrets of a host are sealed in files of mode 0600, and a key store that refuses is secrets_locked',async t=>{
  const dir=folder(t)
  const secrets=hostSecrets({dir})
  assert.equal(await secrets.get('store'),null)
  await Promise.all([secrets.set('store','c3ludGhldGljLXZhbHVl'),secrets.set('operation','c3ludGhldGljLW90aGVy')])
  assert.equal(await hostSecrets({dir}).get('store'),'c3ludGhldGljLXZhbHVl')
  assert.equal(await secrets.get('operation'),'c3ludGhldGljLW90aGVy')
  const saved=join(dir,'secrets','engine-connections.json')
  assert.equal(readFileSync(saved,'utf8').includes('c3ludGhldGljLXZhbHVl'),false)
  if(process.platform!=='win32') assert.equal(statSync(saved).mode&0o777,0o600)
  writeFileSync(join(dir,'secrets','engine-wrapping.key'),'short')
  await assert.rejects(secrets.get('store'),{message:'secrets_locked'})
  await assert.rejects(secrets.set('host','c3ludGhldGlj'),{message:'secrets_locked'})
  writeFileSync(saved,'{')
  await assert.rejects(hostSecrets({dir}).get('store'),{message:'secrets_locked'})
})

test('two calls of next() at once give two versions and lose no key',async t=>{
  const dir=folder(t), secrets=memory()
  const record=await start(dir,secrets)
  // writes that take unequal time: the first is the slow one
  let wait=20
  const set=secrets.set
  secrets.set=async(name,value)=>{
    const mine=wait
    wait=1
    await new Promise(done=>setTimeout(done,mine))
    return set(name,value)
  }
  const [two,three]=await Promise.all([record.keys.next(),record.keys.next()])
  assert.deepEqual([two.version,three.version],[2,3])
  assert.deepEqual(record.keys.at(2),two.key)
  assert.deepEqual(record.keys.current(),three)
  const again=await start(dir,secrets)
  assert.deepEqual(again.keys.at(2),two.key)
  assert.deepEqual(again.keys.current(),three)
  // a call that fails does not hold up the next one
  secrets.set=async()=>{
    secrets.set=set
    throw new Error('secrets_locked')
  }
  const failed=record.keys.next(), after=record.keys.next()
  await assert.rejects(failed,{message:'secrets_locked'})
  assert.equal((await after).version,4)
})

test('a second handle on the tombstones file cannot write over a line',t=>{
  const path=file(folder(t),'tombstones')
  const one=openTombstones({file:path}), other=openTombstones({file:path})
  one.add(['c-1'])
  other.add(['c-2'])
  one.add(['c-3'])
  one.close()
  other.close()
  assert.equal(readFileSync(path,'utf8'),'{"connection":"c-1"}\n{"connection":"c-2"}\n{"connection":"c-3"}\n')
})

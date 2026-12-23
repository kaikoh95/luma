import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { hostSecrets } from '../hub/host-secrets.js'
import { providerStore } from '../hub/provider-store.js'

function folder(t){
  const dir=mkdtempSync(join(tmpdir(),'luma-secrets-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

const value=number=>Buffer.alloc(32,number%251).toString('base64')

// A new process holds no port and no rows, so it reads what the file says.
function afterRestart(dir,names){
  const script=`
    import { hostSecrets } from ${JSON.stringify(new URL('../hub/host-secrets.js',import.meta.url).href)}
    const secrets=hostSecrets({dir:${JSON.stringify(dir)}}), read={}
    for(const name of ${JSON.stringify(names)}) read[name]=await secrets.get(name)
    process.stdout.write(JSON.stringify(read))
  `
  const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024})
  assert.equal(child.status,0,child.stderr)
  return JSON.parse(child.stdout)
}

test('1,000 workspace keys are set and read after a restart, a set past the limit is refused and the file still opens, and two hostSecrets of one folder drop nothing. A provider file of today still ends at 96 KiB',async t=>{
  const root=folder(t), dir=join(root,'host'), other=join(root,'link')
  mkdirSync(dir)
  symlinkSync(dir,other,'junction')

  const one=hostSecrets({dir}), two=hostSecrets({dir:other})
  assert.equal(one,two)

  const names=Array.from({length:1000},(_,at)=>'workspace.'+(at+1))
  await Promise.all(names.map((name,at)=>(at%2?two:one).set(name,value(at))))
  const file=join(dir,'secrets','engine-connections.json')
  assert.ok(statSync(file).size>96*1024)
  const read=afterRestart(dir,names)
  for(const [at,name] of names.entries()) assert.equal(read[name],value(at),name)

  const large='a'.repeat(5*1024*1024)
  await one.set('large',large)
  const before=readFileSync(file)
  await assert.rejects(one.set('more','b'.repeat(2*1024*1024)),{message:'secrets_full'})
  assert.ok(readFileSync(file).equals(before))
  assert.equal(await one.get('more'),null)
  const still=afterRestart(dir,['workspace.1000','large','more'])
  assert.equal(still['workspace.1000'],value(999))
  assert.equal(still.large,large)
  assert.equal(still.more,null)
  // a refused set does not hold up the next one
  await two.set('after',value(1))
  assert.equal(await one.get('after'),value(1))

  const today=folder(t), saved=join(today,'secrets','ai-connections.json')
  mkdirSync(join(today,'secrets'))
  const body=JSON.stringify({version:1,id:'00000000-0000-4000-8000-000000000000',method:'file',connections:{}})
  writeFileSync(saved,body.padEnd(96*1024))
  assert.deepEqual(providerStore(today).all(),{})
  writeFileSync(saved,body.padEnd(96*1024+1))
  assert.throws(()=>providerStore(today).all(),{status:503})
})

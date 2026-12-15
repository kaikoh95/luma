import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,statSync,rmSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {transcripts} from './lib/history.js'

test('history updates are bounded, versioned and isolated across pools and restarts',t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-history-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const make=()=>randomBytes(16).toString('hex')
  const first=make(),second=make(),box=randomBytes(106).toString('base64url')
  const h=transcripts(dir)
  assert.deepEqual(h.read(first),{revision:0,box:null})
  assert.deepEqual(h.save(first,0,box),{revision:1})
  assert.equal(h.save(first,0,box),null)
  assert.deepEqual(h.save(second,0,box),{revision:1})
  assert.deepEqual(h.save(second,1,box),{revision:2})
  assert.equal(statSync(join(dir,'transcripts',first+'.json')).mode&0o077,0)
  assert.throws(()=>h.read('../tasks'))
  assert.throws(()=>h.save(first,1,'a'.repeat(131073)))
  assert.throws(()=>h.save(first,1,'plain unencrypted string'))
  assert.throws(()=>h.save(first,-1,box))
  const next=transcripts(dir)
  assert.deepEqual(next.read(first),{revision:1,box})
  next.prune(new Set([second]))
  assert.deepEqual(next.read(first),{revision:0,box:null})
  assert.deepEqual(next.read(second),{revision:2,box})
  writeFileSync(join(dir,'transcripts',second+'.json'),'{}')
  assert.throws(()=>next.save(second,0,box))
  next.remove(second)
  assert.deepEqual(next.read(second),{revision:0,box:null})
})

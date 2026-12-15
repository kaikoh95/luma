import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {transcripts} from './lib/history.js'

test('legacy transcripts are read-only, validated and pruned on removal',t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-history-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const make=()=>randomBytes(16).toString('hex')
  const first=make(),second=make(),box=randomBytes(106).toString('base64url')
  const h=transcripts(dir)
  assert.equal(h.save,undefined)
  assert.deepEqual(h.read(first),{revision:0,box:null})
  mkdirSync(join(dir,'transcripts'))
  const put=(id,fields)=>writeFileSync(join(dir,'transcripts',id+'.json'),JSON.stringify(fields))
  put(first,{revision:1,box})
  put(second,{revision:2,box})
  assert.throws(()=>h.read('../tasks'))
  const next=transcripts(dir)
  assert.deepEqual(next.read(first),{revision:1,box})
  next.prune(new Set([second]))
  assert.deepEqual(next.read(first),{revision:0,box:null})
  assert.deepEqual(next.read(second),{revision:2,box})
  for(const fields of [{},{revision:1,box:'plaintext'},{revision:1,box:'a'.repeat(131073)},{revision:-1,box}]){
    put(second,fields)
    assert.throws(()=>next.read(second))
  }
  next.remove(second)
  assert.deepEqual(next.read(second),{revision:0,box:null})
})

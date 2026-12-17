import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {localUniverse} from '../hub/universe-local.js'
import {universeTransfer} from '../hub/universe-transfer.js'
import {universeClient,universeRelay} from '../web/universe-client.js'

test('a standalone Universe and its paired viewer use one encrypted graph and exact originals',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'luma-local-universe-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const local=localUniverse(dir)
  const owner='owner',transfer=universeTransfer(local,id=>id===owner)
  assert.deepEqual(await transfer(owner,{op:'status'}),{available:false})
  const first=await local.connection(),native=universeClient(first.store)
  await native.unlockWithDataKey(()=>first)
  const remote=universeClient(universeRelay(data=>transfer(owner,data)))
  await remote.unlockWithDataKey(()=>transfer(owner,{op:'key'}))
  const bytes=new Uint8Array(360_001).fill(123)
  const entry=await remote.add({title:'Local knowledge',kind:'File',text:'Private',tags:[],related:[],themes:[],use:'reference',apply:'mention'},
    new File([bytes],'fixture.bin',{type:'application/octet-stream'}))
  assert.equal((await native.snapshot()).entries[0].id,entry.id)
  assert.deepEqual(new Uint8Array(await (await remote.original(entry.id)).blob.arrayBuffer()),bytes)
  await assert.rejects(transfer('member',{op:'key'}),{status:403})
  const reopened=await localUniverse(dir).connection()
  assert.equal(reopened.id,first.id)
  assert.equal(reopened.dataKey,first.dataKey)
  assert.equal(reopened.store.read().row.version,first.store.read().row.version)
})

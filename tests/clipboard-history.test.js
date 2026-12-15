import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Hub} from '../hub/core.js'
import {handleClips} from '../hub/remote-clips.js'
import {randomBytes} from 'node:crypto'

test('account retention is 90 days initially, includes page two, and supports explicit shortening and no expiry',t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-days-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{hostPlatform:'macos'})
  const pair=(clipSync)=>hub.pair({name:'Desk',platform:'macos',code:hub.createInvite().code,capabilities:['note'],clipSync})
  const desktop=pair()
  assert(desktop.clipSync && hub.data.profile.autoClip && hub.data.profile.autoMedia)
  hub.clipboard('mac',{enabled:false})
  assert.equal(pair(false).clipSync,false)
  pair()
  assert.equal(hub.state('mac').clipSync,false)
  const id=desktop.deviceId
  for(let n=0;n<55;n++) hub.clipboard(id,{text:'Item '+n})
  const old=hub.data.clips.at(-1)
  old.createdAt=new Date(Date.now()-89*86400000).toISOString()
  const page=hub.state(id)
  assert.equal(page.clipRetentionDays,90)
  assert.equal(hub.clipboard(id,{before:page.clipCursor}).clips.length,5)
  assert.throws(()=>hub.clipboard(id,{retentionDays:8}),{status:400})
  hub.clipboard(id,{retentionDays:0})
  old.createdAt=new Date(0).toISOString()
  hub.save()
  assert.equal(new Hub(dir).data.clips.length,55)
  hub.clipboard(id,{retentionDays:30})
  assert.equal(hub.data.clips.length,54)
  hub.clipboard(id,{delete:page.clipCursor})
  assert.throws(()=>hub.clipboard(id,{before:page.clipCursor}),{status:409})
  hub.clipboard(id,{retentionDays:7})
  assert.equal(hub.state(id).clipRetentionDays,7)
})
test('encrypted desktop clipboard refreshes exact account page, revoked captures and browser writes fail',t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-history-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hub=new Hub(dir,{hostPlatform:'linux'})
  hub.data.cloud={expires:Date.now()+60000}
  function pair(web){
    const invite=hub.createInvite()
    invite.browser=web
    invite.cloudPin=randomBytes(32).toString('hex')
    return hub.pair({code:invite.code,name:'Device',platform:web?'web':'windows',clipSync:true,capabilities:['note']},web).deviceId
  }
  const win=pair(false),web=pair(true)
  for(let n=0;n<51;n++) handleClips(hub,win,{op:'share',text:'Fixture '+n})
  const page=handleClips(hub,web,{op:'list'})
  assert.equal(handleClips(hub,web,{op:'list',before:page.clipCursor}).clips[0].text,'Fixture 0')
  assert.throws(()=>handleClips(hub,web,{op:'set',retentionDays:0}),{status:403})
  handleClips(hub,win,{op:'set',enabled:false})
  assert.throws(()=>handleClips(hub,win,{op:'share',text:'New'}),{status:403})
  assert.deepEqual(handleClips(hub,web,{op:'list'}).clips,[])
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {start} from '../hub/server.js'
import {localSnapshot} from '../hub/state-sync.js'
import {localReader} from '../web/local-snapshot.js'

const header='X-Luma-Snapshot'
const tag='a'.repeat(43)
const bytes=data=>Buffer.byteLength(JSON.stringify(data))
const rows=n=>Array.from({length:n},(_,id)=>({id:String(id),text:'Synthetic '.repeat(60)+id}))
const state=n=>({self:'mac',account:{id:'owner'},devices:[{id:'mac',online:true}],notes:rows(n),schedules:rows(2)})
const delta=(data,headers)=>localSnapshot(data,headers[header])

test('the local authenticated dashboard reuses stable sections and immediately drops deleted content',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'luma-local-refresh-'))
  const app=await start({dir,port:0,lanPort:0,hosts:()=>[],token:randomBytes(32).toString('base64url'),
    sample:()=>({cores:4}),catalog:{apps:[],browsers:[]},instance:null,execute:null,think:null,providerKey:null})
  t.after(()=>{app.close();rmSync(dir,{recursive:true,force:true})})
  const url='http://127.0.0.1:'+app.port+'/v1/state'
  const reader=localReader(),responses=[]
  const get=async extra=>{
    const r=await fetch(url,{headers:{Authorization:'Bearer '+app.token,...extra}})
    assert.equal(r.status,200)
    assert.equal(r.headers.get('cache-control'),'no-store')
    const data=await r.json()
    responses.push(data)
    return data
  }
  app.hub.data.notes=rows(100)
  app.hub.data.clips=rows(32).map(c=>({...c,accountId:'owner',kind:'text',createdAt:new Date().toISOString()}))
  app.hub.data.profile.clipSync=true
  const first=await reader(get)
  const fresh=await reader(get)
  assert.deepEqual(fresh.notes,first.notes)
  assert.equal(fresh.clips,first.clips)
  assert.equal(fresh.notes,first.notes)
  assert(Object.isFrozen(fresh.notes[0]))
  assert.throws(()=>{fresh.notes[0].text='Modified'})
  assert(!Object.hasOwn(responses[1],'notes'))
  assert(!Object.hasOwn(responses[1],'clips'))
  assert(Object.hasOwn(responses[1],'devices'))
  t.diagnostic('Local dashboard '+bytes(responses[0])+' bytes, next refresh '+bytes(responses[1])+' bytes')
  assert(bytes(responses[1])<bytes(responses[0])/4)
  app.hub.data.profile.clipSync=false
  app.hub.data.notes[2].text='Changed'
  const changed=await reader(get)
  assert.equal(changed.notes[2].text,'Changed')
  assert.notEqual(fresh.notes[2].text,changed.notes[2].text)
  assert.deepEqual(changed.clips,[])
  app.hub.data.notes=[]
  assert.deepEqual((await reader(get)).notes,[])
  const legacy=await get({})
  assert(!Object.hasOwn(legacy,'dashboardV1'))
})

test('a missing, untrusted or expired update drops the in-memory base',async()=>{
  for(const mutate of [
    x=>({...x,dashboardV1:{devices:tag}}), x=>({...x,dashboardV1:{notes:tag}}),
    ()=>{throw Error('Disconnected')}
  ]){
    const reader=localReader()
    await reader(h=>delta(state(2),h))
    await assert.rejects(reader(h=>mutate(delta(state(2),h))))
    await reader(h=>{assert.equal(h[header],'{}');return delta(state(2),h)})
  }
  const reader=localReader()
  await assert.rejects(reader(()=>({self:'mac',account:{id:'owner'},dashboardV1:{notes:tag}})))
  assert.deepEqual(await reader(()=>state(2)),state(2))
})

test('a changed account can only receive a newly fetched full snapshot',async()=>{
  const reader=localReader()
  await reader(h=>delta(state(5),h))
  let requests=0
  const updated=await reader(h=>{
    requests++
    if(requests===1) return {...delta(state(5),h),account:{id:'another'}}
    assert.deepEqual(h,{})
    return {...state(0),account:{id:'another'}}
  })
  assert.deepEqual(updated.notes,[])
  assert.equal(requests,2)
  await reader(h=>{assert.equal(h[header],'{}');return delta(state(5),h)})
  await assert.rejects(reader(h=>h[header]?{...delta(state(5),h),account:{id:'another'}}:state(3)))
})

test('only an explicit owner request can elide known sections, never live access fields',async()=>{
  const current=state(2)
  for(const input of [undefined,1,'{} '.repeat(600),'true','[]','{','null'])
    assert.equal(localSnapshot(current,input),current)
  for(const source of [{...current,self:'someone'},{...current,account:{id:'guest'}}])
    assert.equal(localSnapshot(source,'{}'),source)
  const reader=localReader()
  await reader(h=>delta(state(2),h))
  const next=await reader(h=>delta({...state(2),devices:[],profile:{clipSync:false}},h))
  assert.deepEqual(next.devices,[])
  assert.equal(next.profile.clipSync,false)
  assert.equal(next.notes.length,2)
})

test('overlapping reads restore from their own snapshots, an older response never replaces newer state',async()=>{
  const reader=localReader(),gate=Promise.withResolvers()
  await reader(h=>delta(state(2),h))
  const old=reader(async h=>{await gate.promise;return delta(state(2),h)})
  const fresh=await reader(h=>delta(state(4),h))
  gate.resolve()
  assert.equal((await old).notes.length,2)
  const next=await reader(h=>delta(state(4),h))
  assert.equal(next.notes,fresh.notes)
})

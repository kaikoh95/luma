import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {selectUniverse,universeRuntime} from '../hub/universe.js'
import {universeClient,newUniverse} from '../web/universe-client.js'
import {createUniverseRecovery,openUniverseGraph,sealUniverseGraph,universeEncode,universeKey,universeKeyBytes,
  universeOriginalLimit} from '../web/universe-crypto.js'
import {expandReferences} from '../web/workflows.js'
import {parsePage} from '../web/routes.js'
import {workspacePath,workspaceRoute} from '../site/public/workspace-routes.js'

const scope='https://universe-fixture.supabase.co/auth/v1/'+randomUUID()
const makeEntry=fields=>({title:'Sample',text:'Original fixture text',tags:[],themes:[],related:[],
  kind:'Note',source:'',machine:'',use:'reference',apply:'mention',scope:'',...fields})
function memory(){
  let row=null
  const originals=new Map()
  return {originals,read:async()=>({scope,row}),async write({version,expected,ciphertext}){
    if((row?.version??null)!==expected) throw Object.assign(Error('Conflict'),{status:409})
    row={version,ciphertext}
  },async original(method,id,body){
    if(method==='PUT') originals.set(id,body.slice())
    if(method==='GET') return originals.get(id)
    if(method==='DELETE') originals.delete(id)
  }}
}

test('graph metadata remains encrypted and guarded by account, revision and recovery key',async()=>{
  const db=memory(),a=universeClient(db),b=universeClient(db)
  const recovery=createUniverseRecovery()
  await a.unlock(recovery,true)
  const note=await a.add(makeEntry({title:'Synthetic entry',tags:['manual']}))
  const {row}=await db.read()
  assert.equal(JSON.stringify(row).includes('Synthetic entry'),false)
  assert.equal(JSON.stringify(row).includes(note.id),false)
  await assert.rejects(b.unlock(createUniverseRecovery()),/unlock/)
  await assert.rejects(openUniverseGraph(await universeKey(recovery,scope+'x'),row),/unlock/)
  await assert.rejects(openUniverseGraph(await universeKey(recovery,scope),{...row,version:randomUUID()}),/unlock/)
  await b.unlock(recovery)
  await b.change(graph=>{graph.entries[0].title='Renamed'})
  assert.equal((await a.search('renamed'))[0].id,note.id)
  assert.deepEqual((await a.snapshot()).entries[0].tags,['manual'])
  await assert.rejects(db.write({...row,expected:row.version}),/Conflict/)
  const wrongScope=universeClient({...db,read:async()=>({scope:scope+'different',row})})
  await assert.rejects(wrongScope.unlock(recovery),/unlock/)
  a.lock()
  await assert.rejects(a.enrollmentKey(),/Unlock/)
})

test('complete binary original at the supported limit survives another surface and removal',async()=>{
  const db=memory(),a=universeClient(db),b=universeClient(db)
  const recovery=createUniverseRecovery()
  await a.unlock(recovery,true)
  const input=new Uint8Array(universeOriginalLimit)
  input.set([255,111,0,72],0)
  input.set([40,76,81,255],input.length-4)
  const file=new File([input],'sample.bin',{type:'application/octet-stream'})
  const entry=await a.add(makeEntry({kind:'File',machine:'fixture-phone'}),file)
  assert.equal(db.originals.get(entry.id).length,input.length+28)
  assert.notDeepEqual(db.originals.get(entry.id).subarray(0,4),input.subarray(0,4))
  a.lock()
  await b.unlock(recovery)
  const retrieved=await b.original(entry.id)
  assert.equal(retrieved.name,'sample.bin')
  assert.equal(createHash('sha256').update(new Uint8Array(await retrieved.blob.arrayBuffer())).digest('hex'),
    createHash('sha256').update(input).digest('hex'))
  await assert.rejects(b.add(makeEntry({}),new File([input,new Uint8Array(1)],'larger.bin')),/25 MB/)
  await b.change(graph=>{graph.garbage.push(entry.id);graph.entries=[]})
  await b.clean()
  assert.equal(db.originals.size,0)
  await assert.rejects(b.original(entry.id),/unavailable/)
})

test('two stable mentions are confined to their assigned diagram step and standing scope',()=>{
  const graph=newUniverse(),one=randomUUID(),two=randomUUID(),other=randomUUID(),skill=randomUUID(),manual=randomUUID()
  graph.entries.push(makeEntry({id:one}),makeEntry({id:two}),makeEntry({id:other}),
    makeEntry({id:skill,use:'instruction',apply:'always',scope:'fixture engineering, test report'}),
    makeEntry({id:manual,use:'instruction',apply:'mention'}))
  const refs='@Universe['+one+'] @Universe['+two+']'
  const unrelated='@Universe['+other+']'
  const copied='Fixture engineering\n```luma-diagram\n'+refs+'\n'+unrelated+'\n```'
  const parent=selectUniverse(graph,copied)
  assert.deepEqual(parent.explicit,[])
  assert.deepEqual(parent.always.map(e=>e.id),[skill])
  const child=selectUniverse(graph,'Use fixtures '+refs,[{id:skill}])
  assert.deepEqual(child.explicit.map(e=>e.id),[one,two])
  assert.deepEqual(child.always,[])
  assert.equal(expandReferences(refs,new Map()),refs)
  assert.throws(()=>selectUniverse(graph,'@Universe['+randomUUID()+']'),/unavailable/)
  assert.equal(selectUniverse(graph,'Consult @System').system,true)
  assert.equal(parsePage('/universe/'+one).screen,'universe')
  assert.equal(workspaceRoute(workspacePath('universe',two)).id,two)
})

test('a linked coordinator uses a one-use account lease and revocation closes storage',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'luma-universe-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const project={url:new URL(scope).origin,publishableKey:'sb_publishable_fixture_key'}
  const subject=scope.split('/').at(-1),recovery=createUniverseRecovery()
  const version=randomUUID(),ciphertext=await sealUniverseGraph(await universeKey(recovery,scope),version,newUniverse())
  const expires=Date.now()+60000
  // Fixture JWT fields are used only for the runtime's fast account check.
  // The stubbed Supabase response stands in for real RLS and JWT verification.
  const jwt='fixture.'+Buffer.from(JSON.stringify({sub:subject,iss:project.url+'/auth/v1',role:'authenticated',
    exp:Math.ceil(expires/1000)})).toString('base64url')+'.fixture'
  const hub={file:join(dir,'luma.json'),data:{cloud:{machineId:'fixture',key:'opaque fixture'}},save(){}}
  let request,live=true
  const cloud={signedIn:true,pairingOwner:self=>self==='owner-link',async send(message){request=message;return {ok:true}}}
  const runtime=universeRuntime(hub,cloud,{fetcher:async(url,{headers})=>{
    assert.equal(headers.Authorization,'Bearer '+jwt)
    assert.ok(url.startsWith(project.url))
    return Response.json(url.endsWith('/session_active')?live:[{version,ciphertext}])
  }})
  await assert.rejects(runtime.enrollment('guest',{op:'start'}),/owner workspace/)
  const {challenge}=await runtime.enrollment('owner-link',{op:'start'})
  assert.equal(challenge,request.challenge)
  const pub=await crypto.subtle.importKey('spki',Buffer.from(request.publicKey,'base64url'),
    {name:'RSA-OAEP',hash:'SHA-256'},false,['wrapKey'])
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt'])
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const box=await crypto.subtle.encrypt({name:'AES-GCM',iv,
    additionalData:Buffer.from('luma.universe.enroll.v1:'+challenge)},key,
    Buffer.from(JSON.stringify({jwt,scope,project,expires})))
  const finish={op:'finish',challenge,
    key:Buffer.from(await crypto.subtle.wrapKey('raw',key,pub,'RSA-OAEP')).toString('base64url'),
    box:Buffer.concat([iv,Buffer.from(box)]).toString('base64url'),
    dataKey:universeEncode(await universeKeyBytes(recovery,scope))}
  assert.deepEqual(await runtime.enrollment('owner-link',finish),{expires})
  assert.deepEqual(await runtime.enrollment('mac',{op:'status'}),{expires})
  await assert.rejects(runtime.enrollment('owner-link',finish),/Start enrollment again/)
  const {store,verify}=await runtime.connection('mac')
  assert.equal((await store.read()).row.version,version)
  live=false
  await assert.rejects(store.read(),error=>error.status===401)
  await runtime.enrollment('owner-link',{op:'remove'})
  assert.throws(verify,/access changed/)
  await assert.rejects(runtime.connection('mac'),/authorize or renew/)
})

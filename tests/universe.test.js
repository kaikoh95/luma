import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {recordLesson,selectUniverse,universeRuntime} from '../hub/universe.js'
import {universeClient,newUniverse} from '../web/universe-client.js'
import {createUniverseRecovery,openUniverseGraph,sealUniverseBytes,sealUniverseGraph,universeEncode,universeKey,universeKeyBytes,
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
  await assert.rejects(b.add(makeEntry({}),new File([input,new Uint8Array(1)],'larger.bin')),/25 MiB/)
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
  assert.equal(parsePage('/universes/'+one).screen,'universes')
  assert.equal(workspaceRoute(workspacePath('universes',two)).id,two)
  assert.equal(parsePage('/universe'),null)
  assert.equal(workspaceRoute('/workspace/universe'),undefined)
})

test('a linked coordinator uses a one-use account lease and revocation closes storage',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'luma-universe-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const project={url:new URL(scope).origin,publishableKey:'sb_publishable_fixture_key'}
  const subject=scope.split('/').at(-1),recovery=createUniverseRecovery()
  const version=randomUUID(),textId=randomUUID(),imageId=randomUUID(),privateKey=await universeKey(recovery,scope)
  const graph=newUniverse(),originalText='﻿Line one\r\nLine two\r\n'
  const image=Buffer.from([255,216,255,224,0,2,255,217])
  graph.entries.push(makeEntry({id:textId,text:'Keep secrets out of fixtures.',original:{id:textId,type:'text/plain'}}),
    makeEntry({id:imageId,text:'JPEG fixture',original:{id:imageId,type:'image/jpeg'}}))
  const sibling={...newUniverse(),id:randomUUID(),name:'Design studio',members:['studio','laptop']}
  const sketch=makeEntry({id:randomUUID(),title:'Studio sketch'})
  sibling.entries.push(sketch)
  graph.universes=[sibling]
  const ciphertext=await sealUniverseGraph(privateKey,version,graph)
  let encrypted={version,ciphertext},calls=0
  const originals=new Map([
    [textId,await sealUniverseBytes(privateKey,'original',textId,Buffer.from(originalText))],
    [imageId,await sealUniverseBytes(privateKey,'original',imageId,image)]
  ])
  const expires=Date.now()+60000
  // Fixture JWT fields are used only for the runtime's fast account check.
  // The stubbed Supabase response stands in for real RLS and JWT verification.
  const jwt='fixture.'+Buffer.from(JSON.stringify({sub:subject,iss:project.url+'/auth/v1',role:'authenticated',
    exp:Math.ceil(expires/1000)})).toString('base64url')+'.fixture'
  const hub={file:join(dir,'luma.json'),data:{cloud:{machineId:'fixture',key:'opaque fixture'}},save(){}}
  let request,live=true
  const cloud={signedIn:true,pairingOwner:self=>self==='owner-link',async send(message){request=message;return {ok:true}}}
  const runtime=universeRuntime(hub,cloud,{fetcher:async(url,{headers,method,body})=>{
    assert.equal(headers.Authorization,'Bearer '+jwt)
    assert.ok(url.startsWith(project.url))
    if(url.includes('/storage/')) return new Response(originals.get(url.split('/').at(-1)))
    if(method==='PATCH'){
      assert.ok(url.endsWith('version=eq.'+encrypted.version))
      encrypted=JSON.parse(body)
      return Response.json([{version:encrypted.version}])
    }
    return Response.json(url.endsWith('/session_active')?live:[encrypted])
  }})
  await assert.rejects(runtime.enrollment('guest',{op:'start'}),/owner workspace/)
  await writeFile(join(dir,'universe-system-guidance.txt'),'Internal prompt fixture',{mode:0o600})
  const guidance=(await runtime.retrieve('mac','Consult @System'))[0].text
  assert.match(guidance,/Luma workspace pages/)
  assert.match(guidance,/Internal prompt fixture/)
  await assert.rejects(runtime.retrieve('guest','Consult @System'),/owner workspace/)
  const {challenge}=await runtime.enrollment('owner-link',{op:'start',automatic:true})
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
  const mention='Use @Universe['+sketch.id+']'
  await assert.rejects(runtime.retrieve('mac',mention),/unavailable/)
  for(const machine of sibling.members){
    const [result]=await runtime.retrieve('mac',mention,[],{machine})
    assert.equal(result.origin,'linked/'+sibling.id)
    assert.equal(result.title,sketch.title)
  }
  const text=await runtime.retrieve('mac','Use @Universe['+textId+']')
  assert.equal(text[0].text,'Keep secrets out of fixtures.\n\n'+originalText)
  await assert.rejects(runtime.retrieve('mac','Use @Universe['+imageId+']'),/image-capable/)
  const photo=await runtime.retrieve('mac','Use @Universe['+imageId+']',[],{allowImage:true})
  assert.equal(photo[0].image,'data:image/jpeg;base64,'+image.toString('base64'))
  hub.agent={settings:()=>({provider:'local:fixture-mini'}),
    metrics:{track:async(self,id,category,execute)=>{assert.equal(category,'Universe');return execute()},
      agent:async(self,model,prompt,execute)=>execute()}}
  hub.withModel=async execute=>execute()
  hub.ai={agentModel:()=>({enabled:true,model:'fixture-mini'}),agentVariants:()=>[],
    async agentCompletion(id,prompt){
      calls++
      assert.deepEqual(Object.keys(JSON.parse(prompt.user)),['request','result','receipts','themes'])
      return {text:JSON.stringify({useful:true,title:'Keep the sample boundary',text:'Review the fixture receipts.',
        evidence:'The test verified the outcome.',theme:'Verification',tags:['fixture']})}
    }}
  const done={self:'mac',luma:true,state:'complete',turnId:randomUUID(),chatId:randomUUID(),
    text:'Verify the sample.',agent:{steps:[{title:'Check local fixture',state:'done'}]}}
  await runtime.review(done,{reply:'The test verified the outcome.'})
  await runtime.review(done,{reply:'The test verified the outcome.'})
  const learned=await openUniverseGraph(privateKey,encrypted)
  assert.equal(learned.proposals.length,0)
  assert.equal(learned.entries.at(-1).learning.evidence,'The test verified the outcome.')
  assert.equal(learned.entries.at(-1).use,'reference')
  assert.equal(calls,1)
  learned.settings.learning=false
  encrypted={version:randomUUID()}
  encrypted.ciphertext=await sealUniverseGraph(privateKey,encrypted.version,learned)
  await runtime.review({...done,turnId:randomUUID()},{reply:'The test verified the outcome.'})
  assert.equal(calls,1)
  live=false
  await assert.rejects(store.read(),error=>error.status===401)
  await runtime.enrollment('owner-link',{op:'remove'})
  assert.deepEqual(await runtime.enrollment('mac',{op:'status'}),{paused:true})
  await assert.rejects(runtime.enrollment('owner-link',{op:'start',automatic:true}),/sync is paused/)
  assert.throws(verify,/access changed/)
  await assert.rejects(runtime.connection('mac'),/Unlock Universe/)
})

test('machine scope gates mentions, standing instructions and upstream knowledge, while lines stay visual',()=>{
  const id=randomUUID(),other=randomUUID(),theme=randomUUID()
  const graph=newUniverse()
  graph.entries=[makeEntry({id,machine:'work'}),makeEntry({id:other,themes:[theme]})]
  graph.edges=[{from:id,to:'theme:'+theme,kind:'arrow'}]
  const read=(machine,target)=>selectUniverse(graph,'@Universe['+target+']',[],machine)
  assert.throws(()=>read('personal',id),/unavailable/)
  assert.equal(read('personal',other).relevant.length,0)
  assert.equal(read('work',other).relevant[0].id,id)
  graph.edges[0].kind='line'
  assert.equal(read('work',other).relevant.length,0)
  Object.assign(graph.entries[0],{apply:'always',use:'instruction',global:true})
  assert.equal(read('personal',other).always.length,0)
  assert.equal(read('work',other).always.length,1)
})

test('learning updates only the target machine and leaves shared knowledge intact',()=>{
  const graph={entries:[],themes:[]}
  const learn=(requestedTarget,text)=>recordLesson(graph,{title:'Build',text,evidence:'Result'},{tags:[]},
    {requestedTarget,turnId:randomUUID(),chatId:randomUUID()})
  const shared=learn('mac','General instructions')
  shared.machine=''
  const local=learn('mac','Local instructions')
  const remote=learn('desk','Other instructions')
  assert.equal(learn('mac','Revised instructions'),local)
  assert.equal(local.learning.action,'Updated')
  assert.equal(local.learning.previous,'Local instructions')
  assert.equal(remote.text,'Other instructions')
  assert.equal(shared.text,'General instructions')
  assert.equal(graph.entries.length,3)
})

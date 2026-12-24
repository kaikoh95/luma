// The indexed store in the pinned Chromium, with a profile folder of its own that is read after the browser closed.
// The coordinator is a stand-in in this process. No external request, and only synthetic text.
import assert from 'node:assert/strict'
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'
import * as vault from '../web/workspace-crypto.js'

const line='tests/workspace-replica-ui.js: an edit offline, the page is closed, a new page sends it. No word of the text is in the profile folder of the browser'
const account='0b8e6c1a-2f4d-4a7b-9c11-5d2e8f3a6b01'
const workspace='7c1d9e2f-8a3b-4c5d-9e6f-1a2b3c4d5e6f'
const word='zanzibarquokka',control='plaincontrolwombat'
const origin='https://replica.test'

const key=await vault.newKey(),sent=[],errors=[]
let online=false,envelope
async function submit(message){
  if(!online) return {ok:false,code:'coordinator_offline'}
  sent.push(message)
  return {ok:true,outcome:'applied',revision:1,n:1,held:null,line:'first'}
}
// One row, at n 1: a cursor that stands there gets nothing more.
async function feed({cursor}){
  if(!online) return {ok:false,code:'coordinator_offline'}
  const answer={ok:true,rows:[],next:1,snapshot:cursor===0,keyVersion:1,envelope,line:'first',
    ...cursor===0 && {ancestry:[]}}
  if(cursor>=1) return answer
  const row={kind:'note',id:'note-1',revision:1,title:'',status:'known',body:{text:sent[0].change.fields.text}}
  const box=await vault.seal(key,[account,workspace,'notes','note-1',1,1],new TextEncoder().encode(JSON.stringify(row)))
  return {...answer,rows:[{table:'notes',id:'note-1',revision:1,n:1,line:'first',
    box:Buffer.from(box).toString('base64url')}]}
}

// Every file of the profile that holds the word, in either of the two spellings a browser writes.
async function holding(dir,text){
  const found=[]
  for(const entry of await readdir(dir,{recursive:true,withFileTypes:true})){
    if(!entry.isFile()) continue
    const bytes=await readFile(join(entry.parentPath,entry.name))
    if(bytes.includes(text) || bytes.includes(Buffer.from(text,'utf16le'))) found.push(entry.name)
  }
  return found
}

const profile=await mkdtemp(join(tmpdir(),'luma-replica-ui-'))
let context
try{
  context=await chromium.launchPersistentContext(profile,{serviceWorkers:'block'})
  await context.exposeFunction('coordinatorSubmit',submit)
  await context.exposeFunction('coordinatorFeed',feed)
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin===origin && url.pathname==='/')
      return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><title>Replica test</title>'})
    if(url.origin===origin && ['/workspace-replica.js','/workspace-crypto.js'].includes(url.pathname))
      return route.fulfill({path:fileURLToPath(new URL('../web'+url.pathname,import.meta.url))})
    errors.push('Unexpected request')
    await route.abort()
  })

  // A page with a replica over the indexed store. The device keys are kept as a caller would keep them.
  async function start({locks=true}={}){
    const page=await context.newPage()
    page.setDefaultTimeout(8000)
    if(!locks) await page.addInitScript(()=>Object.defineProperty(navigator,'locks',{value:undefined}))
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(origin+'/')
    const publicKey=await page.evaluate(async({account,workspace})=>{
      const {createReplica,indexedStore}=await import('/workspace-replica.js')
      const {deviceKeys}=await import('/workspace-crypto.js')
      const db=await new Promise((resolve,reject)=>{
        const request=indexedDB.open('test.device',1)
        request.onupgradeneeded=()=>request.result.createObjectStore('kept')
        request.onsuccess=()=>resolve(request.result)
        request.onerror=()=>reject(request.error)
      })
      const run=(mode,operation)=>new Promise((resolve,reject)=>{
        const tx=db.transaction('kept',mode,{durability:'strict'})
        const request=operation(tx.objectStore('kept'))
        tx.oncomplete=()=>resolve(request.result)
        tx.onabort=()=>reject(tx.error)
      })
      let keys=await run('readonly',kept=>kept.get('device'))
      if(!keys){
        keys=await deviceKeys()
        await run('readwrite',kept=>kept.put(keys,'device'))
      }
      window.control=text=>run('readwrite',kept=>kept.put(text,'control'))
      window.replica=createReplica({store:indexedStore(account+'/'+workspace),
        link:{submit:window.coordinatorSubmit,feed:window.coordinatorFeed,acknowledge:async()=>({ok:true})},
        device:{id:'device-1',...keys},account,workspace,newId:()=>crypto.randomUUID()})
      await window.replica.open()
      return keys.publicKey
    },{account,workspace})
    envelope=await vault.wrap({key,keyVersion:1,workspace,recipient:publicKey})
    return page
  }

  const first=await start()
  const offline=await first.evaluate(async({word,control})=>{
    await window.control(control)
    await window.replica.edit({kind:'note',id:'note-1',change:{op:'create',fields:{text:'the '+word+' note'}}})
    await window.replica.sync()
    return window.replica.state('note-1')
  },{word,control})
  assert.equal(offline,'saved here',line)
  await first.close()
  assert.equal(sent.length,0,line)

  online=true
  const second=await start()
  const after=await second.evaluate(async()=>{
    const waiting=window.replica.state('note-1')
    const result=await window.replica.sync()
    return {waiting,result,state:window.replica.state('note-1'),outbox:window.replica.outbox().length,
      text:window.replica.rows()[0].row.body.text}
  })
  assert.deepEqual(after,{waiting:'saved here',result:{sent:1,received:1,held:0},state:'on your coordinator',
    outbox:0,text:'the '+word+' note'},line)
  assert.deepEqual(sent.map(message=>message.change.fields.text),['the '+word+' note'],line)
  assert.deepEqual(errors,[],line)

  await second.close()

  // Two tabs, once with Web Locks and once without them, where the store alone keeps them apart.
  const tabs='in the browser: two tabs, and a page closed right after edit resolved'
  online=false
  const create=({id,word})=>window.replica.edit({kind:'note',id,change:{op:'create',fields:{text:word+' '+id}}})
  const waiting=()=>window.replica.outbox().map(entry=>entry.id).sort()
  const expected=[]
  for(const locks of [true,false]){
    const one=await start({locks}),other=await start({locks})
    const ids=[0,1,2,3].map(i=>(locks?'locked-':'free-')+i)
    await Promise.all(ids.map((id,i)=>(i%2?other:one).evaluate(create,{id,word})))
    // Closed as soon as edit has resolved.
    const last=ids[0]+'-last'
    await one.evaluate(create,{id:last,word})
    await one.close()
    await other.close()
    expected.push(...ids,last)
    const third=await start()
    assert.deepEqual(await third.evaluate(waiting),[...expected].sort(),tabs)
    await third.close()
  }

  // The indexed store writes the changed records alone: the row, its entry and the line of the store.
  const counted=await start()
  const writes=await counted.evaluate(async()=>{
    let count=0
    for(const name of ['put','delete']){
      const whole=IDBObjectStore.prototype[name]
      IDBObjectStore.prototype[name]=function(...args){count++; return whole.apply(this,args)}
    }
    await window.replica.edit({kind:'note',id:'note-1',change:{op:'edit',fields:{title:'T'}}})
    return count
  })
  assert.equal(writes,3,'the indexed store writes three records for one edit')
  await counted.close()
  console.log('ok '+tabs)

  await context.close()
  context=undefined
  assert.notDeepEqual(await holding(profile,control),[],'the scan of the profile finds a word that was stored unsealed')
  assert.deepEqual(await holding(profile,word),[],line)
  console.log('ok '+line)
}finally{
  await context?.close()
  await rm(profile,{recursive:true,force:true})
}

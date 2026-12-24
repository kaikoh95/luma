// The outbox over IndexedDB in the pinned Chromium, with two tabs of one browser. No external request, and only
// synthetic text.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const reopened='in Chromium: put, the tab is ended before the answer, a new tab finds the item with the same key, text, references and files'
const sealed='nothing readable: the text is searched in every record of the database and not found. The key cannot be exported'
const apart='another scope and a sign-out leave no item, no draft and no key. Two tabs see one item and do not both send it: a Web Lock by key, and without it the key makes the repeat harmless'
const origin='https://outbox.test',word='zanzibarquokka',errors=[]
const sent={key:'5b1c7a0e-0000-4000-8000-000000000001',chat:'chat-1',text:'question '+word,
  references:[{kind:'note',id:'note-'+word}],machine:null,answer_only:false,local_only:false}

const browser=await chromium.launch()
try{
  const context=await browser.newContext({serviceWorkers:'block'})
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(url.origin===origin && url.pathname==='/')
      return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><title>Outbox test</title>'})
    if(url.origin===origin && url.pathname==='/chat-outbox.js')
      return route.fulfill({path:fileURLToPath(new URL('../web/chat-outbox.js',import.meta.url))})
    errors.push('Unexpected request')
    await route.abort()
  })
  async function tab(scope='scope-a',{locks=true}={}){
    const page=await context.newPage()
    page.setDefaultTimeout(8000)
    if(!locks) await page.addInitScript(()=>Object.defineProperty(navigator,'locks',{value:undefined}))
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(origin+'/')
    await page.evaluate(async scope=>{
      const {createOutbox}=await import('/chat-outbox.js')
      window.outbox=createOutbox({scope})
    },scope)
    return page
  }
  // Every object store with its records, each value written out as text, bytes included.
  const records=page=>page.evaluate(async()=>{
    const done=request=>new Promise((resolve,reject)=>{
      request.onsuccess=()=>resolve(request.result)
      request.onerror=()=>reject(request.error)
    })
    const db=await done(indexedDB.open('luma-chat-outbox'))
    const text=value=>{
      if(value instanceof ArrayBuffer || ArrayBuffer.isView(value))
        return new TextDecoder().decode(value)+new TextDecoder('utf-16le').decode(value)
      if(value && typeof value==='object') return Object.entries(value).map(([k,v])=>k+' '+text(v)).join(' ')
      return String(value)
    }
    const found=[]
    for(const scope of db.objectStoreNames){
      const table=db.transaction(scope).objectStore(scope)
      const [names,values]=await Promise.all([done(table.getAllKeys()),done(table.getAll())])
      names.forEach((name,i)=>found.push({scope,name,text:text(values[i])}))
    }
    db.close()
    return found
  })

  // The tab is ended while the send is out.
  const first=await tab()
  await first.evaluate(async({sent,word})=>{
    await outbox.put({...sent,draft:{files:[{name:word+'.txt',mime:'text/plain',bytes:new TextEncoder().encode(word)}]}})
    outbox.claim(sent.key,()=>new Promise(()=>{}))
  },{sent,word})
  await first.close()
  const second=await tab()
  const found=await second.evaluate(async()=>(await outbox.all(null))
    .map(item=>({...item,draft:item.draft.files.map(file=>[file.name,new TextDecoder().decode(file.bytes)])})))
  assert.deepEqual(found.map(({key,text,references,draft,state,kept})=>({key,text,references,draft,state,kept})),
    [{key:sent.key,text:sent.text,references:sent.references,draft:[[word+'.txt',word]],state:'sending',kept:'device'}],
    reopened)

  await second.evaluate(word=>outbox.draft('chat-2',{text:'draft '+word,references:[],files:[]}),word)
  const held=await records(second)
  assert.deepEqual(held.map(record=>record.name).sort(),['draft:chat-2','item:'+sent.key,'key'],sealed)
  assert(!held.some(record=>record.text.includes(word)),sealed)
  assert.equal(await second.evaluate(async()=>{
    const db=await new Promise(resolve=>{indexedDB.open('luma-chat-outbox').onsuccess=e=>resolve(e.target.result)})
    const key=await new Promise(resolve=>{
      db.transaction('scope-a').objectStore('scope-a').get('key').onsuccess=e=>resolve(e.target.result)
    })
    db.close()
    if(key.extractable) return 'extractable'
    return crypto.subtle.exportKey('raw',key).then(()=>'exported',error=>error.name)
  }),'InvalidAccessError',sealed)

  // Two tabs, one item: while one sends, the other is not given it.
  async function both(one,two){
    await one.evaluate(key=>new Promise(started=>{
      window.sending=outbox.claim(key,()=>new Promise(end=>{window.end=end; started()}))
    }),sent.key)
    const other=await two.evaluate(key=>outbox.claim(key,item=>item.key),sent.key)
    await one.evaluate(async()=>{end(); await sending})
    return other
  }
  const third=await tab()
  assert.equal(await both(second,third),null,apart)
  const bare=await tab('scope-a',{locks:false}),other=await tab('scope-a',{locks:false})
  assert.equal(await both(bare,other),sent.key,apart)

  // A sign-out, then another scope over what a first one left.
  await third.evaluate(()=>outbox.clear())
  assert.deepEqual(await records(third),[],apart)
  await third.evaluate(async({sent})=>{
    await outbox.put(sent)
    await outbox.draft('chat-2',{text:'unsent'})
  },{sent})
  const next=await tab('scope-b')
  assert.deepEqual(await next.evaluate(()=>outbox.all(null)),[],apart)
  assert.deepEqual(await records(next),[],apart)
  assert.deepEqual(errors,[])
  console.log('chat-outbox-ui: ok')
}finally{
  await browser.close()
}

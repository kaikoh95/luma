import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {after,before,test} from 'node:test'
import {chromium} from 'playwright'
import {seal,unseal} from '../hub/cloud.js'

const origin='https://workspace.example.test'
const token=()=>randomBytes(32).toString('base64url')
const peer=()=>({id:randomUUID(),pin:randomBytes(32).toString('hex'),token:token()})
const account=token()
let browser
before(async()=>{
  browser=await chromium.launch({channel:existsSync('/Applications/Google Chrome.app')?'chrome':undefined})
})
after(()=>browser?.close())

// Every context is a fresh browser profile. Serve only the two production
// modules, with real WebCrypto and origin-scoped browser storage.
async function client(t,send){
  const context=await browser.newContext({serviceWorkers:'block'})
  const unexpected=[]
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if([origin,'https://other.example.test'].includes(url.origin) && !url.search){
      if(url.pathname==='/') return route.fulfill({contentType:'text/html',
        body:'<!doctype html><link rel="icon" href="data:,">'})
      if(['/workspace-pools.js','/workspace-chat.js'].includes(url.pathname))
        return route.fulfill({path:fileURLToPath(new URL('./public'+url.pathname,import.meta.url))})
    }
    unexpected.push(url.pathname)
    return route.abort()
  })
  t.after(async()=>{
    await context.close()
    assert.deepEqual(unexpected,[])
  })
  const page=await context.newPage()
  await page.exposeFunction('send',send)
  async function visit(site=origin){
    await page.goto(site)
    await page.evaluate(async raw=>{
      const api=await import('/workspace-pools.js')
      const {createChats}=await import('/workspace-chat.js')
      const key=await api.accountKey(raw)
      window.link=async(target,options)=>{
        const {pool}=await api.linkPool(key,target,send,options)
        return {pool,protected:api.privateChatKey(pool) instanceof CryptoKey}
      }
      window.openLinks=async(rows,other)=>{
        window.links=await api.openPools(other?await api.accountKey(other):key,rows)
        return links
      }
      window.backup=index=>api.exportPoolKey(links[index])
      window.forget=index=>api.forgetPoolKey(links[index])
      window.restore=async(index,file,other)=>api.importPoolKey(other?await api.accountKey(other):key,links[index],file)
      window.historyFor=async(index,snapshot,accountOnly=false)=>{
        const pool=links[index]
        const chat=createChats({pool:pool.pool,key:accountOnly?key:api.privateChatKey(pool)??key,
          load:async()=>snapshot??{revision:0,box:null},
          save:async({revision,box})=>(snapshot={revision:revision+1,box})})
        if(!snapshot){
          await chat.append('example',{role:'user',text:'Private conversation'})
          return snapshot
        }
        await chat.refresh()
        return chat.messages('example')[0].text
      }
    },account)
  }
  await visit()
  return {page,visit,open:(rows,other)=>page.evaluate(([r,k])=>openLinks(r,k),[rows,other]),
    restore:(file,other)=>page.evaluate(([f,k])=>restore(0,f,k),[file,other])}
}

// A synthetic coordinator confirms one encrypted state exchange per link.
// Model the relay separately so imports and local reads cannot call it.
function coordinator(targets){
  const calls=[],rows=[]
  const send=packet=>{
    calls.push(packet)
    const target=targets.find(x=>x.pin===packet.pin)
    assert.ok(target)
    if(packet.op==='send'){
      assert.deepEqual(Object.keys(packet).sort(),['box','op','pin'])
      const key=createHash('sha256').update(target.token).digest('hex')
      const {op,request}=unseal(packet.box,key,target.pin,'request')
      assert.equal(op,'state')
      const data={self:target.id,browserSession:{},account:{name:'Alex'},
        pool:{coordinatorId:'host'},devices:[{id:'host',name:'Studio'}]}
      return {receipt:token(),box:seal({request,status:200,data},key,target.pin,'response')}
    }
    assert.equal(packet.op,'link')
    assert.deepEqual(Object.keys(packet).sort(),['box','op','pin','receipt'])
    const grant={id:randomBytes(16).toString('hex'),expires:Date.now()+600000}
    rows.push({...grant,box:packet.box})
    return grant
  }
  return {calls,rows,send}
}

function locked(pool,row){
  assert.equal(pool.locked,true)
  assert.equal(pool.pool,row.id)
  assert.equal(pool.lockedBox,row.box)
  assert.equal(pool.expires,row.expires)
  assert.ok(pool.title)
  for(const field of ['pin','token','id']) assert.equal(Object.hasOwn(pool,field),false)
}

test('protected pools require the right account, origin and browser key, including for chat history',async t=>{
  const targets=[peer(),peer(),peer()]
  const {calls,rows,send}=coordinator(targets)
  const owner=await client(t,send)
  for(const [index,target] of targets.entries()){
    const linked=await owner.page.evaluate(([p,i])=>link(p,i<2?{privateLink:true}:undefined),[target,index])
    assert.equal(linked.protected,index<2)
    assert.deepEqual(linked.pool,{...target,pool:rows[index].id,expires:rows[index].expires,title:'Studio · Alex'})
  }
  assert.equal(calls.length,6)
  await owner.visit()
  const reopened=await owner.open(rows)
  assert.deepEqual(reopened.map(p=>p.token),targets.map(x=>x.token))
  const transfer=await owner.page.evaluate(()=>backup(0))
  assert.equal(typeof transfer,'string')
  assert.ok(transfer.length>0)
  await assert.rejects(owner.page.evaluate(()=>backup(2)),/protected Constellation/)
  const history=await owner.page.evaluate(()=>historyFor(0))
  assert.ok(!history.box.includes('Private conversation'))
  for(const value of [targets[0].token,targets[0].pin,account,'Studio'])
    assert.ok(!transfer.includes(value) && !rows[0].box.includes(value))
  const encryptedKey=transfer.split('.').at(-1)
  assert.ok(encryptedKey.length>40)
  assert.ok(!JSON.stringify([calls,reopened]).includes(encryptedKey))
  locked((await owner.open([rows[0]],token()))[0],rows[0])

  const other=await client(t,send)
  const [first,second,ordinary]=await other.open(rows)
  locked(first,rows[0])
  locked(second,rows[1])
  assert.deepEqual(ordinary,reopened[2])
  await assert.rejects(other.page.evaluate(()=>backup(0)),/protected Constellation/)
  await assert.rejects(other.page.evaluate(h=>historyFor(0,h,true),history),/could not be verified/)
  await assert.rejects(other.restore(transfer,token()),/account and Constellation/)
  await assert.rejects(other.restore(transfer.slice(0,-4)),/account and Constellation/)
  await assert.rejects(other.page.evaluate(f=>restore(1,f),transfer),/account and Constellation/)
  const corrupted={...rows[0],box:rows[0].box.slice(0,-5)}
  await other.open([corrupted])
  await assert.rejects(other.restore(transfer),/account and Constellation/)
  assert.equal(await other.page.evaluate(()=>localStorage.length),0)
  await other.visit('https://other.example.test')
  locked((await other.open([rows[0]]))[0],rows[0])
  await assert.rejects(other.restore(transfer),/account and Constellation/)
  await other.visit()
  await other.open(rows)
  await other.restore(transfer)
  await other.visit()
  const imported=await other.open(rows)
  assert.deepEqual(imported[0],reopened[0])
  locked(imported[1],rows[1])
  assert.equal(await other.page.evaluate(h=>historyFor(0,h),history),'Private conversation')
  await other.page.evaluate(()=>forget(0))
  assert.equal(await other.page.evaluate(()=>localStorage.length),0)
  locked((await other.open(rows))[0],rows[0])
  assert.equal(calls.length,6)
})

test('unavailable browser storage stops private linking before contacting a machine',async t=>{
  const target=peer()
  const {calls,send}=coordinator([target])
  const {page}=await client(t,send)
  await page.evaluate(()=>{
    Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Blocked','SecurityError')}})
  })
  await assert.rejects(page.evaluate(p=>link(p,{privateLink:true}),target),/browser storage/)
  assert.equal(calls.length,0)
  assert.equal((await page.evaluate(p=>link(p),target)).protected,false)
  assert.equal(calls.length,2)
})

test('a failed state check leaves no key, but a lost link acknowledgement is recoverable',async t=>{
  const target=peer()
  const {calls,rows,send}=coordinator([target])
  let disconnect='send'
  const {page,visit,open}=await client(t,packet=>{
    const answer=send(packet)
    if(packet.op===disconnect) throw Error('Lost reply')
    return answer
  })
  const linkPrivate=()=>page.evaluate(p=>link(p,{privateLink:true}),target)
  await assert.rejects(linkPrivate(),/Lost reply/)
  assert.equal(rows.length,0)
  assert.equal(await page.evaluate(()=>localStorage.length),0)
  disconnect='link'
  await assert.rejects(linkPrivate(),/Lost reply/)
  assert.equal(rows.length,1)
  await visit()
  const [pool]=await open(rows)
  assert.equal(pool.token,target.token)
  assert.deepEqual(calls.map(c=>c.op),['send','send','link'])
})

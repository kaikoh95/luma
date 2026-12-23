// The engine and a real tab together (Contract 3F): the owner's command and an agent's request run from their cards
// to presses in a real page of the pinned Chromium. All synthetic.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {createTabWorld,pageServer} from './simulator/tab-world.js'

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(condition,what){
  for(const end=Date.now()+10000;Date.now()<end;await sleep(20)) if(await condition()) return
  assert.fail('Timed out waiting for '+what)
}
const click=name=>({op:'click',role:'button',name})
const four=['One','Two','Three','Four'].map(click)

let pages,netLog,folder
before(async()=>{
  folder=mkdtempSync(join(tmpdir(),'luma-tab-world-'))
  netLog=join(folder,'net.json')
  pages=await pageServer()
})
beforeEach(()=>pages.reset())
after(async()=>{
  await pages?.close()
  rmSync(folder,{recursive:true,force:true})
})

async function world(t,options){
  const made=await createTabWorld({pages,requester:'app',steps:four,...options})
  t.after(()=>made.close())
  await made.release()
  return made
}
// What the page reports arrives on its own, after the answer.
async function reported(made,count){
  await until(()=>made.landed().length>=count,count+' clicks')
  await sleep(200)
  return made.landed()
}
const cards=surface=>surface.waiting()
// The presence of a test that presses by itself: the proof that the surface puts on its channel.
const present={check:channel=>({ok:Boolean(channel.proof),proofClass:channel.proof||'none'})}

// The receipt that the result names, as the journal holds it.
const receiptOf=(made,result)=>made.world.parts.journal.view.receipt(result.ids.receipt)

test('the owner\'s command goes through its card to four presses in the page, and the receipt names the tab, its generation and four inputs',async t=>{
  const made=await world(t)
  const result=await made.task()
  assert.equal(result.state,'done',JSON.stringify(result))
  assert.deepEqual(await reported(made,4),['One','Two','Three','Four'])
  const events=pages.events()
  assert.deepEqual(events.filter(one=>one.type==='pointerdown').map(one=>one.name),['One','Two','Three','Four'])
  assert.ok(events.every(one=>one.trusted))
  t.diagnostic('the page recorded: '+events.map(one=>one.type+' '+one.name+(one.trusted?'':' (untrusted)')).join(', '))
  const receipt=receiptOf(made,result)
  assert.equal(receipt.proof,'dispatched')
  assert.equal(receipt.evidence.ref,made.tab+'#4')
  assert.equal(receipt.revision,made.tabs.show(made.tab).revision)
  assert.ok(receipt.revision>made.revision,'the owner has the tab again under a new generation')
})

test('an agent\'s request does the same after two cards, and the second card shows the site, the goal, the machine and the steps',async t=>{
  const made=await world(t,{requester:'agent',presence:present})
  const first=await made.task()
  const [start]=await cards(made.app)
  assert.equal(start.card.action,'luma.ask',JSON.stringify(first))
  assert.deepEqual(made.landed(),[])
  await made.app.press({handoff:start.handoff,decision:'approve'})
  let second
  await until(async()=>(second=(await cards(made.app)).find(one=>one.card.action==='browser.act')),'the second card')
  assert.deepEqual(made.landed(),[],'nothing lands before the second press')
  const shown=JSON.stringify(second.card)
  assert.ok(shown.includes('https://site.example/form'),'the site: '+shown)
  assert.ok(shown.includes('Press the buttons of the synthetic form'),'the goal: '+shown)
  assert.equal(second.card.machine,made.input.machine,'the machine')
  const steps=second.card.fields.find(field=>field.name==='steps')
  assert.ok(steps,'the steps: '+shown)
  for(const {name} of four) assert.ok(JSON.stringify(steps).includes(name),name)
  const result=await made.app.press({handoff:second.handoff,decision:'approve'})
  assert.deepEqual(await reported(made,4),['One','Two','Three','Four'],JSON.stringify(result))
})

test('a tab that navigated while the card waited: the press ends blocked with stale_revision and nothing lands',async t=>{
  const made=await world(t,{presence:present})
  await made.task()
  const [card]=await cards(made.app)
  await made.tabs.held(made.tab).page.reload()
  assert.ok(made.tabs.show(made.tab).revision>made.revision)
  const result=await made.app.press({handoff:card.handoff,decision:'approve'})
  assert.equal(result.state,'blocked',JSON.stringify(result))
  assert.equal(result.problem,'stale_revision')
  await sleep(300)
  assert.deepEqual(pages.events(),[])
})

test('the page server sees no request that it did not serve, and no host is looked up outside',async t=>{
  const connects=[]
  const watched={...pages,args:[...pages.args,'--log-net-log='+netLog,'--net-log-capture-mode=Default'],
    connect:(port,host)=>{ connects.push(host+':'+port); return pages.connect() }}
  const made=await createTabWorld({pages:watched,requester:'app',steps:four})
  await made.release()
  await made.task()
  await reported(made,4)
  await made.close()
  assert.ok(pages.requests().length>0)
  assert.deepEqual(pages.requests().filter(one=>one.plain || one.host!=='site.example'
    || !['/form','/event'].includes(one.path)),[])
  assert.deepEqual(connects.filter(one=>one!=='site.example:443'),[])
  // the browser's own record of what it asked the system or a name server
  const log=JSON.parse(readFileSync(netLog,'utf8'))
  const lookups=Object.entries(log.constants.logEventTypes)
    .filter(([name])=>/^HOST_RESOLVER_(SYSTEM_TASK|DNS_TASK|MDNS_TASK)$/.test(name)).map(([,id])=>id)
  assert.ok(lookups.length>0)
  assert.ok(log.events.some(one=>JSON.stringify(one.params??{}).includes('site.example')),'the record is the run\'s own')
  assert.deepEqual(log.events.filter(one=>lookups.includes(one.type)).map(one=>one.params),[])
})

test('tests/engine-parts.test.js, unchanged: hub/engine-parts.js names every new file, and hub/server.js reaches none of them',()=>{
  const env={...process.env}
  delete env.NODE_TEST_CONTEXT
  execFileSync(process.execPath,['--test','--test-timeout=60000','tests/engine-parts.test.js'],
    {cwd:fileURLToPath(new URL('..',import.meta.url)),env,timeout:90000,stdio:'pipe'})
})

test('the page server records a plain HTTP request with its host',async()=>{
  const socket=pages.connect()
  let answer=''
  await new Promise((resolve,reject)=>{
    socket.setTimeout(5000,()=>reject(new Error('no answer')))
    socket.on('error',reject)
    socket.on('data',chunk=>{ answer+=chunk })
    socket.on('end',resolve)
    socket.write('GET /private HTTP/1.1\r\nHost: 127.0.0.1:9043\r\nConnection: close\r\n\r\n')
  })
  assert.match(answer,/^HTTP\/1\.1 404 /)
  assert.deepEqual(pages.requests(),[{host:'127.0.0.1:9043',path:'/private',plain:true}])
})

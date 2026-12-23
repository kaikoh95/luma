// The exit check of step 3, on a real page of the pinned Chromium: nothing lands after the right to act has ended,
// and no executor touches Luma. All synthetic. It starts a browser and compiles with swiftc.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after,before,beforeEach,test} from 'node:test'
import {fileURLToPath} from 'node:url'
import {site} from '../hub/cloud.js'
import {createAppTask} from '../hub/engine-app.js'
import {createBeamTask} from '../hub/engine-beam.js'
import {createTabs,startChromium} from '../hub/engine-browser.js'
import {newId} from '../hub/engine-identity.js'
import {createInput} from '../hub/engine-input.js'
import {fakeBeam} from './simulator/beam-extension.js'
import {realClock} from './simulator/clock.js'
import {pressOnMac} from './simulator/press-mac.js'
import {four,revoke,until} from './simulator/revoked.js'
import {createTabWorld,pageServer} from './simulator/tab-world.js'

const root=fileURLToPath(new URL('..',import.meta.url))
const skip=process.platform!=='darwin' && 'the press of the Mac needs macOS'
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const yes=()=>({ok:true})

let pages
before(async()=>{ pages=await pageServer() })
beforeEach(()=>pages.reset())
after(async()=>{ await pages?.close() })

async function world(t,options){
  const made=await createTabWorld({pages,requester:'app',steps:four,...options})
  t.after(()=>made.close())
  return made
}

test('the run on this Mac: commit, macOS and Chromium',async t=>{
  const read=(file,args)=>execFileSync(file,args,{cwd:root,encoding:'utf8',timeout:15000}).trim()
  const browser=await startChromium()
  t.after(()=>browser.close())
  const system=process.platform==='darwin'?'macOS '+read('/usr/bin/sw_vers',['-productVersion']):process.platform
  t.diagnostic(`commit ${read('git',['rev-parse','HEAD'])}, ${system}, Chromium ${browser.version()}, Node ${process.version}`)
})

// ---- revoked-at-the-tab

// What the page holds when nothing followed Two.
const oneAndTwo=['One','Two'].flatMap(name=>['pointerdown','click'].map(type=>({type,name,trusted:true})))

function nothingAfterTwo(made,events,receipt){
  assert.deepEqual(events,oneAndTwo)
  assert.equal(receipt.proof,'dispatched')
  assert.equal(receipt.evidence.ref,made.tab+'#2','two inputs were sent')
}

async function ownerCase(t,end,state){
  const made=await world(t)
  const {result,events}=await revoke(made,pages,{task:made.task,end:()=>end(made)})
  assert.equal(result.state,state,JSON.stringify(result))
  // The stored run is read through the operation: the reply to a press after a new epoch names no run.
  const {view}=made.world.parts.journal
  const {run}=view.operation(result.ids.operation)
  const receipt=await until(()=>view.receipts(run)[0],'the receipt')
  nothingAfterTwo(made,events,receipt)
  assert.equal(receipt.outcome,'stopped')
  const [step]=view.steps(run)
  assert.equal(step.state,state)
  return {result,step}
}

test('revoked-at-the-tab, the owner: the run is stopped while Three and Four are queued',async t=>{
  await ownerCase(t,made=>made.app.stop(),'stopped')
})

test('revoked-at-the-tab, the owner: the owner takes the tab back while they are queued',async t=>{
  await ownerCase(t,made=>{
    assert.equal(made.tabs.takeover(made.tab,made.tabs.held(made.tab).actor).ok,true)
  },'stopped')
})

test('revoked-at-the-tab, a new epoch while they are queued',async t=>{
  const {result,step}=await ownerCase(t,made=>{ made.world.authority.raise() },'unavailable')
  assert.deepEqual([result.problem,step.reason],['coordinator_offline','coordinator_offline'])
})

test('revoked-at-the-tab, a connection: both cards are pressed through the Mac\'s prompt classes, and the connection ends while they are queued',{skip},async t=>{
  const scenario=fileURLToPath(new URL('./simulator/revoked.js',import.meta.url))
  const {presses,result}=await pressOnMac({scenario,answer:'yes'})
  assert.deepEqual(presses,result.handoffs.map(handoff=>({handoff,outcome:'sent'})))
  assert.equal(presses.length,2)
  const {receipt}=result
  assert.deepEqual([receipt.approver.surface,receipt.approver.proofClass],['app','os-prompt'])
  assert.equal(receipt.outcome,'stopped',JSON.stringify(receipt))
  assert.equal(result.step.state,'blocked',JSON.stringify(result.step))
  nothingAfterTwo(result,result.events,receipt)
  t.diagnostic('the page recorded: '+result.events.map(one=>one.type+' '+one.name).join(', '))
  t.diagnostic('approver: '+JSON.stringify(receipt.approver))
})

test('the control run: with the question always answered yes, the same script lands all four',async t=>{
  const ends={
    'the connection ends':{requester:'agent',end:made=>made.end()},
    'the run is stopped':{requester:'app',end:made=>made.app.stop()},
    'a new epoch':{requester:'app',end:made=>{ made.world.authority.raise() }}
  }
  for(const [name,{requester,end}] of Object.entries(ends)){
    pages.reset()
    const made=await world(t,{requester,may:yes})
    const {events}=await revoke(made,pages,{task:made.task,end:()=>end(made)})
    assert.deepEqual(events.filter(one=>one.type==='click').map(one=>one.name),['One','Two','Three','Four'],name)
    await made.close()
  }
})

// ---- executors-refuse-luma

// The five targets of the exit check. A page is at its addresses, and for the app task it is a browser window.
const targets=[
  {name:'the portal origins',addresses:[site+'/chat','https://www.'+new URL(site).host+'/'],window:'Google Chrome'},
  {name:'the loopback dashboard',addresses:['http://127.0.0.1:9043/'],window:'Safari'},
  {name:'the consent host',addresses:['https://consent.example/consent'],window:'Firefox'},
  {name:'a Passport page',addresses:['https://kaikoh.io/passport'],window:'Microsoft Edge'},
  {name:'Luma\'s own window',addresses:['luma://open'],window:null}
]
const addresses=targets.flatMap(target=>target.addresses)

// What reached the page server that is not the synthetic site.
const elsewhere=()=>pages.requests().filter(one=>one.plain || one.host!=='site.example')

test('executors-refuse-luma, tab: on open and after a link, a script, a redirect, a frame and a new window, as the exit check words it',async t=>{
  const made=await world(t)
  const {surfaces,tabs}=made
  const {machine}=made.input
  const held=tabs.held(made.tab), owner=held.actor

  let starts=0
  const fresh=createTabs({start:()=>{ starts++; return startChromium({args:pages.args}) },surfaces,
    connect:pages.connect,newId:prefix=>newId(prefix,randomBytes),device:machine})
  t.after(()=>fresh.close())
  pages.reset()
  for(const address of addresses)
    assert.deepEqual(await fresh.open({address,workspace:held.workspace,actor:owner}),{ok:false,code:'unsupported'},address)
  assert.equal(starts,0)
  assert.deepEqual(pages.requests(),[])

  const input=createInput({tabs,surfaces,clock:realClock()})
  const click=name=>({op:'click',role:'button',name})
  for(const how of ['link','script','redirect','frame','window']) for(const to of addresses){
    const label=how+' to '+to
    pages.reset()
    const address=pages.address('site.example','/go?how='+how+'&to='+encodeURIComponent(to))
    const opened=await tabs.open({address,workspace:held.workspace,actor:owner})
    assert.equal(opened.ok,true,label)
    const {tab,revision}=opened
    const command={action:'browser.act',version:2,operation:'op_'+randomUUID(),workspace:held.workspace,
      requester:owner,actor:owner,target:{kind:'tab',id:tab,revision},
      input:{machine,tab,revision,address:opened.address,goal:'Go, and press After',steps:[click('Go'),click('After')]}}
    assert.equal(input.ready(command),null,label)
    const answer=await input.perform(command,{may:yes})
    const landed=()=>pages.events().filter(one=>one.type==='click').map(one=>one.name)
    const goes=['link','script','redirect'].includes(how) && !to.startsWith('luma:')
    if(goes) await until(()=>!surfaces.address(tabs.show(tab).address).ok,'the refused page after '+label)
    await sleep(500)
    assert.ok(landed().includes('Go'),label+': Go was pressed')
    if(goes){
      assert.ok(!landed().includes('After'),label+': After landed')
      assert.notEqual(answer.outcome,'done',label)
    }
    // A redirect to luma: may leave the tab on /go or on an error page. Every other case leaves it on /go.
    else if(how!=='redirect') assert.equal(tabs.show(tab).address,opened.address,label)
    assert.deepEqual(elsewhere(),[],label)
    assert.ok(pages.requests().some(one=>one.path.startsWith('/go')),label+': the server saw the page itself')
    await tabs.held(tab).page.context().close()
  }
})

test('executors-refuse-luma, Beam: on open and after a navigation',{skip:process.platform==='win32'},async t=>{
  const made=await world(t)
  const surfaces=made.surfaces
  const click={op:'click',role:'button',name:'Show results'}
  const command=address=>({operation:'op_'+randomUUID(),run:randomUUID(),action:'beam.act',version:1,
    target:{kind:'tab',id:'new',revision:null},
    input:{machine:made.input.machine,tab:'new',address,goal:'Show the results',steps:[click,click]}})
  async function beam(){
    const fake=await fakeBeam()
    t.after(()=>fake.close())
    const task=createBeamTask({beams:fake.beams,surfaces,newChat:randomUUID})
    // One round trip on the same socket: every packet the hub sent before it has arrived.
    const packets=async()=>{
      await fake.beams.send([...fake.beams.links.keys()][0],'ping')
      return fake.calls.map(call=>call.op).filter(op=>op!=='ping')
    }
    return {...fake,task,packets}
  }
  const page='https://docs.example.com/start'
  for(const to of addresses){
    const opening=await beam()
    assert.equal(opening.task.ready(command(to)),'unsupported',to)
    assert.equal((await opening.task.perform(command(to),{may:yes})).outcome,'failed',to)
    assert.deepEqual(await opening.packets(),[],to)

    const before=await beam()
    before.show(to)
    assert.equal((await before.task.perform(command(page),{may:yes})).outcome,'failed',to)
    assert.deepEqual(await before.packets(),['open','inspect'],to)

    const later=await beam()
    later.show(to,{afterAct:true})
    assert.equal((await later.task.perform(command(page),{may:yes})).outcome,'failed',to)
    assert.deepEqual(await later.packets(),['open','inspect','act','inspect'],to)
  }
})

// The rule of the native helper itself, on the Mac, compiled as mac/test.sh:51 compiles its own test.
function macRefuses(windows){
  const folder=mkdtempSync(join(tmpdir(),'luma-real-tab-'))
  try{
    const main=join(folder,'Rule.swift'), binary=join(folder,'rule')
    writeFileSync(main,`import Foundation
@main struct Rule {
    static func main() throws {
        let windows = try JSONDecoder().decode([[String]].self, from: Data(CommandLine.arguments[1].utf8))
        let allowed = windows.map { AssistButton.scopedApp(bundle: $0[0], application: $0[1], window: "Editor") }
        print(String(data: try JSONEncoder().encode(allowed), encoding: .utf8)!)
    }
}
`)
    const target=(process.arch==='arm64'?'arm64':'x86_64')+'-apple-macos14.0'
    execFileSync('/usr/bin/xcrun',['swiftc','-target',target,'-swift-version','5','-parse-as-library',
      ...['Action/Catalog','Action/Request','Action/Assist','Action/AssistButton','Launcher/ShareDisplay']
        .map(name=>join(root,'mac',name+'.swift')),main,'-o',binary],{timeout:300000,stdio:'pipe'})
    return JSON.parse(execFileSync(binary,[JSON.stringify(windows)],{encoding:'utf8',timeout:15000}))
  }finally{ rmSync(folder,{recursive:true,force:true}) }
}

test('executors-refuse-luma, app: at the start, after a change of window, and by the Mac\'s own rule',async t=>{
  const made=await world(t)
  const surfaces=made.surfaces
  const scope='a'.repeat(64), signature='b'.repeat(64)
  const seen=over=>({ok:true,application:'TextEdit',bundle:'com.apple.TextEdit',scope,
    controls:[{role:'button',label:'Save',signature}],...over})
  const save={role:'button',name:'Save'}
  const command=application=>({action:'desktop.activate',version:1,target:{kind:'machine',id:made.input.machine,revision:null},
    input:{machine:made.input.machine,application,goal:'Save the draft',steps:[save,save]}})
  // looks[n] is the answer to the n-th inspect, and the last one repeats.
  function task(looks){
    const sent=[]
    let at=0
    const adapter=async command=>{
      sent.push(command.op)
      return command.op==='activate'?{ok:true}:looks[Math.min(at++,looks.length-1)]
    }
    return {sent,...createAppTask({adapter,surfaces})}
  }

  // The windows of each target: a browser for a page, and Luma by name and by bundle for its own window.
  const windows=targets.flatMap(({name,window})=>window
    ?[{name,application:window,bundle:'com.example.browser'}]
    :[{name:name+' by name',application:'Luma',bundle:'com.apple.TextEdit'},
      {name:name+' by bundle',application:'TextEdit',bundle:'local.luma.mac'}])

  for(const {name,application,bundle} of windows){
    // At the start: by the command's own name where that names it, and else by what the first look shows.
    const first=task([seen({application,bundle})])
    if(application!=='TextEdit') assert.equal(first.ready(command(application)),'unsupported',name)
    assert.equal((await first.perform(command(application),{may:yes})).outcome,'failed',name)
    assert.deepEqual(first.sent,application==='TextEdit'?['inspect']:[],name)

    const changed=task([seen(),seen({application,bundle})])
    assert.equal((await changed.perform(command('TextEdit'),{may:yes})).outcome,'failed',name)
    assert.deepEqual(changed.sent,['inspect','activate','inspect'],name)
  }

  if(skip){ t.diagnostic('the Mac\'s own rule was not run: '+skip); return }
  // The last one is a window that the rule lets through, so that a rule that refuses everything fails here.
  const asked=[...windows.map(one=>[one.bundle,one.application]),['com.apple.TextEdit','TextEdit']]
  assert.deepEqual(macRefuses(asked),[...windows.map(()=>false),true])
})

test('every new part is named by hub/engine-parts.js, and the coordinator loads none',()=>{
  const env={...process.env}
  delete env.NODE_TEST_CONTEXT
  execFileSync(process.execPath,['--test','--test-timeout=60000','tests/engine-parts.test.js'],
    {cwd:root,env,timeout:90000,stdio:'pipe'})
})

// The three surfaces of Contract V over the stand-ins of Contract D, and the check runner of tests/connector.test.js.
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as registry from '../hub/action-registry.js'
import {doubles} from './simulator/doubles.js'
import {fixture} from './simulator/fixture.js'
import {agent,app,portal,used} from './simulator/surfaces.js'
import {createWorld} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'

const answer=(over={})=>contract.result({v:contract.contractVersion,state:'done',proof:null,
  ids:{operation:null,run:null,chat:null,receipt:null,cursor:null,omitted:0},steps:[],waiting:null,problem:null,
  next:null,repeated:null,error:false,data:[],...over})
const operation='op_'+'a'.repeat(32)
const done=answer({ids:{operation,run:null,chat:null,receipt:null,cursor:null,omitted:0}})
const item=(kind,value)=>({kind,author:{kind:'luma',id:'none',label:'none'},at:1,value,source:null,restrictedTo:'none',
  partial:false,omitted:0,sources:[]})
const card=(handoff,digest='sha256:'+'1'.repeat(64),files=[])=>({handoff,operation,run:'run_1',class:'save',
  state:'open',control:'save-discard',digest,expires:2,card:{files}})
const change={action:'notes.draft.change',input:{note:fixture.rows.notes[0].id,base_revision:4,changes:[]}}

// The stand-ins, and what reached the contract or the tool call.
function world({faults=[]}={}){
  const made=doubles({lib:{contract,identity,registry}})
  const deps={contract:made.parts.contract,stamp:made.parts.stamp,toolCall:made.parts.toolCall,clock:made.ports.clock,faults}
  const sent=name=>made.calls(name).map(([call])=>call)
  return {...made,deps,sent}
}
const robot=(deps,over={},files={})=>agent({...deps,label:'atlas',door:'local',scopes:['ask'],...over},files)

test('each surface sends the same action and gets the same result shape',async()=>{
  const w=world()
  w.set('contract.start',done)
  w.set('toolCall',done)
  const results=[]
  for(const surface of [app(w.deps),portal(w.deps),robot(w.deps)]) results.push(await surface.command(change))
  const [fromApp,fromPortal]=w.sent('contract.start')
  const [fromAgent]=w.sent('toolCall')
  for(const sent of [fromApp,fromPortal]){
    assert.equal(sent.input.action,change.action)
    assert.deepEqual(sent.input.input,change.input)
    assert.equal(identity.checkKey(sent.input.key).ok,true)
  }
  assert.equal(fromAgent.tool,'notes_draft')
  const {key,...input}=fromAgent.input
  assert.equal(identity.checkKey(key).ok,true)
  assert.deepEqual(input,change.input)
  assert.deepEqual(w.sent('stamp').map(channel=>channel.via),['app','portal','local'])
  assert.deepEqual([fromApp,fromPortal,fromAgent].map(sent=>sent.channel.via),['app','portal','local'])
  assert.deepEqual(results.map(result=>Object.keys(result)),Array(3).fill(Object.keys(done)))
})

test('a client keeps its message under its ID before it sends',async()=>{
  const w=world(), surface=app(w.deps)
  let kept
  w.set('contract.start',call=>{ kept=surface.kept(call.input.key); return done })
  await surface.ask({text:'hello'})
  assert.equal(kept.entry,'start')
  assert.deepEqual(kept.input.input,{text:'hello'})
  assert.equal(kept.input.key,surface.lastKey())
})

test('a resend keeps its ID',async()=>{
  const w=world()
  w.set('contract.start',done)
  w.set('toolCall',done)
  const owner=app(w.deps), other=robot(w.deps)
  for(const surface of [owner,other]){
    surface.lose('request','start')
    assert.deepEqual(await surface.ask({text:'hello'}),{lost:true})
    assert.deepEqual(await surface.resend(),done)
  }
  assert.equal(w.sent('contract.start')[0].input.key,owner.lastKey())
  assert.equal(w.sent('toolCall')[0].input.key,other.lastKey())
})

test('an agent has no press, and an owner surface presses for it',async()=>{
  const w=world(), owner=app(w.deps)
  const other=robot(w.deps,{ownerPress:owner})
  w.set('contract.describe',answer({data:[item('card',card('hand_1','sha256:'+'2'.repeat(64),[{sha:'sha256:f'}]))]}))
  assert.equal(other.press,undefined)
  assert.deepEqual(await other.waiting(),[])
  await other.ownerPress.press({handoff:'hand_1',decision:'save'})
  const [press]=w.sent('contract.answer')
  assert.equal(press.channel.via,'app')
  assert.equal(press.channel.proof,'os-prompt')
  assert.deepEqual(press.input,{handoff:'hand_1',digest:'sha256:'+'2'.repeat(64),decision:'save',choice:null,text:null,shown:['sha256:f']})
  const refused=await other.command({...change,review:true})
  assert.equal(refused.problem,'invalid_input')
  assert.equal(w.sent('toolCall').length,0)
})

test('an agent chooses among its own candidates',async()=>{
  const w=world(), other=robot(w.deps), owner=portal(w.deps)
  await other.choose({operation,handoff:'hand_1',choice:'note_2'})
  const [call]=w.sent('toolCall')
  assert.equal(call.tool,'luma_steer')
  const {key,...input}=call.input
  assert.deepEqual(input,{operation,question:'hand_1',choice:'note_2'})
  assert.equal(identity.checkKey(key).ok,true)
  w.set('contract.describe',answer({data:[item('card',card('hand_1'))]}))
  await owner.choose({operation,handoff:'hand_1',choice:'note_2'})
  const [press]=w.sent('contract.answer')
  assert.deepEqual([press.input.decision,press.input.choice],['choose','note_2'])
})

test('a lost reply resolves as lost, and the key is still there',async()=>{
  const faults=[{hop:'surface-hub',message:'start',nth:1,what:'drop-reply',ms:0,for:'owner',holds:null},
    {hop:'launcher-hub',message:'start',nth:1,what:'drop-reply',ms:0,for:'agent',holds:null}]
  const w=world({faults})
  w.set('contract.start',done)
  w.set('toolCall',done)
  const owner=app(w.deps), other=robot(w.deps)
  assert.equal(used(faults).length,2)
  for(const surface of [owner,other]){
    assert.deepEqual(await surface.ask({text:'hello'}),{lost:true})
    assert.equal(identity.checkKey(surface.lastKey()).ok,true)
  }
  assert.equal(w.sent('contract.start').length,1)
  assert.equal(w.sent('toolCall').length,1)
  assert.deepEqual(used(faults),[])
  // A restart of the world while a call was open is a lost reply too.
  w.set('contract.start',()=>{ throw new Error('restarted') })
  assert.deepEqual(await owner.ask({text:'again'}),{lost:true})
})

test('a card that was answered can be pressed again and gives the decision that stands',async()=>{
  const w=world(), owner=app(w.deps)
  const stands=answer({data:[item('card',card('hand_1','sha256:'+'3'.repeat(64)))]})
  // The card is no longer open, so describe shows none and the read by handoff still has it.
  w.set('contract.describe',answer())
  w.set('contract.inspect',stands)
  w.set('contract.answer',done)
  assert.deepEqual(await owner.press({handoff:'hand_1',decision:'discard'}),done)
  assert.deepEqual(w.sent('contract.inspect')[0].input,{handoff:'hand_1',wait:0})
  assert.equal(w.sent('contract.answer')[0].input.digest,'sha256:'+'3'.repeat(64))
})

test('a card of one surface is answered on another',async()=>{
  const w=world(), first=app(w.deps), second=portal(w.deps)
  w.set('contract.describe',call=>answer({data:[item('card',card('hand_1'))]}))
  assert.deepEqual((await first.waiting()).map(value=>value.handoff),['hand_1'])
  await second.press({handoff:'hand_1',decision:'approve'})
  const [press]=w.sent('contract.answer')
  assert.equal(press.channel.via,'portal')
  assert.equal(press.channel.proof,'passport-session')
})

// Fakes in the shapes of Contract X, so the MCP path runs before its files are merged.
function mcpFakes(){
  const seen={messages:[],argv:null,served:null}
  const ends=()=>{
    const boxes=[[],[]], wake=[null,null]
    return [0,1].map(side=>({
      send(line){ boxes[1-side].push(line); wake[1-side]?.() },
      async *lines(){ for(;;){ if(boxes[side].length) yield boxes[side].shift(); else await new Promise(go=>{ wake[side]=go }) } },
      close(){}
    }))
  }
  const channel={
    pair:ends,
    serve({stamp,toolCall},{channel,stream}){
      seen.served=channel
      ;(async()=>{ for await (const line of stream.lines()){
        const {id,tool,input}=JSON.parse(line)
        stream.send(JSON.stringify({id,result:await toolCall({channel,requester:stamp(channel).requester,tool,input})}))
      } })().catch(()=>{})
    }
  }
  const launcher={async run({argv,stdin,stdout,connect}){
    seen.argv=argv
    const stream=await connect()
    const replies=stream.lines()
    let held=''
    for await (const chunk of stdin){
      held+=chunk
      for(let end;(end=held.indexOf('\n'))>=0;held=held.slice(end+1)){
        const message=JSON.parse(held.slice(0,end))
        seen.messages.push(message.method)
        if(message.id===undefined) continue
        let result={protocolVersion:message.params.protocolVersion}
        if(message.method==='tools/call'){
          stream.send(JSON.stringify({id:message.id,tool:message.params.name,input:message.params.arguments}))
          result={structuredContent:JSON.parse((await replies.next()).value).result}
        }
        stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result})+'\n')
      }
    }
    return 0
  }}
  return {seen,files:{codec:{createCodec(){}},launcher,channel}}
}

test('the agent speaks MCP when its three files exist and says so when they do not',async()=>{
  const w=world(), {seen,files}=mcpFakes()
  w.set('toolCall',done)
  const other=robot(w.deps,{},files)
  assert.deepEqual(other.open(),[])
  assert.deepEqual(await other.ask({text:'hello'}),done)
  assert.deepEqual(await other.ask({text:'more'}),done)
  assert.deepEqual(seen.argv,['--as','atlas'])
  assert.equal(seen.served.via,'local')
  assert.deepEqual(seen.messages,['initialize','notifications/initialized','tools/call','tools/call'])
  assert.equal(w.sent('toolCall')[0].tool,'luma_ask')
  for(const missing of ['codec','launcher','channel']){
    const short=robot(w.deps,{},{...files,[missing]:undefined})
    assert.deepEqual(short.open(),[missing])
  }
  const direct=robot(w.deps)
  assert.deepEqual(direct.open(),['codec','launcher','channel'])
  await direct.ask({text:'hello'})
  assert.equal(w.sent('toolCall').at(-1).channel.via,'local')
  assert.equal(seen.messages.length,4)
})

test('a restart while a call is open is a lost reply, over MCP and under stop',async()=>{
  const restarted=()=>{ throw new Error('restarted') }
  const w=world(), {files}=mcpFakes()
  const other=robot(w.deps,{},files), owner=app(w.deps)
  w.set('toolCall',restarted)
  assert.deepEqual(await other.ask({text:'hello'}),{lost:true})
  w.set('toolCall',done)
  assert.deepEqual(await other.resend(),done)
  w.set('contract.inspect',restarted)
  assert.deepEqual(await owner.stop({operation}),{lost:true})
})

test('stop withdraws what still waits and stops what runs',async()=>{
  const w=world(), owner=app(w.deps)
  const waits=of=>answer({state:'waiting',waiting:{for:of,handoff:'hand_1',target:null,expires:2,link:'luma:/run/run_1'}})
  for(const state of [waits('approval'),waits('provider-prompt'),answer({state:'running'})]){
    w.set('contract.inspect',state)
    await owner.stop({operation})
  }
  // inspect is a held read, so a stop that did not say wait 0 would be held before it was sent.
  assert.deepEqual(w.sent('contract.inspect').map(call=>call.input.wait),[0,0,0])
  assert.equal(w.sent('contract.withdraw').length,1)
  assert.equal(w.sent('contract.stop').length,2)
})

test('a shared fault player is asked at each hop and keeps the count',async()=>{
  const asked=[], left=[{hop:'surface-hub',message:'start',what:'drop-reply'},
    {hop:'launcher-hub',message:'start',what:'drop-request'},{hop:'hub-model',message:'call',what:'cut'}]
  const player={
    play(hop,message){
      asked.push(hop+' '+message)
      const at=left.findIndex(row=>row.hop===hop && row.message===message)
      return at<0?null:left.splice(at,1)[0]
    },
    used:()=>[...left]
  }
  const w=world({faults:player})
  w.set('contract.start',done)
  w.set('toolCall',done)
  assert.deepEqual(await app(w.deps).ask({text:'hello'}),{lost:true})
  assert.deepEqual(await robot(w.deps).ask({text:'hello'}),{lost:true})
  assert.deepEqual(asked,['surface-hub start','client-launcher start','launcher-hub start'])
  assert.equal(w.sent('contract.start').length,1)
  assert.equal(w.sent('toolCall').length,0)
  assert.deepEqual(used(player).map(row=>row.hop),['hub-model'])
})

// The same rows as a plain schedule and as a shared player of them.
const bothForms=rows=>{
  const counts=new Map(), left=[...rows]
  const player={
    play(hop,message){
      const nth=(counts.get(hop+' '+message)??0)+1
      counts.set(hop+' '+message,nth)
      const at=left.findIndex(row=>row.hop===hop && row.message===message && row.nth===nth)
      return at<0?null:left.splice(at,1)[0]
    },
    used:()=>[...left]
  }
  return [rows.map(row=>({...row})),player]
}
const atBothHops=(what,ms)=>['client-launcher','launcher-hub'].map((hop,n)=>
  ({hop,message:'start',nth:1,what,ms:ms[n],for:'agent',holds:null}))

test('a request dropped at the first hop leaves the row of the second for the next send',async()=>{
  for(const faults of bothForms(atBothHops('drop-request',[0,0]))){
    const w=world({faults}), other=robot(w.deps)
    w.set('toolCall',done)
    assert.deepEqual(await other.ask({text:'hello'}),{lost:true})
    assert.deepEqual(used(faults).map(row=>row.hop),['launcher-hub'])
    assert.deepEqual(await other.resend(),{lost:true})
    assert.deepEqual(used(faults),[])
    assert.deepEqual(await other.resend(),done)
    assert.equal(w.sent('toolCall').length,1)
  }
})

test('a delay at each hop of an agent is slept, one after the other',async()=>{
  for(const faults of bothForms(atBothHops('delay',[300,50]))){
    const w=world({faults}), slept=[]
    w.set('toolCall',done)
    const clock={...w.deps.clock,sleep:async ms=>{ slept.push(ms) }}
    assert.deepEqual(await robot({...w.deps,clock}).ask({text:'hello'}),done)
    assert.deepEqual(slept,[300,50])
    assert.deepEqual(used(faults),[])
  }
})

test('each channel has the device class of its door',async()=>{
  const w=world()
  const surfaces=[app(w.deps),portal(w.deps),
    ...['local','paired','hosted'].map(door=>robot(w.deps,{door})),
    robot(w.deps,{channel:{deviceClass:'phone'}})]
  for(const surface of surfaces) await surface.command(change)
  assert.deepEqual(w.sent('stamp').map(channel=>channel.deviceClass),['desktop','web','hub','desktop','worker','phone'])
})

// The world holds no hosted connection, so hosted has no call of its own here.
test('the real gate admits the first call of an agent on the local door',async()=>{
  const made=await createWorld({fixture:forEngine('greeting','agent')})
  try{
    const other=robot(made)
    // Only a caller who was let in is told that there is no such operation.
    assert.equal((await other.read({key:'k'.repeat(22)})).problem,'not_found')
  }finally{ await made.close() }
})

// Both are legal inside a line of JSON, so only a line feed ends a message.
test('an answer that holds a line or paragraph separator crosses MCP whole',async()=>{
  const w=world(), {files}=mcpFakes()
  const sent=answer({data:[item('answer','one\u2028two\u2029three')]})
  w.set('toolCall',sent)
  assert.deepEqual(await robot(w.deps,{},files).ask({text:'hello'}),sent)
})

// ---- tests/connector.test.js, the check runner

const root=fileURLToPath(new URL('..',import.meta.url))

// One run of the check runner over made-up check modules, {<group>: <source>}. ran is what the made-up checks wrote down.
function runChecks(modules={},only) {
  const dir=mkdtempSync(join(tmpdir(),'luma-checks-'));
  try {
    const log=join(dir,'ran');
    writeFileSync(join(dir,'package.json'),'{"type":"module"}');
    writeFileSync(log,'');
    for(const [group,source] of Object.entries(modules)) writeFileSync(join(dir,`${group}.js`),source);
    const env={...process.env,LUMA_CHECKS_DIR:dir,LUMA_RAN:log};
    delete env.NODE_TEST_CONTEXT;
    delete env.LUMA_CHECKS;
    if(only!==undefined) env.LUMA_CHECKS=only;
    const run=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-timeout=20000','tests/connector.test.js'],{cwd:root,env,encoding:'utf8',timeout:30000});
    const results=[...run.stdout.matchAll(/^\s*(not ok|ok) \d+ - (.+?)(?: # TODO ?(.*))?$/gm)].map(([,ok,name,todo])=>({name,ok:ok==='ok',todo}));
    return {status:run.status,output:run.stdout+run.stderr,results,ran:readFileSync(log,'utf8').split('\n').filter(Boolean)};
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

test('the table holds the 45 names of the plan',()=>{
  const plan=readFileSync(join(root,'Luma-v1/12-Connector.md'),'utf8');
  const rows=plan.split('**Step 2.** `tests/connector.test.js`')[1].split('**Step 3.**')[0].split('\n').filter(line=>line.startsWith('| `'));
  const planned=rows.flatMap(row=>[...row.split('|')[1].matchAll(/`([^`]+)`/g)].map(match=>match[1]));
  const {status,output,results}=runChecks();
  assert.equal(status,0,output);
  assert.equal(planned.length,45);
  assert.deepEqual(results.map(result=>result.name).sort(),[...planned].sort());
  const count={};
  for(const {todo} of results) { const group=/checks\/(\w+)\.js/.exec(todo)?.[1]; count[group]=(count[group]||0)+1; }
  assert.deepEqual(count,{access:12,press:12,repeat:9,boundary:10,last:2});
});

// Which group each name belongs to, as a run over an empty folder says it.
const namesOf=()=>{
  const groups={};
  for(const {name,todo} of runChecks().results) (groups[/checks\/(\w+)\.js/.exec(todo)[1]]??=[]).push(name);
  return groups;
};
// A made-up check module: each check asks for what the runner hands it and writes its own name down.
const made=names=>`import {appendFileSync} from 'node:fs';
export const checks=Object.fromEntries(${JSON.stringify(names)}.map(name=>[name,async({assert,collect,surfaces,world})=>{
  assert.equal(typeof collect,'function');
  collect([]);
  appendFileSync(process.env.LUMA_RAN,name+'\\n');
}]));`;
const notOk=run=>run.results.filter(result=>!result.ok).map(result=>result.name);

test('a check that is not merged shows as todo',()=>{
  const {access,press,repeat,boundary,last}=namesOf();
  const modules={access:made(access),boundary:made(boundary),last:made(last)};
  const run=runChecks(modules);
  assert.equal(run.status,0,run.output);
  assert.deepEqual(run.results.filter(result=>result.todo!==undefined).map(result=>result.name),[...press,...repeat]);
  assert.deepEqual(run.ran,[...access,...boundary,...last]);
  // Only a module file that is not there is a todo.
  const short=runChecks({...modules,access:made(access.slice(1))});
  assert.equal(short.status,1,short.output);
  assert.deepEqual(notOk(short),[access[0]]);
  const extra=runChecks({...modules,access:made([...access,'made-up'])});
  assert.equal(extra.status,1,extra.output);
  assert.match(extra.output,/made-up/);
  const broken=runChecks({...modules,access:"throw new Error('made-up import failure');"});
  assert.equal(broken.status,1,broken.output);
  assert.deepEqual(notOk(broken),access);
  assert.match(broken.output,/made-up import failure/);
  assert.deepEqual(broken.ran,[...boundary,...last]);
});

test('a group runs whole and the two last checks run last',()=>{
  const groups=namesOf();
  const modules=Object.fromEntries(Object.entries(groups).map(([group,names])=>[group,made(names)]));
  const all=runChecks(modules);
  assert.equal(all.status,0,all.output);
  assert.equal(all.ran.length,45);
  assert.deepEqual(all.ran.slice(-2),['same-engine-three-surfaces','activity-holds-no-content']);
  for(const [group,names] of Object.entries(groups)) {
    const one=runChecks(modules,group);
    assert.equal(one.status,0,one.output);
    assert.deepEqual(one.ran,names);
    assert.deepEqual(one.results.map(result=>result.name),names);
  }
  const unknown=runChecks(modules,'made-up');
  assert.equal(unknown.status,1,unknown.output);
  assert.match(unknown.output,/LUMA_CHECKS=made-up/);
  assert.deepEqual(unknown.ran,[]);
});

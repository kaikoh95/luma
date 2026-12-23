// Connection rows, words and reports (Contract 5.6, part 4). Every value is made up and written here as plain data.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createRegistry, toolRows} from '../hub/action-registry.js'
import {todayRows} from '../hub/action-rows-today.js'
import {createAccess} from '../hub/connections.js'
import {agentRows, grantLines, reportOf} from '../hub/connector-rows.js'
import {limits, scopes} from '../hub/engine-contract.js'

const hour=3600000, day=24*hour, now=2000*day
const registry=createRegistry([...toolRows,...todayRows])
const access=createAccess({clock:{now:()=>now},registry,authority:{revocations:()=>[]},bridge:{find:()=>({ok:false})}})

const sentences=['Every program of this user on this computer can use this access.',
  'What the agent reads goes on to its own provider.',
  'An agent with its own network access can send out whatever it was allowed to read.']
const shell='Running tasks is the same as a shell as this user, with Luma’s own data folder.'
const gateSentences=['On this computer a press stops only an agent that stays inside its tools.',
  'Another user of this computer has not been ruled out.']
const gates={sentences:()=>gateSentences}
const machines=[{id:'machine-here',name:'Studio',here:true}]
const node='/Applications/Luma Test/it\'s/é/node', script='/Applications/Luma Test/it\'s/é/luma-mcp.js'
const launcher=()=>({node,script})

const actionsOf=scope=>registry.actions.filter(row=>row.scope===scope || row.second===scope).map(row=>row.id)
const grant=(scope,more={})=>({scope,targets:'none',providers:'none',universes:'none',automations:'none',
  actions:actionsOf(scope),...more})
const press={version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',
  own_note_save:'press',web_address:'press'}
const record=(more={})=>({v:1,id:'conn_a',account:'acct',confirmedBy:'acct',constellation:'cons',door:'local',
  device:'none',label:'codex',reportedName:'codex',scopes:[grant('status'),grant('ask')],registryRevision:registry.revision,
  grantRevision:1,limits,switches:press,approved:{by:'acct',at:now-day,surface:'app'},lastUse:null,base:'active',
  holds:[],...more})

function viewOf({connections=[record()],activity=[],waiting=[],running=[],drafts=[],intents={},launches={}}={}){
  return {
    connections:()=>structuredClone(connections),
    connection:id=>structuredClone(connections.find(item=>item.id===id)),
    setting:name=>name==='connections'?true:undefined,
    activity:()=>structuredClone(activity),
    waiting:({connection})=>structuredClone(waiting.filter(item=>item.connection===connection)),
    running:key=>structuredClone(running.filter(item=>item.actor===key)),
    drafts:key=>structuredClone(drafts.filter(item=>item.actor===key)),
    intents:op=>structuredClone(intents[op]??[]),
    launch:key=>structuredClone(launches[key])
  }
}
const rowsOf=(view,more={})=>agentRows({view,access,now,machines,served:{},seen:{},live:{},launcher,gates,
  signedIn:true,...more})
const logged=(at,more={},kind='effect',seq=at)=>({seq,at,kind,row:{connection:'conn_a',action:'luma.ask',
  target:'none',state:'done',receipt:'r1',route:'direct',count:1,address:null,...more}})
const textOf=(lines,label)=>lines.filter(line=>line.label===label).map(line=>line.text)

test('grant-shown-in-words: label, machine, door, scopes, limits, the four fixed sentences and those of the gates, and the shell only with tasks:run. No scope is left without words, asserted over the registry',()=>{
  const lines=grantLines(record(),{machines,gates,union:null})
  assert.deepEqual(lines.map(line=>line.label),['Label','Machine','Door','Access','Access','Limits',
    'Who can use it','What it reads','Without Luma','Note','Note'])
  assert.deepEqual(textOf(lines,'Label'),['codex'])
  assert.deepEqual(textOf(lines,'Machine'),['Studio'])
  assert.ok(textOf(lines,'Door')[0])
  assert.match(textOf(lines,'Limits')[0],new RegExp(`${limits.asksPerDay} asks`))
  assert.match(textOf(lines,'Limits')[0],new RegExp(`${limits.callsPerMinute.local} calls a minute`))
  assert.deepEqual([...textOf(lines,'Who can use it'),...textOf(lines,'What it reads'),...textOf(lines,'Without Luma')],
    sentences)
  assert.deepEqual(textOf(lines,'Note'),gateSentences)

  const all=[...new Set(registry.actions.flatMap(row=>[row.scope,row.second]))].filter(s=>s!=='none' && s!=='owner')
  for(const scope of scopes.filter(s=>s!=='owner')) if(!all.includes(scope)) all.push(scope)
  const every=grantLines(record({scopes:all.map(scope=>grant(scope))}),{machines,gates,union:null})
  const access_=textOf(every,'Access')
  assert.equal(access_.length,all.length)
  for(const [index,text] of access_.entries()){
    assert.ok(text && !text.includes(all[index]) && !text.includes('undefined'),all[index]+': '+text)
  }
  assert.equal(new Set(access_).size,all.length)
  assert.deepEqual(textOf(every,'Shell'),[shell])
  assert.deepEqual(textOf(lines,'Shell'),[])
})

test('connected-means-reached: before a call the row says not reached. The word verified is in no answer',()=>{
  const before=rowsOf(viewOf())
  assert.equal(before.rows[0].reached,false)
  assert.equal(rowsOf(viewOf(),{seen:{conn_a:true}}).rows[0].reached,true)
  const after=rowsOf(viewOf({activity:[logged(now-hour)]}))
  assert.equal(after.rows[0].reached,true)
  assert.equal(after.rows[0].lastUse,now-hour)
  assert.equal(after.rows[0].route,'direct')
  const answers=JSON.stringify([before,after,grantLines(record(),{machines,gates,union:null})])
  assert.ok(!/verified/i.test(answers))
})

test('the union names what two connections of one machine can do together, and one connection alone has no such line',()=>{
  const first=record(), second=record({id:'conn_b',label:'claude',
    scopes:[grant('status'),grant('notes:read')]})
  const alone=rowsOf(viewOf({connections:[first]}))
  assert.deepEqual(alone.machines,[{id:'machine-here',name:'Studio',here:true,union:[]}])
  assert.deepEqual(textOf(grantLines(first,{machines,gates,union:null}),'Together'),[])

  const view=viewOf({connections:[first,second]})
  const together=rowsOf(view).machines[0].union
  const words=id=>rowsOf(view).rows.find(row=>row.connection===id).access
  for(const text of [...words('conn_a'),...words('conn_b')]) assert.ok(together.includes(text),text)
  const line=textOf(grantLines(second,{machines,gates,union:access.union(view,first.id)}),'Together')
  assert.equal(line.length,1)
  for(const text of together) assert.ok(line[0].includes(text),text)
})

test('copied-configuration: the four forms parse back to the same arguments for paths with a space, a quote and an accent, and hold no secret',()=>{
  const {lines}=rowsOf(viewOf()).rows[0]
  const args=[script,'--as','codex']
  const prefix='claude mcp add --scope user luma -- '
  assert.ok(lines.claude.startsWith(prefix))
  const words=execFileSync('/bin/sh',['-c','printf "%s\\0" '+lines.claude.slice(prefix.length)],{timeout:5000})
  assert.deepEqual(words.toString().split('\0').slice(0,-1),[node,...args])

  const [head,command,list,...rest]=lines.codex.split('\n')
  assert.deepEqual([head,rest],['[mcp_servers.luma]',[]])
  assert.equal(JSON.parse(command.replace(/^command = /,'')),node)
  assert.deepEqual(JSON.parse(list.replace(/^args = /,'')),args)

  assert.deepEqual(JSON.parse(lines.gemini),{mcpServers:{luma:{command:node,args}}})
  assert.deepEqual(JSON.parse(lines.other),{name:'luma',command:node,args})

  const moved=rowsOf(viewOf(),{launcher:()=>({node:'/moved/node',script:'/moved/luma-mcp.js'})}).rows[0]
  assert.ok(moved.lines.claude.includes('/moved/node'))
  assert.equal(rowsOf(viewOf({connections:[record({base:'ended'})]})).rows[0].lines,null)
})

test('a grant of 40 long targets has every target in its lines',()=>{
  const targets=Array.from({length:40},(_,n)=>'chat_'+String(n).padStart(2,'0')+'x'.repeat(58))
  const lines=grantLines(record({scopes:[grant('owner_chats:read',{targets})]}),{machines,gates,union:null})
  const text=lines.map(line=>line.text).join('\n')
  for(const target of targets) assert.ok(text.includes(target),target)
})

test('hits rolled up by the hour, tools current, old and unknown, a new action of a granted scope, a reported name that equals the label is null, a report with every field',()=>{
  const start=now-2*hour
  const refused=(at,code,seq)=>logged(at,{action:'none',state:'denied',receipt:'none',code},'refused',seq)
  const view=viewOf({activity:[refused(start,'limit_reached',1),refused(start+1000,'limit_reached',2),
    refused(start+hour,'budget_reached',3),
    logged(now-60000,{route:'relay'},'effect',4)],
    waiting:[{connection:'conn_a',handoff:'hand_1'}],running:[{actor:'connection:conn_a',run:'run_1'}]})
  const [row]=rowsOf(view).rows
  assert.deepEqual(row.hits,[{code:'limit_reached',hour:start,count:2},{code:'budget_reached',hour:start+hour,count:1}])
  assert.deepEqual([row.route,row.waiting,row.running,row.reported],['relay',1,1,null])
  assert.equal(rowsOf(viewOf({connections:[record({reportedName:'Codex CLI'})]})).rows[0].reported,'Codex CLI')

  const tools=(served,live)=>rowsOf(view,{served,live}).rows[0].tools
  assert.equal(tools({conn_a:'aa'},{conn_a:'aa'}),'current')
  assert.equal(tools({conn_a:'aa'},{conn_a:'bb'}),'old')
  assert.equal(tools({},{conn_a:'bb'}),'unknown')
  assert.equal(tools({conn_a:'aa'},{conn_a:null}),'unknown')

  const [first,...others]=actionsOf('ask')
  const narrow=viewOf({connections:[record({scopes:[grant('status'),grant('ask',{actions:others})]})]})
  assert.deepEqual(rowsOf(narrow).rows[0].newActions,[first])
  assert.deepEqual(row.newActions,[])

  const operation=(name,run='run_1')=>({operation:name,run})
  const before={operations:[operation('op_queued'),operation('op_sent'),operation('op_pulled','run_2')],
    waiting:[{handoff:'hand_1'},{handoff:'hand_2'}]}
  const usage=(call,input,output,seq,run='run_1')=>({seq,at:now,kind:'usage',row:{run,call,input,output}})
  const after=viewOf({connections:[record({holds:[{kind:'pause',by:'owner',at:now}]})],
    waiting:[{connection:'conn_a',handoff:'hand_2'}],drafts:[{actor:'connection:conn_a',draft:'draft_1'}],
    intents:{op_sent:[{type:'launch.intended',body:{launch:{operation:'l1'}},settled:false}],
      op_pulled:[{type:'launch.intended',body:{launch:{operation:'l2'}},settled:true}]},
    launches:{l1:{withdrawn:null},l2:{withdrawn:{at:now,reason:'paused'}}},
    activity:[usage('c1',10,1,1),usage('c1',12,2,2),usage('c2','unknown',3,3),usage('c3',100,100,4,'run_other')]})
  assert.deepEqual(reportOf({before,after,connection:'conn_a',answer:null}),{connection:'conn_a',label:'codex',
    state:'paused',stopped:['op_queued','op_pulled'],withdrawn:['hand_1'],delivered:['op_sent'],
    spent:{calls:2,input:12,output:5},drafts:['draft_1'],goals:[],schedules:[]})
})

test('hits count the refused rows with a code by hour and code. A refusal by scope_needed and a row from before the field are no hit',()=>{
  const start=now-3*hour
  // scope_needed keeps no code, and neither does a row from before the field: both are written without it.
  const refused=(at,more,seq)=>logged(at,{action:'none',state:'denied',receipt:'none',...more},'refused',seq)
  const [row]=rowsOf(viewOf({activity:[
    refused(start,{code:'limit_reached'},1),refused(start+1,{code:'unpriced_route'},2),
    refused(start+2,{code:'limit_reached',count:3},3),refused(start+3,{},4),
    refused(start+hour,{code:'limit_reached'},5),refused(start+hour+1,{state:'blocked'},6)]})).rows
  assert.deepEqual(row.hits,[{code:'limit_reached',hour:start,count:4},{code:'unpriced_route',hour:start,count:1},
    {code:'limit_reached',hour:start+hour,count:1}])
  assert.equal(row.reached,true)
})

test('needs: targets for machines:read, devices:propose and interactive:propose, providers for tasks:run, universes for universe:read, automations for automation:read and automation:run, and null for every other scope',()=>{
  const named={'machines:read':'targets','devices:propose':'targets','interactive:propose':'targets','tasks:run':'providers',
    'universe:read':'universes','automation:read':'automations','automation:run':'automations'}
  for(const {scope,needs} of rowsOf(viewOf()).offers) assert.equal(needs,named[scope]??null,scope)
})

test('a Universe and a workflow stand under the title that titles gives in Access, in Together and in the row, and under their ID or digest where it gives none',()=>{
  const read='a'.repeat(64), run='b'.repeat(64), bare='c'.repeat(64)
  const titles={universes:{uni_1:'Garden'},automations:{[read]:'Weekly digest',[run]:'Water plants'}}
  const first=record({scopes:[grant('universe:read',{universes:['uni_1','uni_2']}),
    grant('automation:read',{automations:[read,bare]})]})
  const second=record({id:'conn_b',label:'claude',scopes:[grant('automation:run',{automations:[run]})]})
  const view=viewOf({connections:[first,second]})
  const named=text=>{
    for(const word of ['Garden','uni_2','Weekly digest',bare]) assert.ok(text.includes(word),word+' in '+text)
    for(const word of ['uni_1',read,run]) assert.ok(!text.includes(word),word+' in '+text)
  }
  const lines=grantLines(first,{machines,gates,union:null,titles})
  named(textOf(lines,'Access').join('\n'))
  const [together]=textOf(grantLines(second,{machines,gates,union:access.union(view,first.id),titles}),'Together')
  named(together)
  assert.ok(together.includes('Water plants'))
  // What automation:read holds stands with it, also where only the union has it.
  const [, held]=together.split('Read automations: ')
  assert.ok(held?.startsWith('Weekly digest'),together)
  const answer=rowsOf(view,{titles})
  named(answer.rows[0].access.join('\n'))
  named(answer.machines[0].union.join('\n'))

  const bareLines=textOf(grantLines(first,{machines,gates,union:null}),'Access').join('\n')
  for(const word of ['uni_1','uni_2',read,bare]) assert.ok(bareLines.includes(word),word)
  assert.ok(rowsOf(view).rows[0].access.join('\n').includes(read))
})

test('the answer of the agents has its offers, and an ended row stays for 30 days',()=>{
  const answer=rowsOf(viewOf())
  assert.deepEqual([answer.setting,answer.signedIn,answer.sentences],[true,true,gateSentences])
  assert.deepEqual(answer.offers.map(offer=>offer.scope),scopes.filter(s=>s!=='owner' && s!=='status'))
  assert.deepEqual(answer.offers.filter(offer=>offer.recommended).map(offer=>offer.scope),['ask','machines:read'])
  const ended=at=>rowsOf(viewOf({connections:[record({base:'ended',approved:{by:'acct',at,surface:'app'}})]})).rows.length
  assert.deepEqual([ended(now-29*day),ended(now-31*day)],[1,0])
})

// The data rule of Contract Q over the item rows of Contract J. Rights come from the stand-in of access.
import {randomUUID} from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import * as registry from '../hub/action-registry.js'
import {createIsolation} from '../hub/engine-isolation.js'
import {createGate} from '../hub/engine-gate.js'
import {doubles,sameShape} from './simulator/doubles.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {answered,createWorld} from './simulator/world.js'
import {app} from './simulator/surfaces.js'

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const [owner,member,constellation,workspace,hub,s1,s2,phone,u1,u2,sealed,wide,narrow,shut,held]=Array.from({length:15},(_,n)=>id(n+1))
const a1='conn_'+'a'.repeat(32), a2='conn_'+'b'.repeat(32)

const origin=connection=>({connection,grant:1})
const from=(kind,requesterId,extra={})=>contract.requester({kind,id:requesterId,account:{id:owner,standing:'owner'},
  constellation,workspace,machine:hub,grant:'none',origin:'none',author:{kind:'owner',id:owner,label:'none'},...extra})
const requesters={
  app:from('coordinator',hub),
  portal:from('web','web-1'),
  device:from('device','phone-1'),
  schedule:from('schedule','schedule-1'),
  run:from('run','run-1'),
  connection:from('connection',a1,{grant:1,origin:origin(a1)}),
  asked:from('run','run-2',{grant:1,origin:origin(a1)}),
  other:from('connection',a2,{grant:1,origin:origin(a2)}),
  member:from('device','member-1',{account:{id:member,standing:'member'}})
}

const by=(kind,authorId)=>({kind,id:authorId,label:'none'})
const ref=(kind,refId,extra={})=>({kind,id:refId,account:owner,machine:hub,grant:'none',origin:'none',...extra})
const row=(extra={})=>({kind:'note',id:id(100),revision:1,title:'Synthetic',account:owner,workspace,
  author:by('owner',owner),draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',ownerOfChat:'none',
  universe:'none',status:'known',operation:null,digest:null,body:{},...extra})
const universeRow=(universeId,extra={})=>row({kind:'universe',id:universeId,...extra})
const stored=new Map([universeRow(u1),universeRow(u2),universeRow(sealed,{status:'locked'}),
  universeRow(wide,{restrictedTo:[s1,s2]}),universeRow(narrow,{restrictedTo:[s2]}),universeRow(shut,{restrictedTo:[]}),
  universeRow(held,{withheld:true})].map(found=>[found.id,found]))
const view={row:(table,rowId)=>table==='universes'?stored.get(rowId)??null:null}

// The stand-in of access, with the Universes of the grant for every requester that came from a connection.
const made=()=>{
  const world=doubles({lib:{contract,identity,operations,registry}})
  const rights={...world.parts.access.rights(view,requesters.app),scopes:new Set(contract.scopes),
    targets:new Map(contract.scopes.map(scope=>[scope,'all'])),automations:'all'}
  world.set('access.rights',(seen,requester)=>
    contract.fromConnection(requester)?{...rights,universes:new Set([u1,sealed,wide,narrow,shut,held])}:rights)
  return createIsolation({access:world.parts.access})
}
const {mayRead}=made()
const may=(requester,item,readers=[])=>mayRead(view,requesters[requester],item,readers)
const everyone=Object.keys(requesters)
const allowed=(item,readers)=>everyone.filter(name=>may(name,item,readers)===true)
const owners=['app','portal','device','schedule','run']
const all=[...owners,'connection','asked','other']

test('foreign, restricted, withheld and missing items give the same bytes',()=>{
  const answers=[
    may('connection',row({account:member})),
    may('connection',row({restrictedTo:[s2]}),[s2]),
    may('connection',row({withheld:true})),
    may('connection',null),
    may('app',null),
    may('app',undefined)
  ].map(answer=>Buffer.from(JSON.stringify(answer)).toString('hex'))
  assert.deepEqual(new Set(answers),new Set([Buffer.from('"not_found"').toString('hex')]))
})

test('restrictions intersect, and an empty set allows nobody',()=>{
  const both=row({restrictedTo:[s1,s2]}), one=row({restrictedTo:[s2]}), none=row({restrictedTo:[]})
  assert.deepEqual(allowed(both,[s1,s2]),owners)
  assert.deepEqual(allowed(one,[s1,s2]),[])
  assert.deepEqual(allowed(none,[]),[])
  assert.deepEqual(allowed(none,[s1]),[])
  // the Universe allows S1 and the entry does not
  const entry=(universe,restrictedTo)=>row({kind:'universe-entry',universe,restrictedTo})
  assert.equal(may('run',entry(wide,[s2]),[s1]),'not_found')
  assert.equal(may('run',entry(wide,[s2]),[s2]),true)
  // the entry allows S1 and the Universe does not
  assert.equal(may('run',entry(narrow,[s1,s2]),[s1]),'not_found')
  assert.equal(may('run',entry(narrow,[s1,s2]),[s2]),true)
  // an entry with no list of its own is held to the Universe's, and an empty one there allows nobody
  assert.equal(may('run',entry(narrow,'none'),[s1]),'not_found')
  assert.deepEqual(allowed(entry(narrow,'none'),[s2]),owners)
  assert.deepEqual(allowed(entry(shut,[s1]),[]),[])
})

test('a restricted item is read only when every machine it goes to is in its list',()=>{
  const item=row({restrictedTo:[s2]})
  assert.equal(may('run',item,[s2]),true)
  assert.equal(may('run',item,[s2,s2]),true)
  assert.equal(may('run',item,[s1]),'not_found')
  assert.equal(may('run',item,[s2,hub]),'not_found')
  // a typed read goes to no machine, and a connection gets a restricted item nowhere
  assert.equal(may('app',item,[]),true)
  assert.equal(may('connection',item,[]),'not_found')
  assert.equal(may('asked',item,[s2]),'not_found')
})

test('a draft of a connection is read by that connection and shown to the owner, and by nobody else',()=>{
  const draft=row({kind:'draft',author:by('connection',a1),draftedBy:by('connection',a1),draftOf:a1})
  assert.deepEqual(allowed(draft),['app','portal','connection','asked'])
})

test('each line of the rule refuses alone',()=>{
  const cases=[
    ['an ordinary row',row(),all],
    ['line 1: another account',row({account:member,author:by('member',member)}),['member']],
    ['line 2: withheld',row({withheld:true}),owners],
    ['line 3: a draft of a connection',row({kind:'draft',draftOf:a1}),['app','portal','connection','asked']],
    ['line 4: of a member',row({author:by('member',member)}),owners],
    ['line 4: a chat of a member',row({kind:'chat',ownerOfChat:ref('web','w',{account:member})}),owners],
    ['line 4: a chat of a phone',row({kind:'chat',ownerOfChat:ref('device','phone-1',{machine:phone})}),owners],
    ['line 4: a chat of an unverified link',row({kind:'chat',ownerOfChat:ref('web','w',{machine:'none'})}),owners],
    ['line 4: a chat of a connection',row({kind:'chat',ownerOfChat:ref('connection',a1,{grant:1,origin:origin(a1)})}),
      [...owners,'connection','asked']],
    ['line 4: a chat of an asked run',row({kind:'chat',ownerOfChat:ref('run','run-9',{origin:origin(a2)})}),
      [...owners,'other']],
    ['line 4: a note that a connection wrote and the owner saved',row({author:by('connection',a2)}),all],
    ...['draft','media','universe-entry','automation','chat','file','schedule','goal'].map(kind=>
      ['line 4: a '+kind+' that a connection wrote',row({kind,author:by('connection',a2)}),[...owners,'other']]),
    ...['schedule','automation','goal'].flatMap(kind=>[
      ['line 4: a '+kind+' that a connection asked for',
        row({kind,body:{requester:ref('connection',a1,{grant:1,origin:origin(a1)}),automation:null}}),
        [...owners,'connection','asked']],
      ['line 4: a '+kind+' that an asked run asked for',
        row({kind,body:{requester:ref('run','run-9',{origin:origin(a2)}),automation:null}}),[...owners,'other']],
      ['line 4: a '+kind+' that the owner asked for',
        row({kind,body:{requester:ref('coordinator',hub),automation:null}}),all]]),
    ['line 2: an entry of a withheld Universe',row({kind:'universe-entry',universe:held}),owners],
    ['line 5: an entry of a restricted Universe',row({kind:'universe-entry',universe:narrow}),owners],
    ['line 5: restricted, to no machine',row({restrictedTo:[s2]}),owners],
    ['line 6: a Universe in the rights',row({kind:'universe-entry',universe:u1}),all],
    ['line 6: a Universe outside the rights',row({kind:'universe-entry',universe:u2}),owners],
    ['line 6: the Universe itself, outside the rights',universeRow(u2),owners],
    ['line 6: a locked Universe',row({kind:'universe-entry',universe:sealed}),[]],
    ['line 6: the locked Universe itself',universeRow(sealed,'locked'),[]],
    ['line 6: a Universe with no row',row({universe:id(99)}),[]],
    ['line 6: a locked row',row({status:'locked'}),[]]
  ]
  for(const [name,item,expected] of cases) assert.deepEqual(allowed(item),expected,name)
})

test('the real part has the shape of its stand-in (sameShape)',()=>{
  assert.deepEqual(sameShape(made(),'isolation'),[])
})

test('a connection reads only what its grant covers, and the owner reads as before',()=>{
  const note=row(), chat=row({kind:'chat'}), automation=row({kind:'automation',body:{nodes:[]}})
  const granted=(scopes,extra={})=>createIsolation({access:{rights:()=>({scopes:new Set(scopes),
    targets:new Map(scopes.map(scope=>[scope,'all'])),universes:'all',automations:'all',...extra})}})
  const reads=(part,item,scope,who='connection')=>part.mayRead(view,requesters[who],item,[],scope)===true
  const ask=granted(['ask'])
  for(const kind of ['note','media','universe-entry','automation','chat','file','schedule','goal','draft'])
    assert.equal(reads(ask,row({kind,body:{}})),false,kind)
  assert.equal(reads(ask,universeRow(u1)),false)
  // its own chat and its own draft need no scope
  const own=row({kind:'chat',ownerOfChat:ref('connection',a1,{grant:1,origin:origin(a1)})})
  assert.equal(reads(ask,own),true)
  assert.equal(reads(ask,own,'ask'),true)
  assert.equal(reads(ask,row({kind:'draft',draftOf:a1})),true)
  // so are a file that it wrote and a schedule that it asked for, and those of another connection are not
  const wrote=connection=>row({kind:'file',author:by('connection',connection)})
  const askedFor=connection=>row({kind:'schedule',
    body:{requester:ref('connection',connection,{grant:1,origin:origin(connection)}),automation:null}})
  for(const scope of [undefined,'ask']){
    assert.equal(reads(ask,wrote(a1),scope),true)
    assert.equal(reads(ask,askedFor(a1),scope),true)
    assert.equal(reads(ask,wrote(a2),scope),false)
    assert.equal(reads(ask,askedFor(a2),scope),false)
  }
  // a note that it wrote is the owner's once saved, so the grant judges it
  assert.equal(reads(ask,row({author:by('connection',a1)})),false)
  // the owner's surfaces and runs are not asked for a scope
  for(const who of owners) assert.equal(reads(ask,note,undefined,who),true,who)
  // a scope that names single items holds those and no other
  const one=granted(['notes:read'],{targets:new Map([['notes:read',new Set([id(100)])]])})
  assert.equal(reads(one,note),true)
  assert.equal(reads(one,row({id:id(101)})),false)
  assert.equal(reads(one,chat),false)
  // the scope of the call stands in place of the reading scope
  const drafting=granted(['notes:draft'])
  assert.equal(reads(drafting,note),false)
  assert.equal(reads(drafting,note,'notes:draft'),true)
  assert.equal(reads(one,note,'notes:draft'),false)
  assert.equal(reads(granted(['ask','notes:read']),note,'ask'),false)
  // an automation by the digest of its body
  assert.equal(reads(granted(['automation:read'],{automations:new Map([['automation:read',new Set([identity.sha(automation.body)])]])}),automation),true)
  assert.equal(reads(granted(['automation:read'],{automations:new Map()}),automation),false)
})

// Over the real parts. A connection that holds ask alone, and one whose notes:read names one note.
const built=forEngine('greeting','agent')
const [first,second]=built.rows.notes.map(found=>found.id)
const grant=(scope,actions,targets='none')=>({scope,targets,providers:'none',universes:'none',automations:'none',actions})
const template=built.connections[0]
const fixtureAsk=template.scopes.find(found=>found.scope==='ask')
const askScope={...fixtureAsk,actions:[...fixtureAsk.actions,'chats.list.own','chats.read.own']}
const statusScope=template.scopes.find(grant=>grant.scope==='status')
const runScope=template.scopes.find(grant=>grant.scope==='tasks:run')
const draftActions=['notes.draft.new','notes.draft.change']
const askOnly={...template,label:'askonly',scopes:[statusScope,askScope]}
const oneNote={...template,label:'onenote',
  scopes:[statusScope,askScope,runScope,grant('notes:read',['notes.search','notes.read'],[first]),
    grant('notes:draft',draftActions)]}
const oneDraft={...template,label:'onedraft',scopes:[statusScope,grant('notes:draft',draftActions,[first])]}
const ownChat=row({kind:'chat',id:'c4a70000-0000-4000-8000-000000000099',title:'Own',account:built.accounts[0].id,
  workspace:built.workspaces[0].id,author:by('connection',template.id),
  ownerOfChat:{...ref('connection',template.id,{grant:1,origin:origin(template.id),machine:built.coordinator}),
    account:built.accounts[0].id},
  body:{rows:[{author:by('connection',template.id),text:'Mine.',at:built.at}]}})
const missing='00000000-0000-4000-8000-0000000fffff'

// One call of the connection, through the stamp and the tool call of the real connector.
async function connected(record){
  const made=await createWorld({fixture:{...built,connections:[record],
    rows:{...built.rows,chats:[...built.rows.chats,ownChat]}}})
  const channel={via:'local',account:built.accounts[0],constellation:built.constellation,
    workspace:built.workspaces[0].id,machine:built.coordinator,deviceClass:'hub',shares:0,label:record.label,
    handle:null,capability:null,peer:null,insideRun:false,proof:null}
  const call=async(tool,input)=>{
    const who=made.stamp(channel)
    assert.equal(who.ok,true)
    return made.toolCall({channel,requester:who.requester,tool,input,signal:new AbortController().signal})
  }
  return {call,made}
}
const titles=result=>result.data.map(found=>found.value.title)
const bytes=result=>JSON.stringify(result)
async function sameAsMissing(call,tool,input,real,code='not_found'){
  const refused=await call(tool,input(real)), absent=await call(tool,input(missing))
  assert.equal(refused.problem,code,tool+' '+bytes(refused))
  assert.equal(bytes(refused),bytes(absent),tool)
}
const keyed=fields=>({...fields,key:randomUUID()})

test('a connection with ask alone reads its own chat and nothing else',async()=>{
  const {call,made}=await connected(askOnly)
  assert.deepEqual(titles(await call('chats_list',{})),['Own'])
  assert.equal((await call('chats_read',{chat:ownChat.id})).state,'done')
  await sameAsMissing(call,'chats_read',chat=>({chat}),built.rows.chats[0].id)
  await sameAsMissing(call,'notes_search',()=>({text:'release'}),first,'scope_needed')
  await sameAsMissing(call,'notes_read',note=>({note}),first,'scope_needed')
  for(const [kind,real] of [['note',first],['chat',built.rows.chats[0].id]])
    await sameAsMissing(call,'luma_ask',target=>keyed({text:'What is in it?',references:[{kind,id:target}]}),real)
  await sameAsMissing(call,'tasks_run',
    note=>keyed({machine:built.machines[1].id,provider:'claude',goal:'Read it.',references:[{kind:'note',id:note}]}),
    first,'scope_needed')
  await made.close()
})

test('a connection whose notes:read names one note reads that one',async()=>{
  const {call,made}=await connected(oneNote)
  const found=await call('notes_search',{text:'release'})
  assert.deepEqual(found.data.map(hit=>hit.source.id),[first])
  assert.equal((await call('notes_read',{note:first})).state,'done')
  await sameAsMissing(call,'notes_read',note=>({note}),second)
  await sameAsMissing(call,'chats_read',chat=>({chat}),built.rows.chats[0].id)
  assert.deepEqual(titles(await call('chats_list',{})),['Own'])
  const asked=note=>keyed({text:'What is in it?',references:[{kind:'note',id:note}]})
  await sameAsMissing(call,'luma_ask',asked,second)
  assert.equal((await call('luma_ask',asked(first))).problem,null)
  const task=note=>keyed({machine:built.machines[1].id,provider:'claude',goal:'Read it.',
    references:[{kind:'note',id:note}]})
  await sameAsMissing(call,'tasks_run',task,second)
  await made.close()
})

test('a draft on a note goes by notes:draft, in place of notes:read',async()=>{
  const change=note=>keyed({note,base_revision:1,content:'A new line.'})
  const wide=await connected(oneNote)
  const staged=await wide.call('notes_draft',change(second))
  assert.equal(staged.problem,null,bytes(staged))
  await wide.made.close()
  const narrow=await connected(oneDraft)
  await sameAsMissing(narrow.call,'notes_draft',change,second)
  await narrow.made.close()
})

// A connection's draft and its Save, pressed by the owner, under three grants. modules replaces a part of the world.
const edit=forEngine('draft-edit','agent')
const [edited,another]=edit.rows.notes.map(found=>found.id)
const editor=edit.connections[0]
const unread=editor.scopes.filter(found=>found.scope!=='notes:read')
const readGrant=editor.scopes.find(found=>found.scope==='notes:read')
const grants={'the full grant':editor.scopes,'no notes:read':unread,
  'notes:read that names another note':[...unread,{...readGrant,targets:[another]}]}

async function save(scopes,agentSaves,modules){
  const made=await createWorld({fixture:{...edit,connections:[{...editor,scopes}]},modules})
  const owner=app({contract:made.contract,stamp:made.stamp,clock:made.clock})
  const channel={via:'local',account:edit.accounts[0],constellation:edit.constellation,workspace:edit.workspaces[0].id,
    machine:edit.coordinator,deviceClass:'hub',shares:0,label:editor.label,handle:null,capability:null,peer:null,
    insideRun:false,proof:null}
  const call=(tool,input)=>answered(made.clock,made.toolCall({channel,requester:made.stamp(channel).requester,tool,
    input,signal:new AbortController().signal}))
  const {view}=made.parts.journal
  const revision=()=>view.row('notes',edited).revision
  const before=revision()
  assert.equal((await call('notes_draft',keyed(edit.request.input))).problem,null)
  if(agentSaves) assert.equal((await call('notes_save',keyed({draft:view.rows('drafts')[0].id}))).state,'waiting')
  const [card]=await owner.waiting()
  const pressed=await answered(made.clock,owner.press({handoff:card.handoff,decision:'save'}))
  const after={state:pressed.state,problem:pressed.problem,moved:revision()-before,open:(await owner.waiting()).length}
  await made.close()
  return after
}

test('the owner saves a connection\'s draft whatever its notes:read covers',async()=>{
  for(const [name,scopes] of Object.entries(grants)) for(const agentSaves of [true,false])
    assert.deepEqual(await save(scopes,agentSaves),{state:'done',problem:null,moved:1,open:0},
      name+', agent asked to save: '+agentSaves)
})

test('a card that pins another note than its draft\'s is judged by the reading scope for that note',async()=>{
  // the gate of this world sees every card with one more note pinned
  const widened=view=>({...view,handoff:handoffId=>{
    const found=view.handoff(handoffId), extra=view.row('notes',another)
    return found && {...found,pinned:[...found.pinned,
      {kind:'note',id:another,revision:extra.revision,sha:identity.sha(extra.body)}]}
  }})
  const gate={createGate:parts=>{
    const real=createGate(parts)
    return {...real,check:(view,call)=>real.check(widened(view),call)}
  }}
  assert.deepEqual(await save(unread,true,{'hub/engine-gate.js':gate}),
    {state:'denied',problem:'not_found',moved:0,open:1})
})

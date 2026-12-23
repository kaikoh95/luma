// The data rule of Contract Q over the item rows of Contract J. Rights come from the stand-in of access.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import * as operations from '../hub/engine-operations.js'
import * as registry from '../hub/action-registry.js'
import {createIsolation} from '../hub/engine-isolation.js'
import {doubles,sameShape} from './simulator/doubles.js'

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
  const rights=world.parts.access.rights(view,requesters.app)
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

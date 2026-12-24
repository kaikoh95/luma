import test from 'node:test';
import assert from 'node:assert/strict';
import {createTab} from '../hub/engine-tab.js';

const fields={workspace:'ws-1',actor:'run:run-1',device:'mac-1',profile:'profile-1',handle:'tab-1'};
const tab=(over={})=>createTab({...fields,...over});
const send=(t,seq,target=t.target())=>t.input({target,seq,value:'x'});
const refused=(answer,code,at)=>assert.deepEqual(answer,{ok:false,code,at});

test('an old tab generation and a missing tab field are refused',()=>{
  const t=tab();
  const old=t.target();
  assert.deepEqual(t.check(old),{ok:true});
  t.navigate();
  refused(t.check(old),'stale_revision','generation');
  refused(send(t,1,old),'stale_revision','generation');
  assert.deepEqual(t.check(t.target()),{ok:true});
  for(const name of Object.keys(t.target())){
    const {[name]:gone,...rest}=t.target();
    refused(t.check(rest),'invalid_input',name);
    refused(t.check({...t.target(),[name]:undefined}),'invalid_input',name);
  }
  refused(t.check(undefined),'invalid_input','target');
  refused(t.input({target:t.target(),value:'x'}),'invalid_input','seq');
  refused(t.input({target:t.target(),seq:1}),'invalid_input','value');
  refused(t.input(),'invalid_input','target');
  for(const name of Object.keys(fields))
    refused(createTab({...fields,[name]:undefined}).check(t.target()),'invalid_input',name);
  t.close();
  refused(t.check(t.target()),'stale_revision','handle');
  refused(send(t,1),'stale_revision','handle');
});

test('two tabs with one title and one address are never mixed up',()=>{
  const page={title:'Inbox',address:'https://example.test/'};
  const one=createTab({...fields,...page}),two=createTab({...fields,...page,handle:'tab-2'});
  assert.equal('title' in one.target()||'address' in one.target(),false);
  refused(two.check(one.target()),'stale_revision','handle');
  refused(send(two,1,one.target()),'stale_revision','handle');
  assert.deepEqual(send(two,1),{ok:true,applied:true});
  assert.deepEqual(send(one,1),{ok:true,applied:true});
});

test('takeover drops queued input',()=>{
  const t=tab();
  const held=t.target();
  assert.deepEqual(send(t,1,held),{ok:true,applied:true});
  const queued=[2,3].map(seq=>({target:held,seq,value:'x'}));
  t.takeover('web:person');
  for(const message of queued)refused(t.input(message),'stale_revision','generation');
  // The old holder cannot pass by writing the new generation into its old target.
  refused(t.check({...held,generation:t.target().generation}),'stale_revision','control');
  assert.equal(t.target().control,'web:person');
  assert.deepEqual(send(t,1),{ok:true,applied:true});
});

test('a repeated input applies once',()=>{
  const t=tab();
  assert.deepEqual(send(t,1),{ok:true,applied:true});
  assert.deepEqual(send(t,1),{ok:true,applied:false});
});

test('an older input is dropped',()=>{
  const t=tab();
  assert.deepEqual(send(t,5),{ok:true,applied:true});
  assert.deepEqual(send(t,4),{ok:true,applied:false});
  assert.deepEqual(send(t,6),{ok:true,applied:true});
});

test('a caller who changes an actor object changes nothing in the tab',()=>{
  const first={kind:'run',id:'run-1',account:{id:'a-1'}},next={kind:'web',id:'web-1',account:{id:'a-1'}};
  const t=createTab({...fields,actor:first});
  const mine=structuredClone(t.target());
  first.id='evil';first.account.id='evil';
  assert.throws(()=>{t.target().actor.account.id='evil'},TypeError);
  assert.throws(()=>{t.target().control.id='evil'},TypeError);
  assert.deepEqual(t.check(mine),{ok:true});
  t.takeover(next);
  const held=structuredClone(t.target());
  next.id='evil';next.account.id='evil';
  assert.throws(()=>{t.target().control.account.id='evil'},TypeError);
  assert.deepEqual(t.check(held),{ok:true});
});

test('a takeover that names no holder is refused and changes nothing',()=>{
  const t=tab();
  const before=t.target();
  send(t,1);
  refused(t.takeover(),'invalid_input','control');
  refused(t.takeover(null),'invalid_input','control');
  assert.deepEqual(t.target(),before);
  assert.deepEqual(send(t,1),{ok:true,applied:false});
});

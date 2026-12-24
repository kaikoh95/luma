import test from 'node:test';
import assert from 'node:assert/strict';

// Tests of the surface of hub/connector.js. tests/connector.test.js is the check runner and holds none.

test('about reaches engine.start as it came, and as null where it is missing. From a connection, and from a schedule about another than itself: invalid_input, and the engine is not called',async()=>{
  const {createContract}=await import('../hub/connector.js');
  const got=[];
  const contract=createContract({
    engine:{start:async call=>{ got.push(call.input.about); return {ids:{run:null}}; }},
    parts:{
      journal:{view:{run:()=>null},transact:async fn=>fn({}).value},
      gate:{check:()=>({ok:true,rights:null,entries:[]})},
      registry:{action:()=>null},
      access:{may:()=>false},
      limits:{hold:()=>({ok:true,release(){}})},
      activity:{refused:()=>({entries:[]}),log(){}}
    },
    ports:{clock:{now:()=>1},authority:{epoch:()=>1}}
  });
  const account={id:'acct-1',standing:'owner'};
  const who=(kind,id,origin='none')=>({kind,id,account,machine:'m-0',grant:'none',origin,workspace:'ws-1'});
  const start=(via,requester,about)=>contract.start({channel:{via},requester,signal:undefined,
    input:{action:'notes.save',input:{},wait:0,...(about===undefined?{}:{about})}});

  const owner=who('coordinator','m-0'), schedule=who('schedule','sch_1');
  const goal={kind:'goal',id:'goal_1'}, own={kind:'schedule',id:'sch_1'};
  for(const [via,requester,about] of [['app',owner,goal],['app',owner,own],['schedule',schedule,own]]){
    await start(via,requester,about);
    assert.equal(got.at(-1),about);
  }
  for(const [via,requester,about] of [['app',owner,undefined],['app',owner,null],['schedule',schedule,undefined],
    ['local',who('connection','conn_a'),undefined]]){
    await start(via,requester,about);
    assert.equal(got.at(-1),null);
  }

  const calls=got.length;
  for(const [via,requester,about] of [
    ['local',who('connection','conn_a'),goal],
    ['bridge',who('run','run_1',{connection:'conn_a',grant:1}),goal],
    ['schedule',schedule,goal],
    ['schedule',schedule,{kind:'schedule',id:'sch_2'}],
    ['schedule',schedule,{kind:'goal',id:'sch_1'}],
    ['schedule',schedule,{...own,more:1}]
  ]){
    const made=await start(via,requester,about);
    assert.equal(made.problem,'invalid_input',via+' '+JSON.stringify(about));
    assert.equal(made.data[0].value,'about');
  }
  assert.equal(got.length,calls);
});

// A world over the fixture of a machine run whose provider calls Luma over its bridge. Each launch takes the next
// script, and hook runs behind each bridge call, while the bridge is still open.
async function bridged(scripts){
  const {forEngine}=await import('./simulator/fixture-scripts.js');
  const {createWorld,answered}=await import('./simulator/world.js');
  const faces=await import('./simulator/surfaces.js');
  const fixture=structuredClone(forEngine('machine-run-bridge-draft','app'));
  const [launch]=fixture.provider;
  fixture.provider=scripts.map((events,i)=>({...launch,for:{...launch.for,nth:i+1},events,keeps:true,outcome:'reported'}));
  fixture.faults=[];
  const world=await createWorld({fixture});
  const t={fixture,world,hook:null,extra:{}};
  const toolCall=world.parts.toolCall;
  world.parts.toolCall=async call=>{
    const made=await toolCall(call);
    if(call.channel?.via==='bridge' && call.tool==='luma_status') await t.hook?.(call.channel,made);
    return made;
  };
  const {contract,stamp,clock}=world;
  // A surface passes on only the fields that it has. extra reaches inspect beside them.
  const inspect=call=>contract.inspect({...call,input:{...call.input,...t.extra}});
  const deps={contract:{...contract,inspect},stamp,toolCall:world.toolCall,clock};
  t.app=faces.app({channel:{},...deps});
  t.agent=faces.agent({...deps,label:'atlas'});
  t.held=promise=>answered(clock,promise);
  t.over=(channel,tool,input)=>world.toolCall({channel,requester:world.stamp(channel).requester,tool,input,signal:new AbortController().signal});
  t.follow=async(operation,surface)=>{
    for(let i=0;i<400;i++){
      const read=await surface.read({operation,wait:0});
      if(!['running','waiting'].includes(read.state)) return read;
      await new Promise(setImmediate);
      await clock.advance(200);
    }
    assert.fail('the run did not end');
  };
  return t;
}
const calls=(tool,input)=>({type:'tool',afterMs:200,tool,input});
const reports={type:'report',afterMs:400,text:'done',outcome:'reported',files:[]};
const other={action:'notes.draft.new',input:{title:'Other work',content:'SECRETOTHER'},wait:0};

test("luma_status over the bridge of a run lists the operations of that run and no other, for a connection's run and for the owner's, and luma_check answers for each one that it lists",async()=>{
  const script=[calls('luma_status',{since:0,include_text:true}),reports];
  const t=await bridged([script,script]);
  for(const surface of [t.agent,t.app]){
    await t.held(surface.command(other));
    const seen=[];
    t.hook=async(channel,made)=>{
      const listed=made.data.filter(each=>each.kind==='operation');
      const checks=[];
      for(const each of listed) checks.push(await t.over(channel,'luma_check',{operation:each.source.id,include_text:true}));
      seen.push({run:t.world.stamp(channel).requester.id,listed,checks});
    };
    let made=await t.held(surface.command({action:'tasks.run',input:t.fixture.request.input,wait:0}));
    if(made.waiting) await t.held(t.app.press({handoff:made.waiting.handoff,decision:'approve'}));
    await t.follow(made.ids.operation,surface);

    assert.equal(seen.length,1);
    const [{run,listed,checks}]=seen;
    const {view}=t.world.parts.journal;
    assert.equal(run,made.ids.run);
    assert.deepEqual(listed.map(each=>each.source.id),
      view.recent(null,0).filter(op=>op.run===run).map(op=>op.operation));
    assert.ok(listed.length);
    assert.equal(JSON.stringify(listed).includes('SECRETOTHER'),false);
    for(const check of checks) assert.equal(check.problem??null,null);
  }
});

test('inspect with a handoff beside an operation, a key or a run is invalid_input with at handoff, and shows no card',async()=>{
  const t=await bridged([]);
  const made=await t.held(t.agent.command(other));
  const [{handoff}]=await t.app.waiting();
  for(const beside of [{operation:made.ids.operation},{key:'k-1'},{run:made.ids.run}]){
    for(const named of [handoff,'hand_none']){
      t.extra=beside;
      const read=await t.app.read({handoff:named,wait:0});
      assert.equal(read.problem,'invalid_input',JSON.stringify(beside));
      assert.deepEqual(read.data.map(each=>[each.kind,each.value]),[['field','handoff']]);
    }
  }
  t.extra={operation:null,key:null,run:null};
  const alone=await t.app.read({handoff,wait:0});
  assert.equal(alone.data[0].kind,'card');
});

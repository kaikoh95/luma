import test from 'node:test'
import assert from 'node:assert/strict'
import {createRoutes} from '../hub/engine-routes.js'
import {sameShape} from './simulator/doubles.js'

const routes=createRoutes({clock:{now:()=>1800000000000}})
const desk='44444444-4444-4444-8444-444444444444'
const record=(id,fields={})=>Object.freeze({id,provider:'synthetic',connection:'connection-synthetic',type:'api',
  host:desk,model:'synthetic-model',effort:null,holds:['reasoning-only','machine-run'],permissions:['default'],
  takes:{images:false,audio:false,tools:true,schema:true},context:100000,price:{input:1,output:2},cap:'enforced',
  bridge:false,relaysPrompts:false,reportedMode:null,revision:'r1',seenAt:1800000000000,found:'yes',ready:'yes',
  allowed:'yes',available:'yes',reason:null,...fields})
const nothing={explicit:null,saved:null,feature:null,role:null,machineOverride:null}
const ask=(catalogue,fields={})=>({purpose:'reasoning-only',...nothing,rights:{providers:'all'},dataClass:'usual',
  size:{bytes:100,images:0,audio:0},budget:{money:null},catalogue,...fields})
const pin=(route,fields={})=>({route:route.id,revision:route.revision,effort:null,mode:null,...fields})
const named=(route,model=route.model)=>({machine:route.host,provider:route.provider,model,effort:null,mode:null})
const refused=(reason,code='unsupported')=>({ok:false,code,reason})

test('a route is refused by each of the seven reasons',()=>{
  const cases=[
    ['purpose',record('no-purpose',{holds:['machine-run']}),{}],
    ['policy',record('not-allowed',{allowed:'unknown'}),{}],
    ['policy',record('not-ready',{ready:'no'}),{}],
    ['policy',record('not-available',{available:'no'}),{}],
    ['rights',record('no-right'),{purpose:'machine-run',rights:{providers:new Set([desk+'/other'])}}],
    ['data-class',record('cloud'),{dataClass:'local-only'}],
    ['modality',record('no-images'),{size:{bytes:100,images:1,audio:0}}],
    ['modality',record('no-audio'),{size:{bytes:100,images:0,audio:1}}],
    ['context',record('small',{context:24}),{}],
    ['budget',record('unpriced',{price:'unpriced'}),{budget:{money:5}}]
  ]
  for(const [reason,route,fields] of cases){
    assert.deepEqual(routes.choose(ask([route],fields)),refused(reason),route.id)
    assert.deepEqual(routes.choose(ask([route],{...fields,explicit:pin(route)})),refused(reason),route.id+' pinned')
  }
  // What passes each limit.
  assert.equal(routes.choose(ask([record('fits',{context:25})])).ok,true)
  const run={purpose:'machine-run',rights:{providers:new Set([desk+'/synthetic'])}}
  assert.equal(routes.choose(ask([record('granted',{ready:'no',available:'no'})],run)).ok,true,
    'ready and available of a machine run are judged elsewhere')
  assert.equal(routes.choose(ask([record('maybe',{ready:'unknown',available:'unknown'})],{rights:null})).ok,true)
  // The reason is the filter that left nothing.
  assert.deepEqual(routes.choose(ask([record('a',{holds:[]}),record('b',{context:1}),record('c',{allowed:'no'})])),
    refused('context'))
})

test('no local route becomes a cloud route',()=>{
  const local=record('local',{type:'local'}), cloud=record('cloud')
  const only={dataClass:'local-only'}
  assert.equal(routes.choose(ask([cloud,local],only)).route,local)
  assert.deepEqual(routes.choose(ask([cloud],only)),refused('data-class'))
  assert.deepEqual(routes.choose(ask([cloud],{...only,explicit:pin(cloud)})),refused('data-class'))
  const down=record('local',{type:'local',available:'no'})
  for(const level of Object.keys(nothing))
    assert.deepEqual(routes.choose(ask([down,cloud],{[level]:pin(down)})),refused('policy'),level)
})

test('an undisclosed model fails an exact pin',()=>{
  const hidden=record('cli',{type:'cli',model:'undisclosed'})
  for(const model of ['synthetic-model','undisclosed'])
    assert.deepEqual(routes.choose(ask([hidden],{explicit:named(hidden,model)})),refused(null),model)
  assert.equal(routes.choose(ask([hidden],{explicit:named(hidden,null)})).route,hidden)
  // A card's own route names no model, so it passes and is held to its revision.
  assert.equal(routes.choose(ask([hidden],{explicit:pin(hidden)})).route,hidden)
})

test('an unknown price fits no money ceiling',()=>{
  for(const price of ['unpriced','unknown',null]){
    const route=record('r',{price})
    assert.deepEqual(routes.choose(ask([route],{budget:{money:100}})),refused('budget'),String(price))
    assert.equal(routes.choose(ask([route])).route,route)
  }
  const priced=record('priced')
  assert.equal(routes.choose(ask([record('r',{price:'unpriced'}),priced],{budget:{money:0}})).route,priced)
})

test('a parent\'s restriction wins',()=>{
  const allowed=record('allowed'), other=record('other',{model:'preferred'})
  // The caller hands over only what the parent may use, whatever any level prefers.
  for(const level of Object.keys(nothing)){
    assert.deepEqual(routes.choose(ask([allowed],{[level]:pin(other)})),refused(null),level)
    assert.deepEqual(routes.choose(ask([allowed],{[level]:named(other)})),refused(null),level)
  }
})

test('a changed default changes no open run',()=>{
  const first=record('first'), second=record('second')
  const open=routes.choose(ask([first,second],{explicit:{...pin(first),effort:'high'}})).route
  assert.deepEqual(routes.changed([second,first],open),{same:true,route:first})
  assert.equal(routes.choose(ask([second,first],{explicit:pin(open,{effort:open.effort})})).route.id,'first')
  const newer=record('first',{revision:'r2'})
  assert.deepEqual(routes.changed([second,newer],open),{same:false,route:newer})
  assert.deepEqual(routes.changed([second],open),{same:false,route:null})
})

test('with no choice the first route that passes is taken',()=>{
  const skipped=record('skipped',{allowed:'no'}), taken=record('taken'), later=record('later')
  assert.deepEqual(routes.choose(ask([skipped,taken,later])),{ok:true,route:taken,why:'first'})
  assert.deepEqual(routes.choose(ask([])),refused(null))
  // The levels in their order; the first one that holds a choice is the pin.
  const all=['explicit','saved','feature','role','machineOverride'].map(level=>[level,record(level)])
  for(let from=0;from<all.length;from++){
    const set=Object.fromEntries(all.slice(from).map(([level,route])=>[level,pin(route)]))
    const [level,route]=all[from]
    assert.deepEqual(routes.choose(ask([taken,...all.map(([,held])=>held)],set)),{ok:true,route,why:level})
  }
  // A choice by name takes the first of its routes that passes, with the effort it names.
  const answer=routes.choose(ask([skipped,taken,later],{explicit:{...named(taken),effort:'high'}}))
  assert.deepEqual(answer,{ok:true,route:{...taken,effort:'high'},why:'explicit'})
})

test('a pinned route with another revision is refused',()=>{
  const now=record('r',{revision:'r2',allowed:'no'}), other=record('other')
  assert.deepEqual(routes.choose(ask([now,other],{explicit:pin(record('r'))})),refused(null,'stale_revision'))
})

test('a route record keeps found, ready, allowed and available apart, and what is unknown stays unknown',()=>{
  const route=record('r',{model:'undisclosed',found:'unknown',ready:'unknown',allowed:'yes',available:'unknown',
    price:'unpriced'})
  const chosen=routes.choose(ask([route])).route
  assert.deepEqual([chosen.found,chosen.ready,chosen.allowed,chosen.available,chosen.model,chosen.effort,chosen.price],
    ['unknown','unknown','yes','unknown','undisclosed',null,'unpriced'])
  // A value that is not known to fit does not fit.
  assert.deepEqual(routes.choose(ask([record('c',{context:'unknown'})])),refused('context'))
  assert.deepEqual(routes.choose(ask([record('m',{takes:{images:'unknown',audio:false}})],
    {size:{bytes:1,images:1,audio:0}})),refused('modality'))
})

test('changed answers the whole record of the catalogue, whatever form was handed in',()=>{
  const whole=record('a')
  assert.equal(routes.changed([whole],{kind:'route',id:'a',revision:'r1',sha:null}).route,whole)
  assert.deepEqual(routes.changed([],{kind:'route',id:'a',revision:'r1',sha:null}),{same:false,route:null})
})

test('a level that is left out counts as none',()=>{
  const route=record('a')
  const {explicit,saved,feature,role,machineOverride,...request}=ask([route])
  assert.deepEqual(routes.choose(request),{ok:true,route,why:'first'})
  assert.deepEqual(routes.choose({...request,role:pin(route)}),{ok:true,route,why:'role'})
})

test('the real part has the shape of its stand-in (sameShape)',()=>{
  assert.deepEqual(sameShape(routes,'routes'),[])
})

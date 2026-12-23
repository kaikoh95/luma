// What a list or a search shows depends on the machine it goes to. The real parts, with a scripted model and provider.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createWorld,answered} from './simulator/world.js'
import {forEngine} from './simulator/fixture-scripts.js'
import * as surfaces from './simulator/surfaces.js'

const UNIVERSE='07e10000-0000-4000-8000-000000000001', ENTRY='e0750000-0000-4000-8000-000000000002'
const S1='a11ce000-0000-4000-8000-000000000002', S2='a11ce000-0000-4000-8000-000000000003'
const SECRET='pellunt8062'
const usage={input:900,cacheRead:0,cacheWrite:0,output:40,reasoning:0,source:'provider'}
const reply=(text,use=[])=>({answer:'reply',text,use:use.map(([name,input])=>({name,input})),deltas:text?[text]:[],
  kept:false,usage,retryAfter:null,ms:400})
const search=['universe_search',{universe:UNIVERSE,text:'Deploy'}]

// A world whose one entry is limited to a machine, with what the model and the provider were handed.
async function make(only,{model=[],provider=null}={}){
  const fixture=structuredClone(forEngine('machine-run-bridge-draft','app'))
  fixture.rows.universes.find(row=>row.id===ENTRY).restrictedTo=[only]
  fixture.model=model.map((made,i)=>({for:{purpose:'reasoning-only',case:'readers',nth:i+1},...made}))
  if(provider){
    const first=fixture.provider[0]
    fixture.provider=[{...first,events:provider,keeps:true,outcome:'reported'}]
  }
  fixture.faults=[]
  const world=await createWorld({fixture})
  const requests=[], answers=[], call=world.models.call, toolCall=world.parts.toolCall
  world.models.call=(request,signal)=>{ requests.push(structuredClone(request)); return call(request,signal) }
  world.parts.toolCall=async made=>{
    const result=await toolCall(made)
    if(made.channel?.via==='bridge') answers.push(result)
    return result
  }
  const {contract,stamp,clock}=world
  const app=surfaces.app({channel:{},contract,stamp,toolCall:world.toolCall,clock})
  const held=promise=>answered(clock,promise)
  async function follow(operation){
    let result
    for(let turn=0;turn<300;turn++){
      result=await app.read({operation,wait:0,includeText:true})
      if(!['running','waiting'].includes(result.state)) break
      await new Promise(setImmediate)
      await clock.advance(200)
    }
    return result
  }
  return {fixture,world,app,held,follow,requests,answers}
}

test('a search in the owner\'s turn leaves out an entry limited to another machine than the model\'s host',async()=>{
  for(const only of [S1,S2]){
    const t=await make(only,{model:[reply('',[['look_up',{kind:'tool',id:'universe.search'}]]),reply('',[search]),reply('ok'),reply('ok')]})
    await t.held(t.app.ask({text:'What do the deploy notes say?'}))
    assert.ok(t.requests.length>2,'the search ran and the model was called again')
    const host=t.requests[2].route.host
    assert.equal(JSON.stringify(t.requests.slice(2)).includes(SECRET),only===host,only+' to '+host)
  }
})

test('a search over the bridge leaves out an entry limited to another machine than the run\'s',async()=>{
  for(const only of [S1,S2]){
    const t=await make(only,{provider:[{type:'tool',afterMs:200,tool:search[0],input:search[1]},
      {type:'report',afterMs:400,text:'done',outcome:'reported',files:[]}]})
    const started=await t.held(t.app.command({action:'tasks.run',input:{...t.fixture.request.input},wait:0}))
    await t.follow(started.ids.operation)
    const machine=t.fixture.request.input.machine
    assert.equal(t.answers.length,1)
    assert.equal(t.answers[0].problem,null)
    assert.equal(JSON.stringify(t.answers[0]).includes(SECRET),only===machine,only+' to '+machine)
  }
})

test('a chosen entry that is limited to another machine than the model\'s host reaches no model',async()=>{
  for(const only of [S1,S2]){
    const t=await make(only,{model:[reply('ok'),reply('ok')]})
    const asked=await t.held(t.app.ask({text:'What does this say?',
      references:[{kind:'universe-entry',id:ENTRY,revision:1}]}))
    const host=t.requests[0]?.route.host ?? S1
    assert.equal(JSON.stringify(t.requests).includes(SECRET),only===host,
      only+' to '+host+' '+JSON.stringify([asked.state,asked.problem,t.requests.length]))
  }
})

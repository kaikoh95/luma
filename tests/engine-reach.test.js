// What a grant and a restriction reach, and what the card says of it (Contracts Q, H and W), over the real parts of the
// simulator's world. All of it is synthetic.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {answered,createWorld} from './simulator/world.js'
import * as surfaces from './simulator/surfaces.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {createAccess} from '../hub/connections.js'
import {createCards} from '../hub/engine-cards.js'
import {grantLines} from '../hub/connector-rows.js'
import * as contract from '../hub/engine-contract.js'
import * as identity from '../hub/engine-identity.js'
import {registry} from '../hub/action-registry.js'

const usage={input:900,cacheRead:0,cacheWrite:0,output:40,reasoning:0,source:'provider'}

async function settled(world){
  for(let turn=0;turn<20;turn++){
    await new Promise(resolve=>setImmediate(resolve))
    await world.clock.advance(200)
  }
}

async function opened(fixture){
  const world=await createWorld({fixture})
  const {contract,stamp,toolCall,clock}=world, deps={contract,stamp,toolCall,clock}
  return {world,view:world.parts.journal.view,app:surfaces.app({channel:{},...deps}),
    agent:surfaces.agent({...deps,label:fixture.connections[0].label})}
}

test('automation:read for one workflow and automation:run for another: running the first is not_found and raises no card, the second waits for its press, and reading goes by the scope of the read, through the real gate, isolation and union',async()=>{
  const built=structuredClone(forEngine('machine-run-workflow','agent'))
  // The first takes no input, so it is the one that is run.
  const [run,read]=built.rows.automations
  const held=built.connections[0].scopes
  for(const [scope,flow] of [['automation:read',read],['automation:run',run]]){
    const grant=held.find(one=>one.scope===scope)
    grant.targets=[flow.id]
    grant.automations=[identity.sha(flow.body)]
  }
  built.faults=[]
  const {world,view,app,agent}=await opened(built)
  const command=(action,input)=>answered(world.clock,agent.command({action,input,wait:0}))
  const start=flow=>command('automations.run',{automation:flow.id,revision:flow.revision,input:[]})

  const refused=await start(read)
  assert.equal(refused.problem?.code??refused.problem,'not_found',JSON.stringify(refused))
  await settled(world)
  assert.deepEqual(await app.waiting(),[])
  const waiting=await start(run)
  await settled(world)
  const cards=await app.waiting()
  assert.deepEqual(cards.map(card=>[card.class,card.card.target.id]),[['start',run.id]],JSON.stringify(waiting))

  const seen=await command('automations.read',{automation:read.id})
  assert.equal(seen.state,'done',JSON.stringify(seen))
  const unseen=await command('automations.read',{automation:run.id})
  assert.equal(unseen.problem?.code??unseen.problem,'not_found',JSON.stringify(unseen))

  const {automations}=world.parts.access.union(view,built.connections[0].id)
  assert.deepEqual([...automations.get('automation:read')],[identity.sha(read.body)])
  assert.deepEqual([...automations.get('automation:run')],[identity.sha(run.body)])
  await world.close()
})

test('Access and Together name under each automation scope the workflows of that scope alone',()=>{
  const digest=letter=>'sha256:'+letter.repeat(64)
  const titles={automations:{[digest('a')]:'Alpha',[digest('b')]:'Bravo',[digest('c')]:'Charlie'}}
  const press={version:1,reasoning_start:'press',task_and_workflow_start:'press',device_action:'press',
    own_note_save:'press',web_address:'press'}
  const scope=(name,letter)=>({scope:name,targets:'none',providers:'none',universes:'none',
    automations:[digest(letter)],actions:[]})
  const record=(id,label,scopes)=>({v:1,id,account:'acct',door:'local',device:'none',label,reportedName:label,
    scopes,limits:{},switches:press,base:'active',holds:[]})
  const first=record('conn_a','atlas',[scope('automation:read','a'),scope('automation:draft','c'),
    scope('automation:run','b')])
  const second=record('conn_b','basil',[scope('automation:read','b')])
  const view={connections:()=>[first,second],connection:id=>[first,second].find(one=>one.id===id)??null,
    setting:()=>null}
  const access=createAccess({clock:{now:()=>1},registry,authority:{revocations:()=>[]},bridge:null})
  const machines=[{id:'mac',name:'Mac',here:true}], gates={sentences:()=>[]}
  const lines=grantLines(first,{machines,gates,union:null,titles})
  assert.deepEqual(lines.filter(line=>line.label==='Access').map(line=>line.text).filter(text=>/automations/.test(text)),
    ['Read automations: Alpha','Draft and check automations: Charlie','Run automations: Bravo'])
  const together=grantLines(second,{machines,gates,union:access.union(view,'conn_b'),titles})
    .find(line=>line.label==='Together').text
  const parts=together.split(': ').slice(1).join(': ').split('; ')
  assert.deepEqual(parts.filter(text=>/automations/.test(text)).sort(),
    ['Draft and check automations: Charlie','Read automations: Alpha, Bravo','Read automations: Bravo',
      'Run automations: Bravo'].sort(),together)
})

// An owner's turn that reads the sealed entry, or one that is not sealed, and drafts a note from it.
const S1='a11ce000-0000-4000-8000-000000000002'
const UNIVERSE='07e10000-0000-4000-8000-000000000001', ENTRY='e0750000-0000-4000-8000-000000000002'
async function drafting({sealed}){
  const built=structuredClone(forEngine('machine-run-bridge-draft','app'))
  if(sealed) built.rows.universes.find(row=>row.id===ENTRY).restrictedTo=[S1]
  const turns=[['',['look_up',{kind:'tool',id:'universe.read'}],['look_up',{kind:'tool',id:'notes.draft.new'}]],
    ['',['universe_read',{universe:UNIVERSE,entry:ENTRY}]],
    ['',['notes_draft',{title:'Summary',content:'From the deploy notes'}]],['Done.']]
  built.model=turns.map(([text,...use],i)=>({for:{purpose:'reasoning-only',case:'x',nth:i+1},answer:'reply',text,
    use:use.map(([name,input])=>({name,input})),deltas:text?[text]:[],kept:false,usage,retryAfter:null,ms:400}))
  built.faults=[]
  const got=await opened(built)
  await answered(got.world.clock,got.app.ask({text:'Put the deploy notes into a note.'}))
  await settled(got.world)
  return {...got,note:()=>got.view.rows('notes').find(row=>row.title==='Summary')}
}

test('a note drafted in a run of the owner that read a restricted entry is not saved by itself: its Save card names the machines in limited, and the note has no restriction after the Save',async()=>{
  const {world,app,note}=await drafting({sealed:true})
  assert.equal(note(),undefined)
  const [card,...more]=await app.waiting()
  assert.deepEqual([card?.class,more.length],['save',0],JSON.stringify(card))
  assert.deepEqual(card.card.limited,[S1])
  await answered(world.clock,app.press({handoff:card.handoff,decision:'save'}))
  await settled(world)
  assert.equal(note()?.restrictedTo,'none')
  await world.close()
})

// The digest that this card had before the field was there.
const BEFORE='sha256:6614af365ca75771fd36c2442ad99b9c63bf0a0a106092eeee878db6b71f1a4e'
test('a draft of a run that read nothing restricted has no field limited, its card has the digest of before, and it is saved as before',async()=>{
  const cards=createCards({registry,limits:contract.limits})
  const view={connection:()=>null,chat:()=>null,row:()=>null}
  const made=cards.card(view,{class:'save',action:'notes.draft.new',target:{kind:'note',id:'new',revision:null},
    input:{title:'Summary',content:'From the deploy notes'},
    requester:{kind:'coordinator',id:'mac',origin:'none'},launch:null,prompt:null,candidates:[],references:[],
    chat:null,limited:null,expires:1})
  assert.ok(!Object.hasOwn(made.card,'limited'))
  assert.equal(made.digest,BEFORE)
  const {world,app,note}=await drafting({sealed:false})
  assert.deepEqual(await app.waiting(),[])
  assert.equal(note()?.restrictedTo,'none')
  await world.close()
})

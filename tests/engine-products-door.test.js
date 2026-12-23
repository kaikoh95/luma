// hub/engine-products.js, the one door to the files of the products (Contract 5.4). All data is synthetic.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {contractVersion,moves} from '../hub/engine-contract.js'
import {openJournal} from '../hub/engine-journal.js'
import {createProducts,draftDigest} from '../hub/engine-products.js'
import {createWorkspace} from '../hub/workspace.js'
import {deviceKeys} from '../web/workspace-crypto.js'
import {clock as scripted} from './simulator/clock.js'
import {sampleKind} from './simulator/sample-product.js'
import {createStore} from './simulator/store.js'

const account='acct-1', workspace='ws-1', noteId='n1'
const person={kind:'owner',id:account,label:'none'}

let made=0
const operation=()=>'op_'+String(++made).padStart(32,'0')
const command=(action,input,target={kind:'note',id:noteId,revision:null})=>({operation:operation(),action,target,
  digest:'digest-'+made,input,workspace,actor:{kind:'owner',id:'none',account}})

const seed={kind:'note',id:noteId,revision:1,title:'First title',account,workspace,
  author:{kind:'owner',id:'none',label:'none'},draftedBy:null,withheld:false,restrictedTo:'none',draftOf:'none',
  ownerOfChat:'none',universe:'none',status:'known',operation:null,digest:null,
  body:{text:'text one',diagrams:[],published:null,files:[],pinned:false,draft:false,createdAt:1,updatedAt:1}}

async function world(){
  const clock=scripted({at:1000}), store=createStore({clock})
  const journal=openJournal({store,clock,moves,versions:[contractVersion,contractVersion-1]})
  const write=changes=>journal.transact(()=>({changes}))
  await write([{table:'notes',id:noteId,value:structuredClone(seed)}])
  return {clock,journal,view:journal.view,write,port:createProducts({clock,kinds:[sampleKind({clock})]})}
}

// A file that only says what it was asked. `answers` sets what its find gives.
const stub=(name,kinds,actions,answers={})=>{
  const asked=[]
  const say=word=>(...args)=>{ asked.push(word); return word in answers?answers[word]:name+':'+word }
  return {asked,name,kinds,actions,item:say('item'),precheck:say('precheck'),read:say('read'),change:say('change'),
    readBack:say('readBack'),find:say('find'),at:say('at')}
}

test('the cases of tests/engine-products.test.js give the same answers through the door over the simulator\'s products as a KINDFILE',()=>{
  const root=fileURLToPath(new URL('..',import.meta.url))
  const simulator=new URL('./simulator/products.js',import.meta.url).href
  const door=new URL('../hub/engine-products.js',import.meta.url).href
  // In a process of its own every import of the simulator's products gives the door over them instead.
  const shim=`import {products as real} from ${JSON.stringify(simulator+'?real')}
import {createProducts} from ${JSON.stringify(door)}
export function products({clock}){
  const sim=real({clock})
  const kinds=['note','draft','media','universe','universe-entry','automation','chat','file','schedule','goal','diagram']
  const actions=['automations.list','automations.read','chats.list.own','chats.list.owner','chats.read.own',
    'chats.read.owner','media.read','notes.search','universe.search','notes.read','universe.read','diagrams.query',
    'notes.draft.new','notes.draft.change','notes.save','notes.undo','files.list','files.read','files.search',
    'files.verify']
  process.stderr.write('THROUGH THE DOOR\\n')
  return createProducts({clock,kinds:[{name:'simulator',kinds,actions,...sim,at:()=>null}]})
}`
  const hook=`import {registerHooks} from 'node:module'
const shim=${JSON.stringify('data:text/javascript,'+encodeURIComponent(shim))}
registerHooks({resolve(specifier,context,next){
  const found=next(specifier,context)
  return found.url===${JSON.stringify(simulator)}?{url:shim,shortCircuit:true}:found
}})`
  const env={...process.env}
  delete env.NODE_TEST_CONTEXT
  const run=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(hook),
    '--test-reporter=tap','--test-timeout=30000','tests/engine-products.test.js'],
    {cwd:root,env,encoding:'utf8',timeout:45000})
  const cases=readFileSync(new URL('./engine-products.test.js',import.meta.url),'utf8').match(/^test\(/gm).length
  assert.equal(run.status,0,run.stdout+run.stderr)
  assert.match(run.stderr,/THROUGH THE DOOR/)
  assert.match(run.stdout,new RegExp('^# pass '+cases+'$','m'))
})

test('patchDigest changes with each field of a draft\'s input but key, separate_from and chat',async()=>{
  const w=await world()
  const input={note:noteId,base_revision:1,title:'A title',content:'New text.',changes:[]}
  const pinned=given=>{
    const answer=w.port.change(w.view,{command:command('notes.draft.change',given),item:w.view.row('notes',noteId),
      author:person})
    const {value}=answer.changes[0]
    assert.equal(answer.evidence.sha,value.body.patchDigest)
    return value.body.patchDigest
  }
  const base=pinned(input)
  assert.equal(base,draftDigest(input))
  const other={note:'n2',base_revision:2,title:'B title',content:'Other text.',
    changes:[{op:'set-label',node:'a',label:'b'}],added_later:true}
  for(const [field,value] of Object.entries(other))
    assert.notEqual(pinned({...input,[field]:value}),base,field)
  for(const field of ['key','separate_from','chat'])
    assert.equal(pinned({...input,[field]:'anything'}),base,field)
  // canonical form: the order of the fields is no field
  assert.equal(pinned(Object.fromEntries(Object.entries(input).reverse())),base)
})

test('two files that name one kind or one action fail at the start. A kind and an action that nobody names answer as the contract says',()=>{
  const clock={now:()=>0}
  for(const second of [stub('b',['note'],['b.read']),stub('b',['chat'],['a.read'])])
    assert.throws(()=>createProducts({clock,kinds:[stub('a',['note'],['a.read']),second]}),{message:'kind_taken'})

  const a=stub('a',['note'],['a.read'],{find:null}), b=stub('b',['chat'],['b.read'],{find:{found:'b'}})
  const port=createProducts({clock,kinds:[a,b]})
  assert.ok(Object.isFrozen(port))

  // item and at go by kind, precheck, read and change by the action, readBack by the target's kind
  assert.equal(port.item(null,{kind:'chat',id:'x'}),'b:item')
  assert.equal(port.at(null,{kind:'note',id:'x',revision:1}),'a:at')
  assert.equal(port.precheck(null,{row:{id:'b.read'}}),'b:precheck')
  assert.equal(port.read(null,{action:'a.read'}),'a:read')
  assert.equal(port.change(null,{command:{action:'b.read'}}),'b:change')
  assert.equal(port.readBack(null,{operation:'o',target:{kind:'chat',id:'x'}}),'b:readBack')
  assert.deepEqual(port.find(null,'o'),{found:'b'})
  assert.equal(a.asked.at(-1),'find')

  assert.deepEqual(port.precheck(null,{row:{id:'no.such'}}),{ok:true})
  assert.deepEqual(port.read(null,{action:'no.such'}),{ok:false,code:'unsupported'})
  assert.deepEqual(port.change(null,{command:{action:'no.such'}}),{ok:false,code:'unsupported'})
  assert.equal(port.item(null,{kind:'goal',id:'x'}),null)
  assert.equal(port.at(null,{kind:'goal',id:'x',revision:1}),null)
  assert.equal(port.readBack(null,{operation:'o',target:{kind:'goal',id:'x'}}),null)
  assert.equal(createProducts({clock,kinds:[a]}).find(null,'o'),null)
})

test('at gives each of four revisions, also of a note that a device edited between two saves of the engine, and null for one that no row keeps. Between them stand an edit that was already, one that was held and a rename: neither row of edits is taken, and title is that of now',async()=>{
  const w=await world()
  let ids=0
  const versions=[new Uint8Array(32).fill(1)]
  const keys={current:()=>({version:1,key:versions[0]}),at:()=>versions[0],next:async()=>keys.current()}
  const head={epoch:1,workspace,account,run:null,step:null,operation:null,
    requester:{kind:'coordinator',id:'m-0',account,machine:'m-0',grant:'none',origin:'none'}}
  const ws=createWorkspace({journal:w.journal,clock:w.clock,newId:()=>'new-'+(++ids),workspace,account,keys,head,limits:{}})
  const engine=ws.recorded(w.port)

  const save=async text=>{
    const note=w.view.row('notes',noteId)
    const target={kind:'note',id:noteId,revision:note.revision}
    const draft=command('notes.draft.change',{note:noteId,base_revision:note.revision,title:null,content:text,changes:[]},target)
    await w.write(engine.change(w.view,{command:draft,item:note,author:person}).changes)
    const row=w.view.rows('drafts').find(held=>held.operation===draft.operation)
    const saved=engine.change(w.view,{command:command('notes.save',{draft:row.id},target),item:row,author:person})
    await w.write(saved.changes)
  }
  await ws.enrol({device:'phone',publicKey:(await deviceKeys()).publicKey,via:'direct'})
  const channel={device:'phone',account,workspace}
  const send=async(name,fields,on,outcome)=>{
    const answer=await ws.submit(channel,{operation:name,kind:'note',id:noteId,base:null,change:{op:'edit',fields},on,line:'first'})
    assert.equal(answer.outcome,outcome,name)
  }

  await save('text two')
  await send('device-edit',{text:'text three'},{text:'text two'},'applied')
  await send('device-already',{text:'text three'},{text:'text two'},'already')
  await send('device-held',{text:'something else'},{text:'text two'},'held')
  await send('device-rename',{title:'Renamed'},{title:'First title'},'applied')
  await save('text five')
  assert.equal(w.view.row('notes',noteId).revision,5)

  const asked=[]
  const view={...w.view,text:id=>{ asked.push(id); return w.view.text(id) }}
  for(const [revision,text] of [[1,'text one'],[2,'text two'],[3,'text three'],[4,'text three']]){
    const found=w.port.at(view,{kind:'note',id:noteId,revision})
    assert.equal(found?.revision,revision)
    assert.equal(found.body.text,text,'revision '+revision)
    assert.equal(found.title,'Renamed')
  }
  assert.equal(w.port.at(view,{kind:'note',id:noteId,revision:5}).body.text,'text five')
  assert.equal(w.port.at(view,{kind:'note',id:noteId,revision:9}),null)
  // With the one kept text gone, the rows that stand beside it at the same revision are still not asked.
  await w.write([{table:'texts',id:'prev_device-edit',value:null}])
  assert.equal(w.port.at(view,{kind:'note',id:noteId,revision:2}),null)
  for(const word of ['device-already','device-held']){
    assert.ok(w.view.row('edits',word),word+' has a row of edits')
    assert.ok(!asked.some(id=>id.includes(word)),word+' is never asked')
  }
})

test('sample-product.js is a KINDFILE for one made-up note kind with a read, a draft and a save',async()=>{
  const w=await world()
  const file=sampleKind({clock:w.clock})
  assert.deepEqual(Object.keys(file).sort(),
    ['actions','at','change','find','item','kinds','name','precheck','read','readBack'])
  assert.deepEqual([file.kinds,file.actions],[['note','draft'],['notes.read','notes.draft.change','notes.save']])

  const read=()=>w.port.read(w.view,{action:'notes.read',input:{note:noteId},allowed:()=>true})
  assert.deepEqual(read().data[0].value,{title:'First title',text:'text one'})
  assert.deepEqual(w.port.read(w.view,{action:'notes.read',input:{note:noteId},allowed:()=>false}),
    {ok:false,code:'not_found'})

  const target={kind:'note',id:noteId,revision:1}
  const draft=command('notes.draft.change',{note:noteId,base_revision:1,content:'Drafted.'},target)
  await w.write(w.port.change(w.view,{command:draft,item:w.view.row('notes',noteId),author:person}).changes)
  const row=w.view.rows('drafts')[0]
  assert.deepEqual(w.port.readBack(w.view,{operation:draft.operation,target:{kind:'draft',id:row.id}}),
    {revision:null,sha:row.body.patchDigest})

  const commit=command('notes.save',{draft:row.id},target)
  await w.write(w.port.change(w.view,{command:commit,item:row,author:person}).changes)
  assert.equal(read().data[0].value.text,'Drafted.')
  assert.equal(w.view.row('drafts',row.id),null)
  assert.equal(w.port.find(w.view,commit.operation).revision,2)
})

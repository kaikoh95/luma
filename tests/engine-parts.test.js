// hub/engine-parts.js, the one product file that names every real part of the engine.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,readdirSync,readFileSync} from 'node:fs'
import {dirname,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createWorld} from './simulator/world.js'
import {shapes,sameShape} from './simulator/doubles.js'
import {forEngine} from './simulator/fixture-scripts.js'
import {engineParts} from '../hub/engine-parts.js'

const root=fileURLToPath(new URL('..',import.meta.url))

// Every file that a file loads, by import, export-from or import() of a relative name.
function loadedBy(entry){
  const seen=new Set()
  const walk=file=>{
    if(seen.has(file) || !existsSync(file)) return
    seen.add(file)
    const text=readFileSync(file,'utf8')
    for(const [,name] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.[^'"]+)['"]/g))
      walk(resolve(dirname(file),name))
  }
  walk(join(root,entry))
  return new Set([...seen].map(file=>relative(root,file)))
}

// The engine's own files: hub/engine*.js, the connections, the connector and its door, and the registry.
const ENGINE=readdirSync(join(root,'hub'))
  .filter(name=>/^(engine.*|connections|connector.*|luma-mcp|action-registry|action-rows-today)\.js$/.test(name))
  .map(name=>'hub/'+name)

const FILES={
  journal:['engine-journal','openJournal'],registry:['action-registry','createRegistry'],
  operations:['engine-operations','createOperations'],access:['connections','createAccess'],
  isolation:['engine-isolation','createIsolation'],limits:['engine-limits','createLimits'],
  activity:['engine-activity','createActivity'],gate:['engine-gate','createGate'],cards:['engine-cards','createCards'],
  handoffs:['engine-handoffs','createHandoffs'],context:['engine-context','createContext'],
  routes:['engine-routes','createRoutes'],turns:['engine-turns','createTurns'],machine:['engine-machine','createMachine'],
  bridge:['engine-bridge','createBridge'],scheduler:['engine-workflow','linearScheduler'],
  control:['engine-control','createControl'],reconcile:['engine-reconcile','createReconcile'],
  engine:['engine','createEngine'],contract:['connector','createContract'],stamp:['connector','createStamp'],
  toolCall:['connector','createToolCall'],executor:['engine-executor','createExecutor'],tab:['engine-tab','createTab'],
  launcher:['luma-mcp','run'],codec:['connector-mcp','createCodec']
}

// The product files of step 3 that hub/engine-parts.js may leave out, as long as it reaches none of them.
const SIX=['surfaces','browser','input','press','beam','app'].map(name=>'hub/engine-'+name+'.js')
const STEP3={
  surfaces:['engine-surfaces','createSurfaces'],tabs:['engine-browser','createTabs'],input:['engine-input','createInput'],
  press:['engine-press','createPresence','createPressDoor'],beam:['engine-beam','createBeamTask'],
  appTask:['engine-app','createAppTask']
}

// The durable host of step 4, which hub/engine-host.js puts together. Nothing of today loads it.
const DURABLE=['store','record','tombstones','fence','authority','continuity','transfer','host','clock']
  .map(name=>'hub/engine-'+name+'.js')
// Reserved for step 5: nothing reaches it before.
const CARRIED=['hub/connector-carried.js']
// The files of the connection's door in part 5b. Nothing reaches one before hub/connector-door.js is there.
const DOOR=['route','socket','peer','challenge','proof','gates','gate-results','rows','watch','setup','door']
  .map(name=>'hub/connector-'+name+'.js')

// Once hub/connector-door.js is there, each file of the door is reached from it or from the launcher.
const ENTRIES=['hub/connector-door.js','hub/luma-mcp.js']
const unreached=(there,reached)=>there?DOOR.filter(file=>!reached.has(file)):[]

// The files that are owed and not reached. Once one of the six is reached, all six are owed.
function missing(files,reached){
  const owed=SIX.some(file=>reached.has(file))?[...new Set([...files,...SIX])]:files.filter(file=>!SIX.includes(file))
  return owed.filter(file=>!reached.has(file) && !DURABLE.includes(file) && !CARRIED.includes(file) && !DOOR.includes(file))
}

test('no stand-in is loaded, and the world\'s parts are the parts of hub/engine-parts.js',async()=>{
  for(const [key,[file,name]] of Object.entries(FILES)){
    const module=await import('../hub/'+file+'.js')
    assert.equal(typeof engineParts[key],'function',key)
    assert.equal(engineParts[key],module[name],key+' is '+name+' of hub/'+file+'.js')
  }
  const channel=await import('../hub/connector-channel.js')
  assert.deepEqual({...engineParts.channel},{serve:channel.serve,connect:channel.connect,pair:channel.pair})
  // nothing of the engine is left out, and the list reaches nothing that is not there
  const reached=loadedBy('hub/engine-parts.js')
  assert.deepEqual(missing(ENGINE,reached),[])
  if(SIX.some(file=>reached.has(file))) for(const [key,[file,...names]] of Object.entries(STEP3)){
    const module=await import('../hub/'+file+'.js')
    for(const name of names){
      const part=names.length>1?engineParts[key]?.[name]:engineParts[key]
      assert.equal(typeof part,'function',key+' is '+name+' of hub/'+file+'.js')
      assert.equal(part,module[name],key+' is '+name+' of hub/'+file+'.js')
    }
  }

  const world=await createWorld({fixture:forEngine('greeting','app')})
  assert.deepEqual(world.open(),[],'no stand-in')
  for(const key of Object.keys(shapes)) if(world.parts[key]) assert.deepEqual(sameShape(world.parts[key],key),[],key)
  const {registry}=await import('../hub/action-registry.js')
  const {todayRows}=await import('../hub/action-rows-today.js')
  assert.equal(world.parts.registry.revision,
    engineParts.registry([...engineParts.toolRows,...engineParts.todayRows]).revision)
  assert.ok(engineParts.todayRows===todayRows && engineParts.toolRows.length===registry.actions.length)
  await world.close()
})

test('the coordinator loads none of these files',()=>{
  const coordinator=loadedBy('hub/server.js')
  assert.ok(coordinator.has('hub/core.js'),'the walk reaches the coordinator\'s own files')
  // hub/cutover.js is the one way to them. It loads each inside openEngine, by import(), and none by a static import.
  assert.ok(coordinator.has('hub/cutover.js'),'server.js reaches the engine through hub/cutover.js')
  const cutover=readFileSync(join(root,'hub/cutover.js'),'utf8')
  assert.deepEqual([...cutover.matchAll(/^import .*?from\s*['"](\.[^'"]+)['"]/gm)],[])
  assert.match(cutover,/await import\(file\)/)
  assert.deepEqual([...ENGINE,'hub/engine-parts.js'].filter(file=>coordinator.has(file)),[])
})

test('a new engine file that no list names still fails the parts test',()=>{
  assert.deepEqual(missing(['hub/engine.js','hub/engine-stray.js'],new Set(['hub/engine.js'])),['hub/engine-stray.js'])
})

test('the rule of the six files, tried on made-up lists: none reached passes, five reached fails, six reached passes',()=>{
  const files=['hub/engine.js',...SIX]
  const rule=reached=>missing(files,new Set(['hub/engine.js',...reached]))
  assert.deepEqual(rule([]),[])
  assert.deepEqual(rule(SIX.slice(0,5)),[SIX[5]])
  assert.deepEqual(rule(SIX),[])
  // a file that has gone from the folder is still owed once another of the six is reached
  assert.deepEqual(missing(['hub/engine.js'],new Set(['hub/engine.js',...SIX.slice(1)])),[SIX[0]])
})

test('tests/engine-parts.test.js passes with the nine files of the durable host there or not, and still names any other new hub/engine*.js that hub/engine-parts.js does not reach',()=>{
  const reached=new Set(['hub/engine.js'])
  assert.equal(DURABLE.length,9)
  assert.deepEqual(missing(['hub/engine.js'],reached),[])
  assert.deepEqual(missing(['hub/engine.js',...DURABLE],reached),[])
  assert.deepEqual(missing(['hub/engine.js',...DURABLE,'hub/engine-stray.js','hub/engine-hosts.js'],reached),
    ['hub/engine-stray.js','hub/engine-hosts.js'])
})

test('hub/connector-carried.js is excused in an entry apart from the nine, because nothing reaches it before step 5',()=>{
  assert.deepEqual(CARRIED,['hub/connector-carried.js'])
  assert.ok(!DURABLE.includes(CARRIED[0]))
  assert.deepEqual(missing(['hub/engine.js',...CARRIED],new Set(['hub/engine.js'])),[])
  assert.ok(!loadedBy('hub/engine-parts.js').has(CARRIED[0]) && !loadedBy('hub/server.js').has(CARRIED[0]))
})

test('the two lists pass with each of the eleven files there or not, and still name any other new hub/connector*.js. Once hub/connector-door.js is there, each of them is reached from it or from hub/luma-mcp.js, and hub/server.js reaches them only through the import() of hub/cutover.js',()=>{
  const reached=new Set(['hub/engine.js'])
  assert.equal(DOOR.length,11)
  assert.deepEqual(missing(['hub/engine.js'],reached),[])
  assert.deepEqual(missing(['hub/engine.js',...DOOR],reached),[])
  assert.deepEqual(missing(['hub/engine.js',...DOOR,'hub/connector-stray.js'],reached),['hub/connector-stray.js'])

  assert.deepEqual(unreached(false,new Set()),[])
  assert.deepEqual(unreached(true,new Set(DOOR.slice(1))),[DOOR[0]])
  assert.deepEqual(unreached(true,new Set(DOOR)),[])
  const fromEntries=new Set(ENTRIES.flatMap(entry=>[...loadedBy(entry)]))
  assert.deepEqual(unreached(existsSync(join(root,ENTRIES[0])),fromEntries),[])

  // The walk does not follow the import(file) of hub/cutover.js, so what it finds is reached some other way
  const coordinator=loadedBy('hub/server.js')
  assert.deepEqual(DOOR.filter(file=>coordinator.has(file)),[])
})

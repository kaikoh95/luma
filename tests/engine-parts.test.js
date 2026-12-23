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
  assert.deepEqual(ENGINE.filter(file=>!reached.has(file)),[])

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
  assert.deepEqual([...ENGINE,'hub/engine-parts.js'].filter(file=>coordinator.has(file)),[])
})

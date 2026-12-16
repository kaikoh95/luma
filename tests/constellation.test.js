import assert from 'node:assert/strict'
import test from 'node:test'
import {connections} from '../web/constellation.js'

const account={id:'me',name:'Alex'}
const accounts=[account,{id:'other',name:'Sam'},{id:'unused',name:'Unlinked'}]
const mac={id:'mac',accountId:'me',name:'Studio',platform:'macos',online:true}
const pc={id:'pc',accountId:'other',name:'Office',platform:'windows',shared:true}

test('Constellation includes only visible computers and people with current connections',()=>{
  const devices=[mac,pc,pc,{...mac,id:'browser',platform:'web'},
    {...pc,id:'withheld',shared:false},{id:'unknown',platform:'linux'}]
  const state={account,accounts,devices,managedDevices:[{...mac,id:'private'}],pool:{coordinatorId:'mac'}}
  const graph=connections(state)
  assert.deepEqual(graph.people.map(n=>[n.name,n.you]),[['Alex',true],['Sam',false]])
  assert.deepEqual(graph.devices.map(n=>[n.name,n.main,n.online]),[['Studio',true,true],['Office',false,false]])
  assert.deepEqual(graph.edges,[
    {from:'p:me',to:'d:mac',shared:false},
    {from:'p:other',to:'d:pc',shared:false},
    {from:'p:me',to:'d:pc',shared:true}
  ])
  assert.deepEqual(connections({...state,account:null}),{people:[],devices:[],edges:[]})
  assert.deepEqual(connections({...state,devices:[mac]}).people,graph.people.slice(0,1))
})

test('outgoing grants connect the recipient once and disappear on revocation',()=>{
  const grant={deviceId:'mac',accountId:'other',capabilities:['timer']}
  const state={account,accounts,devices:[mac],shares:[grant,grant,
    {...grant,deviceId:'gone',accountId:'unused'},{...grant,accountId:'unused',capabilities:[]}]}
  const graph=connections(state)
  assert.deepEqual(graph.people.map(n=>n.name),['Alex','Sam'])
  assert.deepEqual(graph.edges.filter(e=>e.shared),[{from:'p:other',to:'d:mac',shared:true}])
  const revoked=connections({...state,shares:[]})
  assert.equal(revoked.people.length,1)
  assert.equal(revoked.edges.length,1)
})

test('the map keeps OS types distinct and ignores unknown clients and browser sessions',()=>{
  const supported=['macos','windows','linux','ios','ipados','android']
  const devices=[...supported,'web','browser','other'].map(platform=>({id:platform,accountId:'me',platform}))
  assert.deepEqual(connections({account,devices}).devices.map(d=>d.kind),supported)
})

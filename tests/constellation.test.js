import assert from 'node:assert/strict'
import test from 'node:test'
import {connections,displayInventory} from '../web/constellation.js'

const account={id:'me',name:'Alex'}
const accounts=[account,{id:'other',name:'Sam'},{id:'unused',name:'Unlinked'}]
const mac={id:'mac',accountId:'me',name:'Studio',platform:'macos',online:true}
const pc={id:'pc',accountId:'other',name:'Office',platform:'windows',shared:true}

test('virtual display totals use only fresh owner reports, distinct from resource load and sharing',()=>{
  const a={...mac,accountId:'owner'},b={...a,id:'desk',name:'Desk'}
  const devices=[a,b,{...a,id:'off',online:false},{...a,id:'old'},{...a,id:'legacy'},
    {...a,id:'malformed'},{...a,id:'linux',platform:'linux'},{...a,id:'guest',shared:true},
    {...a,id:'other',accountId:'other'}]
  const machines=devices.map(({id})=>({id,status:'ready',virtualDisplay:{count:1,automatic:false}}))
  machines[0].status='unknown' // The local monitor can report before the first CPU reading.
  machines[1].virtualDisplay={count:0,automatic:true}
  machines[3].status='offline'
  delete machines[4].virtualDisplay
  machines[5].virtualDisplay={count:2,automatic:true}
  const state={self:a.id,account:{id:'owner'},devices:[...devices,b],pool:{machines,coordinatorId:a.id}}
  const rows=displayInventory(state,true)
  assert.deepEqual(rows.map(m=>[m.count,m.automatic,m.offline,m.local]),[
    [1,false,false,true],[0,true,false,false],[undefined,undefined,true,false],[undefined,undefined,true,false],
    [undefined,undefined,false,false],[undefined,undefined,false,false]
  ])
  assert.equal(displayInventory(state).some(m=>m.local),false)
  assert.deepEqual(displayInventory({...state,account:{id:'other'}}),[])
})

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

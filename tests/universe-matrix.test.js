import assert from 'node:assert/strict'
import {join} from 'node:path'
import test from 'node:test'
import {pathToFileURL} from 'node:url'
import {cases, compare, documents, made, MACHINES, readers, WAYS} from './universe-matrix.js'

const {selectUniverse}=await import(pathToFileURL(join(made.checkout,'hub','universe.js')))

const graphs=documents.flatMap(document=>[document.graph,...(document.graph.universes||[])]
  .map(graph=>({document,graph})))
const entries=graphs.flatMap(({document,graph})=>graph.entries.map(entry=>({document,graph,entry})))
const row=(reader,title,way)=>{
  const found=cases.filter(item=>item.reader.id===reader && item.entry.title===title && item.way===way)
  assert.equal(found.length,1,reader+' / '+title+' / '+way)
  return found[0]
}
const yes=(reader,title,way)=>row(reader,title,way).today===true

// The filter by members (hub/universe.js:292) and then selectUniverse, written a second time on purpose.
function asMain(reader,document,graph,entry,text){
  if(reader.revoked || reader.user!==document.user || document.state!=='open') return false
  if(graph.members && !graph.members.includes(reader.machine)) return false
  try{
    const {explicit,always,relevant}=selectUniverse(graph,text,[],reader.machine)
    return [...explicit,...always,...relevant].some(item=>item.id===entry.id)
  }catch(error){return {error:error.status}}
}

test('two users, two Universes of one name, three machines, shared themes, a locked source, a revoked grant and two lessons that contradict each other each stand in the cases by name',()=>{
  const named=name=>{
    const found=cases.filter(item=>item.names.includes(name))
    assert.ok(found.length,name)
    return found
  }
  assert.equal(new Set(named('two users').map(item=>item.reader.user)).size,2)
  assert.ok(named('two users').every(item=>item.reader.user!==item.user && item.today!==true))
  const twins=named('two Universes of one name')
  assert.ok(new Set(twins.filter(item=>item.user==='ada').map(item=>item.graph.id)).size>=2)
  assert.equal(new Set(twins.map(item=>item.graph.name)).size,1)
  assert.equal(new Set(named('three machines').map(item=>item.reader.machine).filter(Boolean)).size,3)
  assert.ok(named('shared themes').some(item=>item.graph.entries.find(entry=>entry.id===item.entry.id).themes.length>1))
  assert.ok(named('a locked source').every(item=>item.state==='locked' && item.today===false))
  assert.ok(named('a revoked grant').every(item=>item.reader.revoked && item.today===false))
  const lessons=named('two lessons that contradict each other')
  const both=new Map(lessons.map(item=>[item.entry.id,item.graph.entries.find(entry=>entry.id===item.entry.id)]))
  assert.equal(both.size,2)
  const [first,second]=[...both.values()]
  assert.ok(first.learning && second.learning)
  assert.notEqual(first.text,second.text)
})

test('for every entry, machine and way (no mention, a mention, along an arrow, along related, by its theme) the table holds yes or no as that filter and then selectUniverse of the checkout give it for a request that names its title and scope words',()=>{
  assert.deepEqual(WAYS,['no mention','a mention','along an arrow','along related','by its theme'])
  assert.equal(cases.length,readers.length*entries.length*WAYS.length)
  assert.equal(new Set(cases.map(item=>item.key)).size,cases.length)
  for(const reader of readers) for(const {document,graph,entry} of entries) for(const way of WAYS){
    const item=cases.find(one=>one.key===reader.id+'/'+entry.id+'/'+way)
    assert.ok(item,reader.id+'/'+entry.title+'/'+way)
    const answers=item.requests.map(request=>{
      assert.ok(request.text.startsWith(entry.title),item.key)
      assert.ok(request.text.includes(entry.scope),item.key)
      assert.equal(request.text.includes('@Universe['+entry.id+']'),way==='a mention',item.key)
      return asMain(reader,document,graph,entry,request.text)
    })
    const expected=answers.includes(true)?true:answers.find(answer=>answer!==false)??false
    assert.deepEqual(item.today,expected,item.key)
  }
})

test('with LUMA_PREVIOUS_CHECKOUT set the table is made by the code of origin/main in that folder, and the test fails where the folder has a change or another commit',
  {skip:process.env.LUMA_PREVIOUS_CHECKOUT?false:'not run: LUMA_PREVIOUS_CHECKOUT is unset'},()=>{
  // reader() of tests/simulator/today-folder.js has refused a changed folder or another commit at import.
  assert.equal(made.checkout,process.env.LUMA_PREVIOUS_CHECKOUT)
  assert.match(made.says,/^reader: .+ at [0-9a-f]{40}$/)
})

test('compare names a case that is wider and one that is narrower: proved with one made-up fault of each kind',async()=>{
  const today=new Map(cases.map(item=>[item.key,item.today===true]))
  const no=cases.find(item=>item.today===false),given=cases.find(item=>item.today===true)
  const faulty=await compare(item=>item.key===no.key?true:item.key===given.key?false:today.get(item.key))
  assert.deepEqual(faulty.wider.map(item=>item.key),[no.key])
  assert.deepEqual(faulty.narrower.map(item=>item.key),[given.key])
})

test('a Universe held to two of three machines, one of the two with the same name: the third machine and a connection get no entry of it. One with an empty list gives nothing to anybody',()=>{
  const held=graphs.find(({graph})=>graph.members?.length===2)
  assert.equal(graphs.filter(({document,graph})=>document.user===held.document.user && graph.name===held.graph.name).length,2)
  const outside=Object.values(MACHINES).filter(machine=>!held.graph.members.includes(machine))
  assert.equal(outside.length,1)
  const of=cases.filter(item=>item.graph===held.graph)
  assert.ok(of.some(item=>held.graph.members.includes(item.reader.machine) && item.today===true))
  const others=of.filter(item=>item.reader.machine===outside[0] || item.reader.connection)
  assert.ok(others.some(item=>item.reader.connection && !item.reader.revoked && item.user===item.reader.user))
  assert.ok(others.every(item=>item.today!==true))
  const empty=cases.filter(item=>item.graph.members?.length===0)
  assert.ok(empty.length)
  assert.ok(empty.every(item=>item.today!==true))
})

test('an entry that only an arrow to machine A finds: found on A, and on B by a mention alone',()=>{
  assert.equal(yes('ada-laptop','Printer tray','no mention'),true)
  assert.equal(yes('ada-mac','Printer tray','no mention'),false)
  assert.equal(yes('ada-tower','Printer tray','no mention'),false)
  assert.equal(yes('ada-mac','Printer tray','a mention'),true)
  assert.equal(yes('ada-tower','Printer tray','a mention'),true)
})

test('compare: no case wider',async()=>{
  const today=new Map(cases.map(item=>[item.key,item.today===true]))
  assert.deepEqual((await compare(item=>today.get(item.key))).wider,[])
})

test('arrows, related and themes as main reads them',()=>{
  // Named entries: nothing finds them by words, a mention or a step from another entry does.
  for(const [title,way] of [['Seed list','along an arrow'],['Water butt','along related'],['Frost cloth','by its theme']]){
    assert.equal(yes('ada-mac',title,'no mention'),false,title)
    assert.equal(yes('ada-mac',title,way),true,title)
  }
  assert.equal(yes('ada-mac','House rule','along an arrow'),false,'an instruction is not read upstream')
  assert.equal(yes('ada-mac','Bulb order','no mention'),true,'an arrow to intelligence finds it')
  assert.equal(yes('ada-mac','Hose reel','no mention'),true,'an arrow from its theme to intelligence finds it')
  assert.equal(yes('ada-tower','Ladder','no mention'),true,'a line to another machine narrows nothing')
  assert.deepEqual(row('ada-mac','Tower only','a mention').today,{error:404},'an error of main is kept')
  assert.equal(yes('ada-tower','Tower only','a mention'),true)
})

test('compare: the same as selectUniverse',async()=>{
  const fresh=item=>{
    const document=documents.find(one=>one.user===item.user && one.origin===item.origin)
    const entry=item.graph.entries.find(one=>one.id===item.entry.id)
    return item.requests.some(request=>asMain(item.reader,document,item.graph,entry,request.text)===true)
  }
  assert.deepEqual(await compare(async item=>fresh(item)),{wider:[],narrower:[]})
})

test('each of the named cases',()=>{
  assert.deepEqual([...new Set(cases.flatMap(item=>item.names))].sort(),['a locked source','a revoked grant',
    'shared themes','three machines','two Universes of one name','two lessons that contradict each other','two users'])
})

test('the table is made by the code of main',()=>{
  // The source of main in the folder that `made` names. No answer in the table is typed by hand.
  assert.equal(typeof made.commit,'string')
  assert.equal(made.commit.length,40)
})

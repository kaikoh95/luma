import test from 'node:test'
import assert from 'node:assert/strict'
import {readdirSync,readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {openRows,registry,rowProblems,toolRows} from '../hub/action-registry.js'
import {todayRows} from '../hub/action-rows-today.js'
import {render} from '../scripts/action-tools.js'

const PRODUCTS=['control','chats','files','machines','notes','web','automations','knowledge']
const source=name=>readFileSync(new URL('../hub/'+name,import.meta.url),'utf8')
const IMPORT=/(?:^\s*(?:import|export)\b[^'"\n]*?\bfrom\s*|^\s*import\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/gm
const imports=text=>[...text.matchAll(IMPORT)].map(match=>match[1])
// Copied from Contract N as plain data.
const words={
  effects:['read','draft','commit','execute','publish'],
  scopes:['status','ask','machines:read','devices:propose','interactive:propose','tasks:run','notes:read','notes:draft','notes:write','media:read','web:read','owner_chats:read','automation:read','automation:draft','automation:run','universe:read','owner'],
  proofs:['dispatched','accepted_by_os','confirmed_by_device','read_back','reported_by_provider'],
  doors:['local','paired','hosted']
}

test('registry.revision and the bytes that scripts/action-tools.js makes are those of the commit before, written into the test as two hashes',()=>{
  // Taken at 06d4185. A part that changes a row writes both anew.
  assert.equal(registry.revision,'235bcb20ca74')
  assert.equal(createHash('sha256').update(render()).digest('hex'),'b5aa7ff562de837305c0775ccca722a4ced0af0cf948ce2b24fa5cb4a64e4f2d')
})

test('each row stands in one file, no file imports another row file, and an ID in two files fails',async()=>{
  const names=PRODUCTS.map(product=>'action-rows-'+product+'.js')
  assert.deepEqual(readdirSync(new URL('../hub/',import.meta.url)).filter(name=>/^action-rows-.*\.js$/.test(name)).sort(),
    [...names,'action-rows-today.js'].sort())
  const files=await Promise.all(names.map(async name=>(await import('../hub/'+name)).rows))
  const joined=files.flat()
  // The join holds every row of the files and no row of its own. notes.undo stands last.
  assert.equal(joined.length,toolRows.length)
  for(const row of joined) assert.ok(toolRows.includes(row),row.id)
  assert.equal(toolRows.at(-1).id,'notes.undo')
  for(const name of names) assert.deepEqual(imports(source(name)),['./action-row-forms.js'],name)
  assert.deepEqual(imports(source('action-row-forms.js')),[])
  const twice=rows=>rowProblems(rows,words).filter(({field,problem})=>field==='id' && problem==='extra').map(({id})=>id)
  assert.deepEqual(twice(joined),[])
  assert.deepEqual(twice([...joined,files[1][0]]),[files[1][0].id])
})

test('openRows names exactly the 12, and a made-up 13th fails the test',()=>{
  const TWELVE=['agents.delegate','browser.read','beam.read','beam.act','beam.replay','desktop.inspect','desktop.activate',
    'machines.command','luma.navigate','skills.use','connectors.call','workflows.save']
  const all=[...toolRows,...todayRows]
  const names=rows=>assert.deepEqual(openRows(rows).sort(),[...TWELVE].sort())
  names(all)
  const open={...all.find(row=>row.id==='agents.delegate'),id:'probe.open'}
  assert.throws(()=>names([...all,open]),assert.AssertionError)
  // A row that no model is offered, or one that has its fields, is not open.
  names([...all,{...open,exposure:{...open.exposure,models:'none'}},
    {...open,input:{...open.input,properties:{machine:{type:'string',maxLength:64}}}}])
})

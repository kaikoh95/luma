// Contract 5.4, PROOF and THE WAY BACK: one function says whether a class can move into the new store and back.
// Every profile is made up and lies in a new temporary folder. Today's hub runs in a child (simulator/today-folder.js).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as notes from '../hub/import-notes.js'
import * as chats from '../hub/import-chats.js'
import * as automations from '../hub/import-automations.js'
import * as universes from '../hub/import-universes.js'
import { proveMigration, writeFolder } from '../hub/migration-proof.js'
import { ids, makeProfile } from './simulator/profile.js'
import { reader, todayOf } from './simulator/today-folder.js'

const here=dirname(dirname(fileURLToPath(import.meta.url)))
const chosen=reader(process.env, here)
console.log(chosen.says)
const today=todayOf(chosen.checkout)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

async function scratchRoot (t) {
  const root=await mkdtemp(join(tmpdir(), 'luma-proof-'))
  t.after(()=>rm(root, {recursive:true, force:true}))
  return root
}

// The whole profile of s5a-imports. Its clip is made new, so that no retention of today takes it on a later day.
async function profile (t) {
  const root=await scratchRoot(t), from=join(root, 'today')
  await mkdir(from)
  await makeProfile(from, {whole:true})
  const path=join(from, 'luma.json'), data=JSON.parse(await readFile(path, 'utf8'))
  data.clips[0].createdAt=new Date().toISOString()
  await writeFile(path, JSON.stringify(data))
  return {root, from, data}
}

async function tree (dir) {
  const found={}
  for(const entry of await readdir(dir, {recursive:true, withFileTypes:true}))
    if(entry.isFile()){
      const path=join(entry.parentPath, entry.name)
      found[relative(dir, path)]=sha(await readFile(path))
    }
  return found
}
async function marks (dir) {
  const found=[]
  for(const entry of await readdir(dir, {recursive:true, withFileTypes:true})){
    const path=join(entry.parentPath, entry.name), stat=await lstat(path)
    found.push([relative(dir, path), stat.isFile()?stat.size:null, stat.mtimeMs, stat.isFile()?sha(await readFile(path)):null])
  }
  return found.sort()
}

const prove = async (root, from, importers, name='scratch') =>
  proveMigration({importers, from, scratch:join(root, name), today})
const proof = (result, name) => result.proofs.find(entry=>entry.name===name)
const losses = (result, name) => proof(result, name).places.filter(place=>place.what!=='removed_at_start')
const names = result => result.proofs.map(entry=>entry.name)

test('with import-notes.js alone the whole profile of s5a-imports passes all four proofs, and today\'s hub, started and ended in a child over the folder that came back, leaves every note file, recording and clip of it. With all four importers chats, automations and universes pass proofs 1 and 4 and are named with no_way_back in 2 and 3, and ok is false', async t => {
  const {root, from}=await profile(t)
  const alone=await prove(root, from, [notes])
  assert.deepEqual(names(alone), ['read-back', 'way-back', 'after-writes', 'unresolved'])
  for(const {name} of alone.proofs) assert.deepEqual(losses(alone, name), [], name)
  assert.equal(alone.ok, true)
  assert.equal(alone.counts.notes, 6)

  const source=await tree(join(from, 'attachments')), back=await tree(join(root, 'scratch', 'back', 'attachments'))
  assert.ok(source['notes/'+ids.recording] && source[ids.clip])
  assert.deepEqual(back, source)

  const all=await prove(root, from, [notes, chats, automations, universes], 'all')
  assert.equal(all.ok, false)
  assert.deepEqual(losses(all, 'read-back'), [])
  assert.deepEqual(losses(all, 'unresolved'), [])
  for(const name of ['way-back', 'after-writes'])
    assert.deepEqual(losses(all, name), ['chats', 'automations', 'universes']
      .map(of=>({class:of, table:null, id:null, what:'no_way_back'})), name)
})

// A made-up importer over the notes one, with one thing broken.
const broken = more => ({...notes, ...more})
const written = change => args => change(notes.write(args), args)

test('a planted fault for each proof fails that proof and names class and ID: a changed revision, a lost attachment, clips dropped from the written luma.json (the lost clip file is named), a deleted note that comes back, an unresolved row that is dropped', async t => {
  const {root, from}=await profile(t)
  const run = async (name, importers, of) => {
    const result=await prove(root, from, importers, name)
    assert.equal(result.ok, false, name)
    assert.equal(proof(result, of).ok, false, name)
    return losses(result, of)
  }
  const has = (places, of, id) => assert.ok(places.some(place=>place.class===of && place.id===id),
    of+' '+id+' in '+JSON.stringify(places))

  const revision=broken({read:async args=>{
    const got=await notes.read(args)
    return {...got, rows:got.rows.map(row=>row.id===ids.diagram?{...row, revision:row.revision+1}:row)}
  }})
  has(await run('revision', [revision], 'read-back'), 'notes', ids.diagram)

  const attachment=broken({write:written(out=>({...out, files:out.files.filter(file=>!file.path.endsWith(ids.attached))}))})
  has(await run('attachment', [attachment], 'way-back'), 'notes', ids.attached)

  const clips={name:'made-up', keys:['clips'], folders:[], read:async()=>({rows:[], files:[], unresolved:[]}),
    write:()=>({data:{clips:[]}, files:[], unresolved:[]}),
    change:()=>({changes:[], edited:null, added:null, removed:null})}
  has(await run('clips', [notes, clips], 'way-back'), null, ids.clip)

  // The way back that remembers what it first saw, and so brings a deleted note back.
  let first
  const revived=broken({write:args=>{
    first??=args.rows
    const now=new Map(args.rows.map(row=>[row.table+' '+row.id, row]))
    for(const row of first) if(row.table==='notes' && JSON.parse(now.get(row.table+' '+row.id).text).status==='deleted')
      now.set(row.table+' '+row.id, row)
    return notes.write({...args, rows:[...now.values()]})
  }})
  has(await run('revived', [revived], 'after-writes'), 'notes', ids.toDelete)

  const dropped=broken({read:async args=>{
    const got=await notes.read(args)
    return {...got, unresolved:got.unresolved.filter(entry=>entry.id!==ids.unreadable)}
  }})
  has(await run('dropped', [dropped], 'unresolved'), 'notes', ids.unreadable)
})

test('the goals and schedules that a start of today removes are named as such and not counted as a loss of the way back', async t => {
  const {root, from}=await profile(t)
  const result=await prove(root, from, [notes])
  assert.equal(proof(result, 'way-back').ok, true)
  assert.deepEqual(proof(result, 'way-back').places, [
    {class:null, table:'goals', id:ids.goal, what:'removed_at_start'},
    {class:null, table:'schedules', id:ids.schedule, what:'removed_at_start'}])
})

test('the source is byte for byte the same', async t => {
  const {root, from}=await profile(t)
  const before=await marks(from)
  await prove(root, from, [notes, chats, automations, universes])
  assert.deepEqual(await marks(from), before)
})

// A clone of this repository at one commit, in a temporary folder.
async function clone (t, commit) {
  const dir=join(await scratchRoot(t), 'main')
  execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', here, dir])
  execFileSync('git', ['-C', dir, 'checkout', '-q', '--detach', commit])
  return dir
}
const revision = name => execFileSync('git', ['-C', here, 'rev-parse', name], {encoding:'utf8'}).trim()

test('with LUMA_PREVIOUS_CHECKOUT the reader is that of the folder given, and a folder with a change or another commit than origin/main fails. Without it the reader is that of this checkout, and the result says \'reader: this checkout\'', async t => {
  assert.deepEqual(reader({}, here), {checkout:here, commit:revision('HEAD'), says:'reader: this checkout'})

  const main=await clone(t, revision('origin/main'))
  assert.deepEqual(reader({LUMA_PREVIOUS_CHECKOUT:main}, here),
    {checkout:main, commit:revision('origin/main'), says:'reader: '+main+' at '+revision('origin/main')})

  await writeFile(join(main, 'made-up.txt'), 'a change')
  assert.throws(()=>reader({LUMA_PREVIOUS_CHECKOUT:main}, here), /has a change/)

  const other=await clone(t, revision('origin/main~1'))
  assert.throws(()=>reader({LUMA_PREVIOUS_CHECKOUT:other}, here), /not origin\/main/)
})

// An importer of one folder and two keys, for what writeFolder alone does.
const bytes=Buffer.from('new bytes')
const piece=(path, value=bytes)=>({path, size:value.length, pieces:2,
  read:async index=>value.subarray(index*4, index?value.length:4)})
const made = more => ({name:'made-up', keys:['mine'], folders:['mine'], write:()=>({data:{mine:['new']},
  files:[piece('mine/kept-and-written'), piece('mine/below/new')], unresolved:[{table:'made', id:'unreadable', place:'x', code:'not_found'}]}),
  ...more})

async function small (t, data, files={}) {
  const root=await scratchRoot(t), from=join(root, 'from')
  await mkdir(from)
  await writeFile(join(from, 'luma.json'), JSON.stringify(data))
  for(const [path, text] of Object.entries(files)){
    await mkdir(dirname(join(from, path)), {recursive:true})
    await writeFile(join(from, path), text)
  }
  return {root, from, to:join(root, 'to')}
}
const json = async dir => JSON.parse(await readFile(join(dir, 'luma.json'), 'utf8'))

test('writeFolder writes the files of write, takes a file that no note names any more away, keeps one whose name stands in the unresolved of write, and refuses a path outside the folders of the importer', async t => {
  const {root, from, to}=await small(t, {mine:['old'], other:1}, {'mine/kept-and-written':'old', 'mine/gone':'old',
    'mine/unreadable':'old', 'theirs/file':'stays'})
  const before=await marks(from)
  const {unresolved}=await writeFolder({from, to, rows:[], files:[], importers:[made()]})
  assert.deepEqual(unresolved.map(entry=>entry.id), ['unreadable'])
  assert.deepEqual(await json(to), {mine:['new'], other:1})
  assert.equal(await readFile(join(to, 'mine/kept-and-written'), 'utf8'), 'new bytes')
  assert.equal(await readFile(join(to, 'mine/below/new'), 'utf8'), 'new bytes')
  assert.equal(await readFile(join(to, 'mine/unreadable'), 'utf8'), 'old')
  assert.equal(await readFile(join(to, 'theirs/file'), 'utf8'), 'stays')
  assert.equal(existsSync(join(to, 'mine/gone')), false)
  assert.deepEqual(await marks(from), before)

  for(const path of ['theirs/file', 'mine/../theirs/file', 'mine', '/mine/x', 'mine\\..\\x', 'minefield/x']){
    const target=join(root, 'refused')
    await assert.rejects(writeFolder({from, to:target, rows:[], files:[],
      importers:[made({write:()=>({data:{}, files:[piece(path)], unresolved:[]})})]}), /invalid_input/, path)
    assert.equal(existsSync(target), false, path)
  }
})

test('of a key in parts exactly the named fields are set or taken away and every other field stays as it stood, and a key in asis is byte for byte as before', async t => {
  const data={profile:{name:'Sample Owner', aiProvider:'old', aiModel:'old'}, held:{b:1, a:[2]}, mine:1}
  const {from, to}=await small(t, data)
  const importer=made({keys:['mine','held'], folders:[], parts:{profile:['aiProvider','aiModel','ollama']},
    write:()=>({data:{mine:2, held:'not taken', profile:{aiProvider:'new', ollama:'set', name:'not taken'}},
      files:[], unresolved:[], asis:['held']})})
  await writeFolder({from, to, rows:[], files:[], importers:[importer]})
  const after=await json(to)
  assert.deepEqual(after.profile, {name:'Sample Owner', aiProvider:'new', ollama:'set'})
  assert.equal(JSON.stringify(after.held), JSON.stringify(data.held))
  assert.equal(after.mine, 2)
})

test('a class whose change gives changes [] and three nulls passes proof 3 by what proof 2 asks, and a planted loss in it still fails', async t => {
  const {root, from}=await small(t, {usage:{owner:{input:1, output:2}}, devices:[], jobs:[], notes:[], timers:[],
    profile:{name:'Sample Owner', intelligence:true}, network:null})
  const usage={name:'usage', keys:['usage'], folders:[], read:async({data, account, workspace})=>({
    rows:[{table:'texts', id:'text_usage', revision:0, text:JSON.stringify({id:'text_usage', account, workspace, accounts:data.usage})}],
    files:[], unresolved:[]}),
    write:({rows})=>({data:{usage:JSON.parse(rows.find(row=>row.id==='text_usage').text).accounts}, files:[], unresolved:[]}),
    change:()=>({changes:[], edited:null, added:null, removed:null})}
  const good=await prove(root, from, [usage], 'good')
  assert.equal(good.ok, true, JSON.stringify(good.proofs))

  const lossy={...usage, write:()=>({data:{usage:{owner:{input:1}}}, files:[], unresolved:[]})}
  const bad=await prove(root, from, [lossy], 'bad')
  assert.equal(bad.ok, false)
  assert.deepEqual(losses(bad, 'after-writes'), [{class:'usage', table:'usage', id:null, what:'key_differs'}])
})

test('a new item that is in neither folder fails proof 3, also when another key of its class differs', async t => {
  const {root, from, data}=await profile(t)
  const old=new Set([...data.notes, ...Object.values(data.memberNotes).flat()].map(note=>note.id))
  // A way back that leaves out every note the source did not have.
  const deaf=broken({write:written(out=>({...out,
    data:{...out.data, notes:out.data.notes.filter(note=>old.has(note.id))}}))})
  // A change that names a new item and never writes it.
  const never='0badc0de-0000-4000-8000-000000000001'
  const silent=broken({change:args=>({...notes.change(args), added:never})})
  // And one that names a deletion of what never stood there.
  const hollow=broken({change:args=>({...notes.change(args), removed:never})})
  for(const [name, importer, what] of [['deaf', deaf, 'added_lost'], ['silent', silent, 'added_lost'],
    ['hollow', hollow, 'delete_lost']]){
    const result=await prove(root, from, [importer], name)
    assert.equal(result.ok, false, name)
    assert.ok(losses(result, 'after-writes').some(place=>place.class==='notes' && place.what===what), name)
  }
})

test('an item that read took in and write cannot give back fails proof 2, whatever unresolved names', async t => {
  const {root, from}=await profile(t)
  const names = (table, id) => ({table, id, place:'notes/'+id, code:'unsupported'})
  const note=broken({write:written(out=>({...out, data:{...out.data, memberNotes:undefined},
    unresolved:[...out.unresolved, names('notes', ids.members)]}))})
  // The copy keeps the file of a name that stands in unresolved, so only the name tells of this loss.
  const file=broken({write:written(out=>({...out, files:out.files.filter(entry=>!entry.path.endsWith(ids.attached)),
    unresolved:[...out.unresolved, names('media', ids.attached)]}))})
  for(const [name, importer, id] of [['note', note, ids.members], ['file', file, ids.attached]]){
    const result=await prove(root, from, [importer], name)
    assert.equal(result.ok, false, name)
    assert.ok(losses(result, 'way-back').some(place=>place.class==='notes' && place.id===id), name)
    assert.ok(result.unresolved.some(entry=>entry.id===id), name)
  }
})

test('a note that read made a row of is not excused by a name that read gave it, and a recording whose bytes never reached the store fails proof 2', async t => {
  const {root, from}=await profile(t)
  const named=(table, id, code)=>({table, id, place:'luma.json/notes/0', code})
  const half=broken({
    read:async args=>{
      const got=await notes.read(args)
      return {...got, unresolved:[...got.unresolved, named('notes', ids.diagram, 'unsupported')]}
    },
    write:written(out=>({...out, data:{...out.data, notes:out.data.notes.filter(note=>note.id!==ids.diagram)}}))})
  const mute=broken({read:async args=>{
    const got=await notes.read(args)
    return {...got, files:got.files.filter(file=>file.file!==ids.recording),
      rows:got.rows.map(row=>row.id!==ids.recording?row:
        {...row, text:JSON.stringify({...JSON.parse(row.text), body:{...JSON.parse(row.text).body, pieces:0}})}),
      unresolved:[...got.unresolved, named('media', ids.recording, 'not_found')]}
  }})
  for(const [name, importer, id] of [['half', half, ids.diagram], ['mute', mute, ids.recording]]){
    const result=await prove(root, from, [importer], name)
    assert.equal(proof(result, 'way-back').ok, false, name)
    assert.ok(losses(result, 'way-back').some(place=>place.id===id), name)
  }
})

test('a file that was already missing or damaged in the source stays excused', async t => {
  const {root, from}=await profile(t)
  const path=id=>join(from, 'attachments', 'notes', id)
  await rm(path(ids.attached))
  await rm(path(ids.oldTranscript))
  await writeFile(path(ids.dropped), 'Other bytes than the note names.')
  const result=await prove(root, from, [notes])
  assert.equal(result.ok, true, JSON.stringify(result.proofs))
})

test('a claimed key that is neither read, written nor named fails proof 4', async t => {
  const {root, from}=await small(t, {usage:{a:1}, madeLimits:{a:2}, madeList:[{id:'made-up'}], devices:[], jobs:[], notes:[],
    timers:[], profile:{name:'Sample Owner', intelligence:true}, network:null})
  const forgetful={name:'usage', keys:['usage','madeLimits','madeList'], folders:[], read:async({data})=>({
    rows:[{table:'texts', id:'text_usage', revision:0, text:JSON.stringify({id:'text_usage', accounts:data.usage})}],
    files:[], unresolved:[]}),
    write:()=>({data:{usage:{a:1}}, files:[], unresolved:[]}),
    change:()=>({changes:[], edited:null, added:null, removed:null})}
  const result=await prove(root, from, [forgetful])
  assert.deepEqual(losses(result, 'unresolved').map(place=>place.table), ['madeLimits', 'madeList'])
})

test('a key in asis that read made no row of fails proof 4 as not_named, and passes once read names a place at or below it', async t => {
  const {root, from}=await small(t, {usage:{a:1}, madeLimits:{a:2}, devices:[], jobs:[], notes:[], timers:[],
    profile:{name:'Sample Owner', intelligence:true}, network:null})
  const leaves={name:'usage', keys:['usage','madeLimits'], folders:[], read:async({data})=>({
    rows:[{table:'texts', id:'text_usage', revision:0, text:JSON.stringify({id:'text_usage', accounts:data.usage})}],
    files:[], unresolved:[]}),
    write:()=>({data:{usage:{a:1}}, files:[], unresolved:[], asis:['madeLimits']}),
    change:()=>({changes:[], edited:null, added:null, removed:null})}
  const silent=await prove(root, from, [leaves], 'silent')
  assert.deepEqual(losses(silent, 'unresolved'), [{class:'usage', table:'madeLimits', id:null, what:'not_named'}])

  for(const [name, place] of [['at', 'luma.json/madeLimits'], ['below', 'luma.json/madeLimits/a']]){
    const tells={...leaves, read:async args=>({...await leaves.read(args),
      unresolved:[{table:'luma', id:null, place, code:'not_carried'}]})}
    const result=await prove(root, from, [tells], name)
    assert.equal(result.ok, true, name+' '+JSON.stringify(result.proofs))
  }
})

// The whole profile with a second note under the ID of one that the owner and one that a member has.
async function doubled (t) {
  const made=await profile(t)
  const path=join(made.from, 'luma.json'), data=made.data
  data.notes.push({id:ids.diagram, text:'A second note under one ID.', createdAt:'2026-11-20T10:00:00.000Z'})
  data.memberNotes[ids.member].push({id:ids.members, text:'Another under one ID.', createdAt:'2026-11-20T10:00:00.000Z'})
  await writeFile(path, JSON.stringify(data))
  return made
}

test('where the source holds one ID twice, the second row is excused and the note that read took in is not', async t => {
  const {root, from}=await doubled(t)
  const honest=await prove(root, from, [notes], 'honest')
  assert.equal(honest.ok, true, JSON.stringify(honest.proofs))

  const give = change => broken({write:written(out=>({...out, data:change(out.data)}))})
  const cases=[
    ['dropped', give(data=>({...data, notes:data.notes.filter(note=>note.id!==ids.diagram)})), ids.diagram, 'item_lost'],
    ['altered', give(data=>({...data, notes:data.notes.map(note=>note.id===ids.diagram?{...note, text:'Other.'}:note)})),
      ids.diagram, 'item_differs'],
    ['member', give(data=>({...data, memberNotes:undefined})), ids.members, 'item_lost']
  ]
  for(const [name, importer, id, what] of cases){
    const result=await prove(root, from, [importer], name)
    assert.equal(result.ok, false, name)
    assert.ok(losses(result, 'way-back').some(place=>place.id===id && place.what===what), name)
  }
})

test('a list of plain values that write gives back whole is accounted for, and one that lost a value fails and names its key', async t => {
  const {root, from}=await profile(t)
  const whole=broken({write:written(out=>({...out,
    data:{...out.data, retiredNotePreviews:[...out.data.retiredNotePreviews]}}))})
  const good=await prove(root, from, [whole], 'whole')
  assert.equal(good.ok, true, JSON.stringify(good.proofs))

  const short=broken({write:written(out=>({...out, data:{...out.data, sharedNoteIds:out.data.sharedNoteIds.slice(1)}}))})
  const bad=await prove(root, from, [short], 'short')
  assert.equal(bad.ok, false)
  for(const name of ['way-back', 'unresolved'])
    assert.deepEqual(losses(bad, name).map(place=>place.table), ['sharedNoteIds'], name)

  // What read could not take in excuses its key, as for every other thing.
  const told=broken({write:short.write, read:async args=>{
    const got=await notes.read(args)
    return {...got, unresolved:[...got.unresolved,
      {table:'texts', id:null, place:'luma.json/sharedNoteIds/0', code:'invalid_input'}]}
  }})
  const excused=await prove(root, from, [told], 'told')
  assert.equal(excused.ok, true, JSON.stringify(excused.proofs))
})

// A key that is an object with two lists: rows with an id in one, plain values in the other.
const routeRow = id => ({id, kind:'connector', name:'Made up '+id, via:'Elsewhere', detail:'', origin:'custom', enabled:false})
async function routes (t, enabled, more={}) {
  const {root, from}=await small(t, {featureRoutes:{custom:[routeRow('made-up-row'), routeRow('made-up-other')], enabled},
    devices:[], jobs:[], notes:[], timers:[], profile:{name:'Sample Owner', intelligence:true}, network:null})
  const row=value=>({table:'texts', id:'text_routes', revision:0, text:JSON.stringify({id:'text_routes', value})})
  const valueOf=rows=>JSON.parse(rows.find(each=>each.id==='text_routes').text).value
  const importer={name:'routes', keys:['featureRoutes'], folders:[],
    read:async({data})=>({rows:[row(data.featureRoutes)], files:[], unresolved:[]}),
    write:({rows})=>({data:{featureRoutes:valueOf(rows)}, files:[], unresolved:[]}),
    change:({rows})=>{
      const value=valueOf(rows)
      return {changes:[{table:'texts', id:'text_routes', value:{id:'text_routes',
        value:{...value, custom:value.custom.map((each, i)=>i?each:{...each, name:'Made up anew'})}}}],
      edited:'text_routes', added:null, removed:null}
    }, ...more}
  return {root, from, importer}
}

test('an object with several lists is looked at list by list, so a row beside a plain value passes all four proofs, and so does one beside an empty list', async t => {
  for(const enabled of [['installed-made-up'], []]){
    const {root, from, importer}=await routes(t, enabled)
    const result=await prove(root, from, [importer])
    assert.equal(result.ok, true, JSON.stringify(result.proofs))
  }
})

test('a planted loss in each list of such a key is still found', async t => {
  const losing = (list, keep) => ({write:({rows})=>{
    const {value}=JSON.parse(rows.find(each=>each.id==='text_routes').text)
    return {data:{featureRoutes:{...value, [list]:keep(value[list])}}, files:[], unresolved:[]}
  }})
  for(const [list, id] of [['custom', 'made-up-other'], ['enabled', null]]){
    const {root, from, importer}=await routes(t, ['installed-made-up', 'installed-also'], losing(list, all=>all.slice(0, 1)))
    const result=await prove(root, from, [importer])
    for(const name of ['way-back', 'unresolved'])
      assert.ok(losses(result, name).some(place=>place.table==='featureRoutes' && place.id===id), list+' '+name+
        ' '+JSON.stringify(result.proofs))
  }
})

// Contract 5.4, IMPORT and WHAT NO CLASS NAMES: one importer for each class, and nothing is dropped unnamed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import * as notes from '../hub/import-notes.js'
import * as chats from '../hub/import-chats.js'
import * as automations from '../hub/import-automations.js'
import * as universes from '../hub/import-universes.js'
import { item } from '../hub/note-item.js'
import { importWorkspace, importers, kept, readToday, writeToday } from '../hub/workspace-import.js'
import { deviceKeys, newKey } from '../web/workspace-crypto.js'
import { ids, makeProfile } from './simulator/profile.js'
import { createStore } from './simulator/store.js'

const sha = value => createHash('sha256').update(value).digest('hex')
const to = {machine:'a11ce000-0000-4000-8000-000000000001', account:'acc00000-0000-4000-8000-000000000001',
  workspace:'b0a2d000-0000-4000-8000-000000000001'}

async function folder (t, options) {
  const root=await mkdtemp(join(tmpdir(), 'luma-classes-'))
  t.after(()=>rm(root, {recursive:true, force:true}))
  const from=join(root, 'today')
  await mkdir(from)
  const made=options===false ? {} : await makeProfile(from, options)
  return {root, from, ...made}
}

async function hashes (dir) {
  const found=[]
  for(const entry of await readdir(dir, {recursive:true, withFileTypes:true}))
    if(entry.isFile()){
      const path=join(entry.parentPath, entry.name)
      found.push([relative(dir, path), sha(await readFile(path))])
    }
  return found.sort()
}

const noClass = place => ({table:'luma', id:null, place, code:'no_class'})
const places = unresolved => unresolved.filter(entry=>entry.code==='no_class').map(entry=>entry.place).sort()

// The keys of luma.json that section 2 of the map lists.
const mapKeys = ['notes','memberNotes','notePreviews','retiredNotePreviews','chatRuns','chatArchives','retiredTurns',
  'goals','schedules','workflows','beamWorkflows','cloud','sharedNoteIds','clips','clipRetention','clipRevisions','jobs',
  'usage','timers','accounts','devices','shares','destinations','assistAccounts','profile','pool','network','webOrigin',
  'agentSettings','agentConnectors','workerPreferences','featureRoutes','chatRoute','noteWriter','noteWriterPreference',
  'beams','beamDefault','screenLink','screenLinkTrust','terminalLink','linkAttempts']
const unnamedKeys = ['notePreviews','retiredNotePreviews','chatArchives','retiredTurns','workflows','beamWorkflows',
  'sharedNoteIds','clips','clipRetention','clipRevisions','jobs','usage','agentSettings','chatRoute','workerPreferences',
  'noteWriterPreference','featureRoutes']

test('rows and files of the profile of step 4 are those of the commit before, by hash. unresolved is that of the commit before plus exactly the no_class rows that the test names', async t => {
  const {from}=await folder(t)
  const {rows, files, unresolved}=await readToday({dir:from, ...to})
  // A text gets a new ID at each reading. The classes changed the order of the rows, so they are sorted.
  const sorted=rows.map(r=>JSON.stringify([r.table, r.id, r.revision, r.text]).replace(/text_[\w-]{32}/g, 'text_*')).sort()
  assert.equal(sha(JSON.stringify(sorted)), '88d369dfdedd760c5c4878460f4efc4f1fe7b1ad41712c97c66a5b163ac3d3f2')
  assert.equal(sha(JSON.stringify(files.map(f=>[f.file, f.size, f.raw, f.pieces, f.got]))),
    'ca57a45d4ec4e0a68a2ec55444938fb1625be621bda8afdbb19b14d6539511a4')
  assert.deepEqual(unresolved, [{table:'notes', id:ids.unreadable, place:'luma.json/notes/5', code:'invalid_input'},
    noClass('jobs'), noClass('clips')])
})

test('a made-up key, a made-up file at the top, a made-up folder with one file, universe-system-guidance.txt and each of today\'s keys with no class yet stand in unresolved by name and without content. A key or place of kept does not, and neither does the folder engine', async t => {
  const {from, data}=await folder(t, {whole:true})
  const put = async (path, text) => {
    await mkdir(join(from, path, '..'), {recursive:true})
    await writeFile(join(from, path), text)
  }
  data.madeUpKey={secret:'CONTENT-OF-A-MADE-UP-KEY'}
  await writeFile(join(from, 'luma.json'), JSON.stringify(data))
  await put('made-up.txt', 'CONTENT-OF-A-MADE-UP-FILE')
  await put('made-up-folder/one.txt', 'CONTENT-OF-A-MADE-UP-FOLDER')
  await mkdir(join(from, 'empty-folder', 'inner'), {recursive:true})
  await put('secrets/made-up-secret', 'CONTENT-OF-A-MADE-UP-SECRET')
  for(const place of ['secrets/ai-connections.json', 'mac-link.json', 'hub.key', 'hub.pem', '.recording-local',
    'coordinator-move.json', '.move-source', 'engine/host.json']) await put(place, 'kept')

  const {unresolved, files}=await readToday({dir:from, ...to})
  assert.deepEqual(places(unresolved), [...unnamedKeys, 'madeUpKey', 'made-up.txt', 'made-up-folder',
    'universe-system-guidance.txt', 'secrets/made-up-secret', 'secrets/universe-settings.json',
    'secrets/local-universe-key', 'web-workspaces', 'attachments'].sort())
  for(const entry of unresolved.filter(entry=>entry.code==='no_class')) assert.deepEqual(entry, noClass(entry.place))
  assert.doesNotMatch(JSON.stringify(unresolved), /CONTENT-OF/)
  // Nothing of what no class names is carried into the bundle.
  for(const file of files.filter(file=>file.file.startsWith('unresolved_'))){
    assert.doesNotMatch(Buffer.from(await file.read(0)).toString(), /CONTENT-OF/)
  }
  for(const key of Object.keys(kept.keys)) assert.equal(places(unresolved).includes(key), false, key)
})

test('two importers that name one key fail. take refuses a path outside the folder and a link', async t => {
  const {root, from}=await folder(t)
  const empty = async () => ({rows:[], files:[], unresolved:[]})
  const one={name:'one', keys:['notes'], folders:[], read:empty, write:null, change:null}
  await assert.rejects(readToday({dir:from, importers:[one, {...one, name:'two'}]}), {message:'class_taken'})
  const held={...one, keys:[], folders:['made-up']}
  await assert.rejects(readToday({dir:from, importers:[held, {...held, name:'two'}]}), {message:'class_taken'})

  await writeFile(join(root, 'outside'), 'outside')
  await writeFile(join(from, 'inside'), 'inside')
  await symlink(join(root, 'outside'), join(from, 'link-out'))
  await symlink(join(from, 'inside'), join(from, 'link-in'))
  await symlink(root, join(from, 'folder-link'))
  const got={}
  const probe={...one, keys:[], read:async ({take}) => {
    for(const path of ['inside', '../outside', join(root, 'outside'), 'link-out', 'link-in', 'folder-link/outside', 'absent'])
      got[path]=(await take(path))?.toString() ?? null
    return empty()
  }}
  await readToday({dir:from, importers:[probe]})
  assert.deepEqual(got, {inside:'inside', '../outside':null, [join(root, 'outside')]:null, 'link-out':null,
    'link-in':null, 'folder-link/outside':null, absent:null})
})

test('profile.js with the option whole gives one made-up row for every key in section 2 of map-portal-migration.md, with one clip and its file and one note recording among them. Without the option it gives the profile of step 4 byte for byte, so no other test changes', async t => {
  const plain=await folder(t)
  assert.equal(sha(JSON.stringify(await hashes(plain.from))),
    '43b144321a2e9e10871b97d628bdb4fd047c6dbe94dbac05ccad1adf9e44b575')

  const {from, data}=await folder(t, {whole:true})
  assert.deepEqual(JSON.parse(await readFile(join(from, 'luma.json'), 'utf8')), data)
  for(const key of mapKeys){
    const value=data[key]
    assert.ok(value && (typeof value!=='object' || Object.keys(value).length), key)
  }
  const [clip]=data.clips
  assert.equal((await readFile(join(from, 'attachments', clip.id))).length, clip.size)
  const recording=data.notes.flatMap(note=>note.attachments??[]).find(file=>file.id===ids.recording)
  assert.equal(recording.sound, true)
  assert.equal((await readFile(join(from, 'attachments', 'notes', recording.id))).length, recording.size)
})

test('change of import-notes.js names one edited, one new and one deleted note, and writeToday over the rows with those changes gives the first two and not the third', async t => {
  const {from}=await folder(t, {whole:true})
  const {rows}=await readToday({dir:from, ...to})
  const before=JSON.stringify(rows)
  const {changes, edited, added, removed}=notes.change({rows})
  assert.equal(JSON.stringify(rows), before)
  assert.deepEqual(changes.map(change=>change.id), [edited, added, removed])
  assert.equal(new Set([edited, added, removed]).size, 3)
  assert.equal(rows.some(r=>r.id===added), false)

  const store=new Map(rows.map(r=>[JSON.stringify([r.table, r.id]), r]))
  for(const {table, id, value} of changes) store.set(JSON.stringify([table, id]), {table, id, text:JSON.stringify(value)})
  const was=writeToday({rows}).rows, is=writeToday({rows:[...store.values()]}).rows
  const note = (list, id) => list.find(entry=>entry.id===id)
  assert.notEqual(item('notes', note(is, edited)).version, item('notes', note(was, edited)).version)
  assert.ok(note(is, added).text)
  assert.equal(note(is, removed), undefined)
  for(const entry of was) if(![edited, removed].includes(entry.id)) assert.deepEqual(note(is, entry.id), entry)

  const journal=openJournal({store:createStore(), clock:{now:()=>0}, moves:{}, versions:[1]})
  await journal.transact(()=>({changes, value:true}))
  await journal.close()
  assert.deepEqual(notes.change({rows:[]}), {changes:[], edited:null, added:null, removed:null})
})

test('the four importers name their classes, and a class without a way back says null', () => {
  assert.deepEqual(importers, [notes, chats, automations, universes])
  assert.deepEqual(importers.map(({name, keys, folders})=>({name, keys, folders})), [
    {name:'notes', keys:['notes','memberNotes'], folders:['attachments/notes']},
    {name:'chats', keys:['chatRuns'], folders:['agent-workspaces']},
    {name:'automations', keys:['schedules','goals'], folders:[]},
    {name:'universes', keys:[], folders:['local-universe']}])
  for(const {write, change} of [chats, automations, universes]) assert.deepEqual([write, change], [null, null])
})

test('write of import-notes.js gives today\'s keys and every note file byte for byte, and names a file that it was not given', async t => {
  const {from, data}=await folder(t)
  const {rows, files}=await readToday({dir:from, ...to})
  const written=notes.write({rows, files})
  assert.deepEqual(written.unresolved, [])
  const source=data.notes.filter(note=>typeof note.text==='string')
  assert.deepEqual(written.data.notes.map(note=>item('notes', note).version), source.map(note=>item('notes', note).version))
  assert.deepEqual(written.data.memberNotes, {[ids.member]:data.memberNotes[ids.member]})

  const made=[]
  for(const file of written.files){
    const parts=[]
    for(let index=0;index<file.pieces;index++) parts.push(await file.read(index))
    const bytes=Buffer.concat(parts)
    assert.equal(bytes.length, file.size)
    made.push([file.path, sha(bytes)])
  }
  assert.deepEqual(made.sort(), (await hashes(from)).filter(([path])=>path.startsWith('attachments/notes/')))

  const short=notes.write({rows, files:files.filter(file=>file.file!==ids.attached)})
  assert.deepEqual(short.unresolved,
    [{table:'media', id:ids.attached, place:'notes/'+ids.recorded, code:'not_found'}])
})

test('write leaves out a file with a null in got and names it in unresolved by its media ID', async t => {
  const {from}=await folder(t)
  const {rows, files}=await readToday({dir:from, ...to})
  // The recording has three pieces, and the second has not arrived.
  const given=files.map(file=>file.file===ids.recording ? {...file, got:[file.got[0], null, file.got[2]]} : file)
  const written=notes.write({rows, files:given})
  assert.equal(written.files.some(file=>file.path==='attachments/notes/'+ids.recording), false)
  assert.deepEqual(written.unresolved,
    [{table:'media', id:ids.recording, place:'notes/'+ids.recorded, code:'not_found'}])
})

test('the source has the same hashes after the run', async t => {
  const {root, from}=await folder(t, {whole:true})
  const before=await hashes(from)
  const sim=createStore()
  let items=[]
  const store={open:()=>sim.open(), close:()=>sim.close(), snapshot:()=>({log:[], items}),
    fill:async snapshot => { items=snapshot.items }}
  const key={version:1, key:await newKey()}
  const transport=await deviceKeys({extractable:false})
  const {unresolved}=await importWorkspace({from, ...to, store, folder:join(root, 'host'), key, transport,
    scratch:join(root, 'scratch')})
  assert.ok(unresolved.some(entry=>entry.code==='no_class'))
  const {rows, files}=await readToday({dir:from, ...to})
  notes.write({rows, files})
  notes.change({rows})
  assert.deepEqual(await hashes(from), before)
})

// A made-up importer of some fields of the key profile, which stays in kept.
const madeUp = (name, parts, more={}) => ({name, keys:[], folders:[], parts, write:null, change:null,
  read:async () => ({rows:[], files:[], unresolved:[]}), ...more})

test('an importer with parts gives the named fields of a kept key in data. A field that two importers name, and a part of a key that another names in keys, fail with class_taken', async t => {
  const {from, data}=await folder(t)
  data.profile={name:'Made-up person', madeUpModel:'made-up', madeUpFlag:true}
  await writeFile(join(from, 'luma.json'), JSON.stringify(data))
  const fields=['madeUpModel','madeUpGone']
  const one=madeUp('one', {profile:fields}, {
    read:async ({data}) => ({rows:[{table:'texts', id:'text_made_up', revision:1,
      text:JSON.stringify(Object.fromEntries(fields.map(field=>[field, data.profile[field]])))}], files:[], unresolved:[]}),
    write:({rows}) => ({data:{profile:JSON.parse(rows[0].text)}, files:[], unresolved:[]})})
  const two=madeUp('two', {profile:['madeUpFlag']})
  const {rows, unresolved}=await readToday({dir:from, ...to, importers:[notes, one, two]})
  assert.deepEqual(one.write({rows:rows.filter(row=>row.id==='text_made_up')}).data, {profile:{madeUpModel:'made-up'}})
  assert.ok(kept.keys.profile)
  assert.equal(places(unresolved).some(place=>place.startsWith('profile')), false)

  const taken = list => assert.rejects(readToday({dir:from, importers:list}), {message:'class_taken'})
  await taken([one, madeUp('two', {profile:['madeUpGone']})])
  const whole=madeUp('whole', undefined, {keys:['profile']})
  await taken([one, whole])
  await taken([whole, one])
})

test('writeToday carries parts and asis of each importer in its answer', () => {
  const given=[]
  const writes = asis => input => { given.push(input); return {data:{}, files:[], unresolved:[], asis} }
  const list=[notes,
    madeUp('one', {profile:['madeUpModel']}, {write:writes(['madeUpKey'])}),
    madeUp('two', {profile:['madeUpFlag']}, {write:writes(undefined)}),
    madeUp('three', undefined, {write:writes(['otherKey'])})]
  const answer=writeToday({rows:[], importers:list})
  assert.deepEqual(answer, {rows:[], unresolved:[], parts:{profile:['madeUpModel','madeUpFlag']},
    asis:['madeUpKey','otherKey']})
  assert.deepEqual(given, Array(3).fill({rows:[], files:[]}))
  assert.deepEqual(writeToday({rows:[]}), {rows:[], unresolved:[], parts:{}, asis:[]})
})

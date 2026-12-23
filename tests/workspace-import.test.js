// Contract 4F, IMPORT: a made-up profile in today's format becomes a sealed bundle, then rows, then today's form.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'
import { openJournal } from '../hub/engine-journal.js'
import { importWorkspace, readToday, writeToday } from '../hub/workspace-import.js'
import { readBundle } from '../hub/workspace-bundle.js'
import { item } from '../hub/note-item.js'
import { deviceKeys, newKey, open as openBox, recoveryKey, recoveryKeys } from '../web/workspace-crypto.js'
import { diagramText, ids, makeProfile } from './simulator/profile.js'
import { createStore } from './simulator/store.js'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const machine = 'a11ce000-0000-4000-8000-000000000001'
const account = 'acc00000-0000-4000-8000-000000000001'
const workspace = 'b0a2d000-0000-4000-8000-000000000001'

// The simulated store with the snapshot and fill of Contract 4A, until the container of s4-store is merged.
function storeOf () {
  const sim=createStore()
  const items = () => {
    const rows=new Map()
    for(const line of sim.bytes().toString().split('\n').filter(Boolean))
      for(const {table,id,value} of JSON.parse(line).changes){
        const key=JSON.stringify([table,id])
        if(value===null) rows.delete(key); else rows.set(key, {table, id, text:JSON.stringify(value)})
      }
    return [...rows.values()]
  }
  return {
    open:()=>sim.open(),
    close:()=>sim.close(),
    async fill ({items:given}) {
      if(items().length) throw Error('store_exists')
      await sim.append({entries:[], changes:given.map(({table,id,text})=>({table, id, value:JSON.parse(text)})), flush:true})
    },
    snapshot:()=>({log:[], items:items()})
  }
}

async function hashes (dir) {
  const found={}
  for(const entry of await readdir(dir, {recursive:true, withFileTypes:true}))
    if(entry.isFile()){
      const path=join(entry.parentPath, entry.name)
      found[relative(dir, path)]=sha(await readFile(path))
    }
  return found
}

async function setup (t) {
  const root=await mkdtemp(join(tmpdir(), 'luma-import-'))
  t.after(()=>rm(root, {recursive:true, force:true}))
  const from=join(root, 'today'), folder=join(root, 'host'), scratch=join(root, 'scratch')
  const {data}=await makeProfile(from)
  const pair=await recoveryKeys()
  const transport={publicKey:pair.publicKey, privateKey:await recoveryKey(pair)}
  const key={version:1, key:await newKey()}
  const store=storeOf()
  const args={from, machine, account, workspace, store, folder, key, transport, scratch}
  return {root, from, folder, scratch, data, store, key, transport, args}
}

// The rows of the store after it was closed and opened again.
function reopened (store) {
  store.open()
  const {items}=store.snapshot()
  store.close()
  const rows=items.map(({table,id,text})=>({table, id, value:JSON.parse(text), text}))
  return {items, rows, row:(table, id)=>rows.find(row=>row.table===table && row.id===id)?.value}
}

async function sealedFile (folder, key, file, pieces) {
  const parts=[]
  for(let index=0;index<pieces;index++){
    const bytes=readFileSync(join(folder, 'chunks', file, String(index)))
    assert.equal(bytes.readUInt32BE(0), key.version)
    parts.push(Buffer.from(await openBox(key.key, [account,workspace,'chunk',file,index,key.version], bytes.subarray(4))))
  }
  return Buffer.concat(parts)
}

const today = data => [...data.notes, ...Object.values(data.memberNotes).flat()].filter(note=>typeof note.text==='string')

test('counts, IDs and raw of each row and file after the store was closed and opened again', async t => {
  const {from, folder, data, store, key, args}=await setup(t)
  const {counts}=await importWorkspace(args)
  const {rows, row}=reopened(store)

  assert.deepEqual(counts, {notes:6, media:3, texts:2, chats:1, files:1, schedules:1, goals:1, universes:1})
  for(const [table, count] of Object.entries(counts)) assert.equal(rows.filter(r=>r.table===table).length, count, table)
  const listed = table => rows.filter(r=>r.table===table).map(r=>r.id).sort()
  assert.deepEqual(listed('notes'), today(data).map(note=>note.id).sort())
  assert.deepEqual(listed('media'), [ids.recording, ids.attached, ids.dropped].sort())
  assert.deepEqual(listed('chats'), [ids.turn])
  assert.deepEqual(listed('schedules'), [ids.schedule])
  assert.deepEqual(listed('goals'), [ids.goal])

  // Raw of each row: the stored text is, byte for byte, the text that was read from the source.
  const source=await readToday({dir:from, machine, account, workspace})
  const texts=new Map(source.rows.map(r=>[JSON.stringify([r.table,r.id]), r.text]))
  // A text gets a new ID at each reading, so a text and the note that names it are compared by what they hold.
  for(const stored of rows) if(stored.table!=='texts' && !stored.value.body?.published)
    assert.equal(stored.text, texts.get(JSON.stringify([stored.table,stored.id])), stored.table+' '+stored.id)

  // Raw of each file.
  const media={[ids.recording]:3, [ids.attached]:1, [ids.dropped]:1}
  for(const [id, pieces] of Object.entries(media)){
    const body=row('media', id).body
    const bytes=readFileSync(join(from, 'attachments', 'notes', id))
    assert.equal(body.pieces, pieces)
    assert.equal(body.raw, sha(bytes))
    assert.equal(body.sha, sha(bytes))
    assert.equal(body.size, bytes.length)
    assert.equal(sha(await sealedFile(folder, key, id, pieces)), sha(bytes))
  }
  const universe=rows.find(r=>r.table==='universes').value
  assert.equal(universe.status, 'locked')
  assert.deepEqual(universe.body.files.map(file=>file.name).sort(), ['graph.json', ids.original+'.box'].sort())
  for(const file of universe.body.files)
    assert.equal(sha(await sealedFile(folder, key, file.id, 1)), sha(readFileSync(join(from, 'local-universe', file.name))))

  // What the contract asks of the rows.
  assert.equal(row('notes', ids.diagram).body.text, diagramText)
  assert.deepEqual(row('notes', ids.diagram).body.diagrams, [])
  // Today's note has no title, so none is made up.
  assert.equal(row('notes', ids.diagram).title, null)
  assert.equal(row('notes', ids.withheld).withheld, true)
  assert.equal(row('goals', ids.goal).withheld, true)
  assert.equal(row('notes', ids.diagram).withheld, false)
  assert.equal(row('notes', ids.members).account, ids.member)
  assert.equal(row('notes', ids.members).author.kind, 'member')
  assert.equal(row('media', ids.recording).body.transcript, '\ufeffThe made-up stand-up, corrected.')
  assert.deepEqual(row('notes', ids.recorded).body.files, [ids.recording, ids.attached])
  const held=row('texts', row('notes', ids.draft).body.published.held)
  assert.equal(JSON.parse(held.text).text, 'Opening hours as they went out.')
  const file=rows.find(r=>r.table==='files').value
  assert.deepEqual([file.body.chat, file.body.name, file.body.text], [ids.chat, 'list.md', '- one\r\n- two\n'])
})

test('the row that cannot be read stands in unresolved with its place and its bytes are in the bundle', async t => {
  const {data, store, scratch, transport, args}=await setup(t)
  const {unresolved}=await importWorkspace(args)
  // jobs and clips are keys of the profile that no class names yet.
  assert.deepEqual(unresolved, [{table:'notes', id:ids.unreadable, place:'luma.json/notes/5', code:'invalid_input'},
    {table:'luma', id:null, place:'jobs', code:'no_class'}, {table:'luma', id:null, place:'clips', code:'no_class'}])
  assert.equal(reopened(store).row('notes', ids.unreadable), undefined)
  const bundle=await readBundle({dir:join(scratch, 'bundle'), ...transport})
  assert.deepEqual(bundle.inventory.unresolved, unresolved)
  assert.equal(Buffer.from(await bundle.file('unresolved_0')).toString(), JSON.stringify(data.notes[5]))
})

test('writeToday: version equals was for each untouched note. One note edited, one made and one deleted after the import: the first two are taken by item(), the third is absent, and a held change is named in unresolved', async t => {
  const {data, store, args}=await setup(t)
  await importWorkspace(args)
  const before=reopened(store)

  const first=writeToday({rows:before.items})
  assert.deepEqual(first.unresolved, [])
  assert.deepEqual(first.rows.map(note=>note.id).sort(), today(data).map(note=>note.id).sort())
  for(const source of today(data)){
    const written=first.rows.find(note=>note.id===source.id)
    assert.equal(item('notes', written).version, item('notes', source).version, source.id)
    assert.equal(before.row('notes', source.id).body.was, item('notes', source).version)
    assert.deepEqual(written.published?.attachments, source.published?.attachments)
    assert.equal(written.account, source.id===ids.members?ids.member:undefined)
  }

  // As the coordinator writes them: an edit, a note with only what a new one has, a tombstone and a held change.
  const made=randomUUID(), held=randomUUID()
  const edited=before.row('notes', ids.diagram), gone=before.row('notes', ids.toDelete)
  const change = (table, value) => ({table, id:value.id, text:JSON.stringify(value)})
  const after=writeToday({rows:[
    ...before.items.filter(r=>![ids.diagram, ids.toDelete].includes(r.id)),
    change('notes', {...edited, revision:2, body:{...edited.body, text:'Edited since.'}}),
    change('notes', {...edited, id:made, body:{text:'Made since.', diagrams:[], published:null}}),
    change('notes', {...gone, revision:2, status:'deleted', body:{text:'', diagrams:[], published:null, files:[]}}),
    change('held', {id:held, workspace, account, item:ids.diagram, base:1, change:{op:'edit', fields:{text:'Mine.'}},
      on:null, device:randomUUID(), at:1, closed:null})
  ]})
  for(const [id, text] of [[ids.diagram, 'Edited since.'], [made, 'Made since.']]){
    const note=after.rows.find(row=>row.id===id)
    assert.equal(item('notes', note).text, text)
    assert.ok(item('notes', note).version)
  }
  assert.equal(after.rows.some(row=>row.id===ids.toDelete), false)
  assert.deepEqual(after.unresolved, [{table:'held', id:held, place:'notes/'+ids.diagram, code:'unsupported'}])
})

test('a changed byte in the bundle ends the import and leaves neither store nor folder', async t => {
  const {folder, scratch, store, transport, args}=await setup(t)
  // The private key is asked for once the bundle is written and before it is read: the byte changes there.
  const spoiled={publicKey:transport.publicKey, get privateKey () {
    const path=join(scratch, 'bundle', 'chunks', ids.recording, '1')
    const bytes=readFileSync(path)
    bytes[100]^=1
    writeFileSync(path, bytes)
    return transport.privateKey
  }}
  await assert.rejects(importWorkspace({...args, transport:spoiled}),
    error=>error.message==='import_differs' && JSON.stringify(error.places)===JSON.stringify([[ids.recording, 1]]))
  assert.equal(existsSync(folder), false)
  assert.equal(existsSync(join(scratch, 'bundle')), false)
  store.open()
  assert.deepEqual(store.snapshot().items, [])
})

test('a store that gives other text back ends the import, and the store file and folder it made are removed', async t => {
  const {folder, store, args}=await setup(t)
  const lying={...store,
    async fill (snapshot) { writeFileSync(join(folder, 'engine.db'), 'made-up'); await store.fill(snapshot) },
    snapshot:()=>({log:[], items:store.snapshot().items.map(r=>r.id===ids.diagram?{...r, text:r.text.replace('open', 'shut')}:r)})}
  await assert.rejects(importWorkspace({...args, store:lying}),
    error=>error.message==='import_differs' && JSON.stringify(error.places)===JSON.stringify([['notes', ids.diagram]]))
  assert.equal(existsSync(folder), false)
})

test('each file of the source has the same hash before and after', async t => {
  const {from, args}=await setup(t)
  const before=await hashes(from)
  assert.equal(Object.keys(before).length, 9)
  await importWorkspace(args)
  assert.deepEqual(await hashes(from), before)
})

test('no row of the store names mac as a machine', async t => {
  const {store, args}=await setup(t)
  await importWorkspace(args)
  const {rows, row}=reopened(store)
  const named=[]
  const walk = value => {
    if(value && typeof value==='object') for(const [name, inner] of Object.entries(value)){
      if(inner==='mac' && name!=='from') named.push(name)
      walk(inner)
    }
  }
  rows.forEach(r=>walk(r.value))
  assert.deepEqual(named, [])
  assert.equal(row('chats', ids.turn).body.self, machine)
  assert.equal(row('chats', ids.turn).body.chatSelection.host, machine)
  assert.equal(row('chats', ids.turn).body.from, 'mac')
  assert.equal(row('schedules', ids.schedule).body.template.steps[0].target, machine)
  // A text that says mac is a text.
  assert.equal(row('chats', ids.turn).body.text, 'Keep the list on the machine mac.')
})

test('the store is closed at the end and opens again', async t => {
  const {store, args}=await setup(t)
  await importWorkspace(args)
  assert.doesNotThrow(()=>store.open())
  store.close()
})

test('the journal takes each imported row as it is', async t => {
  const {store, args}=await setup(t)
  await importWorkspace(args)
  const changes=reopened(store).rows.map(({table, id, value})=>({table, id, value}))
  const journal=openJournal({store:createStore(), clock:{now:()=>0}, moves:{}, versions:[1]})
  await journal.transact(()=>({changes, value:true}))
  await journal.close()
})

test('a note whose attachment is missing or differs is imported with its text and its file list, and the file alone stands in unresolved with the note as its place', async t => {
  const {from, scratch, data, store, transport, args}=await setup(t)
  const path = id => join(from, 'attachments', 'notes', id)
  await rm(path(ids.attached))
  await rm(path(ids.oldTranscript))
  await writeFile(path(ids.dropped), 'Other bytes than the note names.')
  const {unresolved}=await importWorkspace(args)
  const file = (id, note, code) => ({table:'media', id, place:'luma.json/notes/'+note, code})
  assert.deepEqual(unresolved.slice(0, 3), [file(ids.dropped, 1, 'invalid_input'), file(ids.attached, 2, 'not_found'),
    file(ids.oldTranscript, 2, 'not_found')])

  const {items, row}=reopened(store)
  assert.deepEqual(row('notes', ids.recorded).body.files, [ids.recording, ids.attached])
  // A row without its bytes names no piece, so nothing asks for one.
  assert.equal(row('media', ids.attached).body.pieces, 0)
  const written=writeToday({rows:items}).rows
  for(const source of data.notes.slice(0, 5)){
    const note=written.find(entry=>entry.id===source.id)
    assert.equal(note.text, source.text)
    assert.equal(item('notes', note).version, item('notes', source).version, source.id)
  }
  const bundle=await readBundle({dir:join(scratch, 'bundle'), ...transport})
  assert.equal(Buffer.from(await bundle.file('unresolved_0')).toString(), 'Other bytes than the note names.')
})

test('two files with one name in the record of a chat: the record stands in unresolved and the import goes on', async t => {
  const {from, store, args}=await setup(t)
  const [record]=await readdir(join(from, 'agent-workspaces'))
  const path=join(from, 'agent-workspaces', record), held=JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({...held, files:[...held.files, ...held.files]}))
  const {unresolved}=await importWorkspace(args)
  assert.deepEqual(unresolved[1], {table:'files', id:null, place:'agent-workspaces/'+record, code:'invalid_input'})
  assert.equal(reopened(store).rows.filter(r=>r.table==='files').length, 0)
})

test('a store that cannot be closed still has its folder removed, and the first error is thrown', async t => {
  const {folder, scratch, store, args}=await setup(t)
  const stuck={...store, fill:async () => { throw Error('first') }, close () { throw Error('second') }}
  await assert.rejects(importWorkspace({...args, store:stuck}), /first/)
  assert.equal(existsSync(folder), false)
  assert.equal(existsSync(join(scratch, 'bundle')), false)
})

test('the universes row lists id, name, size, raw and pieces of each file, and they equal those of the bundle', async t => {
  const {scratch, store, transport, args}=await setup(t)
  await importWorkspace(args)
  const {inventory}=await readBundle({dir:join(scratch, 'bundle'), ...transport})
  const listed=reopened(store).rows.find(r=>r.table==='universes').value.body.files
  assert.equal(listed.length, 2)
  for(const file of listed){
    assert.deepEqual(Object.keys(file), ['id', 'name', 'size', 'raw', 'pieces'])
    const [, size, raw, pieces]=inventory.files.find(entry=>entry[0]===file.id)
    assert.deepEqual([file.size, file.raw, file.pieces], [size, raw, pieces])
  }
})

test('writeToday names a note whose title was edited by itself in unresolved with the code unsupported, and writes the note without it', async t => {
  const {store, args}=await setup(t)
  await importWorkspace(args)
  const {items, row}=reopened(store)
  const before=row('notes', ids.diagram)
  const titledRow={table:'notes', id:ids.diagram, text:JSON.stringify({...before, revision:2, title:'Given since'})}
  const {rows, unresolved}=writeToday({rows:[...items.filter(r=>r.id!==ids.diagram), titledRow]})
  assert.deepEqual(unresolved, [{table:'notes', id:ids.diagram, place:'notes/'+ids.diagram+'/title', code:'unsupported'}])
  const written=rows.find(note=>note.id===ids.diagram)
  assert.equal(written.title, undefined)
  assert.equal(item('notes', written).version, before.body.was)
})

test('a goal whose currentTarget names mac has the given machine ID after the import', async t => {
  const {store, args}=await setup(t)
  await importWorkspace(args)
  assert.equal(reopened(store).row('goals', ids.goal).body.currentTarget, machine)
})

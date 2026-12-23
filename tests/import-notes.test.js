// Contract 5.11, 4: today's notes become rows with blocks, and the rows go back into today's form.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import * as notes from '../hub/import-notes.js'
import { item } from '../hub/note-item.js'
import { bundleFile, readToday } from '../hub/workspace-import.js'
import { indexBlocks, open } from '../web/note-blocks.js'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const uuid = (head, n) => head+'-0000-4000-8000-'+String(n).padStart(12, '0')
const to = {machine:uuid('a11ce000', 1), account:uuid('acc00000', 1), workspace:uuid('b0a2d000', 1)}
const at = day => '2026-11-'+String(day).padStart(2, '0')+'T10:00:00.000Z'
const id = {note:uuid('a07e0000', 1), other:uuid('a07e0000', 2), sound:uuid('f11e0000', 1), list:uuid('f11e0000', 2),
  heard:uuid('f11e0000', 3), older:uuid('f11e0000', 4), dropped:uuid('f11e0000', 5), added:uuid('f11e0000', 6),
  request:uuid('9e900000', 1)}

const blobs = {
  [id.sound]:Buffer.from('made-up sound'), [id.list]:Buffer.from('One, two.\n'),
  [id.heard]:Buffer.from('\ufeffThe made-up stand-up, corrected.'), [id.older]:Buffer.from('As first heard.'),
  [id.dropped]:Buffer.from('Only the published copy has this file.')
}
const file = (of, name, kind, mime, more={}) => ({id:of, name, kind, mime, size:blobs[of].length, fingerprint:sha(blobs[of]), ...more})
const transcript = of => ({id:of, size:blobs[of].length})
const sound = (heard, anchor) => file(id.sound, 'stand-up.webm', 'audio', 'audio/webm',
  {sound:true, duration:42, transcript:transcript(heard), anchor})
const list = () => file(id.list, 'list.txt', 'file', 'text/plain')

// One draft with its published copy, which alone has a file, and every other thing that goes through the import.
const everything = () => ({
  notes:[{id:id.note, text:'Stand-up\r\nWhat was said, and a list.', createdAt:at(1), updatedAt:at(3), draft:true, pinned:true,
    attachments:[sound(id.heard, 9), list()],
    published:{id:id.note, text:'Stand-up\r\nWhat was said.', createdAt:at(1), updatedAt:at(2),
      attachments:[sound(id.older, 8), file(id.dropped, 'old.txt', 'file', 'text/plain', {anchor:7})]}}],
  notePreviews:[{id:id.note, version:'made-up', requestId:id.request, digest:'made-up', state:'complete', createdAt:at(3),
    mode:'summary', provider:'made-up', name:'Made up', target:'mac', machine:'Made up', text:'A made-up preview.'}],
  retiredNotePreviews:[uuid('9e900000', 2)],
  sharedNoteIds:[id.note]
})

async function imported (t, data) {
  const dir=await mkdtemp(join(tmpdir(), 'luma-import-notes-'))
  t.after(()=>rm(dir, {recursive:true, force:true}))
  await mkdir(join(dir, 'attachments', 'notes'), {recursive:true})
  for(const [name, bytes] of Object.entries(blobs)) await writeFile(join(dir, 'attachments', 'notes', name), bytes)
  await writeFile(join(dir, 'luma.json'), JSON.stringify(data))
  const read=() => readToday({dir, ...to, importers:[notes]})
  const {rows, files, unresolved}=await read()
  return {read, rows, files, unresolved}
}

const values = (rows, table) => rows.filter(row=>row.table===table).map(row=>JSON.parse(row.text))
const value = (rows, table, of) => values(rows, table).find(row=>row.id===of)
const stored = (table, row) => ({table, id:row.id, revision:row.revision??0, text:JSON.stringify(row)})
// The rows with some of them written again, as the coordinator would.
const written = (rows, ...changed) => [...rows.filter(row=>!changed.some(next=>next.table===row.table && next.id===row.id)), ...changed]
const asJson = object => JSON.parse(JSON.stringify(object))

async function contents (files) {
  const found={}
  for(const entry of files){
    const pieces=[]
    for(let index=0;index<entry.pieces;index++) pieces.push(Buffer.from(await entry.read(index)))
    found[entry.path.replace('attachments/notes/', '')]=Buffer.concat(pieces).toString()
  }
  return found
}
const texts = object => Object.fromEntries(Object.entries(object).map(([name, bytes])=>[name, bytes.toString()]))

test('a note with a draft and a published copy, a file only in the published copy, a transcript, an anchor and a preview: in and back, the same JSON but for the order of keys', async t => {
  const data=everything()
  const {rows, files, unresolved}=await imported(t, data)
  assert.deepEqual(unresolved, [])
  const back=notes.write({rows, files})
  assert.deepEqual(back.unresolved, [])
  assert.deepEqual(asJson(back.data), data)
  assert.deepEqual(await contents(back.files), texts(blobs))
})

test('todayNote of a row has the version that today\'s item gives', async t => {
  const data=everything()
  data.notes.push({id:id.other, text:'Plain.', createdAt:at(4)})
  const {rows}=await imported(t, data)
  for(const source of data.notes){
    const note=notes.todayNote(value(rows, 'notes', source.id), values(rows, 'media'), values(rows, 'texts'))
    assert.equal(item('notes', note).version, item('notes', source).version, source.id)
    assert.equal(item('notes', note).version, value(rows, 'notes', source.id).body.was, source.id)
  }
})

test('an edit made in the new rows is in today\'s form: attachments, anchor, published and updatedAt', async t => {
  const data={notes:[{id:id.note, text:'Stand-up', createdAt:at(1), updatedAt:at(2), attachments:[sound(id.heard, 4), list()]}]}
  const {rows, files}=await imported(t, data)
  const before=value(rows, 'notes', id.note)
  const held={id:'text_made-up', author:before.author,
    text:notes.publishedCopy(before, values(rows, 'media'), values(rows, 'texts'))}

  const recording=value(rows, 'media', id.sound), renamed=value(rows, 'media', id.list)
  const corrected='Corrected once more, by a person.'
  const bytes=Buffer.from('a made-up second recording'), upload=bundleFile(id.added, bytes)
  const added={...renamed, id:id.added, title:'more.webm', body:{type:'audio/webm', transcript:'Heard by an engine.',
    sha:upload.raw, name:'more.webm', kind:'audio', size:upload.size, raw:upload.raw, pieces:upload.pieces, note:id.note,
    anchor:2, sound:false, duration:7, was:null, speech:{source:'engine'}}}
  const after=written(rows,
    stored('texts', held),
    stored('media', {...recording, revision:2, body:{...recording.body, anchor:11, transcript:corrected,
      speech:{...recording.body.speech, source:'person'}}}),
    stored('media', {...renamed, revision:2, title:'renamed.txt', body:{...renamed.body, name:'renamed.txt'}}),
    stored('media', added),
    stored('notes', {...before, revision:2, body:{...before.body, text:'Stand-up, edited', updatedAt:at(9), draft:true,
      files:[id.sound, id.list, id.added], published:{revision:1, sha:'made-up', held:held.id}}}))
  const back=notes.write({rows:after, files:[...files, upload]})
  assert.deepEqual(back.unresolved, [])
  const [note]=back.data.notes
  assert.equal(note.updatedAt, at(9))
  assert.deepEqual(asJson(note.published), data.notes[0])
  const [first, second, third]=note.attachments
  assert.equal(first.anchor, 11)
  assert.notEqual(first.transcript.id, id.heard)
  assert.equal(first.transcript.size, Buffer.byteLength(corrected))
  assert.equal(second.name, 'renamed.txt')
  assert.deepEqual(third, {id:id.added, name:'more.webm', kind:'audio', mime:'audio/webm', size:bytes.length,
    fingerprint:sha(bytes), sound:false, duration:7, anchor:2, transcript:{id:third.transcript?.id, size:19}})
  const found=await contents(back.files)
  assert.equal(found[first.transcript.id], corrected)
  assert.equal(found[id.heard], blobs[id.heard].toString())
  assert.equal(found[third.transcript.id], 'Heard by an engine.')
  assert.equal(found[id.added], bytes.toString())
})

test('a note that today\'s form cannot hold is named as unresolved, never cut', async t => {
  const {rows}=await imported(t, {notes:[{id:id.note, text:'# Plan\nAll of it stays.', createdAt:at(1)}]})
  const before=value(rows, 'notes', id.note)
  const after=written(rows,
    stored('notes', {...before, title:'Given since', body:{...before.body, diagrams:[{id:'made-up', title:'Named since'}]}}),
    stored('held', {id:'made-up-held', item:id.note, closed:null}))
  const back=notes.write({rows:after})
  assert.equal(back.data.notes[0].text, before.body.text)
  assert.deepEqual(back.unresolved, [
    {table:'notes', id:id.note, place:'notes/'+id.note+'/title', code:'unsupported'},
    {table:'notes', id:id.note, place:'notes/'+id.note+'/diagrams', code:'unsupported'},
    {table:'held', id:'made-up-held', place:'notes/'+id.note, code:'unsupported'}])
})

const drawing = '\x60\x60\x60luma-diagram\nflowchart LR\n  A --> B\n\x60\x60\x60\n'
const long = ('A made-up line of a long note.\n'.repeat(20)+'\n').repeat(3)+drawing+'The end.'

test('block IDs of an import are the same on a second dry run', async t => {
  const {read, rows}=await imported(t, {notes:[{id:id.note, text:long, createdAt:at(1)},
    {id:id.other, text:long, createdAt:at(2)}]})
  const again=(await read()).rows
  for(const of of [id.note, id.other]){
    const {body}=value(rows, 'notes', of)
    assert.deepEqual(value(again, 'notes', of).body.blocks, body.blocks)
    assert.ok(body.blocks.length>2)
    assert.ok(open(long, body.blocks))
  }
  const ids=[id.note, id.other].flatMap(of=>value(rows, 'notes', of).body.blocks.map(([block])=>block))
  assert.equal(new Set(ids).size, ids.length)
})

test('publishedCopy of a note with a file, an anchor and a transcript: held by a draft, todayNote and the way back give the published copy that today would hold, also after the draft lost the file, moved the anchor and got another transcript', async t => {
  const data={notes:[{id:id.note, text:'Stand-up', createdAt:at(1), updatedAt:at(2), pinned:true,
    attachments:[sound(id.heard, 4), list()]}]}
  const {rows, files}=await imported(t, data)
  const before=value(rows, 'notes', id.note)
  const copy=notes.publishedCopy(before, values(rows, 'media'), values(rows, 'texts'))
  assert.equal(JSON.parse(copy).attachments[0].transcript.text, blobs[id.heard].toString())

  const recording=value(rows, 'media', id.sound)
  const held=stored('texts', {id:'text_made-up', author:before.author, text:copy})
  const after=written(rows, held,
    stored('media', {...recording, revision:2, body:{...recording.body, anchor:1, transcript:'Another one.',
      speech:{...recording.body.speech, source:'person'}}}),
    stored('notes', {...before, revision:2, body:{...before.body, draft:true, files:[id.sound],
      published:{revision:1, sha:'made-up', held:'text_made-up'}}}))
  const note=notes.todayNote(value(after, 'notes', id.note), values(after, 'media'), values(after, 'texts'))
  assert.deepEqual(asJson(note.published), data.notes[0])
  const back=notes.write({rows:after, files})
  assert.deepEqual(back.unresolved, [])
  assert.deepEqual(asJson(back.data.notes[0].published), data.notes[0])
  const found=await contents(back.files)
  assert.equal(found[id.heard], blobs[id.heard].toString())
  assert.equal(found[id.list], blobs[id.list].toString())
})

test('the import gives a transcript as speech with source import, and a drawing its identity alone', async t => {
  const {rows}=await imported(t, {notes:[{id:id.note, text:long, createdAt:at(1), attachments:[sound(id.heard, 4), list()]}]})
  assert.deepEqual(value(rows, 'media', id.sound).body.speech, {source:'import', engine:null, language:null, key:null,
    state:'ready', segments:[], sha:'sha256:'+sha(blobs[id.heard]), proposal:null})
  assert.equal(value(rows, 'media', id.list).body.speech, null)
  const {body}=value(rows, 'notes', id.note)
  const drawn=indexBlocks(long, {newId:()=>'x', revision:1}).blocks.findIndex(block=>block.kind==='diagram')
  assert.deepEqual(body.diagrams, [{id:body.blocks[drawn][0], title:''}])
  assert.deepEqual(notes.write({rows}).unresolved.filter(entry=>entry.table==='notes'), [])
})

test('the published copy that the import holds keeps its transcript after the row of media got another', async t => {
  const data={notes:[{id:id.note, text:'New', createdAt:at(1), draft:true, attachments:[sound(id.heard, 4)],
    published:{id:id.note, text:'Old', createdAt:at(1), attachments:[sound(id.heard, 4)]}}]}
  const {rows, files}=await imported(t, data)
  const recording=value(rows, 'media', id.sound)
  const back=notes.write({rows:written(rows, stored('media', {...recording, revision:2,
    body:{...recording.body, transcript:'Another one.', speech:{...recording.body.speech, source:'person'}}})), files})
  assert.equal((await contents(back.files))[id.heard], blobs[id.heard].toString())
})

test('previews of several notes come back newest first, an empty list of marks stays, and what is no list is named', async t => {
  const preview=(of, n, day)=>({id:of, requestId:uuid('9e900000', n), createdAt:at(day)})
  const data={notes:[], notePreviews:[preview(id.note, 1, 5), preview(id.other, 2, 4), preview(id.note, 3, 3)], sharedNoteIds:[]}
  const {rows}=await imported(t, data)
  assert.deepEqual(asJson(notes.write({rows}).data), {notes:[], ...data})
  const bad=await imported(t, {notes:[], notePreviews:{made:'up'}, sharedNoteIds:'made-up'})
  assert.deepEqual(bad.unresolved.map(entry=>[entry.place, entry.code]),
    [['luma.json/notePreviews', 'invalid_input'], ['luma.json/sharedNoteIds', 'invalid_input']])
})

test('change gives rows whose blocks fit their text', async t => {
  const {rows}=await imported(t, {notes:[{id:id.note, text:long, createdAt:at(1)}, {id:id.other, text:'Gone.', createdAt:at(2)}]})
  const {changes, edited, added}=notes.change({rows})
  for(const of of [edited, added]){
    const {body}=changes.find(change=>change.id===of).value
    assert.ok(open(body.text, body.blocks), of)
  }
})

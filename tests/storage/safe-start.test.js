// Contract 6.3, NO CLEAN-UP AT START, and the mark of a move (Contract 6.1, THE OLD APP, and 6.6, THE OLD MARK).
// Every folder is made up and lies in a temporary folder of the test.
import assert from 'node:assert/strict'
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import test from 'node:test'
import {retireOwnerPlans} from '../../hub/agent-goals.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {assertNotMoving, keepHere} from '../../hub/portable.js'
import {tempFolder} from '../support/temp.js'

const MARK = '{"v1":true}'
// Far ahead of every clock, so that no limit of time ends a row here.
const LATER = '2999-01-01T00:00:00.000Z'
const CLIP = '11111111-1111-4111-8111-111111111111'
const STRAY = '22222222-2222-4222-8222-222222222222'
const FILE = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'
const NOTE = '55555555-5555-4555-8555-555555555555'

// Every file below a folder with its bytes, and every folder.
function tree(root, at = '') {
  const found = {}
  for (const entry of readdirSync(join(root, at), {withFileTypes: true})) {
    const name = at ? at + '/' + entry.name : entry.name
    if (entry.isDirectory()) Object.assign(found, {[name + '/']: null}, tree(root, name))
    else found[name] = readFileSync(join(root, name)).toString('hex')
  }
  return found
}

function folder(t, data, files = {}) {
  const dir = tempFolder(t)
  mkdirSync(join(dir, 'attachments', 'notes'), {recursive: true})
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  writeFileSync(
    join(dir, 'luma.json'),
    JSON.stringify({
      devices: [],
      jobs: [],
      timers: [],
      profile: {name: 'Sample', clipSync: true},
      network: null,
      ...data
    })
  )
  return dir
}

function start(t, dir) {
  const hub = new Hub(dir)
  t.after(() => hub.noteFiles.close())
  return hub
}

const attachment = (id, more = {}) => ({id, name: 'a.txt', kind: 'file', mime: 'text/plain', size: 4, ...more})
// What hub/organizer.js hands in: the version of a note as its clients know it.
const project = note => ({id: note.id, version: note.updatedAt})

test('new Hub, then save(), then maintain(), over a luma.json without notes and clips: attachments/ and attachments/notes/ are byte for byte as they were', t => {
  const dir = folder(
    t,
    {},
    {
      ['attachments/' + CLIP]: 'clip',
      ['attachments/' + STRAY + '.part']: 'half',
      ['attachments/notes/' + FILE]: 'file',
      ['attachments/notes/' + OTHER + '.part']: 'half'
    }
  )
  const before = tree(join(dir, 'attachments'))
  const hub = start(t, dir)
  hub.save()
  hub.maintain()
  assert.deepEqual(tree(join(dir, 'attachments')), before)
  assert.equal(Object.keys(before).length, 5)
})

test('the classic goals and schedules of the owner stand after a start', t => {
  const step = {kind: 'action', title: 'One', text: 'One', state: 'queued', detail: '', jobId: 'job-1'}
  const goals = [
    {id: 'goal-1', mode: 'routine', state: 'planned', index: 0, steps: [step], createdAt: LATER},
    {id: 'goal-2', owner: baseId, mode: 'write', state: 'planned', index: 0, steps: [], createdAt: LATER}
  ]
  const schedules = [
    {id: 'schedule-1', name: 'Each day', status: 'paused', template: {mode: 'routine', steps: []}},
    {id: 'schedule-2', owner: baseId, name: 'Each week', status: 'paused', template: {mode: 'write', steps: []}}
  ]
  const jobs = [{id: 'job-1', status: 'pending', target: baseId, from: baseId, createdAt: LATER}]
  const dir = folder(t, {goals, schedules, jobs})
  const before = readFileSync(join(dir, 'luma.json'), 'utf8')
  const hub = start(t, dir)
  // hub/server.js calls it at each start, until s6-switch takes the call out.
  retireOwnerPlans(hub)
  assert.deepEqual(hub.data.goals, goals)
  assert.deepEqual(hub.data.schedules, schedules)
  assert.deepEqual(hub.data.jobs, jobs)
  assert.equal(readFileSync(join(dir, 'luma.json'), 'utf8'), before)
})

test('a file that a person deletes is still deleted, by the deletion itself', t => {
  const clip = {id: CLIP, name: 'a.txt', text: 'a.txt', from: baseId, accountId: 'owner', kind: 'file', size: 4}
  const note = {id: NOTE, text: '', createdAt: LATER, updatedAt: LATER, attachments: [attachment(FILE)]}
  const dir = folder(
    t,
    {clips: [{...clip, mime: 'text/plain', createdAt: LATER}], notes: [note]},
    {
      ['attachments/' + CLIP]: 'clip',
      ['attachments/' + STRAY]: 'kept',
      ['attachments/notes/' + FILE]: 'file',
      ['attachments/notes/' + OTHER]: 'kept'
    }
  )
  const hub = start(t, dir)

  assert.deepEqual(hub.clipboard(baseId, {delete: CLIP}), {ok: true})
  assert.deepEqual(hub.data.clips, [])
  assert.equal(existsSync(join(dir, 'attachments', CLIP)), false)

  const row = hub.data.notes[0]
  hub.noteFiles.handle(hub, baseId, row, {fileId: FILE, action: 'remove', version: LATER}, project)
  assert.equal(hub.data.notes[0].attachments, undefined)
  assert.equal(existsSync(join(dir, 'attachments', 'notes', FILE)), false)

  // What no row named stays: only the two deletions took a file.
  assert.deepEqual(tree(join(dir, 'attachments')), {
    [STRAY]: Buffer.from('kept').toString('hex'),
    'notes/': null,
    ['notes/' + OTHER]: Buffer.from('kept').toString('hex')
  })
})

test('a file that the published copy of a note still names stays when the draft lets it go', t => {
  const published = {id: NOTE, text: '', createdAt: LATER, updatedAt: LATER, attachments: [attachment(FILE)]}
  const note = {...published, draft: true, published}
  const dir = folder(t, {notes: [note]}, {['attachments/notes/' + FILE]: 'file'})
  const hub = start(t, dir)
  const call = {fileId: FILE, action: 'remove', version: LATER, draft: true}
  hub.noteFiles.handle(hub, baseId, hub.data.notes[0], call, project)
  assert.equal(hub.data.notes[0].attachments, undefined)
  assert.equal(readFileSync(join(dir, 'attachments', 'notes', FILE), 'utf8'), 'file')
})

test('coordinator-move.json with the content of v1 is passed over, and each other content and .move-source stop the start before anything is read', t => {
  // A luma.json that no start could read: had it been read, the fault would be another one.
  const made = files => {
    const dir = tempFolder(t)
    writeFileSync(join(dir, 'luma.json'), 'not JSON')
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return dir
  }
  assert.equal(assertNotMoving(made({})), undefined)
  assert.equal(assertNotMoving(made({'coordinator-move.json': MARK})), undefined)

  const stopped = [
    {'coordinator-move.json': MARK + '\n'},
    {'coordinator-move.json': '{"version":1,"digest":"0","portal":"https://portal.example"}'},
    {'coordinator-move.json': ''},
    {'.move-source': ''},
    {'coordinator-move.json': MARK, '.move-source': '0'}
  ]
  for (const files of stopped) {
    const dir = made(files)
    const before = tree(dir)
    assert.throws(() => assertNotMoving(dir), {name: 'Error', message: 'moved'})
    assert.deepEqual(tree(dir), before)
  }

  // A mark that is no file cannot be v1's own.
  const dir = made({})
  mkdirSync(join(dir, 'coordinator-move.json'))
  assert.throws(() => assertNotMoving(dir), {name: 'Error', message: 'moved'})
})

test('keepHere removes a mark of another content and .move-source, leaves exactly {"v1":true}, and touches no other file', t => {
  const made = mark => {
    const dir = folder(t, {}, {['attachments/' + CLIP]: 'clip', 'coordinator-move.json': mark, '.move-source': '0'})
    return {dir, before: tree(dir)}
  }

  const old = made('{"version":1,"digest":"0","portal":"https://portal.example"}')
  keepHere(old.dir)
  const {'coordinator-move.json': _mark, '.move-source': _source, ...rest} = old.before
  assert.deepEqual(tree(old.dir), rest)
  assert.equal(assertNotMoving(old.dir), undefined)

  const own = made(MARK)
  keepHere(own.dir)
  const {'.move-source': _gone, ...kept} = own.before
  assert.deepEqual(tree(own.dir), kept)
  assert.equal(readFileSync(join(own.dir, 'coordinator-move.json'), 'utf8'), MARK)

  // Nothing to remove: nothing changes.
  keepHere(own.dir)
  assert.deepEqual(tree(own.dir), kept)
})

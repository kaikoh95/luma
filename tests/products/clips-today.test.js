// Contract 5.22, THE WAY OF TODAY and THE DOOR: today's hub over the clip store of a real host in a temporary folder.
// Nothing listens: the clients are the functions that the routes of the hub call. All data is made up.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {Readable, Writable} from 'node:stream'
import {test} from 'node:test'
import {clipsAttach} from '../../hub/clip-store.js'
import {clipDoors, clipsToday} from '../../hub/clips-today.js'
import {clipCapture} from '../../hub/clip-capture.js'
import {looksPrivate} from '../../hub/clip-private.js'
import {baseId} from '../../hub/coordinator.js'
import {Hub} from '../../hub/core.js'
import {handleClips, phoneClipboard, phoneClips} from '../../hub/remote-clips.js'
import {notesWorld} from '../support/notes-world.js'
import {tempFolder} from '../support/temp.js'

const day = 86_400_000
const far = '2099-01-01T00:00:00.000Z'
const uuid = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const iso = ms => Temporal.Instant.fromEpochMilliseconds(ms).toString({smallestUnit: 'millisecond'})

const win = 'win-1',
  off = 'linux-off',
  phone = 'phone-1',
  web = 'web-1',
  browser = 'browser-1',
  guest = 'guest-1'
const member = 'member-1'
const devices = () => [
  {id: win, name: 'Desk', platform: 'windows', accountId: 'owner', clipSync: true, cloudPin: 'pin-win'},
  {id: off, name: 'Opted out', platform: 'linux', accountId: 'owner', clipSync: false},
  {id: phone, name: 'Phone', platform: 'ios', accountId: 'owner', clipSync: true, cloudPin: 'pin-phone'},
  {id: web, name: 'Workspace', platform: 'web', accountId: 'owner', cloudPin: 'pin-web', expiresAt: far},
  {id: browser, name: 'Browser', platform: 'web', accountId: 'owner', clipSync: true, expiresAt: far},
  {id: guest, name: 'Guest', platform: 'windows', accountId: member, clipSync: true, cloudPin: 'pin-guest'}
]

const oldText = {id: uuid(901), from: baseId, accountId: 'owner', kind: 'text', text: 'of the old store'}
const oldBytes = Buffer.from('a file of the old store')
const oldFile = {id: uuid(902), name: 'old.bin', text: 'old.bin', from: baseId, accountId: 'owner', kind: 'file'}

// A hub of today with an old store that nothing may change.
function newHub(t, adapters, now) {
  const hub = new Hub(tempFolder(t), {hostPlatform: 'macos'})
  const createdAt = iso(now - 1000)
  Object.assign(hub.data, {
    devices: devices(),
    accounts: [...hub.data.accounts, {id: member, role: 'member', name: 'Guest'}],
    cloud: {machineId: 'machine', expires: now + 365 * day},
    clips: [
      {...oldText, createdAt},
      {...oldFile, mime: 'application/octet-stream', size: oldBytes.length, fingerprint: sha(oldBytes), createdAt}
    ],
    clipRevisions: {owner: 3},
    clipRetention: {owner: 30}
  })
  hub.data.profile.clipSync = true
  writeFileSync(join(hub.files.root, oldFile.id), oldBytes, {mode: 0o600})
  hub.save()
  hub.adapters = adapters
  return hub
}

// What the old store holds: the clips, their revisions and days in luma.json, and each file of the old folder.
function old(hub) {
  const {clips, clipRevisions, clipRetention} = JSON.parse(readFileSync(hub.file, 'utf8'))
  const files = readdirSync(hub.files.root, {withFileTypes: true})
    .filter(entry => entry.isFile())
    .map(entry => [entry.name, sha(readFileSync(join(hub.files.root, entry.name)))])
  return JSON.stringify({clips, clipRevisions, clipRetention, files: files.sort()})
}
const parts = hub => readdirSync(hub.files.root).filter(name => name.endsWith('.part'))

const mocked = new WeakSet()
async function setup(t, {attach = true, adapters = null} = {}) {
  const world = await notesWorld(t, {classes: {clipboard: 'v1'}, today: {clipboard: clipsToday}, doors: clipDoors()})
  // The hub reads the time from Date, which stands at the time of the scripted clock.
  if (!mocked.has(t)) t.mock.timers.enable({apis: ['Date'], now: world.clock.now()})
  mocked.add(t)
  let made = 0
  if (attach) {
    const attached = await clipsAttach({host: world.host, made: {}, clock: world.clock, newId: () => uuid(++made)})
    t.after(() => attached.close())
  }
  const hub = newHub(t, adapters ?? {...world.today, workflows: undefined}, world.clock.now())
  const pass = async ms => {
    await world.clock.advance(ms)
    t.mock.timers.setTime(world.clock.now())
  }
  const now = () => iso(world.clock.now())
  const texts = self => hub.state(self).clips.map(clip => clip.text)
  return {world, hub, pass, now, texts}
}

const request = (bytes, name, type = 'application/octet-stream') =>
  Object.assign(Readable.from([bytes]), {
    headers: {
      'x-luma-filename': encodeURIComponent(name),
      'content-length': String(bytes.length),
      'content-type': type
    },
    complete: true
  })
function response() {
  const chunks = []
  const res = /** @type {any} */ (
    new Writable({
      write(chunk, _, done) {
        chunks.push(chunk)
        done()
      }
    })
  )
  res.writeHead = (status, headers) => Object.assign(res, {status, headers})
  res.body = () => Buffer.concat(chunks)
  return res
}
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40, 7)])
const pdf = Buffer.from('%PDF-1.7 a made up file')
const begin = (hub, bytes, name = 'notes.pdf') =>
  phoneClipboard(hub, phone, {op: 'begin', name, mime: 'application/pdf', size: bytes.length})
const write = (hub, id, bytes, offset = 0) =>
  phoneClipboard(hub, phone, {op: 'write', id, offset, bytes: bytes.toString('base64url')})

const offline = {status: 503, message: 'coordinator_offline', code: 'coordinator_offline'}
// Each request of today's clients. A function that throws at once and one that rejects are both refused.
const requests = hub => ({
  text: () => hub.clipboard(baseId, {text: 'a text'}),
  delete: () => hub.clipboard(baseId, {delete: oldText.id}),
  clear: () => hub.clipboard(baseId, {clear: true}),
  days: () => hub.clipboard(baseId, {retentionDays: 7}),
  page: () => hub.clipboard(baseId, {before: oldText.id}),
  upload: () => hub.files.upload(hub, win, request(png, 'chart.png', 'image/png')),
  begin: () => begin(hub, pdf),
  download: () => hub.files.download(hub, baseId, oldFile.id, response()),
  list: () => handleClips(hub, web, {op: 'list'}),
  read: () => phoneClipboard(hub, phone, {op: 'read', id: oldFile.id, offset: 0})
})
async function allRefused(hub) {
  const before = old(hub)
  for (const [name, ask] of Object.entries(requests(hub))) {
    await assert.rejects(async () => ask(), offline, name)
    assert.equal(old(hub), before, name)
  }
  assert.deepEqual(hub.state(baseId).clips, [])
  assert.deepEqual(phoneClips(hub, phone, hub.state(phone)).clips, [])
  assert.deepEqual(parts(hub), [])
  assert.equal(old(hub), before)
}

test('each function of the adapter answers the same fields, status and words as today’s for the same calls, clip by clip', async t => {
  const {hub, pass, now} = await setup(t)

  assert.deepEqual(await hub.clipboard(baseId, {text: 'first'}), {ok: true})
  const text = {id: uuid(1), from: baseId, accountId: 'owner', kind: 'text', text: 'first', createdAt: now()}
  const state = hub.state(baseId)
  assert.deepEqual(state.clips, [text])
  assert.equal(state.clipSync, true)
  assert.equal(state.clipRetentionDays, 90)
  assert.equal(typeof state.clipRevision, 'number')
  assert.equal(Object.hasOwn(state, 'clipCursor'), false)

  // A file by the direct route, and its download.
  await pass(1000)
  const image = {
    id: uuid(2),
    name: 'chart.png',
    text: 'chart.png',
    from: win,
    accountId: 'owner',
    kind: 'image',
    mime: 'image/png',
    size: png.length,
    fingerprint: sha(png),
    createdAt: now()
  }
  assert.deepEqual(await hub.files.upload(hub, win, request(png, 'chart.png', 'image/png')), {ok: true, clip: image})
  const res = response()
  await hub.files.download(hub, baseId, image.id, res)
  assert.equal(res.status, 200)
  assert.deepEqual(res.headers, {
    'Content-Type': 'image/png',
    'Content-Length': png.length,
    'Content-Disposition': "attachment; filename*=UTF-8''chart.png",
    'Content-Security-Policy': "default-src 'none'; sandbox"
  })
  assert.deepEqual(res.body(), png)
  await assert.rejects(async () => hub.files.download(hub, baseId, uuid(77), response()), {
    status: 404,
    message: 'Attachment is unavailable.'
  })

  // A file of a phone, in pieces over the relay, and its read.
  await pass(1000)
  const begun = begin(hub, pdf)
  assert.deepEqual(Object.keys(begun), ['id'])
  const file = {
    id: uuid(3),
    name: 'notes.pdf',
    text: 'notes.pdf',
    from: phone,
    accountId: 'owner',
    kind: 'file',
    mime: 'application/pdf',
    size: pdf.length,
    fingerprint: sha(pdf),
    createdAt: now()
  }
  assert.deepEqual(await write(hub, begun.id, pdf.subarray(0, 5)), {ok: true, offset: 5})
  assert.deepEqual(await write(hub, begun.id, pdf.subarray(5), 5), {ok: true, offset: pdf.length, clip: file})
  assert.deepEqual(parts(hub), [])
  const piece = {id: file.id, offset: 0, bytes: pdf.toString('base64url')}
  assert.deepEqual(await phoneClipboard(hub, phone, {op: 'read', id: file.id, offset: 0}), piece)
  assert.deepEqual(await handleClips(hub, web, {op: 'read', id: file.id, offset: 0}), piece)
  await assert.rejects(async () => handleClips(hub, web, {op: 'read', id: file.id, offset: pdf.length}), {
    status: 400,
    message: 'Invalid attachment offset.'
  })

  // The same three clips as a phone and a hosted workspace read them.
  const {createdAt, ...rest} = file
  assert.deepEqual(phoneClips(hub, phone, hub.state(phone)), {
    clipSyncV1: true,
    clipFilesV1: true,
    clips: [
      {
        id: file.id,
        from: phone,
        kind: 'file',
        createdAt,
        name: file.name,
        text: file.name,
        size: file.size,
        mime: file.mime,
        fingerprint: file.fingerprint
      },
      {
        id: image.id,
        from: win,
        kind: 'image',
        createdAt: image.createdAt,
        name: image.name,
        text: image.name,
        size: image.size,
        mime: image.mime,
        fingerprint: image.fingerprint
      },
      {id: text.id, from: baseId, kind: 'text', createdAt: text.createdAt, text: 'first'}
    ]
  })
  assert.equal(rest.id, file.id)
  assert.deepEqual(handleClips(hub, web, {op: 'list'}), {
    enabled: true,
    clips: [
      {
        id: file.id,
        from: phone,
        kind: 'file',
        name: file.name,
        mime: file.mime,
        size: file.size,
        fingerprint: file.fingerprint,
        createdAt
      },
      {
        id: image.id,
        from: win,
        kind: 'image',
        name: image.name,
        mime: image.mime,
        size: image.size,
        fingerprint: image.fingerprint,
        createdAt: image.createdAt
      },
      {id: text.id, from: baseId, kind: 'text', text: 'first', createdAt: text.createdAt}
    ],
    clipRetentionDays: 90
  })

  // A history beyond one page: the cursor of state, the page after it, and a cursor that is gone.
  for (let n = 0; n < 50; n++) {
    await pass(1)
    await hub.clipboard(baseId, {text: 'more ' + n})
  }
  const first = hub.state(baseId)
  assert.equal(first.clips.length, 50)
  assert.equal(first.clipCursor, first.clips[49].id)
  assert.deepEqual(hub.clipboard(baseId, {before: first.clipCursor}), {clips: [file, image, text]})
  assert.throws(
    () => hub.clipboard(baseId, {before: uuid(77)}),
    error => error.status === 409 && error.message.length === 54
  )
  const listed = handleClips(hub, web, {op: 'list'})
  assert.equal(listed.clips.length, 50)
  assert.equal(listed.clipCursor, listed.clips[49].id)
  assert.equal(handleClips(hub, web, {op: 'list', before: listed.clipCursor}).clips.length, 3)

  // Delete, and the choice of days.
  assert.deepEqual(await hub.clipboard(win, {delete: image.id}), {ok: true})
  assert.deepEqual(hub.clipboard(baseId, {before: first.clipCursor}), {clips: [file, text]})
  assert.notEqual(hub.state(baseId).clipRevision, first.clipRevision)
  assert.deepEqual(await hub.clipboard(baseId, {retentionDays: 7}), {ok: true})
  assert.equal(hub.state(baseId).clipRetentionDays, 7)
  assert.equal(handleClips(hub, web, {op: 'list'}).clipRetentionDays, 7)
  await pass(7 * day)
  assert.deepEqual(hub.state(baseId).clips, [])
})

test('a device that opted out neither sends nor reads, and automatic copying off still lets a clip be shared by hand', async t => {
  const {hub, pass, texts} = await setup(t)
  await hub.clipboard(win, {text: 'from the desk'})
  await pass(1000)

  const refused = error => error.status === 403 && error.message.length === 43
  assert.throws(() => hub.clipboard(off, {text: 'never'}), refused)
  assert.throws(() => hub.clipboard(off, {before: uuid(1)}), refused)
  await assert.rejects(async () => hub.files.upload(hub, off, request(png, 'chart.png', 'image/png')), refused)
  await assert.rejects(async () => hub.files.download(hub, off, uuid(1), response()), refused)
  assert.deepEqual(hub.state(off).clips, [])
  assert.equal(hub.state(off).clipSync, false)
  assert.deepEqual(texts(baseId), ['from the desk'])

  // Automatic copying is a choice of its own.
  assert.deepEqual(await hub.clipboard(baseId, {enabled: true, auto: false, autoMedia: false}), {ok: true})
  assert.equal(hub.data.profile.autoClip, false)
  assert.equal(hub.data.profile.clipSync, true)
  assert.deepEqual(await hub.clipboard(baseId, {text: 'by hand'}), {ok: true})
  assert.deepEqual(texts(win), ['by hand', 'from the desk'])

  // A device that opts out later: its clips are no longer read outside, and readers see a new revision.
  const before = hub.state(baseId).clipRevision
  assert.equal(handleClips(hub, web, {op: 'list'}).clips.length, 2)
  assert.deepEqual(await hub.clipboard(win, {enabled: false}), {ok: true})
  assert.deepEqual(
    handleClips(hub, web, {op: 'list'}).clips.map(clip => clip.text),
    ['by hand']
  )
  assert.notEqual(hub.state(baseId).clipRevision, before)
  assert.deepEqual(hub.state(win).clips, [])
})

test('a clip of one device arrives at the others and stands in their history', async t => {
  const {hub, texts} = await setup(t)
  assert.deepEqual(await hub.clipboard(win, {text: 'copied on the desk'}), {ok: true})
  assert.deepEqual(texts(baseId), ['copied on the desk'])
  assert.deepEqual(texts(browser), ['copied on the desk'])
  assert.equal(hub.state(baseId).clips[0].from, win)
  assert.deepEqual(
    phoneClips(hub, phone, hub.state(phone)).clips.map(clip => clip.text),
    ['copied on the desk']
  )
  assert.deepEqual(
    handleClips(hub, web, {op: 'list'}).clips.map(clip => clip.text),
    ['copied on the desk']
  )
  // Another account has a history of its own.
  assert.deepEqual(texts(guest), [])
  assert.deepEqual(handleClips(hub, guest, {op: 'list'}).clips, [])
})

test('unpaired in the middle of an upload: the part is gone, and the next read is refused. Another account sees none of it', async t => {
  const {hub, texts} = await setup(t)
  const begun = begin(hub, pdf)
  await write(hub, begun.id, pdf.subarray(0, 5))
  assert.equal(parts(hub).length, 1)
  await hub.unpair(phone)
  assert.deepEqual(parts(hub), [])
  assert.throws(() => write(hub, begun.id, pdf.subarray(5), 5), {status: 403})
  assert.throws(() => phoneClipboard(hub, phone, {op: 'read', id: uuid(1), offset: 0}), {status: 403})
  assert.throws(() => hub.clipboard(phone, {before: uuid(1)}), {status: 401})

  // The same on the direct route: the device goes while its bytes arrive.
  let gone
  const waits = new Promise(done => (gone = done))
  const slow = Object.assign(
    Readable.from(
      (async function* () {
        yield png.subarray(0, 10)
        await waits
        yield png.subarray(10)
      })()
    ),
    {
      headers: {'x-luma-filename': 'chart.png', 'content-length': String(png.length), 'content-type': 'image/png'},
      complete: true
    }
  )
  const sent = hub.files.upload(hub, win, slow)
  await new Promise(setImmediate)
  await hub.unpair(win)
  gone()
  await assert.rejects(sent, {status: 401})
  assert.deepEqual(parts(hub), [])
  assert.deepEqual(texts(baseId), [])
  assert.deepEqual(texts(guest), [])
})

test('host in fault: 503, and data.clips, its revisions, its days and the old files have the same bytes as before. With the adapter the same holds after each call', async t => {
  const fault = await setup(t, {attach: false, adapters: {clipboard: clipsToday({host: null})}})
  await allRefused(fault.hub)

  // A host whose store is not there is in fault too.
  const none = await setup(t, {attach: false})
  await allRefused(none.hub)

  const {hub, pass} = await setup(t)
  const before = old(hub)
  const calls = {
    text: () => hub.clipboard(baseId, {text: 'a text'}),
    upload: () => hub.files.upload(hub, win, request(png, 'chart.png', 'image/png')),
    relay: async () => write(hub, begin(hub, pdf).id, pdf),
    delete: () => hub.clipboard(baseId, {delete: uuid(1)}),
    days: () => hub.clipboard(baseId, {retentionDays: 7}),
    expire: () => pass(8 * day).then(() => hub.state(baseId)),
    again: () => hub.clipboard(baseId, {text: 'another'}),
    clear: () => hub.clipboard(baseId, {clear: true}),
    unpair: () => hub.unpair(win),
    remove: () => {
      hub.adapters = {...hub.adapters, notes: {forget: async () => {}, localWork: async () => {}}}
      return hub.manage({op: 'remove', accountId: member})
    }
  }
  for (const [name, call] of Object.entries(calls)) {
    await call()
    assert.equal(old(hub), before, name)
  }
  assert.deepEqual(parts(hub), [])
})

test('a connection: not_found for clipboard.page', async t => {
  const {hub, world, pass} = await setup(t)
  const ask = input => world.door.handle({surface: 'app', peer: null, body: {entry: 'clipboard.page', input}})
  // Before the hub has asked once the door knows no rights.
  const {run} = clipDoors()['clipboard.page']
  const app = {kind: 'coordinator', id: 'mac', account: {id: world.host.inside.account, standing: 'owner'}}
  await assert.rejects(run({host: world.host, requester: app, input: {}}), {code: 'coordinator_offline', status: 503})

  await hub.files.upload(hub, win, request(png, 'chart.png', 'image/png'))
  await pass(1000)
  await hub.clipboard(baseId, {text: 'for the page'})
  const {value} = await ask({})
  assert.deepEqual(
    value.clips.map(clip => [clip.kind, clip.text, clip.name]),
    [
      ['text', 'for the page', null],
      ['image', null, 'chart.png']
    ]
  )
  assert.equal(value.total, 2)
  assert.equal(value.revision, hub.state(baseId).clipRevision)
  assert.equal(
    value.clips.some(clip => Object.hasOwn(clip, 'fingerprint')),
    false
  )
  assert.deepEqual(Object.keys(value.clips[1].file).sort(), ['id', 'name', 'pieces', 'size'])
  assert.deepEqual((await ask({query: 'CHART'})).value.clips.length, 1)

  const agent = {kind: 'connection', id: 'con_1', account: app.account}
  await assert.rejects(run({host: world.host, requester: agent, input: {}}), {code: 'not_found', status: 404})
  await assert.rejects(run({host: world.host, requester: app, input: {account: 'x'}}), {code: 'invalid_input'})
  // A profile that does not share reads nothing through the door either.
  await hub.clipboard(baseId, {enabled: false})
  await assert.rejects(run({host: world.host, requester: app, input: {}}), {code: 'forbidden', status: 403})
})

test('clipboard.page with a kind answers the clips of that kind alone, with total and cursor of that kind', async t => {
  const {hub, world, pass} = await setup(t)
  const {run} = clipDoors()['clipboard.page']
  const app = {kind: 'coordinator', id: 'mac', account: {id: world.host.inside.account, standing: 'owner'}}
  const ask = input => run({host: world.host, requester: app, input})
  await hub.clipboard(baseId, {text: 'one'})
  await pass(1000)
  await hub.files.upload(hub, win, request(png, 'chart.png', 'image/png'))
  for (const text of ['two', 'three']) {
    await pass(1000)
    await hub.clipboard(baseId, {text})
  }
  const shown = page => page.clips.map(clip => clip.text ?? clip.name)

  const top = await ask({kind: 'text', limit: 2})
  assert.deepEqual(shown(top), ['three', 'two'])
  assert.equal(top.total, 3)
  assert.equal(top.cursor, top.clips[1].id)
  const rest = await ask({kind: 'text', limit: 2, before: top.cursor})
  assert.deepEqual([shown(rest), rest.total, rest.cursor], [['one'], 3, null])

  const images = await ask({kind: 'image'})
  assert.deepEqual([shown(images), images.total, images.cursor], [['chart.png'], 1, null])
  const audio = await ask({kind: 'audio'})
  assert.deepEqual([shown(audio), audio.total, audio.cursor], [[], 0, null])
  // With a search the kind still holds.
  assert.deepEqual(shown(await ask({kind: 'text', query: 'T'})), ['three', 'two'])
  // null and left out: all.
  for (const input of [{kind: null}, {}]) {
    const all = await ask(input)
    assert.deepEqual([shown(all), all.total], [['three', 'two', 'chart.png', 'one'], 4])
  }
  // A before that is not of the kind is gone, as an unknown one is.
  assert.deepEqual(await ask({kind: 'image', before: top.cursor}), {ok: false, code: 'cursor_gone'})
  assert.deepEqual(await ask({kind: 'text', before: 'not-there'}), {ok: false, code: 'cursor_gone'})
  for (const kind of ['photo', 'Text', '', 5, ['text']])
    await assert.rejects(ask({kind}), {code: 'invalid_input', status: 400}, String(kind))
})

test('Clear, a text that is a private pairing, the same text from a browser and from a second device within five seconds and after it: as today', async t => {
  const {hub, pass, texts} = await setup(t)
  assert.throws(
    () => hub.clipboard(baseId, {text: 'luma://pair?url=made-up'}),
    error => error.status === 400 && error.message.length === 50
  )
  assert.throws(() => hub.clipboard(baseId, {text: 'x'.repeat(500_000)}), {status: 413})
  assert.deepEqual(texts(baseId), [])

  await hub.clipboard(baseId, {text: 'same'})
  await pass(1000)
  assert.deepEqual(await hub.clipboard(browser, {text: 'same'}), {ok: true})
  assert.deepEqual(await hub.clipboard(win, {text: 'same'}), {ok: true})
  assert.deepEqual(
    hub.state(baseId).clips.map(clip => [clip.id, clip.from]),
    [[uuid(1), baseId]]
  )
  // After five seconds the same text of a second device is a new clip, and the text stands once.
  await pass(5000)
  assert.deepEqual(await hub.clipboard(win, {text: 'same'}), {ok: true})
  assert.deepEqual(
    hub.state(baseId).clips.map(clip => [clip.id, clip.from]),
    [[uuid(2), win]]
  )

  // Clear is the app's alone.
  await hub.clipboard(baseId, {text: 'other'})
  assert.throws(() => hub.clipboard(win, {clear: true}), {status: 400})
  assert.equal(texts(baseId).length, 2)
  assert.deepEqual(await hub.clipboard(baseId, {clear: true}), {ok: true})
  assert.deepEqual(texts(baseId), [])
  assert.equal(hub.state(baseId).clipRetentionDays, 90)
})

test('Cases that requirements_map names for this piece, each covered by a test above or by one of its own: the old cases and the comparison with today’s functions; a device that opted out, and automatic copying off; today’s start value stays, open in the plan; unpaired in the middle of an upload, another account; the three node files, and s5h-clippage and s5h-clips for the large history', async t => {
  // Today's start value: a new machine starts sharing, and an opt-out is never undone.
  const {hub} = await setup(t)
  delete hub.data.profile.clipSync
  hub.startClipboard()
  assert.deepEqual(
    [hub.data.profile.clipSync, hub.data.profile.autoClip, hub.data.profile.autoMedia],
    [true, true, true]
  )
  assert.equal(hub.state(baseId).clipSync, true)
  await hub.clipboard(baseId, {enabled: false})
  hub.startClipboard()
  assert.equal(hub.data.profile.clipSync, false)
  assert.equal(hub.state(baseId).clipSync, false)
})

test('hub.adapters with clipboard null: as a host in fault, and data.clips and the old files keep their bytes', async t => {
  const {hub} = await setup(t, {attach: false, adapters: {clipboard: null}})
  await allRefused(hub)
  assert.deepEqual([hub.state(baseId).clipRevision, hub.state(baseId).clipRetentionDays], [0, 90])
  await assert.rejects(async () => hub.manage({op: 'remove', accountId: member}), offline)
})

const unlinked = {capturing: () => ({text: false, media: false})}
const texts = hub => hub.state(baseId).clips.map(clip => clip.text)

test('a copy that looks private is held in memory alone, and shared by a press', async t => {
  const {hub} = await setup(t)
  const capture = clipCapture(hub, unlinked)
  assert.deepEqual(await capture.text('nothing before the switch is on'), {ok: true})
  hub.data.profile.autoClip = true
  const secret = 'Authorization: Bearer ' + 'made-up-'.repeat(3)
  assert.deepEqual(await capture.text(secret), {ok: true, held: true})
  assert.equal(hub.state(baseId).clipHeld, true)
  assert.equal(JSON.stringify(hub.data).includes(secret), false)
  assert.equal(texts(hub).includes(secret), false)
  await hub.clipboard(baseId, {shareHeld: true})
  assert.equal(texts(hub).includes(secret), true)
  assert.equal(hub.state(baseId).clipHeld, undefined)
})

test('a held copy goes only where it was on its way: never to a coordinator that takes no copies', async t => {
  const {hub} = await setup(t)
  const sent = []
  let auto = false
  const link = {
    info: {id: 'peer'},
    capturing: () => ({text: auto, media: false}),
    call: async () => ({}),
    captureState: () => ({id: 'peer', key: 'k', auto}),
    clipboard: async data => sent.push(data.text)
  }
  const capture = clipCapture(hub, link)
  hub.data.profile.autoClip = true
  const secret = 'password: ' + 'made-up-1'
  await capture.text(secret)
  await hub.clipboard(baseId, {shareHeld: true})
  assert.deepEqual(sent, [])
  auto = true
  await capture.text(secret)
  await hub.clipboard(baseId, {shareHeld: true})
  assert.deepEqual(sent, [secret])
})

test('what a developer copies all day is shared, and a real secret is not', () => {
  for (const plain of [
    '9f8c2ab41d07e5b3c6a1f0d94e7b2c8a5d613f07',
    'Release2025x',
    '123456',
    'set the api key first',
    'The password: please ask Sam',
    'password: string',
    'const token = getToken()',
    'const secret = process.env.SECRET',
    'max_tokens: 4096',
    'tokens: 1200',
    'Design token: spacing',
    'secretary: Anna',
    'The secret: patience',
    'passwordField = findViewById(1)',
    'sk-loading-spinner-large'
  ])
    assert.equal(looksPrivate(plain), false, plain)
  for (const secret of [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'api_key=' + 'made-up-value',
    'otpauth://totp/x',
    '4242 4242 4242 4242',
    'ghp_' + 'a1B2'.repeat(9),
    'AKIA' + 'ABCD1234EFGH5678',
    'sk-ant-' + 'a1B2'.repeat(8),
    'postgres://user:' + 'made-up@host/db',
    'DB_SECRET=' + 'abcd1234efgh',
    'password: ' + 'made-up-Pass1',
    'eyJ' + 'hbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl',
    'pwd: ' + 'hunter22',
    'passcode: ' + '123456',
    'PIN: ' + '4821',
    'DB_PASS=' + 'hunter22x',
    'PRIVATE_KEY=' + 'abcd1234efgh',
    'credentials: ' + 'hunter22',
    'access_token=' + 'abcd1234efgh',
    '{"password": ' + '"hunter22"}',
    'Authorization: ' + 'Basic dXNlcjpwYXNzd29yZA==',
    'hf_' + 'a1B2'.repeat(8),
    'npm_' + 'a1B2'.repeat(9),
    'whsec_' + 'a1B2'.repeat(8),
    'SG.' + 'a1B2'.repeat(5) + '.' + 'a1B2'.repeat(10)
  ])
    assert.equal(looksPrivate(secret), true, secret)
})

test("the owner's own browser pastes while sharing is on, a member's and a stopped one never", async t => {
  const {hub} = await setup(t)
  hub.ownWeb = () => true
  await hub.clipboard(web, {paste: 'from the browser'})
  assert.equal(texts(hub)[0], 'from the browser')
  const device = hub.clipOwner(web)
  const refused = () => assert.throws(() => hub.clipboard(web, {paste: 'no'}), {status: 403})
  Object.assign(device, {accountId: member})
  refused()
  Object.assign(device, {accountId: 'owner', screenStopped: true})
  refused()
  delete device.screenStopped
  hub.data.profile.clipSync = false
  refused()
  hub.data.profile.clipSync = true
  hub.ownWeb = () => false
  refused()
})

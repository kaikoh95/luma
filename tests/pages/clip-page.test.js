// Contract 5.22, web/clip-page.js: the clipboard history over a stand-in of clipboard.page. The list, the search
// field and the page are the real ones. The stand-in answers as page of the clip store does, with plain data.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolveObjectURL} from 'node:buffer'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'
import {loadModal} from './modal.js'
import {mount} from '../../web/clip-page.js'

// CLIP of Contract 5.22 as the door gives it, without fingerprint and raw. The newest clip has the lowest number.
const idOf = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const clip = (n, more = {}) => ({
  form: 'clip',
  id: idOf(n),
  revision: 1,
  account: 'owner',
  workspace: 'w1',
  device: 'mac-1',
  kind: 'text',
  text: 'Clip ' + n,
  name: null,
  mime: null,
  size: null,
  file: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...more
})
const many = count => Array.from({length: count}, (_, n) => clip(n))
const BYTES = Uint8Array.from([1, 2, 3, 250, 251, 252, 253])
const picture = n =>
  clip(n, {
    kind: 'image',
    text: null,
    name: 'shot.png',
    mime: 'image/png',
    size: BYTES.length,
    file: {id: idOf(n), name: 'shot.png', size: BYTES.length, pieces: 1}
  })

const ROW = 64,
  VIEW = 600,
  OVERSCAN = 8
// Never more than in view + 2 * overscan + 2 (Contract 5.2).
const BOUND = Math.ceil(VIEW / ROW) + 1 + 2 * OVERSCAN + 2

async function mounted({clips = many(30), surface = 'app', online = true, off = false, seed = null} = {}) {
  const document = fakeDocument(),
    clock = scripted({at: 0}),
    asked = [],
    sent = [],
    copied = [],
    links = [],
    modals = []
  globalThis.document = document
  globalThis.window = {}
  loadModal(document, globalThis.window)
  const create = document.createElement
  document.createElement = tag => {
    const node = create(tag)
    if (tag === 'a') links.push(node)
    return node
  }
  document.box = node => (node.className === 'luma-row' ? {height: ROW} : {})
  const world = {clips, revision: 7, days: 90, online}
  const state = () => ({
    ...(surface === 'app' && {clipRevision: world.revision}),
    devices: [{id: 'mac-1', name: 'Studio Mac'}]
  })
  const shell = {
    surface,
    engine: {
      async call(entry, input, options) {
        assert.equal(entry, 'clipboard.page')
        asked.push(input)
        if (off) throw Object.assign(Error('forbidden'), {status: 403, code: 'forbidden'})
        const word = input.query?.toLowerCase() ?? null
        const fits = world.clips
          .filter(one => !input.kind || one.kind === input.kind)
          .filter(
            one => word === null || (one.text ?? '').toLowerCase().includes(word) || (one.name ?? '').includes(word)
          )
        let from = 0
        if (input.before !== null) {
          from = fits.findIndex(one => one.id === input.before) + 1
          if (!from) return {ok: false, code: 'cursor_gone'}
        }
        const shown = fits.slice(from, from + input.limit)
        void options
        return structuredClone({
          clips: shown,
          cursor: from + input.limit < fits.length ? shown.at(-1).id : null,
          total: fits.length,
          revision: world.revision,
          days: world.days
        })
      }
    },
    async today(op, data) {
      sent.push([op, data])
      if (op === 'clips' && data.op === 'list') return {enabled: true, clips: []}
      if (op === 'clips' && data.op === 'read')
        return {id: data.id, offset: data.offset, bytes: Buffer.from(BYTES).toString('base64url')}
      return {ok: true}
    },
    state,
    go() {},
    toast() {},
    modal(element) {
      modals.push(element)
      return () => modals.splice(modals.indexOf(element), 1)
    },
    scope: () => 'scope',
    online: () => world.online
  }
  const host = document.createElement('div')
  document.body.append(host)
  const made = mount(host, shell, seed, {clock, document, clipboard: {writeText: async text => copied.push(text)}})
  const all = () => document.body.all()
  const one = name => all().find(node => node.className.split(' ').includes(name))
  const scroller = one('luma-list')
  scroller.clientHeight = VIEW
  scroller.scrollTop = 0
  await flush()
  const rows = () => all().filter(node => node.className === 'luma-row')
  const button = (within, text) => within.all().find(node => node.tag === 'button' && node.textContent === text)
  return {
    document,
    clock,
    world,
    asked,
    sent,
    copied,
    links,
    modals,
    question: () => document.body.querySelector('dialog'),
    made,
    state,
    one,
    rows,
    button,
    scroller,
    row: n => rows().find(node => node.dataset.key === idOf(n)),
    keys: () => rows().map(node => node.dataset.key),
    said: () => all().find(node => node.getAttribute('role') === 'status').textContent,
    input: () => all().find(node => node.getAttribute('role') === 'searchbox'),
    async scroll(top) {
      scroller.scrollTop = top
      scroller.dispatch('scroll')
      await flush()
    },
    async press(within, text) {
      button(within, text).click()
      await flush()
    }
  }
}

test('5,000 clips: bounded rows, 50 in the first request, and a search finds one far outside the window', async () => {
  const page = await mounted({clips: many(5000)})
  assert.deepEqual(page.asked, [{query: null, before: null, limit: 50}])
  assert.ok(page.rows().length > 0)
  assert.ok(page.rows().length <= BOUND)
  assert.equal(page.keys()[0], idOf(0))
  assert.equal(page.one('clip-summary').textContent, '5000 clips')
  assert.equal(page.row(4321), undefined)

  const input = page.input()
  input.value = 'clip 4321'
  input.dispatch('input')
  await page.clock.advance(250)
  await flush()
  // The door is asked over every clip: the loaded rows are never filtered.
  assert.deepEqual(page.asked[1], {query: 'clip 4321', before: null, limit: 50})
  assert.deepEqual(page.keys(), [idOf(4321)])
  assert.match(page.row(4321).textContent, /Clip 4321/)
  assert.match(page.row(4321).textContent, /Studio Mac/)
})

test("Copy, Download, Delete, Clear and the choice of days each send today's operation once", async () => {
  const app = await mounted({clips: [clip(0), clip(1), picture(2)]})
  await app.press(app.row(1), 'Delete')
  assert.deepEqual(app.sent, [])
  await app.press(app.question(), 'Delete for everyone')
  assert.equal(app.row(1), undefined)
  await app.press(app.one('clip-page'), 'Clear')
  await app.press(app.question(), 'Clear for everyone')
  const select = app
    .one('clip-page')
    .all()
    .find(node => node.tag === 'select')
  select.value = '30'
  select.dispatch('change')
  await app.press(app.question(), 'Keep 1 month')
  assert.deepEqual(app.sent, [
    ['clipboard', {delete: idOf(1)}],
    ['clipboard', {clear: true}],
    ['clipboard', {retentionDays: 30}]
  ])
  // The app copies a text with no request, as today.
  await app.press(app.row(0), 'Copy')
  assert.deepEqual(app.copied, ['Clip 0'])
  assert.equal(app.sent.length, 3)

  // The portal reads clips and deletes none.
  const portal = await mounted({clips: [clip(0), picture(2)], surface: 'portal'})
  assert.equal(portal.button(portal.one('clip-page'), 'Clear'), undefined)
  assert.equal(portal.button(portal.row(0), 'Delete'), undefined)
  assert.equal(
    portal
      .one('clip-page')
      .all()
      .find(node => node.tag === 'select'),
    undefined
  )
  await portal.press(portal.row(0), 'Copy')
  assert.deepEqual(portal.copied, ['Clip 0'])
  await portal.press(portal.row(2), 'Download')
  assert.deepEqual(portal.sent, [
    ['clips', {op: 'list'}],
    ['clips', {op: 'read', id: idOf(2), offset: 0}]
  ])
  assert.equal(portal.links[0].download, 'shot.png')
  const saved = new Uint8Array(await resolveObjectURL(portal.links[0].href).arrayBuffer())
  assert.deepEqual(saved, BYTES)
})

test('in the app a file row has Download, Copy image and Preview only where the seed hands them in', async () => {
  const bare = await mounted({clips: [picture(0)]})
  for (const word of ['Download', 'Copy image', 'Preview']) assert.equal(bare.button(bare.row(0), word), undefined)
  assert.ok(bare.button(bare.row(0), 'Delete'))

  const did = []
  const files = {
    download: async one => did.push(['download', one.id]),
    preview: async one => (did.push(['preview', one.id]), new Blob([BYTES], {type: 'image/png'}))
  }
  const page = await mounted({clips: [picture(0)], seed: {files}})
  assert.equal(page.button(page.row(0), 'Copy image'), undefined)
  await page.press(page.row(0), 'Download')
  await page.press(page.row(0), 'Preview')
  assert.deepEqual(did, [
    ['download', idOf(0)],
    ['preview', idOf(0)]
  ])
  assert.equal(page.modals[0].all().find(node => node.tag === 'img').alt, 'shot.png')
  assert.deepEqual(page.sent, [])
})

test('a clip that ends or is deleted elsewhere leaves the list, and the row in view stays where it is', async () => {
  const page = await mounted({clips: many(200)})
  await page.scroll(20 * ROW + 10)
  assert.ok(page.row(22))
  // One above the view is deleted, and one in view has ended.
  page.world.clips = page.world.clips.filter(one => ![idOf(5), idOf(22)].includes(one.id))
  page.world.revision = 8
  const before = page.asked.length
  page.made.update(page.state(), null)
  await flush()
  assert.deepEqual(page.asked[before], {query: null, before: null, limit: 50})
  assert.equal(page.row(22), undefined)
  assert.ok(page.row(20))
  // Row 20 is still at the top of the view, 10 px in: one row above it went.
  assert.equal(page.scroller.scrollTop, 19 * ROW + 10)
  assert.equal(page.one('clip-summary').textContent, '198 clips')

  // The same revision again asks for nothing.
  page.made.update(page.state(), null)
  await flush()
  assert.equal(page.asked.length, before + 1)
})

test('the portal, whose state names no revision, asks for it with one row', async () => {
  const page = await mounted({clips: many(60), surface: 'portal'})
  page.made.update(page.state(), null)
  await flush()
  assert.deepEqual(page.asked, [
    {query: null, before: null, limit: 50},
    {query: null, before: null, limit: 1}
  ])
  page.world.clips = page.world.clips.slice(1)
  page.world.revision = 8
  page.made.update(page.state(), null)
  await flush()
  assert.deepEqual(page.asked.slice(2), [
    {query: null, before: null, limit: 1},
    {query: null, before: null, limit: 50}
  ])
  assert.equal(page.row(0), undefined)
  assert.equal(page.keys()[0], idOf(1))
})

test('a cursor that is gone begins at the top with one line of words', async () => {
  const page = await mounted({clips: many(200)})
  // The last clip of the first page goes, and the state has not said so yet.
  page.world.clips = page.world.clips.filter(one => one.id !== idOf(49))
  await page.scroll(38 * ROW)
  assert.deepEqual(page.asked.slice(1), [
    {query: null, before: idOf(49), limit: 50},
    {query: null, before: null, limit: 50}
  ])
  assert.equal(page.said(), 'The history changed, so it starts again at the top.')
  assert.equal(page.keys()[0], idOf(0))
  assert.equal(page.scroller.scrollTop, 0)
})

test('sharing off, no clip and offline each say so. 320 px, keyboard, light and dark', async () => {
  const off = await mounted({off: true})
  assert.equal(off.said(), 'Shared clipboard is off on this device.')
  assert.equal(off.rows().length, 0)

  const none = await mounted({clips: []})
  assert.equal(none.said(), 'No shared clips yet.')

  const offline = await mounted({online: false})
  assert.equal(offline.said(), 'Luma is offline. The history shows when it is back.')
  assert.deepEqual(offline.asked, [])
  // Back online, the next state asks again.
  offline.world.online = true
  offline.made.update(offline.state(), null)
  await flush()
  assert.equal(offline.said(), '')
  assert.equal(offline.keys()[0], idOf(0))

  // Arrow down moves the focus from row to row.
  const page = await mounted()
  page.row(0).focus()
  page.one('luma-rows').dispatch('keydown', {key: 'ArrowDown', target: page.row(0)})
  assert.equal(page.document.activeElement, page.row(1))
})

test('the filter by kind asks clipboard.page anew with that kind and filters no loaded row', async () => {
  const page = await mounted({clips: [...many(60), picture(4000)]})
  const filters = page.one('clip-filters')
  assert.deepEqual(
    filters.childNodes.map(node => [node.textContent, node.getAttribute('aria-pressed')]),
    [
      ['All', 'true'],
      ['Text', 'false'],
      ['Images', 'false'],
      ['Audio', 'false'],
      ['Video', 'false'],
      ['Files', 'false']
    ]
  )
  // The one image lies outside the loaded page, so no loaded row could show it.
  assert.equal(page.row(4000), undefined)
  const input = page.input()
  input.value = 'shot'
  input.dispatch('input')
  await page.clock.advance(250)
  await flush()
  await page.press(filters, 'Images')
  assert.deepEqual(page.asked.at(-1), {query: 'shot', kind: 'image', before: null, limit: 50})
  assert.deepEqual(page.keys(), [idOf(4000)])
  assert.equal(page.button(filters, 'Images').getAttribute('aria-pressed'), 'true')

  // The choice stays while the page is parked and comes back with it.
  page.made.park()
  page.made.update(page.state(), null)
  await flush()
  assert.deepEqual(page.asked.at(-1), {query: 'shot', kind: 'image', before: null, limit: 50})
  assert.equal(page.button(filters, 'Images').getAttribute('aria-pressed'), 'true')

  // All names no kind.
  await page.press(filters, 'All')
  assert.deepEqual(page.asked.at(-1), {query: 'shot', before: null, limit: 50})
})

test('the box of the rows has a height of its own, so a host of no set height, as in the app, shows them', async () => {
  const page = await mounted({clips: many(2)})
  assert.equal(page.one('clip-rows').style.height, '60vh')
})

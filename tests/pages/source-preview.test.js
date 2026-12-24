// Contract 5.15, part 4: the chip and the modal of a source, over plain values as the contract gives them. The
// client answers as chats.source and chats.artefact do, by range, and the viewers of today are recorded doubles.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {chip, openSource} from '../../web/source-preview.js'
import {FakeParser, fakeDocument, flush} from './dom.js'
import {page as htmlPage} from './html-page.js'

const TEXT_MOST = 64_000,
  BYTES_MOST = 262_144
const answer = (state, more = {}) => ({
  state,
  title: null,
  mime: '',
  name: null,
  length: 0,
  from: 0,
  to: 0,
  text: null,
  bytes: null,
  newest: null,
  ...more
})
// What the door gives for a text or for bytes: the range that was asked, up to its own limit.
const served = (content, head) => input => {
  const from = Math.min(input.from, content.length)
  const text = typeof content === 'string'
  const to = Math.min(input.to, from + (text ? TEXT_MOST : BYTES_MOST), content.length)
  const part = text
    ? {text: content.slice(from, to)}
    : {bytes: Buffer.from(content.subarray(from, to)).toString('base64url')}
  return answer('ok', {...head, length: content.length, from, to, ...part})
}
const cite = (id, more = {}) => ({
  id,
  kind: 'file',
  title: 'notes.txt',
  machine: 'machine_desk',
  revision: 3,
  sha: null,
  at: null,
  ...more
})
const bytes = size => Uint8Array.from({length: size}, (_, n) => n % 251)

// A page with a transcript and the dialog of the shell beside it. replies: what the door answers for an id.
function world(replies = {}) {
  const document = fakeDocument()
  const page = document.createElement('main')
  const scroller = document.createElement('div')
  const field = document.createElement('textarea')
  scroller.append(field)
  page.append(scroller)
  const layer = document.createElement('dialog')
  document.body.append(page, layer)
  const scrolls = []
  Object.assign(document.defaultView, {scrollX: 0, scrollY: 40, scrollTo: (x, y) => scrolls.push([x, y])})
  const asked = [],
    players = [],
    tables = [],
    rich = [],
    pdf = {pages: [], options: null}
  let modals = 0
  const client = {
    async call(entry, input) {
      asked.push({entry, ...input})
      const reply = replies[input.id]
      const given =
        typeof reply === 'function' ? reply(input, asked.filter(call => call.id === input.id).length) : reply
      if (given instanceof Error) throw given
      return given
    }
  }
  const shell = {
    modal(node) {
      modals++
      layer.append(node)
      layer.open = true
      return () => {
        if (layer.open) layer.close()
      }
    }
  }
  const parts = {
    DOMParser: FakeParser,
    clock: {sleep: () => new Promise(() => {})},
    player: async () => given => {
      const player = {given, seeks: [], element: document.createElement('div'), disposed: false}
      player.seek = seconds => player.seeks.push(seconds)
      player.dispose = () => (player.disposed = true)
      players.push(player)
      return player
    },
    table: async () => (pre, name, text) => {
      tables.push({pre, name, text})
      return () => {}
    },
    rich: async () => (host, text) => {
      rich.push(text)
      host.textContent = `formatted: ${text}`
    },
    pdf: async () => ({
      GlobalWorkerOptions: {},
      AnnotationMode: {DISABLE: 0},
      getDocument(options) {
        pdf.options = options
        const file = {
          numPages: 9,
          async getPage(number) {
            pdf.pages.push(number)
            return {
              getViewport: ({scale}) => ({width: 600 * scale, height: 800 * scale}),
              render: () => ({promise: Promise.resolve(), cancel() {}})
            }
          }
        }
        return {promise: Promise.resolve(file), destroy: async () => {}}
      }
    })
  }
  const open = async (source, more = {}) => {
    const close = openSource(source, {client, shell, chat: 'chat_a', turn: 'run_1', returnTo: field, parts, ...more})
    await flush()
    return close
  }
  const root = () => layer.childNodes.at(-1)
  const find = selector => root().querySelectorAll(selector)
  const press = word =>
    root()
      .querySelectorAll('button')
      .find(one => one.textContent === word)
      .click()
  const status = () => root().querySelector('.luma-source-status').textContent
  return {
    document,
    page,
    scroller,
    field,
    layer,
    scrolls,
    asked,
    players,
    tables,
    rich,
    pdf,
    open,
    root,
    find,
    press,
    status,
    modals: () => modals
  }
}

test('one mixed fixture: text, Markdown, HTML, audio, video, an image, a PDF, a table and an unknown type. Each opens in its own viewer at the line, time or page. The unknown one says Preview unavailable for this file type', async () => {
  const sound = bytes(500),
    film = bytes(700),
    picture = bytes(300),
    paper = bytes(300_000),
    archive = bytes(400_000)
  const w = world({
    cite_text: served('one\ntwo\nthree\nfour', {title: 'notes.txt', name: 'notes.txt', mime: 'text/plain'}),
    cite_md: served('# Plan\n\nFly on Monday', {title: 'Trip plan', mime: 'text/markdown'}),
    cite_html: served(htmlPage, {title: 'page.html', name: 'page.html', mime: 'text/plain'}),
    art_audio: served(sound, {title: 'call.webm', name: 'call.webm', mime: 'audio/webm'}),
    art_video: served(film, {title: 'demo.mp4', name: 'demo.mp4', mime: 'video/mp4'}),
    art_image: served(picture, {title: 'chart.png', name: 'chart.png', mime: 'image/png'}),
    art_pdf: served(paper, {title: 'paper.pdf', name: 'paper.pdf', mime: 'application/pdf'}),
    cite_table: served('name,count\napples,3\n', {title: 'data.csv', name: 'data.csv', mime: 'text/csv'}),
    art_zip: served(archive, {title: 'all.zip', name: 'all.zip', mime: 'application/zip'})
  })
  const file = (id, name, more) => ({
    kind: 'artefact',
    id,
    name,
    mime: null,
    bytes: 1,
    sha: 'a',
    machine: 'm',
    state: 'ready',
    reason: null,
    ...more
  })

  await w.open(cite('cite_text', {at: {lines: [2, 3]}}))
  assert.deepEqual(
    w.find('mark').map(line => [line.dataset.line, line.textContent]),
    [
      ['2', 'two\n'],
      ['3', 'three\n']
    ]
  )
  assert.equal(w.root().querySelector('h2').textContent, 'notes.txt')

  await w.open(cite('cite_md', {kind: 'note', at: {lines: [3, 3]}}))
  assert.deepEqual(
    w.find('mark').map(line => line.textContent),
    ['Fly on Monday\n']
  )
  w.press('Formatted')
  await flush()
  assert.deepEqual(w.rich, ['# Plan\n\nFly on Monday'])

  await w.open(cite('cite_html'))
  assert.equal(w.find('h1')[0].textContent, 'Release  plan')
  assert.equal(w.find('script').length + w.find('form').length + w.find('img').length + w.find('a').length, 0)
  assert.ok(!w.root().textContent.includes('evil.example'))
  assert.ok(w.find('.luma-source-plain')[0].textContent.includes('- one\n- two'))

  await w.open({...file('art_audio', 'call.webm'), at: {time: [12, 20]}})
  await w.open({...file('art_video', 'demo.mp4'), at: {time: [3, 4]}})
  assert.deepEqual(
    w.players.map(player => [player.given.kind, player.given.source.size, player.given.source.type, player.seeks]),
    [
      ['audio', 500, 'audio/webm', [12]],
      ['video', 700, 'video/mp4', [3]]
    ]
  )
  assert.ok(w.root().contains(w.players[1].element))

  await w.open(file('art_image', 'chart.png'))
  const [image] = w.find('img')
  assert.ok(image.src.startsWith('blob:'))
  assert.equal(image.alt, 'chart.png')

  const before = w.asked.length
  await w.open({...file('art_pdf', 'paper.pdf'), at: {page: 3}})
  assert.deepEqual(
    w.asked.slice(before).map(call => [call.entry, call.from]),
    [
      ['chats.artefact', 0],
      ['chats.artefact', BYTES_MOST]
    ]
  )
  assert.deepEqual(w.pdf.pages, [3])
  assert.equal(w.pdf.options.data.length, 300_000)
  assert.equal(w.pdf.options.isEvalSupported, false)
  assert.equal(w.pdf.options.enableXfa, false)
  assert.equal(w.find('canvas')[0].getAttribute('aria-label'), 'Page 3 of 9')

  await w.open(cite('cite_table'))
  assert.deepEqual(
    w.tables.map(table => [table.name, table.text, table.pre.tag]),
    [['data.csv', 'name,count\napples,3\n', 'pre']]
  )

  const asks = w.asked.length
  await w.open(file('art_zip', 'all.zip'))
  assert.equal(w.root().querySelector('.luma-source-none').textContent, 'Preview unavailable for this file type')
  assert.equal(w.root().querySelector('h2').textContent, 'all.zip')
  // An unknown type is no error, and its bytes are not read to the end.
  assert.equal(w.asked.length, asks + 1)
  assert.equal(w.status(), '')
  assert.equal(w.modals(), 9)
})

test('two files of one name each open their own. A path that only the text holds gets no chip and asks nothing', async () => {
  const w = world({
    cite_a: served('the first', {title: 'report.md', mime: 'text/markdown'}),
    cite_b: served('the second', {title: 'report.md', mime: 'text/markdown'})
  })
  const pressed = []
  const preview = (citation, from) => pressed.push([citation.id, from])
  const chips = ['cite_a', 'cite_b'].map((id, index) =>
    chip(cite(id, {title: 'report.md'}), {preview, number: index + 1, document: w.document})
  )
  assert.deepEqual(
    chips.map(one => [one.textContent, one.getAttribute('aria-label')]),
    [
      ['1', 'Source 1: report.md'],
      ['2', 'Source 2: report.md']
    ]
  )
  for (const one of chips) one.click()
  assert.deepEqual(pressed, [
    ['cite_a', chips[0]],
    ['cite_b', chips[1]]
  ])
  await w.open(cite('cite_a', {title: 'report.md', at: {lines: [1, 1]}}))
  assert.ok(w.root().textContent.includes('the first'))
  await w.open(cite('cite_b', {title: 'report.md', at: {lines: [1, 1]}}))
  assert.ok(w.root().textContent.includes('the second'))
  assert.deepEqual(
    w.asked.map(call => [call.entry, call.chat, call.turn, call.id]),
    [
      ['chats.source', 'chat_a', 'run_1', 'cite_a'],
      ['chats.source', 'chat_a', 'run_1', 'cite_b']
    ]
  )

  // A path is text. Without the id of a citation there is nothing to press and nothing to read.
  const modals = w.modals()
  for (const written of [
    '/Users/someone/report.md',
    {kind: 'file', title: '/Users/someone/report.md'},
    {id: 'x', kind: 'path'},
    null
  ]) {
    assert.equal(chip(written, {preview, document: w.document}), null)
    await w.open(written)
  }
  assert.equal(w.asked.length, 2)
  assert.equal(w.modals(), modals)
  // Where a title is a whole path, the chip names the file alone.
  const named = chip(cite('cite_a', {title: '/Users/someone/report.md'}), {preview, document: w.document})
  assert.equal(named.textContent, 'report.md')
})

test('offline, changed and revoked are named and show no old text as current. An item of another account shows no title', async () => {
  const long = 'old words '.repeat(10_000)
  const later = state => (input, nth) =>
    nth === 1 ? served(long, {title: 'notes.txt', mime: 'text/plain'})(input) : answer(state)
  const w = world({
    cite_off: answer('offline', {title: 'far.txt', name: 'far.txt', mime: 'text/plain'}),
    cite_changed: answer('changed', {title: 'notes.txt', mime: 'text/plain', newest: 5}),
    cite_revoked: answer('revoked'),
    cite_other: answer('not_found'),
    cite_later_changed: later('changed'),
    cite_older: served('as it was read', {title: 'notes.txt', mime: 'text/plain', newest: 7})
  })
  await w.open(cite('cite_off'))
  assert.equal(w.status(), 'The machine that has this source is offline.')
  await w.open(cite('cite_changed'))
  assert.match(w.status(), /changed since it was read/)
  await w.open(cite('cite_revoked'))
  assert.equal(w.status(), 'Access to this source was revoked.')
  for (const node of w.layer.childNodes) assert.equal(node.querySelector('.luma-source-stage').textContent, '')

  // Text that was read stays only until the source is known to have changed.
  await w.open(cite('cite_later_changed'))
  assert.ok(w.root().textContent.includes('old words'))
  w.press('Load more')
  await flush()
  assert.ok(!w.root().textContent.includes('old words'))
  assert.match(w.status(), /changed since it was read/)

  // An earlier version that can still be read is named as that.
  await w.open(cite('cite_older'))
  assert.ok(w.root().textContent.includes('as it was read'))
  assert.match(w.status(), /This is the version that was read\. The item has changed since\./)

  await w.open(cite('cite_other', {title: 'Private plan'}))
  assert.equal(w.root().querySelector('h2').textContent, 'This item is not available')
  assert.ok(!w.root().textContent.includes('Private plan'))
  assert.ok(!w.root().getAttribute('aria-label').includes('Private plan'))
})

test('the page behind does not move by a pixel. Escape and the button close, and focus, caret and scroll are back. More is read by range', async () => {
  const long = 'x'.repeat(150_000)
  const w = world({cite_long: served(long, {title: 'long.txt', mime: 'text/plain'})})
  const carets = []
  Object.assign(w.field, {selectionStart: 3, selectionEnd: 5, setSelectionRange: (from, to) => carets.push([from, to])})
  w.scroller.scrollTop = 120
  const behind = () => JSON.stringify(w.page.all().map(node => [node.tag, node.className, node.textContent]))
  const was = behind()

  const ways = [
    () => w.root().dispatch('keydown', {key: 'Escape'}),
    () => w.press('Close'),
    // The shell closes its dialog by a way of its own.
    () => w.layer.close()
  ]
  for (const [index, way] of ways.entries()) {
    await w.open(cite('cite_long', {at: {range: [70_000, null]}}))
    assert.equal(behind(), was)
    assert.equal(w.layer.open, true)
    assert.equal(w.document.activeElement.getAttribute('aria-label'), 'Close source')
    assert.equal(w.find('.loading-shell').length, 0)
    w.scroller.scrollTop = 0
    way()
    assert.equal(w.layer.open, false)
    assert.equal(w.layer.childNodes.length, 0)
    assert.equal(w.document.activeElement, w.field)
    assert.equal(w.scroller.scrollTop, 120)
    assert.deepEqual(carets, Array(index + 1).fill([3, 5]))
    assert.deepEqual(w.scrolls, Array(index + 1).fill([0, 40]))
    assert.equal(behind(), was)
  }

  // From the cited place on, one range at a time: by the button, and as the reader comes to the end.
  w.asked.length = 0
  await w.open(cite('cite_long', {at: {range: [20_000, null]}}))
  assert.equal(w.status(), '64,000 of 150,000 characters are shown. 86,000 are not loaded.')
  w.press('Load more')
  await flush()
  const box = w.root().querySelector('.luma-source-text')
  Object.assign(box, {scrollTop: 900, clientHeight: 100, scrollHeight: 1000})
  box.dispatch('scroll')
  await flush()
  assert.deepEqual(
    w.asked.map(call => [call.from, call.to]),
    [
      [20_000, 20_000 + BYTES_MOST],
      [84_000, 84_000 + BYTES_MOST],
      [148_000, 148_000 + BYTES_MOST]
    ]
  )
  assert.equal(box.textContent.replaceAll(/\s/g, '').length, 130_000)
  assert.equal(w.status(), '130,000 of 150,000 characters are shown. 20,000 are not loaded.')
  assert.equal(
    w
      .root()
      .querySelectorAll('button')
      .find(one => one.textContent === 'Load more').hidden,
    true
  )
})

test('one skeleton stands while the source is read, and a read that fails offers Try again', async () => {
  let held
  const w = world({
    cite_slow: () => new Promise(done => (held = done)),
    cite_fail: (input, nth) =>
      nth === 1
        ? Object.assign(new Error('lost'), {code: 'unreachable'})
        : served('here now', {mime: 'text/plain'})(input)
  })
  await w.open(cite('cite_slow'))
  assert.equal(w.find('.loading-shell').length, 1)
  assert.equal(w.find('.loading-shell')[0].getAttribute('aria-label'), 'Loading source')
  held(served('came', {mime: 'text/plain'})({from: 0, to: 10}))
  await flush()
  assert.equal(w.find('.loading-shell').length, 0)
  assert.ok(w.root().textContent.includes('came'))

  await w.open(cite('cite_fail'))
  assert.ok(w.root().textContent.includes('Luma could not read this source.'))
  w.press('Try again')
  await flush()
  assert.ok(w.root().textContent.includes('here now'))
  assert.ok(!w.root().textContent.includes('could not read'))
})

test('Download reads a file to its end and saves it under its name alone, and saves nothing of one that went', async () => {
  const content = bytes(BYTES_MOST * 2 + 5)
  const saved = []
  const card = {id: 'file_1', kind: 'artefact', state: 'ready', name: 'data.bin'}
  const head = {name: '../../data.bin', mime: 'application/octet-stream'}
  const {open, layer} = world({
    file_1: served(content, head),
    file_2: (input, times) => (times > 1 ? answer('not_found') : served(content, head)(input))
  })
  const create = URL.createObjectURL
  URL.createObjectURL = blob => {
    saved.push(blob)
    return 'blob:file'
  }
  try {
    const press = async id => {
      const close = await open({...card, id})
      layer
        .querySelectorAll('button')
        .find(made => made.textContent === 'Download')
        .click()
      for (let turn = 0; turn < 5; turn++) await flush()
      return close
    }
    ;(await press('file_1'))()
    assert.equal(saved.length, 1)
    assert.deepEqual(new Uint8Array(await saved[0].arrayBuffer()), content)

    await press('file_2')
    assert.equal(saved.length, 1)
    assert.equal(layer.querySelector('.luma-source-said').textContent, 'This item is not available')
  } finally {
    URL.createObjectURL = create
  }
})

test('Ask Luma on a file closes the viewer and hands over the name of the file alone', async () => {
  const {open, layer} = world({
    file_1: served('one,two', {name: '/tmp/reports/plan.csv', mime: 'text/csv'})
  })
  const names = []
  await open({id: 'file_1', kind: 'artefact', state: 'ready', name: 'plan.csv'}, {mention: name => names.push(name)})
  layer
    .querySelectorAll('button')
    .find(made => made.textContent === 'Ask Luma')
    .click()
  assert.deepEqual(names, ['plan.csv'])
  assert.equal(layer.open, false)
})

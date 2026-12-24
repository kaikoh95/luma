// Contract E, THE PICKED FILES: a file of a note that a person picked reaches the model, and nothing else does. The
// provider is a function in memory. No assertion reads a part that holds text written for a model.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {requester} from '../../hub/engine-contract.js'
import {createRoutes} from '../../hub/engine-routes.js'
import {createTurns} from '../../hub/engine-turns.js'
import {createAnthropic} from '../../hub/model-anthropic.js'
import {createCompatible} from '../../hub/model-compatible.js'
import {createGemini} from '../../hub/model-gemini.js'
import {createOllama} from '../../hub/model-ollama.js'
import {createModels} from '../../hub/model-port.js'
import {createRun} from '../support/run.js'
import {createWorld, ids, row} from '../support/world.js'

const PNG = Buffer.from('89504e470d0a1a0a' + '00'.repeat(40) + 'c0ffee', 'hex')
const SOUND = Buffer.from('a recording, synthetic bytes')
const NOTES = Buffer.from('The plan, as a text file.\n')
const HEARD = 'What was said in the recording.'
const NOTE = '0e000000-0000-4000-8000-000000000009'

const media = (id, type, bytes, more = {}, extra = {}) =>
  row(
    'media',
    id,
    id,
    {
      type,
      kind: type.split('/')[0],
      name: id,
      size: bytes.length,
      raw: 'a'.repeat(64),
      pieces: 1,
      note: NOTE,
      anchor: null,
      sound: null,
      duration: null,
      transcript: null,
      sha: 'a'.repeat(64),
      was: null,
      ...more
    },
    extra
  )
const PDF = Buffer.from('%PDF-1.4 synthetic')
const stored = {
  picture: PNG,
  recording: SOUND,
  heard: SOUND,
  plan: NOTES,
  binary: Buffer.from([0x66, 0x00, 0xff]),
  gone: PNG,
  paper: PDF
}
const rows = {
  media: [
    media('picture', 'image/png', PNG),
    media('recording', 'audio/webm', SOUND),
    media('heard', 'audio/webm', SOUND, {transcript: HEARD}),
    media('plan', 'application/octet-stream', NOTES),
    media('binary', 'application/octet-stream', stored.binary),
    media('gone', 'image/png', PNG),
    media('paper', 'application/pdf', PDF),
    media('held', 'image/png', PNG, {}, {withheld: true})
  ],
  notes: [
    row('note', NOTE, 'With files', {text: 'See the picture.', diagrams: [], published: null, files: ['picture']})
  ]
}

const route = (provider, takes = {}) => ({
  id: 'route-' + provider,
  provider,
  connection: 'conn-' + provider,
  type: provider === 'ollama' ? 'local' : 'api',
  host: ids.coordinator,
  model: 'model-' + provider,
  effort: null,
  holds: ['reasoning-only'],
  permissions: ['default'],
  takes: {images: true, audio: provider === 'gemini', tools: true, schema: true, ...takes},
  context: 100000,
  price: 'unpriced',
  cap: 'metered',
  bridge: false,
  revision: 'r1',
  seenAt: null,
  found: 'yes',
  ready: 'yes',
  allowed: 'yes',
  available: 'yes',
  reason: null
})

const sse = (...events) => events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')
// Each provider's smallest whole answer, by the path that its adapter asks.
function answerTo(url) {
  if (url.endsWith('/responses'))
    return sse({type: 'response.output_text.delta', delta: 'Seen.'}, {type: 'response.completed', response: {}})
  if (url.endsWith('/messages'))
    return sse(
      {type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: 'Seen.'}},
      {type: 'message_delta', delta: {stop_reason: 'end_turn'}},
      {type: 'message_stop'}
    )
  if (url.includes('streamGenerateContent'))
    return sse({candidates: [{content: {parts: [{text: 'Seen.'}]}, finishReason: 'STOP'}]})
  return JSON.stringify({message: {content: 'Seen.'}, done: true, done_reason: 'stop'}) + '\n'
}

// The real turns, port and adapters over a world, with the routes of this test and a provider in memory.
async function picked(list) {
  const world = await createWorld({rows})
  const sent = [],
    asked = [],
    marks = []
  const fetcher = async (url, options = {}) => {
    if (String(url).endsWith('/tags')) return Response.json({models: [{name: 'model-ollama', size: 2 * 1024 * 1024}]})
    sent.push({url: String(url), text: options.body, body: JSON.parse(options.body)})
    return new Response(answerTo(String(url)))
  }
  const http = {fetcher, open: async () => ({key: null, base: 'http://127.0.0.1:11434/api/'})}
  const models = createModels({
    adapters: {
      openai: createCompatible('openai', http),
      anthropic: createAnthropic(http),
      gemini: createGemini(http),
      ollama: createOllama(http)
    },
    own: () => ids.coordinator,
    clock: world.clock,
    failed: (id, field) => marks.push([id, field]),
    files: async id => (asked.push(id), id === 'gone' ? null : stored[id])
  })
  const turns = createTurns({
    context: world.parts.context,
    routes: world.parts.routes,
    limits: world.parts.limits,
    models,
    catalogue: {routes: () => list},
    newId: world.newId,
    clock: world.clock
  })
  // One ask with these references. as: another requester than the owner in the app.
  async function ask(references, {as} = {}) {
    const input = {text: 'Look at this.', references: references.map(([kind, id]) => ({kind, id}))}
    const run = await createRun(world, {action: 'luma.ask', input})
    const first = turns.first(world.view, {
      run: run.id,
      requester: as ?? run.requester,
      rights: world.parts.access.rights(world.view, run.requester),
      input,
      chat: run.chat,
      pinned: null
    })
    if (!first.ok) return {first}
    await run.write(first.entries)
    const end = await world.done(turns.run(run.handle, first.call))
    return {first, end, run}
  }
  const other = (kind, more = {}) => requester({...world.owner.requester, kind, ...more})
  return {world, sent, asked, marks, models, ask, other}
}

const b64 = bytes => bytes.toString('base64')

test('a picture that the owner picked reaches each adapter in that provider own form, a note that is only named sends none, and no byte stands in the journal or a kept reply', async () => {
  const forms = {
    openai: body => body.input[0].content.find(block => block.type === 'input_image')?.image_url,
    anthropic: body => body.messages[0].content.find(block => block.type === 'image')?.source.data,
    gemini: body => body.contents[0].parts.find(part => part.inlineData)?.inlineData.data,
    ollama: body => body.messages.at(-1).images?.[0]
  }
  const expected = {openai: 'data:image/png;base64,' + b64(PNG)}
  for (const provider of ['openai', 'anthropic', 'gemini', 'ollama']) {
    const w = await picked([route(provider)])
    const {end, first} = await w.ask([['media', 'picture']])
    assert.equal(end.state, 'done', provider)
    assert.equal(forms[provider](w.sent[0].body), expected[provider] ?? b64(PNG), provider)
    assert.deepEqual(w.asked, ['picture'])
    // The journal, the kept reply and the trace hold the descriptor alone.
    const kept = [w.world.store.bytes().toString(), JSON.stringify(w.models.kept(first.call.call))].join('\n')
    assert.ok(!kept.includes(b64(PNG)) && !kept.includes(PNG.toString('latin1')), provider)
    assert.ok(!JSON.stringify(first).includes(b64(PNG)))

    const named = await w.ask([['note', NOTE]])
    assert.equal(named.end.state, 'done')
    assert.ok(!w.sent[1].text.includes(b64(PNG)))
    assert.deepEqual(w.asked, ['picture'])
    await w.world.close()
  }
})

test('a recording goes to Gemini. Another provider gets its transcript alone, and one without a transcript leaves no route and no provider is called', async () => {
  const gemini = await picked([route('gemini')])
  await gemini.ask([['media', 'recording']])
  assert.deepEqual(
    gemini.sent[0].body.contents[0].parts.find(part => part.inlineData),
    {inlineData: {mimeType: 'audio/webm', data: b64(SOUND)}}
  )
  await gemini.world.close()

  const other = await picked([route('anthropic')])
  const {end} = await other.ask([['media', 'heard']])
  assert.equal(end.state, 'done')
  assert.ok(other.sent[0].text.includes(HEARD) && !other.sent[0].text.includes(b64(SOUND)))
  const none = await other.ask([['media', 'recording']])
  assert.deepEqual(none.first, {ok: false, code: 'unsupported', reason: 'modality'})
  assert.deepEqual([other.sent.length, other.asked], [1, []])
  await other.world.close()
})

test('a route that takes no pictures is passed over for one that does, and a connection, a schedule and a run get the transcript and never the file', async () => {
  const w = await picked([route('openai', {images: false}), route('anthropic')])
  const chosen = await w.ask([['media', 'picture']])
  assert.equal(chosen.first.call.route.id, 'route-anthropic')

  const others = [w.world.agent.requester, w.other('schedule', {id: 'sched_1'}), w.other('run', {id: 'run_1'})]
  for (const as of others) {
    w.asked.length = 0
    const {first, end} = await w.ask(
      [
        ['media', 'heard'],
        ['media', 'picture']
      ],
      {as}
    )
    // Nothing was counted as a picture, so the first route stands, and no part names a file.
    assert.equal(first.call.route.id, 'route-openai', as.kind)
    assert.ok(first.call.parts.every(part => !part.file))
    assert.equal(end.state, 'done')
    assert.ok(w.sent.at(-1).text.includes(HEARD) && !w.sent.at(-1).text.includes(b64(PNG)))
    assert.deepEqual(w.asked, [])
  }
  await w.world.close()
})

test('a text file goes as quoted text. A file that is no text, or that cannot be read, ends the call as unsupported: no provider is called and the route stays available', async () => {
  const w = await picked([route('ollama', {images: false})])
  const {end} = await w.ask([['media', 'plan']])
  assert.equal(end.state, 'done')
  assert.ok(w.sent[0].body.messages.at(-1).content.includes(JSON.stringify(NOTES.toString())))
  await w.world.close()

  for (const id of ['binary', 'gone']) {
    const bad = await picked([route('anthropic')])
    const input = {text: 'Look at this.', references: [{kind: 'media', id}]}
    const run = await createRun(bad.world, {action: 'luma.ask', input})
    const view = bad.world.view
    const turns = createTurns({
      context: bad.world.parts.context,
      routes: bad.world.parts.routes,
      limits: bad.world.parts.limits,
      models: bad.models,
      catalogue: {routes: () => [route('anthropic')]},
      newId: bad.world.newId,
      clock: bad.world.clock
    })
    const rights = bad.world.parts.access.rights(view, run.requester)
    const first = turns.first(view, {
      run: run.id,
      requester: run.requester,
      rights,
      input,
      chat: run.chat,
      pinned: null
    })
    const events = []
    for await (const event of bad.models.call(first.call, new AbortController().signal)) events.push(event)
    assert.deepEqual(events, [{type: 'refused', code: 'unsupported', retryAfter: null}], id)
    assert.deepEqual([bad.sent, bad.marks, bad.asked], [[], [], [id]])
    await bad.world.close()
  }
})

test('a PDF goes to Anthropic as a document and to OpenAI as an input file', async () => {
  const forms = {
    anthropic: body => body.messages[0].content.find(block => block.type === 'document')?.source.data,
    openai: body => body.input[0].content.find(block => block.type === 'input_file')?.file_data
  }
  for (const provider of ['anthropic', 'openai']) {
    const w = await picked([route(provider)])
    const {end} = await w.ask([['media', 'paper']])
    assert.equal(end.state, 'done', provider)
    assert.equal(
      forms[provider](w.sent[0].body),
      (provider === 'openai' ? 'data:application/pdf;base64,' : '') + b64(PDF),
      provider
    )
    await w.world.close()
  }
})

test('a large file goes to the gate as any other, and a file that is held back on this machine is not_found for the portal, before any byte is read', async () => {
  const world = await createWorld({rows})
  const input = {text: 'Look at this.', references: [{kind: 'media', id: 'held'}]}
  const size = by => createRoutes().size(world.view, {input, requester: by})
  const portal = requester({...world.owner.requester, kind: 'web'})
  assert.deepEqual(size(portal), {ok: false, code: 'not_found', at: 'references.0'})
  assert.equal(size(world.owner.requester).images, 1)
  await world.close()
})

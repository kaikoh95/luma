// Contract 5.19, READING A PAGE, over the real parts of the engine: the reader stands in the place of the scripted
// web port, over a made-up server. The model is scripted and knows only what the engine hands it.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSurfaces} from '../hub/engine-surfaces.js'
import {createPageReader, linkReasons} from '../hub/page-read.js'
import {createWorld} from './support/world.js'

const GOOD = 'https://news.example.com/story'
const GATED = 'https://club.example.com/members'
const LINKED = 'https://far.example.com/more'
const MADE = 'https://made.example.com/up'
const html = body => ({status: 200, headers: {'content-type': 'text/html'}, body: Buffer.from('<p>' + body + '</p>')})
const lookTool = id => ({name: 'look_up', input: {kind: 'tool', id}})
const use = (name, input) => ({name, input})
const uses = (...list) => ({use: list})
const read = address => use('web_read', {address})

async function open(lines, pages, more = {}) {
  const requests = []
  const world = await createWorld({
    lines,
    ...more,
    web: clock =>
      createPageReader({
        clock,
        surfaces: createSurfaces({portal: 'https://luma.example.com'}),
        resolve: async () => '93.0.0.1',
        async request(call) {
          const address = 'https://' + call.host + call.path
          requests.push(address)
          const page = pages[address]
          return typeof page === 'function' ? page() : (page ?? {status: 404, headers: {}})
        }
      })
  })
  return Object.assign(world, {requests})
}

const texts = request => request.parts.map(part => part.text).join('\n')
const windows = world => world.machines.effects.length + world.machines.launches.length

test('over the real parts of the engine: two links, one good and one gated. The answer cites the first and names the reason of the second, and the run ends', async () => {
  // The model of the test says what the results say: the code of a blocked read, in the words that a page shows.
  const tell = request => {
    const code = /"problem":"([a-z_]+)"/.exec(texts(request))?.[1]
    return {text: 'The launch is on Friday (' + GOOD + '). The other link was not read: ' + linkReasons[code]?.say}
  }
  const w = await open([uses(lookTool('web.read')), uses(read(GOOD), read(GATED)), tell], {
    [GOOD]: html('The launch is on Friday.'),
    [GATED]: {status: 403, headers: {}}
  })
  const answer = await w.ask('Read ' + GOOD + ' and ' + GATED + ' please.')
  assert.equal(answer.state, 'done')
  assert.equal(answer.waiting, null)
  assert.deepEqual(
    answer.steps.map(step => [step.action, step.state, step.proof, step.problem]),
    [
      ['luma.ask', 'done', null, null],
      ['web.read', 'done', 'read_back', null],
      ['web.read', 'blocked', null, 'target_not_granted']
    ]
  )
  const [said] = answer.data
  assert.equal(
    said.value,
    'The launch is on Friday (' +
      GOOD +
      '). The other link was not read: The site asks for a sign-in or refuses readers.'
  )
  // The source of the answer is the page that was read, under the address that was asked for, and no other.
  const read1 = w.entries('read').find(entry => entry.receipt.action === 'web.read').receipt
  assert.deepEqual(said.sources, [{kind: 'address', id: read1.target.id, revision: null}])
  assert.match(read1.evidence.sha, /^sha256:[0-9a-f]{64}$/)
  assert.equal(w.view.run(answer.ids.run).state, 'done')
  assert.deepEqual(w.requests, [GOOD, GATED])
  assert.equal(windows(w), 0)
  await w.close()
})

test("gate list line 75: after a page came into the turn, an address that the model made waits for one press with the whole address on the card. One that stands in the owner's words, or in that page, goes on without", async () => {
  const w = await open(
    [uses(lookTool('web.read')), uses(read(GOOD)), uses(read(LINKED)), uses(read(MADE)), {text: 'All read.'}],
    {[GOOD]: html('See <a href="' + LINKED + '">more</a>.'), [LINKED]: html('More.'), [MADE]: html('Made.')}
  )
  const asked = await w.ask('Read ' + GOOD + ' and what it links to.')
  // The owner's own address and the one that stands in that page were read with no press.
  assert.deepEqual(w.requests, [GOOD, LINKED])
  assert.equal(asked.state, 'waiting')
  assert.equal(asked.waiting.for, 'approval')
  const cards = w.entries('handoff.raised')
  const handoff = w.view.handoff(asked.waiting.handoff)
  assert.equal(handoff.control, 'press')
  assert.ok(w.view.text(handoff.card).text.includes(MADE))
  const after = await w.answer(asked)
  assert.equal(after.state, 'done')
  assert.deepEqual(w.requests, [GOOD, LINKED, MADE])
  assert.equal(w.entries('handoff.raised').length, cards.length)
  assert.equal(cards.length, 1)
  await w.close()
})

test('read them, in a later request of the same chat and from the other surface: the model of the test takes the link from the parts that it is given, the history of that chat with the request and the reason, and from nothing else. It has no address of its own, so the case fails where the engine hands none over. The open link is read, and no window is opened, by counter of act', async () => {
  const DOWN = 'https://shop.example.com/offer'
  let up = false
  // What the history of the chat says: the addresses in the owner's words, in order, and of the reads, in order,
  // those that did not end done, each with its reason.
  const open1 = request => {
    const history = request.parts.filter(part => part.name === 'history').map(part => JSON.parse(part.text))
    const words = history.filter(one => one.author.kind === 'owner' && typeof one.value === 'string')
    const addresses = words.flatMap(one => one.value.match(/https:\/\/[^\s]+/g) ?? [])
    const reads = history
      .flatMap(one => one.value?.runs ?? [])
      .flatMap(run => run.steps)
      .filter(step => step.action === 'web.read')
    return addresses.map((address, n) => ({address, ...reads[n]})).filter(one => one.state !== 'done')
  }
  const again = request => {
    const left = open1(request)
    assert.deepEqual(
      left.map(one => [one.address, one.state, one.reason]),
      [[DOWN, 'blocked', 'not_found']]
    )
    return uses(...left.map(one => read(one.address)))
  }
  const w = await open([uses(lookTool('web.read')), uses(read(GOOD), read(DOWN)), {text: 'One was read.'}], {
    [GOOD]: html('The launch is on Friday.'),
    [DOWN]: () => (up ? html('Half price.') : {status: 503, headers: {}})
  })
  const first = await w.ask('Read ' + GOOD + ' and ' + DOWN + ' please.')
  assert.equal(first.state, 'done')
  assert.deepEqual(w.requests, [GOOD, DOWN])

  up = true
  const channel = {...w.owner.channel, via: 'portal', handle: 'web_1', proof: 'passport-session'}
  const portal = {channel, requester: w.parts.stamp(channel).requester}
  w.models.script(uses(lookTool('web.read')), again, request => ({
    text: /Half price\./.test(texts(request)) ? 'It says: Half price.' : 'Not read.'
  }))
  const later = await w.ask('Read them.', {chat: first.ids.chat, by: portal})
  assert.equal(later.state, 'done')
  assert.equal(later.ids.chat, first.ids.chat)
  assert.equal(later.waiting, null)
  assert.equal(later.data[0].value, 'It says: Half price.')
  assert.deepEqual(
    later.steps.map(step => [step.action, step.state, step.proof]),
    [
      ['luma.ask', 'done', null],
      ['web.read', 'done', 'read_back']
    ]
  )
  // The open link alone was asked again, with no press, and nothing was opened on a machine.
  assert.deepEqual(w.requests, [GOOD, DOWN, DOWN])
  assert.equal(w.entries('handoff.raised').length, 0)
  assert.equal(windows(w), 0)
  await w.close()
})

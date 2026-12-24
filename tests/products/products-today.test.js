import {test} from 'node:test'
import assert from 'node:assert/strict'
import {todayKind} from '../../hub/products-today.js'
import {clock} from '../support/clock.js'
import {registry} from '../support/gate.js'

const owner = {kind: 'coordinator'}
const own = {
  id: 'skill-own',
  kind: 'skill',
  name: 'Tidy',
  via: 'Luma',
  detail: 'Sort by date.',
  origin: 'custom',
  enabled: true
}
const off = {...own, id: 'skill-off', name: 'Old', enabled: false}
const found = {id: 'installed-1', kind: 'skill', name: 'Review', via: 'Codex'}
const quiet = {id: 'installed-2', kind: 'skill', name: 'Quiet', via: 'Codex'}
const view = {
  text: id =>
    id === 'text_choices'
      ? {text: JSON.stringify({settings: {'providers.shown': {custom: [own, off], enabled: ['installed-1']}}})}
      : null
}
const kind = todayKind({clock: clock({at: 1000}), installed: () => [found, quiet]})
const read = (action, input, requester = owner) => kind.read(view, {action, input, requester})

test('luma.navigate gives one link to a page that the row names, and opens nothing', () => {
  const row = registry.action('luma.navigate')
  assert.equal(registry.validate(row, {page: 'elsewhere'}).ok, false)
  assert.equal(registry.validate(row, {page: 'notes'}).ok, true)
  const {data} = read('luma.navigate', {page: 'notes'})
  assert.deepEqual(
    data.map(item => [item.kind, item.author.kind, item.value, item.source]),
    [['open', 'luma', {page: 'notes', title: 'Notes'}, null]]
  )
})

test('skills.use lists what is switched on, and gives the owner’s text of a Luma skill alone', () => {
  assert.deepEqual(
    read('skills.use', {}).data.map(item => [item.author.kind, item.value]),
    [
      ['owner', {id: 'skill-own', kind: 'skill', name: 'Tidy', via: 'Luma'}],
      ['external', {id: 'installed-1', kind: 'skill', name: 'Review', via: 'Codex'}]
    ]
  )
  assert.equal(read('skills.use', {skill: 'skill-own'}).data[0].value.guidance, 'Sort by date.')
  assert.equal(read('skills.use', {skill: 'installed-1'}).data[0].value.guidance, null)
})

test('a skill that is off or gone is not found, and stored instructions go to the owner’s own turns alone', () => {
  assert.equal(read('skills.use', {skill: 'skill-off'}).code, 'not_found')
  assert.equal(read('skills.use', {skill: 'installed-2'}).code, 'not_found')
  for (const requester of ['schedule', 'connection', 'device', 'run'])
    assert.equal(read('skills.use', {skill: 'skill-own'}, {kind: requester}).code, 'unsupported', requester)
})

test('a draft of a schedule stands for the owner’s own turn alone, and another program’s skill gives its text', () => {
  const draft = (requester, more = {}) =>
    kind.read(view, {action: 'luma.navigate', input: {page: 'schedules', draft: 'Sum up mail'}, requester, ...more})
      .data[0].value.draft
  assert.equal(draft(owner), 'Sum up mail')
  assert.equal(draft(owner, {review: true}), undefined)
  assert.equal(draft({kind: 'connection'}), undefined)

  const handed = read('skills.use', {skill: 'installed-1', request: 'Check the build'}).data[0].value.handOver
  assert.ok(handed.includes('Check the build'))
  assert.equal(read('skills.use', {skill: 'skill-own', request: 'x'}).data[0].value.handOver, undefined)
})

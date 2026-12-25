import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {load, scoped, stepChoice, chosenMode} from '../../web/provider-settings.js'
import {clock as scripted} from '../support/clock.js'
import {fakeDocument, flush} from './dom.js'

// Plain data in the form of providers.list (Contract 5.10).
const provider = (name, label, type, more = {}) => ({
  provider: name,
  label,
  type,
  state: {found: 'yes', ready: 'yes', allowed: 'yes', available: 'yes'},
  reason: null,
  seenAt: 0,
  expires: 0,
  models: 2,
  holds: type === 'cli' ? ['reasoning-only', 'machine-run'] : ['reasoning-only'],
  modes: [],
  efforts: [],
  to: 'to_' + name,
  program: null,
  ...more
})
const machine = (id, name, providers) => ({
  id,
  name,
  platform: 'macos',
  online: true,
  hosts: true,
  shared: false,
  seenAt: 0,
  providers
})
const pin = (machine, provider, more = {}) => ({machine, provider, model: null, effort: null, mode: null, ...more})
const choice = (name, value = null, more = {}) => ({
  name,
  pin: value,
  level: value ? 'saved' : null,
  explained: value ? {available: true, reason: null, route: null} : null,
  ...more
})
const listed = (more = {}) => ({
  on: true,
  own: 'm1',
  machines: [
    machine('m1', 'Desk Mac', [
      provider('ollama', 'Ollama', 'local'),
      provider('claude', 'Claude Code', 'cli', {modes: ['default', 'plan', 'brandNew'], efforts: ['low', 'high']}),
      provider('openai', 'OpenAI', 'api', {
        state: {found: 'yes', ready: 'yes', allowed: 'no', available: 'yes'}
      })
    ]),
    machine('m2', 'Studio Mac', [
      provider('codex', 'Codex', 'cli', {modes: ['default', 'automatic', 'read-only', 'workspace-write']}),
      provider('lmstudio', 'LM Studio', 'local', {
        holds: [],
        state: {found: 'yes', ready: 'no', allowed: 'no', available: 'no'},
        reason: 'LM Studio is not running.'
      })
    ])
  ],
  choices: [choice('route.role.reasoning-only'), choice('route.role.machine-run')],
  features: [{feature: 'chat', action: 'luma.ask', label: 'Chat'}],
  shown: null,
  detected: [],
  connections: [{provider: 'openai', label: 'OpenAI', model: 'gpt', hasKey: true}],
  canConnect: true,
  ...more
})

const item = (model, more = {}) => ({
  route: 'route_' + model,
  model,
  label: model,
  efforts: [],
  takes: {},
  context: 4096,
  price: 'unpriced',
  available: true,
  reason: null,
  ...more
})

// The page in a document, over a client that records what it is asked.
async function page({data = listed(), surface = 'app', refuse = null, models, keyForm} = {}) {
  const document = fakeDocument(),
    clock = scripted({at: 0}),
    calls = [],
    gone = []
  const pages = models ?? (() => ({items: [item('a'), item('b')], next: null}))
  const state = {data}
  const shell = {
    surface,
    engine: {
      async call(entry, input) {
        calls.push([entry, input])
        if (entry === 'providers.list') return structuredClone(state.data)
        if (entry === 'providers.models') return pages(input)
        if (entry === 'providers.choose') {
          const code = refuse?.(input)
          if (code) throw Object.assign(Error(code), {code})
          return {choices: []}
        }
        return {started: true}
      }
    },
    modal(element) {
      const dialog = document.createElement('dialog')
      dialog.append(element)
      document.body.append(dialog)
      return () => {
        gone.push(dialog)
        dialog.remove()
      }
    },
    go: (...route) => calls.push(['go', route]),
    today: async (...sent) => calls.push(['today', sent]),
    state: () => ({}),
    toast() {}
  }
  const opener = document.createElement('button')
  document.body.append(opener)
  opener.focus()
  const product = await load({clock, keyForm})
  const mounted = product.mount(document.body, shell)
  await flush()
  const nodes = () => document.body.all()
  const find = key => nodes().find(node => node.dataset.key === key)
  return {
    document,
    shell,
    mounted,
    opener,
    calls,
    clock,
    state,
    gone,
    nodes,
    find,
    text: () => document.body.textContent,
    sent: () => calls.filter(call => call[0] === 'providers.choose').map(call => call[1]),
    asked: entry => calls.filter(call => call[0] === entry).map(call => call[1]),
    options: key => find(key).childNodes.map(option => [option.value, option.textContent, option.disabled]),
    async pick(key, value) {
      const node = find(key)
      node.value = value
      node.dispatch('change')
      await flush()
    },
    async tick(key, checked) {
      const node = find(key)
      node.checked = checked
      node.dispatch('change')
      await flush()
    },
    async press(key) {
      find(key).click()
      await flush()
    }
  }
}

test('each choice sends one providers.choose with its whole name and form. A refused one goes back and says why', async () => {
  const data = listed({
    choices: [choice('route.role.reasoning-only', pin('m1', 'claude')), choice('route.role.machine-run')]
  })
  const at = await page({data, refuse: input => (input.value?.effort === 'high' ? 'not_offered' : null)})
  await at.pick('planner:provider', 'm1/ollama')
  await at.pick('feature:luma.ask:provider', 'm1/claude')
  // The one list of AIs writes the AI that answers and the AI of tasks: an AI with no tools leaves tasks to Luma.
  assert.deepEqual(at.sent(), [
    {name: 'route.role.reasoning-only', value: pin('m1', 'ollama')},
    {name: 'route.role.machine-run', value: null},
    {name: 'route.feature.luma.ask', value: pin('m1', 'claude')}
  ])
  await at.pick('planner:effort', 'high')
  assert.equal(at.sent().length, 4)
  assert.equal(at.find('planner:effort').value, '')
  assert.match(at.text(), /That choice is not offered/)
})

test("The AI of tasks is set apart under Models by feature. A machine can use its own default, the planner's route or a pin with model, effort and mode", async () => {
  const data = listed({
    choices: [choice('route.role.reasoning-only', pin('m1', 'ollama', {model: 'a'})), choice('route.role.machine-run')]
  })
  const at = await page({data})
  assert.match(at.text(), /Approved Agent tasks/)
  assert.doesNotMatch(at.text(), /Planner|Machine agents/)
  await at.pick('agents:provider', 'm1/claude')
  await at.pick('machine:m1:provider', 'planner')
  await at.pick('machine:m1:provider', 'm1/claude')
  assert.deepEqual(at.sent(), [
    {name: 'route.role.machine-run', value: pin('m1', 'claude')},
    {name: 'route.machine.m1', value: pin('m1', 'ollama', {model: 'a'})},
    {name: 'route.machine.m1', value: pin('m1', 'claude')}
  ])
  at.state.data = listed({choices: [choice('route.machine.m1', pin('m1', 'claude'))]})
  await at.press('scan')
  await at.clock.advance(10_000)
  await flush()
  await at.pick('machine:m1:model', 'b')
  await at.pick('machine:m1:effort', 'low')
  await at.pick('machine:m1:mode', 'plan')
  assert.deepEqual(at.sent().slice(3), [
    {name: 'route.machine.m1', value: pin('m1', 'claude', {model: 'b'})},
    {name: 'route.machine.m1', value: pin('m1', 'claude', {effort: 'low'})},
    {name: 'route.machine.m1', value: pin('m1', 'claude', {mode: 'plan'})}
  ])
})

test('an undisclosed model reads Agent default and is not offered as an exact model. An unavailable route is listed with its reason', async () => {
  const data = listed({choices: [choice('route.role.machine-run', pin('m1', 'claude'))]})
  const at = await page({data, models: () => ({items: [item('undisclosed'), item('opus')], next: null})})
  assert.deepEqual(at.options('agents:model'), [
    ['', 'Agent default', false],
    ['opus', 'opus', false]
  ])
  const off = at.options('planner:provider').find(option => option[0] === 'm2/lmstudio')
  assert.deepEqual(off, ['m2/lmstudio', 'LM Studio on Studio Mac. LM Studio is not running.', true])
})

test('an external provider is chosen only after the yes that names it and where the text goes. The app offers keys, the portal does not', async () => {
  const at = await page({keyForm: async () => ({})})
  await at.pick('planner:provider', 'm1/openai')
  assert.deepEqual(at.sent(), [])
  // The yes names the AI and its computer, and says where the text goes.
  assert.match(at.text(), /Which AI may Luma use\?.*goes to the provider of the AI you allow.*OpenAI on Desk Mac Allow/)
  await at.press('consent:no')
  assert.deepEqual(at.sent(), [])
  assert.equal(at.find('planner:provider').value, '')
  await at.pick('planner:provider', 'm1/openai')
  await at.press('consent:yes')
  assert.deepEqual(at.sent(), [
    {name: 'providers.consent.m1.openai', value: {name: 'OpenAI', to: 'to_openai'}},
    {name: 'route.role.reasoning-only', value: pin('m1', 'openai')},
    {name: 'route.role.machine-run', value: null}
  ])
  assert.ok(at.find('keys'))
  const portal = await page({surface: 'portal'})
  assert.equal(portal.find('keys'), undefined)
  assert.match(portal.text(), /Add keys in Luma on Desk Mac/)
})

test('the skills switches keep their values, with the sentence about machine runs', async () => {
  const custom = {id: 'c1', kind: 'skill', name: 'Tidy', via: 'Luma', detail: 'x', origin: 'custom', enabled: false}
  const data = listed({
    shown: {custom: [custom], enabled: ['d2']},
    detected: [
      {id: 'd1', kind: 'connector', name: 'Mail', via: 'Claude'},
      {id: 'd2', kind: 'connector', name: 'Drive', via: 'Claude'}
    ]
  })
  const at = await page({data})
  assert.equal(at.find('skill:c1').checked, false)
  assert.equal(at.find('skill:d1').checked, false)
  assert.equal(at.find('skill:d2').checked, true)
  assert.match(
    at.text(),
    /This decides what Luma's own reasoning may name\. A run on a machine uses everything the program has there\./
  )
})

test('1,000 models: a page at a time. A choice that is gone is shown and not replaced', async () => {
  const all = Array.from({length: 1000}, (_, i) => item('model-' + i))
  const data = listed({
    choices: [
      choice('route.role.reasoning-only', pin('m1', 'ollama', {model: 'old-one'}), {
        explained: {
          available: false,
          reason: 'This model is no longer offered on Desk Mac. Choose another.',
          route: null
        }
      })
    ]
  })
  const at = await page({
    data,
    models: ({cursor, query}) => {
      const found = query ? all.filter(one => one.model.endsWith(query)) : all
      const from = Number(cursor ?? 0)
      return {items: found.slice(from, from + 25), next: from + 25 < found.length ? String(from + 25) : null}
    }
  })
  assert.deepEqual(at.asked('providers.models'), [{machine: 'm1', provider: 'ollama', cursor: null, query: null}])
  assert.equal(at.options('planner:model').length, 27)
  assert.equal(at.find('planner:model').value, 'old-one')
  assert.match(at.text(), /no longer offered on Desk Mac/)
  await at.press('planner:more')
  assert.equal(at.asked('providers.models').at(-1).cursor, '25')
  assert.equal(at.options('planner:model').length, 52)
  const search = at.nodes().find(node => node.attributes.role === 'searchbox')
  search.value = '999'
  search.dispatch('input')
  await at.clock.advance(250)
  await flush()
  assert.deepEqual(at.asked('providers.models').at(-1), {
    machine: 'm1',
    provider: 'ollama',
    cursor: null,
    query: '999'
  })
  assert.equal(at.find('planner:model').value, 'old-one')
  assert.deepEqual(at.sent(), [])
})

test('keyboard alone, 320 px, dark, focus back on close. scoped() links to this page', async () => {
  const at = await page()
  // Every control is a native one, which a keyboard reaches and works.
  const acting = at.nodes().filter(node => node.listeners.click || node.listeners.change)
  assert.ok(acting.length > 3)
  for (const node of acting) assert.match(node.tag, /^(button|select|input)$/)
  at.find('scan').focus()
  at.mounted.park()
  assert.equal(at.gone.length, 1)
  assert.equal(at.document.activeElement, at.opener)
  at.mounted.update({})
  await flush()
  at.find('scan').focus()
  at.nodes()
    .find(node => node.tag === 'dialog')
    .dispatch('close')
  assert.equal(at.document.activeElement, at.opener)

  const host = at.document.createElement('div')
  at.document.body.append(host)
  scoped(host, {level: 'chat', name: 'route.chat.c1', shell: at.shell})
  await flush()
  const picker = host.all().find(node => node.dataset.key === 'scoped:provider')
  picker.value = 'm1/ollama'
  picker.dispatch('change')
  await flush()
  assert.deepEqual(at.sent(), [{name: 'route.chat.c1', value: pin('m1', 'ollama')}])
  const link = host.all().find(node => node.textContent === 'Change the default')
  link.click()
  assert.deepEqual(at.asked('go'), [['agent-setup']])
  const style = readFileSync(new URL('../../web/provider-settings.css', import.meta.url), 'utf8')
  assert.match(style, /var\(--surface/)
})

test('no static import of model-settings.js. On a shell with surface portal it is never asked for', async () => {
  const source = readFileSync(new URL('../../web/provider-settings.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /model-settings\.js|icons\.js/)
  let asked = 0,
    saved = 0
  const keyForm = async () => {
    asked++
    return {
      modelPicker: () => ({
        async save() {
          saved++
          return {}
        },
        destroy() {}
      })
    }
  }
  const portal = await page({surface: 'portal', keyForm})
  assert.equal(portal.find('keys'), undefined)
  assert.equal(asked, 0)
  const app = await page({keyForm})
  assert.equal(asked, 0)
  await app.press('keys')
  assert.equal(asked, 1)
  await app.press('keys:save')
  assert.equal(saved, 1)
  assert.equal((await page()).find('keys'), undefined)
})

test('a changed connection asks for the yes again before the next choice', async () => {
  const sentence = 'This connection has changed. Agree again.'
  const data = listed({
    choices: [
      choice('route.role.reasoning-only', pin('m1', 'openai'), {
        explained: {available: false, reason: sentence, route: null}
      })
    ]
  })
  data.machines[0].providers[2].consent = 'changed'
  const at = await page({data})
  assert.equal(at.text().split(sentence).length - 1, 1)
  await at.pick('planner:model', 'a')
  assert.deepEqual(at.sent(), [])
  assert.equal(at.text().split(sentence).length - 1, 1)
  await at.press('consent:yes')
  assert.deepEqual(at.sent(), [
    {name: 'providers.consent.m1.openai', value: {name: 'OpenAI', to: 'to_openai'}},
    {name: 'route.role.reasoning-only', value: pin('m1', 'openai', {model: 'a'})},
    {name: 'route.role.machine-run', value: null}
  ])
})

test('a pin that nobody agreed to shows why and asks for the yes, without saying that it changed', async () => {
  const reason = 'You have not agreed to use this connection.'
  const data = listed({
    choices: [
      choice('route.role.reasoning-only', pin('m1', 'openai'), {
        explained: {available: false, reason, route: null}
      })
    ]
  })
  data.machines[0].providers[2].consent = null
  const at = await page({data})
  assert.match(at.text(), /You have not agreed to use this connection\./)
  await at.pick('planner:model', 'a')
  assert.match(at.text(), /Which AI may Luma use\?/)
  assert.doesNotMatch(at.text(), /This connection has changed/)
})

test('each mode that hub/cli-preferences.js can give shows its name, automatic and full access first, and an unknown one its ID', async () => {
  const modes = {
    codex: ['automatic', 'read-only', 'workspace-write'],
    claude: ['dontAsk', 'auto', 'plan', 'acceptEdits', 'bypassPermissions', 'manual', 'brandNew'],
    'gemini-cli': ['auto_edit', 'plan', 'default', 'yolo']
  }
  const data = listed({
    machines: [
      machine(
        'm1',
        'Desk Mac',
        Object.entries(modes).map(([name, ids]) => provider(name, name, 'cli', {modes: ids}))
      )
    ]
  })
  const at = await page({data})
  const labels = name =>
    at
      .options(`program:m1:${name}:mode:default`)
      .slice(1)
      .map(option => option[1])
  assert.deepEqual(labels('codex'), ['Automatic, asks rarely', 'Read only', 'Workspace write'])
  assert.deepEqual(labels('claude'), [
    'Automatic, asks rarely',
    'Full access',
    'Refuse what is not allowed yet',
    'Plan only',
    'Accept edits',
    'Ask each time',
    'brandNew'
  ])
  assert.deepEqual(labels('gemini-cli'), ['Full access', 'Automatic edits', 'Plan only', 'Standard review'])
  await at.pick('program:m1:claude:mode:chat', 'plan')
  assert.deepEqual(at.sent(), [
    {name: 'providers.program.m1.claude', value: {model: null, effort: null, modes: {chat: 'plan'}}}
  ])
})

test('Installed skills and connectors lists the custom rows and the detected ones that no custom row stands for, by name. With detected null it says that Luma has not looked yet and offers Scan again, and a change of one switch sends every other enabled ID as it stood', async () => {
  const custom = {
    id: 'c1',
    kind: 'connector',
    name: 'Mail ',
    via: 'CLAUDE',
    detail: '',
    origin: 'custom',
    enabled: true
  }
  const shown = {custom: [custom], enabled: ['d2', 'away']}
  const data = listed({
    shown,
    detected: [
      {id: 'd1', kind: 'connector', name: 'mail', via: 'Claude'},
      {id: 'd2', kind: 'connector', name: 'Drive', via: 'Claude'},
      {id: 'd3', kind: 'skill', name: 'Mail', via: 'Claude'}
    ]
  })
  const at = await page({data})
  assert.deepEqual(
    at
      .nodes()
      .filter(node => node.dataset.key?.startsWith('skill:'))
      .map(node => node.dataset.key),
    ['skill:d2', 'skill:c1', 'skill:d3']
  )
  await at.tick('skill:d3', true)
  await at.tick('skill:c1', false)
  assert.deepEqual(at.sent(), [
    {name: 'providers.shown', value: {custom: [custom], enabled: ['d2', 'away', 'd3']}},
    {name: 'providers.shown', value: {custom: [{...custom, enabled: false}], enabled: ['d2', 'away']}}
  ])
  const before = await page({data: listed({detected: null})})
  assert.match(before.text(), /Luma has not looked yet/)
  await before.press('skills:scan')
  assert.deepEqual(before.asked('providers.refresh'), [{machine: 'm1'}, {machine: 'm2'}])
})

test('a dialog that the person closed opens again at the next mount, and not at a change of state', async () => {
  const at = await page()
  const dialog = () => at.nodes().filter(node => node.tag === 'dialog')
  at.nodes()
    .find(node => node.tag === 'dialog')
    .dispatch('close')
  at.mounted.update({})
  assert.equal(dialog().length, 1)
  at.mounted.update({}, undefined)
  await flush()
  assert.equal(dialog().length, 2)
})

test('the status line stays in the page while the rest is drawn again', async () => {
  const at = await page()
  const status = () => at.nodes().find(node => node.attributes.role === 'status')
  const line = status()
  let removed = 0
  const remove = line.remove.bind(line)
  line.remove = () => {
    removed++
    remove()
  }
  await at.pick('planner:provider', 'm1/ollama')
  assert.equal(status(), line)
  assert.equal(line.textContent, 'Saved.')
  assert.equal(removed, 0)
})

test('a program with asks false: This version cannot ask you stands beside its default before any run, and with null nothing stands', async () => {
  const data = listed({
    machines: [
      machine('m1', 'Desk Mac', [
        provider('codex', 'Codex', 'cli', {asks: false}),
        provider('claude', 'Claude Code', 'cli', {asks: null}),
        provider('gemini-cli', 'Gemini', 'cli', {asks: true}),
        provider('ollama', 'Ollama', 'local', {asks: false})
      ]),
      machine('m2', 'Studio Mac', [provider('codex', 'Codex', 'cli')])
    ]
  })
  const at = await page({data})
  const said = at.nodes().filter(node => node.textContent === 'This version cannot ask you')
  assert.deepEqual(
    said.map(node => node.dataset.key),
    ['program:m1:codex:asks']
  )
  // It stands in the box of that program's defaults, and no run was started for it.
  assert.equal(said[0].parentNode.className, 'ls-picker')
  assert.equal(said[0].parentNode.childNodes[0].textContent, 'Codex on Desk Mac')
  assert.deepEqual(
    at.calls.map(call => call[0]),
    ['providers.list']
  )
})

test('the choice of a step goes back to the step and is kept as no setting', async () => {
  const at = await page()
  const given = stepChoice({
    shell: at.shell,
    document: at.document,
    clock: at.clock,
    target: 'm1',
    choice: {id: 'claude', permission: 'plan'}
  })
  await flush()
  await at.pick('step:effort', 'high')
  await at.press('step:apply')
  assert.deepEqual(await given, {choice: {id: 'claude', effort: 'high', permission: 'plan'}})
  assert.deepEqual(at.sent(), [])
})

test('choosing an AI sets the AI that answers and the AI of tasks, and grants nothing without the same yes', async () => {
  const data = listed()
  data.machines[0].providers[1].state.allowed = 'no'
  const at = await page({data})
  await at.press('alt:m1/claude')
  assert.deepEqual(at.sent(), [])
  await at.press('consent:no')
  assert.deepEqual(at.sent(), [])
  await at.press('found:claude')
  assert.deepEqual(at.sent(), [])
  await at.press('consent:yes')
  assert.deepEqual(at.sent(), [
    {name: 'providers.consent.m1.claude', value: {name: 'Claude Code', to: 'to_claude'}},
    {name: 'route.role.reasoning-only', value: pin('m1', 'claude')},
    {name: 'route.role.machine-run', value: pin('m1', 'claude')}
  ])
})

test('full access is written only after its button, and the one list of AIs keeps it as the program default', async () => {
  const data = listed({
    choices: [choice('route.role.reasoning-only', pin('m1', 'claude')), choice('route.role.machine-run')]
  })
  data.machines[0].providers[1].modes = ['default', 'auto', 'bypassPermissions']
  const at = await page({data})
  await at.pick('planner:mode', 'bypassPermissions')
  assert.deepEqual(at.sent(), [])
  assert.match(at.text(), /Luma stops asking too, also before a Shortcut/)
  await at.press('planner:mode:full:no')
  assert.deepEqual(at.sent(), [])
  await at.pick('planner:mode', 'bypassPermissions')
  await at.press('planner:mode:full:yes')
  assert.deepEqual(at.sent(), [
    {
      name: 'providers.program.m1.claude',
      value: {model: null, effort: null, modes: {default: 'bypassPermissions'}, confirmed: true}
    }
  ])
})

test('the mode that a choice follows is that of the hub, and a full access that nobody pressed for is confirmed by one press', async () => {
  const full = {model: null, effort: null, modes: {default: 'bypassPermissions'}}
  const data = listed({
    choices: [
      choice('route.role.reasoning-only', pin('m1', 'claude')),
      choice('route.role.machine-run', pin('m1', 'claude', {mode: 'plan'}))
    ]
  })
  data.machines[0].providers[1].modes = ['default', 'plan', 'bypassPermissions']
  data.machines[0].providers[1].program = full
  const of = {machine: 'm1', provider: 'claude'}
  assert.equal(chosenMode(data, of), null)
  assert.equal(chosenMode(data, {...of, purpose: 'machine-run'}), 'plan')
  const at = await page({data})
  assert.match(at.text(), /is not used until you confirm it/)
  await at.press('planner:mode:full:yes')
  assert.deepEqual(at.sent(), [{name: 'providers.program.m1.claude', value: {...full, confirmed: true}}])
})

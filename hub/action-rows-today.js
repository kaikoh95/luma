// The rows of today's actions that are no tool (Contract R). createRegistry takes them after the tool rows.
// Every one stands against tests/simulator/today-actions.js, the closed list. The rows import nothing.

// 'owner' is the scope of what stays with a person and of Luma's own steps. No grant holds it.
const NO_DOOR = {local: 'no', paired: 'no', hosted: 'no'}
const LOCAL = {local: 'yes', paired: 'yes', hosted: 'no'}
const PROOF = {
  read: ['read_back'],
  draft: ['read_back'],
  commit: ['read_back'],
  execute: ['dispatched'],
  publish: ['read_back']
}

function row(id, title, line, effect, over) {
  const read = effect === 'read'
  return {
    id,
    version: 1,
    title,
    line,
    input: {type: 'object', properties: {}, required: [], additionalProperties: false},
    result: {type: 'object', properties: {state: {type: 'string', maxLength: 16}}, required: ['state']},
    effect,
    scope: 'owner',
    second: 'none',
    target: 'none',
    executors: ['coordinator'],
    review: {connection: 'person', owner: 'none'},
    timeoutMs: 10000,
    cancel: read ? 'none' : 'before-effect',
    retry: read ? 'safe' : 'keyed',
    proof: PROOF[effect],
    size: 'usual',
    limit: 'live',
    door: NO_DOOR,
    family: 'none',
    freeText: [],
    ...over
  }
}
// The owner does it on the owner's own surfaces.
const person = (id, title, line, effect, over = {}, models = 'none') =>
  row(id, title, line, effect, {
    exposure: {agent: 'person', models, reason: 'Stays with the owner (plan 12, Inventory).'},
    ...over
  })
// Luma does not offer it to an agent in v1.
const later = (id, title, line, effect, reason, models = 'none', over = {}) =>
  row(id, title, line, effect, {exposure: {agent: 'not-in-v1', models, reason}, ...over})
// A connected agent reaches it only by asking Luma, and the owner's press starts it.
const asked = (id, title, line, effect, over = {}) =>
  row(id, title, line, effect, {
    scope: 'interactive:propose',
    executors: ['machine'],
    review: {connection: 'press', owner: 'today'},
    door: LOCAL,
    exposure: {agent: 'through-ask', models: 'all', reason: 'Reached through luma_ask (plan 12, Inventory).'},
    ...over
  })

const onMachine = {executors: ['machine']}
const long = {timeoutMs: 600000, cancel: 'relay-stop', limit: 'model'}

// The fields of the actions on a machine (Contract R). The rows of today without one are named and not runnable.
const chars = maxLength => ({type: 'string', maxLength})
const word = values => ({type: 'string', enum: values, maxLength: Math.max(...values.map(value => value.length))})
const int = (minimum, maximum) => ({type: 'integer', minimum, maximum})
const object = (properties, required) => ({type: 'object', properties, required, additionalProperties: false})
const steps = (properties, required) => ({
  type: 'array',
  items: object(properties, required),
  minItems: 1,
  maxItems: 20
})

const id = chars(64),
  address = chars(2000),
  goal = chars(2000),
  revision = int(1, Number.MAX_SAFE_INTEGER)
const keys = {key: chars(64), separate_from: chars(64)}

// The fields of data.query from columns to group_by, as hub/action-rows-machines.js has them.
const CELL = {
  type: ['string', 'number', 'boolean'],
  maxLength: 2000,
  minimum: -Number.MAX_SAFE_INTEGER,
  maximum: Number.MAX_SAFE_INTEGER
}
const column = chars(120)
const QUERY = {
  columns: {type: 'array', items: column, maxItems: 32},
  filters: {
    type: 'array',
    items: object({column, op: word(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains']), value: CELL}, [
      'column',
      'op',
      'value'
    ]),
    maxItems: 16
  },
  sort: object({column, descending: {type: 'boolean'}}, ['column']),
  limit: int(1, 1000),
  aggregate: word(['count', 'sum', 'mean', 'min', 'max']),
  column,
  group_by: column
}

// The pages of luma.navigate: the names that SHELL.go of the app takes (Contract 5.2), without the overlays.
const PAGES = [
  'home',
  'pool',
  'goals',
  'activity',
  'clipboard',
  'schedules',
  'usage',
  'overview',
  'workflows',
  'chats',
  'browsers',
  'desktops',
  'beams',
  'notes',
  'universes',
  'storage',
  'advanced',
  'settings',
  'account',
  'install'
]

// A row with its fields has a new version, and freeText names those that hold words and bear an effect.
function typed(properties, required, over = {}) {
  const freeText = ['goal', 'steps'].filter(field => field in properties)
  return {version: 2, input: object(properties, required), freeText, ...over}
}

const TAB_TASK = typed(
  {
    machine: id,
    tab: id,
    revision,
    address,
    goal,
    steps: steps(
      {
        op: word(['click', 'type']),
        role: word(['button', 'link', 'checkbox', 'radio', 'tab', 'textbox', 'searchbox']),
        name: chars(200),
        text: chars(2000)
      },
      ['op', 'role', 'name']
    ),
    ...keys
  },
  ['machine', 'tab', 'revision', 'address', 'goal', 'steps', 'key'],
  {target: 'tab', timeoutMs: 600000}
)
const BEAM_TASK = typed(
  {
    machine: id,
    tab: id,
    address,
    goal,
    steps: steps({op: word(['click', 'fill']), role: chars(32), name: chars(200), text: chars(180)}, [
      'op',
      'role',
      'name'
    ]),
    ...keys
  },
  ['machine', 'tab', 'address', 'goal', 'steps', 'key'],
  {target: 'tab', timeoutMs: 600000}
)
const APP_TASK = typed(
  {
    machine: id,
    application: chars(120),
    goal,
    steps: steps({role: chars(32), name: chars(200)}, ['role', 'name']),
    ...keys
  },
  ['machine', 'application', 'goal', 'steps', 'key'],
  {target: 'machine', timeoutMs: 600000}
)

// The fields of the three rows of workflows and schedules (Contract 5.18, 4).
const flag = {type: 'boolean'}
const changed = (properties, required, over) => ({
  version: 2,
  input: object({...properties, ...keys}, [...required, 'key']),
  ...over
})
const SAVE = changed(
  {automation: id, name: chars(60), prompt: chars(2000), drawn: chars(60000), draft: id, remove: flag},
  [],
  {target: 'automation', size: 'large', freeText: ['name', 'prompt', 'drawn']}
)
const ACTIVATE = changed({schedule: id, on: flag}, ['schedule', 'on'], {target: 'schedule'})
const CHOOSE = changed({automation: id, on: flag}, ['automation', 'on'], {target: 'automation'})
const REFERENCE = object(
  {kind: word(['note', 'draft', 'media', 'universe-entry', 'automation', 'chat', 'file']), id, revision},
  ['kind', 'id']
)
const TEMPLATE = object(
  {
    action: word(['luma.ask', 'automations.run']),
    input: object(
      {
        text: chars(500_000),
        references: {type: 'array', items: REFERENCE},
        machine: id,
        automation: id,
        revision,
        input: chars(2000)
      },
      []
    ),
    pin: object({machine: id, provider: id, model: chars(120), effort: chars(32), mode: chars(32)}, []),
    budget: object(
      {calls: int(0, revision.maximum), input: int(0, revision.maximum), output: int(0, revision.maximum)},
      []
    )
  },
  ['action', 'input']
)
const SCHEDULE = changed(
  {
    schedule: id,
    op: word(['create', 'edit', 'remove', 'skip', 'unskip', 'review']),
    name: chars(60),
    timing: object(
      {
        cadence: word(['once', 'interval', 'daily', 'weekdays', 'weekly']),
        firstAt: chars(40),
        timeZone: chars(80),
        minutes: int(5, 10080)
      },
      ['cadence', 'firstAt', 'timeZone']
    ),
    template: TEMPLATE,
    missed: word(['latest', 'skip']),
    slot: chars(40),
    hold: word([
      'restored',
      'connection_ended',
      'connection_paused',
      'machine_removed',
      'automation_changed',
      'automation_deleted',
      'consent'
    ])
  },
  ['op'],
  {target: 'schedule', size: 'large', freeText: ['name', 'template']}
)

export const todayRows = deepFreeze([
  asked(
    'agents.delegate',
    'Delegate to agent chats',
    'Give parts of a request to agent chats on machines.',
    'execute',
    {
      version: 2,
      scope: 'ask',
      second: 'tasks:run',
      executors: ['provider'],
      exposure: {agent: 'through-ask', models: 'none', reason: 'One machine task is tasks.run (plan 12, Inventory).'},
      ...long
    }
  ),
  asked(
    'browser.read',
    'Read a browser page',
    'Read the tabs and controls of a browser that the owner granted.',
    'read',
    typed({machine: id, tab: id, revision, address}, ['machine', 'tab', 'address'], {
      target: 'tab',
      review: {connection: 'press', owner: 'none'}
    })
  ),
  asked(
    'browser.act',
    'Act in a browser',
    'Open, move, click and fill in a browser that the owner granted.',
    'execute',
    TAB_TASK
  ),
  asked(
    'beam.read',
    'Read a Beam tab',
    'Read one tab that the owner shares through Beam.',
    'read',
    typed({machine: id, tab: id, address, cursor: chars(512)}, ['machine', 'tab', 'address'], {
      target: 'tab',
      review: {connection: 'press', owner: 'none'}
    })
  ),
  asked(
    'beam.act',
    'Act in a Beam tab',
    'Click and fill in one tab that the owner shares through Beam.',
    'execute',
    BEAM_TASK
  ),
  asked(
    'beam.replay',
    'Replay a Beam workflow',
    'Run a recorded Beam workflow again.',
    'execute',
    typed(
      {machine: id, tab: word(['new']), workflow: id, revision, address, from: int(0, 35), ...keys},
      ['machine', 'tab', 'workflow', 'revision', 'address', 'key'],
      {target: 'tab', ...long}
    )
  ),
  row('data.save', 'Save a table', 'Save the rows that a table query gives as a new file of the chat.', 'commit', {
    ...typed({chat: id, file: id, name: chars(120), ...QUERY, ...keys}, ['chat', 'file', 'name', 'key'], {
      version: 1,
      freeText: ['name']
    }),
    scope: 'ask',
    target: 'chat',
    review: {connection: 'none', owner: 'none'},
    door: {local: 'yes', paired: 'yes', hosted: 'yes'},
    exposure: {agent: 'through-ask', models: 'all', reason: 'Today a table query saves its result (docs/agent.md).'}
  }),
  asked(
    'desktop.inspect',
    'Read the app in front',
    'Read the controls of the app in front on a Mac.',
    'read',
    typed({machine: id, application: chars(120)}, ['machine', 'application'], {target: 'machine'})
  ),
  asked('desktop.activate', 'Use an app control', 'Use one control of the app in front on a Mac.', 'execute', APP_TASK),
  person(
    'browser.list',
    'List open tabs',
    'List the open tabs, the attached Beam tabs and the recordings of a machine.',
    'read',
    typed({machine: id}, ['machine'], {version: 1, target: 'machine'}),
    'owner-turns'
  ),

  later(
    'machines.command',
    'Command a machine in words',
    "Give a machine a command in English, in the owner's own turns.",
    'execute',
    'An agent gets typed commands only (plan 03, Device action).',
    'owner-turns',
    // Contract 6.8: the words go to Luma's own model and never to a machine. The typed action that they become is a
    // step of its own, and that step is what a machine gets.
    {
      version: 3,
      input: object({machine: id, text: chars(500), ...keys}, ['machine', 'text', 'key']),
      target: 'machine',
      freeText: ['text'],
      review: {connection: 'person', owner: 'today'},
      timeoutMs: 60000
    }
  ),
  later(
    'luma.navigate',
    'Show a Luma page',
    'Open a page of Luma for the owner.',
    'read',
    'A result carries an Open link that only navigates (plan 12, Inventory).',
    'owner-turns',
    // draft: words for the form of a new schedule. It opens the form and saves nothing.
    {version: 3, input: object({page: word(PAGES), draft: chars(2000)}, ['page'])}
  ),
  later(
    'skills.use',
    'Use a Luma skill',
    'Follow a skill or route that the owner switched on.',
    'read',
    'Luma skills are not in v1 (plan 12, P13).',
    'owner-turns',
    // request: what to ask another program. The answer then holds the text that the owner takes there.
    {version: 3, input: object({skill: id, cursor: chars(512), request: chars(580)}, [])}
  ),
  later(
    'connectors.call',
    'Use a local MCP tool',
    'Call a read tool of a local MCP server that the owner trusts.',
    'read',
    "The owner's approved local MCP tools are not in v1 (plan 12, P7).",
    'owner-turns',
    {
      version: 2,
      input: object(
        {
          machine: id,
          tool: chars(80),
          arguments: {
            type: 'array',
            items: object({name: chars(64), value: {...CELL, maxLength: 500_000}}, ['name', 'value']),
            maxItems: 1000
          }
        },
        ['machine']
      ),
      target: 'machine',
      executors: ['machine'],
      freeText: ['arguments'],
      // A tool takes as long as it takes, up to what a machine task has.
      timeoutMs: 600000
    }
  ),
  later(
    'followups.queue',
    'Queue a follow-up',
    'Queue a message behind a running turn.',
    'commit',
    'Queued follow-ups are not in v1 (plan 09).'
  ),
  later(
    'clipboard.history',
    'Read clipboard history',
    'Read what was copied before.',
    'read',
    'Reading clipboard history is not in v1 (plan 05).'
  ),
  later(
    'notes.preview',
    'Preview AI writing',
    'Show a suggested rewrite of a note before it is kept.',
    'draft',
    'AI writing previews are not in v1 (plan 12, Inventory).',
    'none',
    {target: 'note', limit: 'model'}
  ),
  later(
    'goals.routine',
    'Routine goals and schedules',
    'Keep routine goals and classic schedules.',
    'commit',
    'Routine goals and classic schedules are not in v1 (plan 12, Inventory).'
  ),
  later(
    'internal.relay',
    "Luma's own traffic",
    'Move data between the parts of Luma.',
    'execute',
    'Internal traffic is never open to an agent (plan 12, Inventory).'
  ),

  person('questions.answer', 'Answer a question', 'Answer a question that a run asked.', 'commit'),
  person('approvals.answer', 'Answer a card', 'Approve, save, start or decline what waits on a card.', 'commit'),
  person(
    'providers.answer_prompt',
    'Answer a provider prompt',
    'Answer a prompt that a provider shows.',
    'commit',
    onMachine
  ),
  person(
    'handoffs.take_over',
    'Take over or hand back',
    'Take over, hand back, do a private step or confirm a manual step.',
    'execute'
  ),
  person('handoffs.standing_approval', 'Standing approvals', 'Give or take back a standing approval.', 'commit'),
  person('chats.type', 'Type in a chat', 'Write in a chat, continue it or retry a turn.', 'execute'),
  person('chats.manage', 'Manage chats', 'Rename, archive or delete a chat.', 'commit'),
  person('files.import', 'Import a file', 'Bring a file into Luma.', 'commit'),
  person('files.export', 'Export a file', 'Take a file out of Luma.', 'read'),
  person(
    'sessions.control',
    'Use a tmux session',
    'Name, attach, type in or end a tmux session.',
    'execute',
    onMachine
  ),
  person('timers.list', 'List timers', 'See the timers that run.', 'read'),
  person('timers.change', 'Change a timer', 'Change or cancel a timer.', 'commit'),
  person('workflows.save', 'Save a workflow', 'Save or change a workflow.', 'commit', SAVE, 'owner-turns'),
  person('workflows.choose', 'Let Luma use a workflow', 'Let Luma use a workflow by itself.', 'commit', CHOOSE),
  person('workflows.activate', 'Activate a workflow', 'Activate the schedule of a workflow.', 'commit', ACTIVATE),
  person('schedules.change', 'Change a schedule', 'Change or delete a schedule.', 'commit', SCHEDULE),
  person(
    'providers.manage',
    'Set up providers',
    'Sign in, keys, consent, scans, default models and permissions.',
    'commit'
  ),
  person(
    'history.read',
    'Read usage and history',
    'See account usage, provider quota, alerts and the History.',
    'read'
  ),
  person(
    'beam.manage',
    'Set up Beam',
    'Find what is missing to set up Beam in a browser, and wait for the owner.',
    'commit',
    typed({machine: id, browser: chars(32), ...keys}, ['machine', 'browser', 'key'], {
      target: 'machine',
      executors: ['machine'],
      timeoutMs: 600000
    }),
    'owner-turns'
  ),
  person('beam.record', 'Record a Beam workflow', 'Record, edit or delete a Beam workflow.', 'commit'),
  person('screens.view', 'View a screen', 'View a screen or a Remotes session.', 'read', onMachine),
  person(
    'screens.control',
    'Connect to a desktop',
    'Control or share a screen or a Remotes session.',
    'execute',
    typed({machine: id, ...keys}, ['machine', 'key'], {target: 'machine', executors: ['machine'], timeoutMs: 600000}),
    'owner-turns'
  ),
  person('phone.preview', 'Preview a phone', 'See the screen of a paired phone.', 'read', {executors: ['phone']}),
  person('notes.publish', 'Publish a note', 'Publish a note or make a public link.', 'publish', {target: 'note'}),
  person('items.edit', 'Add or change a kept item', 'Write, pin or tick a note or a list item directly.', 'commit'),
  person('items.delete', 'Delete', 'Delete a note, a recording or another item.', 'commit'),
  person('media.capture', 'Record or dictate', 'Record or import audio, use voice or dictate.', 'commit'),
  person('tools.manage', 'Set up tools', 'Manage skills, connections and MCP servers.', 'commit'),
  person('universe.write', 'Change Universes', 'Write, enrol, unlock, manage keys and review learning.', 'commit'),
  person(
    'trust.manage',
    'Manage trust',
    'Pair, share, trust devices, sign in or out, and limit connections.',
    'commit'
  ),
  person('settings.change', 'Change settings', 'Change the local-work choice, destinations and AI settings.', 'commit'),
  person('coordinator.manage', 'Manage the coordinator', 'Change coordinator, back up, restore and update.', 'execute')
])

function deepFreeze(item) {
  if (item && typeof item === 'object') Object.values(item).forEach(deepFreeze)
  return Object.freeze(item)
}

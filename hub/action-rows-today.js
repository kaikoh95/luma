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

// Contract R as changed by step 3: the one row of today with an input, so far.
const chars = maxLength => ({type: 'string', maxLength})
const word = values => ({type: 'string', enum: values, maxLength: Math.max(...values.map(value => value.length))})
const object = (properties, required) => ({type: 'object', properties, required, additionalProperties: false})
const STEP = object(
  {
    op: word(['click', 'type']),
    role: word(['button', 'link', 'checkbox', 'radio', 'tab', 'textbox', 'searchbox']),
    name: chars(200),
    text: chars(2000)
  },
  ['op', 'role', 'name']
)
const TAB_TASK = object(
  {
    machine: chars(64),
    tab: chars(64),
    revision: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
    address: chars(2000),
    goal: chars(2000),
    steps: {type: 'array', items: STEP, minItems: 1, maxItems: 20},
    key: chars(64),
    separate_from: chars(64)
  },
  ['machine', 'tab', 'revision', 'address', 'goal', 'steps', 'key']
)

export const todayRows = deepFreeze([
  asked(
    'agents.delegate',
    'Delegate to agent chats',
    'Give parts of a request to agent chats on machines.',
    'execute',
    {scope: 'ask', second: 'tasks:run', executors: ['provider'], ...long}
  ),
  asked(
    'browser.read',
    'Read a browser page',
    'Read the tabs and controls of a browser that the owner granted.',
    'read',
    {target: 'tab'}
  ),
  asked(
    'browser.act',
    'Act in a browser',
    'Open, move, click and fill in a browser that the owner granted.',
    'execute',
    {version: 2, target: 'tab', timeoutMs: 60000, input: TAB_TASK, freeText: ['goal', 'steps']}
  ),
  asked('beam.read', 'Read a Beam tab', 'Read one tab that the owner shares through Beam.', 'read', {target: 'tab'}),
  asked('beam.act', 'Act in a Beam tab', 'Click and fill in one tab that the owner shares through Beam.', 'execute', {
    target: 'tab'
  }),
  asked('beam.replay', 'Replay a Beam workflow', 'Run a recorded Beam workflow again.', 'execute', {
    target: 'tab',
    ...long
  }),
  asked('desktop.inspect', 'Read the app in front', 'Read the controls of the app in front on a Mac.', 'read', {
    target: 'machine'
  }),
  asked('desktop.activate', 'Use an app control', 'Use one control of the app in front on a Mac.', 'execute', {
    target: 'machine'
  }),

  later(
    'machines.command',
    'Command a machine in words',
    "Give a machine a command in English, in the owner's own turns.",
    'execute',
    'An agent gets typed commands only (plan 03, Device action).',
    'owner-turns',
    {target: 'machine', executors: ['machine'], review: {connection: 'person', owner: 'today'}, timeoutMs: 60000}
  ),
  later(
    'luma.navigate',
    'Show a Luma page',
    'Open a page of Luma for the owner.',
    'read',
    'A result carries an Open link that only navigates (plan 12, Inventory).',
    'owner-turns'
  ),
  later(
    'skills.use',
    'Use a Luma skill',
    'Follow a skill or route that the owner switched on.',
    'execute',
    'Luma skills are not in v1 (plan 12, P13).',
    'owner-turns'
  ),
  later(
    'connectors.call',
    'Use a local MCP tool',
    'Call a read tool of a local MCP server that the owner trusts.',
    'read',
    "The owner's approved local MCP tools are not in v1 (plan 12, P7).",
    'owner-turns'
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
  person(
    'workflows.save',
    'Save a workflow',
    'Save or change a workflow.',
    'commit',
    {target: 'automation'},
    'owner-turns'
  ),
  person('workflows.activate', 'Activate a workflow', 'Activate the schedule of a workflow.', 'commit', {
    target: 'automation'
  }),
  person('schedules.change', 'Change a schedule', 'Change or delete a schedule.', 'commit'),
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
  person('beam.manage', 'Set up Beam', 'Enrol a browser, give codes and site access, or take them away.', 'commit'),
  person('beam.record', 'Record a Beam workflow', 'Record, edit or delete a Beam workflow.', 'commit'),
  person('screens.view', 'View a screen', 'View a screen or a Remotes session.', 'read', onMachine),
  person(
    'screens.control',
    'Control a screen',
    'Control or share a screen or a Remotes session.',
    'execute',
    onMachine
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

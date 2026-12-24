// The rows of machines, apps, Shortcuts, devices, machine tasks, math and data. A change of a row raises its version (Contract R).
import {
  object,
  chars,
  bytes,
  oneWord,
  int,
  list,
  bool,
  id,
  value,
  references,
  ASKED,
  LOCAL,
  ALL,
  row,
  keyed,
  cursor,
  wait,
  written
} from './action-row-forms.js'

const machines = {scope: 'machines:read', limit: 'cached'}
// One row for each action type (hub/planner.js:5-19, and the empty tmux session of plan 12).
function device(type, title, properties, required, over = {}) {
  return keyed(
    'devices.run.' + type,
    title,
    'Ask for one action on a named machine or phone.',
    {machine: id, action: oneWord([type]), ...properties},
    ['machine', 'action', ...required],
    {
      effect: 'execute',
      scope: 'devices:propose',
      target: 'machine',
      executors: ['machine'],
      review: {connection: 'press', owner: 'today'},
      timeoutMs: 60000,
      proof: ['confirmed_by_device', 'accepted_by_os', 'dispatched'],
      family: 'devices_run',
      freeText: Object.keys(properties).filter(field => ['text', 'address', 'app', 'name'].includes(field)),
      ...over
    }
  )
}
const text = {text: bytes(12288)},
  address = {address: chars(2000)},
  app = {app: chars(120)}
const onPhone = {executors: ['machine', 'phone']}
export const rows = [
  row('math.calculate', 'Calculate', 'Calculate one arithmetic expression.', {expression: chars(1000)}, ['expression']),
  row(
    'data.query',
    'Query a table',
    'Filter and sort a CSV or JSON table in one of your chats.',
    {
      chat: id,
      file: id,
      columns: list(chars(120), 32),
      filters: list(
        object({column: chars(120), op: oneWord(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains']), value}, [
          'column',
          'op',
          'value'
        ]),
        16
      ),
      sort: object({column: chars(120), descending: bool}, ['column']),
      limit: int(1, 1000),
      aggregate: oneWord(['count', 'sum', 'mean', 'min', 'max']),
      column: chars(120),
      group_by: chars(120),
      cursor
    },
    ['chat', 'file'],
    {version: 2, target: 'file'}
  ),

  ...[
    ['machines.inspect', 'Machines', {}],
    ['machines.inspect.providers', 'Providers on machines', {second: 'tasks:run', door: LOCAL}]
  ].map(([name, title, over]) =>
    row(name, title, 'See granted machines: name, online state and action types.', {machine: id, cursor}, [], {
      ...machines,
      target: 'machine',
      family: 'machines_inspect',
      door: {...ALL, hosted: 'name-state-actions'},
      ...over
    })
  ),
  row(
    'apps.search',
    'Find apps',
    'Find apps on a granted machine.',
    {machine: id, text: chars(80), cursor},
    ['machine'],
    {...machines, target: 'machine', door: LOCAL}
  ),
  row('shortcuts.list', 'List Shortcuts', 'List the Shortcuts of a granted Mac.', {machine: id, cursor}, ['machine'], {
    ...machines,
    target: 'machine',
    door: LOCAL
  }),

  device('timer', 'Start a timer', {seconds: int(1, 86400)}, ['seconds'], onPhone),
  device('launch', 'Open an app', app, ['app']),
  device('volume', 'Set the volume', {level: int(0, 100)}, ['level']),
  device('window', 'Position a window', {position: oneWord(['left', 'right', 'maximize', 'center'])}, ['position']),
  device('open_url', 'Open a link', address, ['address'], onPhone),
  device('browse', 'Open a link in a browser', {...app, ...address}, ['app', 'address']),
  device('maps', 'Search Maps', text, ['text'], onPhone),
  device('clipboard', 'Copy to the clipboard', text, ['text'], onPhone),
  device('reminder', 'Add a reminder', text, ['text'], {executors: ['phone']}),
  device('shortcut', 'Run a Shortcut', {name: chars(120)}, ['name'], {door: LOCAL}),
  device('ask_ai', "Ask the phone's own AI", text, ['text'], {executors: ['phone'], door: LOCAL, limit: 'model'}),
  device('session', 'Create an empty tmux session', {name: chars(120)}, [], {door: LOCAL}),
  device('note', 'Save a device note', text, ['text'], {
    ...onPhone,
    review: {connection: 'person', owner: 'today'},
    exposure: {
      agent: 'person',
      models: 'owner-turns',
      reason: 'Not for an agent: it uses notes_draft (plan 12, Inventory).'
    }
  }),

  keyed(
    'tasks.run',
    'Run a machine task',
    'Give a whole task to a provider on one machine. It is a shell as that user.',
    {
      machine: id,
      provider: id,
      goal: written,
      references,
      model: chars(120),
      effort: chars(32),
      mode: chars(32),
      wait
    },
    ['machine', 'provider', 'goal'],
    {
      effect: 'execute',
      scope: 'tasks:run',
      target: 'machine',
      executors: ['provider'],
      review: ASKED,
      timeoutMs: 600000,
      cancel: 'relay-stop',
      proof: ['reported_by_provider', 'dispatched'],
      size: 'large',
      limit: 'model',
      door: LOCAL,
      freeText: ['goal']
    }
  )
]

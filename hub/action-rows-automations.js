// The rows of workflows, goals and schedules. A change of a row raises its version (Contract R).
import {object, chars, bytes, list, id, value, ASKED, LOCAL, row, keyed, cursor, revision} from './action-row-forms.js'

const automation = scope => ({scope, door: LOCAL})

export const rows = [
  row(
    'automations.list',
    'List workflows',
    'List workflows, goals and schedules.',
    {cursor},
    [],
    automation('automation:read')
  ),
  row(
    'automations.read',
    'Read a workflow',
    'Read one workflow, goal or schedule.',
    {automation: id, revision},
    ['automation'],
    {...automation('automation:read'), target: 'automation'}
  ),
  keyed(
    'automations.draft',
    'Draft a workflow',
    'Draft a workflow. It starts nothing and saves nothing.',
    {
      name: chars(120),
      steps: list(
        object({title: chars(200), instructions: bytes(12288), machine: id, provider: id}, [
          'title',
          'instructions',
          'machine',
          'provider'
        ]),
        32
      ),
      automation: id,
      base_revision: revision
    },
    ['name', 'steps'],
    {
      ...automation('automation:draft'),
      effect: 'draft',
      target: 'automation',
      size: 'large',
      freeText: ['name', 'steps']
    }
  ),
  row(
    'automations.check',
    'Check a workflow',
    'Dry run a workflow or a draft. It uses no network, machine or paid model.',
    {automation: id, draft: id},
    [],
    {...automation('automation:draft'), target: 'automation'}
  ),
  keyed(
    'automations.run',
    'Run a workflow',
    'Start a named workflow or goal at the revision that was granted.',
    {automation: id, revision, input: list(object({name: chars(120), value}, ['name', 'value']), 16)},
    ['automation', 'revision'],
    {
      ...automation('automation:run'),
      effect: 'execute',
      target: 'automation',
      review: ASKED,
      timeoutMs: 600000,
      cancel: 'relay-stop',
      freeText: ['input']
    }
  )
]

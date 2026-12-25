// The rows of workflows, goals and schedules. A change of a row raises its version (Contract R).
import {
  object,
  chars,
  bytes,
  list,
  id,
  value,
  int,
  oneWord,
  references,
  MAX,
  ASKED,
  LOCAL,
  row,
  keyed,
  cursor,
  revision
} from './action-row-forms.js'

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
    'Draft a workflow. It starts nothing and saves nothing. A step holds at most 400 characters of instructions.',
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
      version: 2,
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
    // A value holds as much as the brief of a goal, which a workflow of a goal takes so.
    {
      automation: id,
      revision,
      input: list(object({name: chars(120), value: {...value, maxLength: 12288}}, ['name', 'value']), 16),
      references
    },
    ['automation', 'revision'],
    {
      ...automation('automation:run'),
      effect: 'execute',
      target: 'automation',
      review: ASKED,
      version: 2,
      timeoutMs: 600000,
      cancel: 'relay-stop',
      freeText: ['input']
    }
  ),
  row(
    'goals.list',
    'List goals',
    'List goals, or find them by words.',
    {goal: id, text: chars(200), cursor},
    [],
    automation('automation:read')
  ),
  row(
    'schedules.list',
    'List schedules',
    'List schedules and when they run next, or find them by words.',
    {schedule: id, text: chars(200), cursor},
    [],
    automation('automation:read')
  ),
  // It stays with the owner: no grant and no door holds it.
  keyed(
    'goals.change',
    'Change a goal',
    'Create or change a goal.',
    {
      goal: id,
      op: oneWord(['create', 'edit', 'stop', 'accept', 'cancel', 'remove', 'review']),
      brief: chars(12288),
      evidence: chars(700),
      references,
      machine: id,
      pin: object({machine: id, provider: id, model: chars(120), effort: chars(32), mode: chars(32)}),
      budget: object({calls: int(0, MAX), input: int(0, MAX), output: int(0, MAX)}),
      deadline: int(0, MAX),
      automation: id,
      hold: oneWord([
        'restored',
        'connection_ended',
        'connection_paused',
        'machine_removed',
        'automation_changed',
        'automation_deleted'
      ])
    },
    ['op'],
    {
      effect: 'commit',
      scope: 'owner',
      target: 'goal',
      size: 'large',
      review: {connection: 'person', owner: 'none'},
      door: {local: 'no', paired: 'no', hosted: 'no'},
      exposure: {agent: 'person', models: 'none', reason: 'Stays with the owner (plan 12, Inventory).'},
      freeText: ['brief', 'evidence']
    }
  )
]

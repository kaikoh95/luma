// The rows of luma.*. A change of a row raises its version (Contract R).
import {
  chars,
  bool,
  id,
  references,
  PRESS,
  ALL,
  ASKED,
  LOCAL,
  list,
  typed,
  row,
  keyed,
  cursor,
  position,
  wait,
  written
} from './action-row-forms.js'

// The seven luma.* rows are entry points and no steps, so no model is given one. They stay tools.
const CONTROL = {...typed, models: 'none'}
const STATUS = {scope: 'status', exposure: CONTROL}
const control = (name, title, line, over) =>
  row(name, title, line, {operation: id}, ['operation'], {
    effect: 'execute',
    target: 'run',
    retry: 'natural',
    exposure: CONTROL,
    ...over
  })
export const rows = [
  // The owner's paired browsers, phones and computers. Unpairing only takes access away.
  row(
    'devices.list',
    'List paired devices',
    'List the paired browsers, phones and computers.',
    {text: chars(200)},
    [],
    {
      scope: 'machines:read',
      door: LOCAL
    }
  ),
  keyed(
    'devices.unpair',
    'Unpair devices',
    'Unpair one, several or all of the paired devices, only when the person asks.',
    {devices: list(id, 20), all: bool},
    [],
    {scope: 'devices:propose', effect: 'commit', review: ASKED, door: LOCAL}
  ),
  row(
    'luma.status',
    'Status',
    'See what waits, runs or finished, and what this connection may do.',
    {since: position, include_text: bool},
    [],
    STATUS
  ),
  row(
    'luma.check',
    'Check',
    'Read the progress and result of one of your own operations.',
    {operation: id, key: chars(64), cursor, wait, include_text: bool},
    [],
    STATUS
  ),
  control('luma.stop', 'Stop', 'Stop one of your own runs, or withdraw a request that still waits.', STATUS),

  keyed(
    'luma.ask',
    'Ask Luma',
    'Ask Luma in words, or follow up in a chat.',
    {text: written, chat: id, machine: id, references, answer_only: bool, local_only: bool, wait},
    ['text'],
    {
      effect: 'execute',
      review: PRESS,
      timeoutMs: 600000,
      cancel: 'relay-stop',
      proof: [],
      size: 'large',
      limit: 'model',
      door: {...ALL, hosted: 'no-private-retrieval'},
      freeText: ['text'],
      exposure: CONTROL
    }
  ),
  keyed(
    'luma.steer',
    'Steer',
    'Add guidance to your own run, or choose one listed item. Guidance on a run the owner had to approve is kept and shown, not used.',
    {operation: id, text: written, question: id, choice: id},
    ['operation'],
    {effect: 'execute', target: 'run', limit: 'model', freeText: ['text'], exposure: CONTROL}
  ),
  control('luma.pause', 'Pause', 'Pause one of your own runs.'),
  control('luma.continue', 'Continue', 'Lift a pause that this connection set.')
]

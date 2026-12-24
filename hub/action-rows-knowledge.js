// The rows of Universes. A change of a row raises its version (Contract R).
import {chars, int, id, LOCAL, row, cursor, revision} from './action-row-forms.js'

export const rows = [
  row(
    'universe.search',
    'Search Universes',
    'Search the named Universes. Restricted entries are never returned.',
    {universe: id, text: chars(200), kind: chars(64), limit: int(1, 20), cursor},
    ['text'],
    {scope: 'universe:read', door: LOCAL}
  ),
  row(
    'universe.read',
    'Read a Universe entry',
    'Read one entry of a named Universe.',
    {universe: id, entry: id, revision},
    ['universe', 'entry'],
    {scope: 'universe:read', target: 'universe-entry', door: LOCAL}
  )
]

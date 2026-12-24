// The row of the web. A change of a row raises its version (Contract R).
import {chars, PRESS, keyed} from './action-row-forms.js'

export const rows = [
  keyed(
    'web.read',
    'Read a web page',
    'Read one public https page. No query is allowed. A host in other letters is given in its xn-- form.',
    {address: chars(495)},
    ['address'],
    {version: 4, scope: 'web:read', target: 'address', review: PRESS, timeoutMs: 30000, freeText: ['address']}
  )
]

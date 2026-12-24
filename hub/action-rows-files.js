// The rows of the files of a chat. A change of a row raises its version (Contract R).
import {chars, bytes, id, row, keyed, cursor, revision, position} from './action-row-forms.js'

export const rows = [
  row('files.list', 'List files', 'List the files of one of your chats.', {chat: id, cursor}, ['chat'], {
    target: 'chat'
  }),
  row(
    'files.read',
    'Read a file',
    'Read a range of a file in one of your chats.',
    {chat: id, file: id, from: position, to: position},
    ['chat', 'file'],
    {target: 'file'}
  ),
  row(
    'files.search',
    'Search files',
    'Search the files of one of your chats.',
    {chat: id, text: chars(200), cursor},
    ['chat', 'text'],
    {target: 'chat'}
  ),
  keyed(
    'files.write',
    'Save a file',
    'Save a text file in one of your chats.',
    {chat: id, name: chars(120), content: bytes(61440)},
    ['chat', 'name', 'content'],
    {effect: 'commit', target: 'chat', size: 'large', freeText: ['name', 'content']}
  ),
  keyed(
    'files.edit',
    'Edit a file',
    'Replace one passage of a file in your chat.',
    {chat: id, file: id, revision, find: bytes(4096), replace: bytes(12288)},
    ['chat', 'file', 'revision', 'find', 'replace'],
    {effect: 'commit', target: 'file', size: 'large', freeText: ['find', 'replace']}
  ),
  row(
    'files.verify',
    'Verify a file',
    'Compare a file of your chat with a SHA-256 digest.',
    {chat: id, file: id, sha256: {type: 'string', minLength: 64, maxLength: 64, pattern: '^[0-9a-f]{64}$'}},
    ['chat', 'file', 'sha256'],
    {target: 'file'}
  )
]

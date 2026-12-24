// The rows of chats. A change of a row raises its version (Contract R).
import {int, id, LOCAL, row, cursor} from './action-row-forms.js'

const chats = (name, title, line, properties, required, over) =>
  ['own', 'owner'].map(whose =>
    row(name + '.' + whose, title + (whose === 'own' ? '' : ' (owner)'), line, properties, required, {
      family: name.replaceAll('.', '_'),
      ...over,
      ...(whose === 'own' ? {} : {scope: 'owner_chats:read', door: LOCAL})
    })
  )
export const rows = [
  ...chats('chats.list', 'List chats', 'List chats that this connection may read.', {cursor, limit: int(1, 50)}, []),
  ...chats(
    'chats.read',
    'Read a chat',
    'Read one chat that this connection may read.',
    {chat: id, cursor, limit: int(1, 50)},
    ['chat'],
    {target: 'chat'}
  )
]

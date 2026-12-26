// @ts-check
// Who has which right is for access to say: this part only keeps data apart.
import {fromConnection} from './engine-contract.js'
import {sha} from './engine-identity.js'
import {computersOf} from './universe-home.js'

// The connection that a REF stands for, or null.
const connectionOf = ref => (ref.origin !== 'none' ? ref.origin.connection : ref.kind === 'connection' ? ref.id : null)

// What may be reached through all of these: the machines that every restriction names. 'none', or no field, is no
// restriction.
export const restriction = rows =>
  rows.reduce(
    (kept, {restrictedTo: only}) =>
      only === undefined || only === 'none'
        ? kept
        : kept === 'none'
          ? [...only]
          : kept.filter(machine => only.includes(machine)),
    'none'
  )

// The host of the route and the target machine, which is the coordinator's own where the request names none, each once.
export const turnReaders = ({host, target, coordinator}) =>
  [...new Set([host, target ?? coordinator])].filter(machine => machine !== null && machine !== undefined)

// A row of a member or of another connection, or a chat that is a member's, a device's or a web link's. A connection
// owns what it wrote, except a saved note, and what it asked for. The owner's own chats name no ownerOfChat. A REF does
// not tell a phone from another paired device, nor a verified web workspace from an unverified link, so every chat that
// names one of either is kept from a connection.
function anothers(item, connection) {
  if (item.author.kind === 'member') return true
  if (item.kind !== 'note' && item.author.kind === 'connection' && item.author.id !== connection) return true
  const asked = askedBy(item)
  if (asked !== null && asked !== connection) return true
  const chat = item.ownerOfChat
  if (chat === 'none') return false
  if (chat.account !== item.account || chat.kind === 'device' || chat.kind === 'web') return true
  const held = connectionOf(chat)
  return held !== null && held !== connection
}

// The scope under which a grant reads each kind. A draft has none: it is read by its own connection, or under the scope
// of the call that targets it.
const READING = {
  note: 'notes:read',
  media: 'media:read',
  universe: 'universe:read',
  'universe-entry': 'universe:read',
  automation: 'automation:read',
  schedule: 'automation:read',
  goal: 'automation:read',
  chat: 'owner_chats:read',
  file: 'owner_chats:read'
}

// Who asked for a schedule, an automation or a goal, as a connection, or null.
const askedBy = item =>
  ['schedule', 'automation', 'goal'].includes(item.kind) && item.body.requester
    ? connectionOf(item.body.requester)
    : null

// Its own chat and draft, what it wrote, but for a saved note, and what it asked for.
const isOwn = (item, connection) =>
  item.draftOf === connection ||
  (item.ownerOfChat !== 'none' && connectionOf(item.ownerOfChat) === connection) ||
  (item.kind !== 'note' && item.author.kind === 'connection' && item.author.id === connection) ||
  askedBy(item) === connection

// What a member who was given the owner's notes may read of the owner's. Never a chat, a chat's file, a draft, a clip,
// a withheld row or a row that another person wrote.
const SHARED = new Set(['note', 'media', 'universe', 'universe-entry', 'automation', 'schedule', 'goal'])
const sharedWith = (rights, item, universe) =>
  item.account === rights.shared &&
  SHARED.has(item.kind) &&
  !(item.kind === 'media' && item.body?.chat) &&
  item.author.kind !== 'member' &&
  item.withheld === false &&
  (!universe || universe.withheld === false) &&
  item.draftOf === 'none' &&
  item.ownerOfChat === 'none'

// Whether the rights hold this item under this scope. 'ask' holds none. Universes and automations have lists of their
// own, and the Universe list is judged with the rows above.
function granted(rights, scope, item) {
  if (!scope || scope === 'ask' || !rights.scopes.has(scope)) return false
  if (item.kind === 'universe' || item.kind === 'universe-entry') return true
  if (item.kind === 'automation')
    return rights.automations === 'all' || Boolean(rights.automations.get(scope)?.has(sha(item.body)))
  const named = rights.targets.get(scope)
  // A draft is judged by its note.
  return named === 'all' || Boolean(named?.has(item.kind === 'draft' ? item.body.note : item.id))
}

export function createIsolation({access, coordinator = null}) {
  function refuses(view, requester, item, readers, scope) {
    if (!item) return true
    const connected = fromConnection(requester),
      connection = connected ? requester.origin.connection : null
    const borrowed =
      item.account !== requester.account.id &&
      requester.account.standing === 'member' &&
      sharedWith(
        access.rights(view, requester),
        item,
        item.kind === 'universe-entry' ? view.row('universes', item.universe) : null
      )
    if (item.account !== requester.account.id && !borrowed) return true
    // A Universe row is its own Universe, and an entry is bound by the row of its Universe in all of it. Any other
    // item is bound by its Universe's computers alone: a locked Universe closes its entries and not its notes.
    const entry = item.kind === 'universe' || item.kind === 'universe-entry'
    const universe = !entry ? 'none' : item.kind === 'universe' ? item.id : item.universe
    const bound = universe === 'none' ? [item] : [item, view.row('universes', universe)]
    if (!bound.every(row => row?.status === 'known')) return true
    // What is withheld stays off the portal too.
    // A file of a chat that came in pieces is a row of media, and is read as every other file of a chat.
    const chats = item.kind === 'media' && Boolean(item.body?.chat)
    const kept = connected || requester.kind === 'web'
    if (kept && bound.some(row => row.withheld !== false)) return true
    if (item.draftOf !== 'none' && connection !== item.draftOf) {
      const shownTheCard =
        !connected &&
        (requester.kind === 'coordinator' || requester.kind === 'web') &&
        requester.account.standing === 'owner'
      if (!shownTheCard) return true
    }
    if (connected && anothers(item, connection)) return true
    // A program keeps what its grants give it: the computers of a Universe hide no item from it.
    const held = entry ? bound : connected ? [item] : [item, {restrictedTo: computersOf(view, item, coordinator)}]
    for (const {restrictedTo: only} of held) {
      if (only !== 'none' && (connected || only.length === 0 || !readers.every(machine => only.includes(machine))))
        return true
    }
    if (universe === 'none' && !connected) return false
    const rights = access.rights(view, requester)
    if (universe !== 'none' && rights.universes !== 'all' && !rights.universes.has(universe)) return true
    const reading = chats ? READING.file : READING[item.kind]
    return connected && !isOwn(item, connection) && !granted(rights, scope ?? reading, item)
  }
  // scope is that of the call's row, for its target alone. It has a default so that the shape stays the stand-in's.
  return {
    mayRead(view, requester, item, readers, scope = null) {
      return refuses(view, requester, item, readers, scope) ? 'not_found' : true
    }
  }
}

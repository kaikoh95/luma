// @ts-check
// The one catalogue of what is kept, and its door (Contract 5.22, STORAGE). It owns no data: each item is made from
// its own row, at each call, and never from what names it. Nothing here writes.
import {fromConnection} from './engine-contract.js'
import {noteName} from '../web/references.js'

const most = 50
// Contract 4G: a piece has 384 KiB.
const pieceBytes = 384 * 1024

export const kinds = Object.freeze([
  'recording',
  'attachment',
  'diagram',
  'workflow',
  'universe',
  'draft',
  'clip',
  'chat file'
])
const states = ['saved', 'draft', 'recoverable', 'unknown']

const fail = (code, status) => {
  throw Object.assign(new Error(code), {code, status})
}
const invalid = () => fail('invalid_input', 400)

const bytes = text => Buffer.byteLength(typeof text === 'string' ? text : '')
const timeOf = value => {
  const at = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(at) ? at : null
}
const lowered = value => String(value).normalize('NFKC').toLowerCase()
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
// Newest first, what has no time last, then by ID. A place is [at, id].
const compare = (a, b) =>
  (a[0] === b[0] ? 0 : a[0] === null ? 1 : b[0] === null ? -1 : b[0] - a[0]) || order(a[1], b[1])

const reference = (kind, workspace, id, sub, label) => ({
  v: 1,
  kind,
  workspace,
  id,
  universe: null,
  revision: null,
  sub,
  label: String(label).slice(0, 200)
})

// A recording is a file with sound, or one whose type is sound or video. The rest are attachments.
const fileKind = (type, sound) =>
  (sound !== null && sound !== undefined) || /^(audio|video)\//.test(type ?? '') ? 'recording' : 'attachment'

// The cursor is the place of the last item that was given, so an item that comes in moves none.
const toCursor = place => 's1.' + Buffer.from(JSON.stringify(place)).toString('base64url')
function fromCursor(cursor) {
  let place = /** @type {any} */ (null)
  try {
    if (cursor.startsWith('s1.')) place = JSON.parse(Buffer.from(cursor.slice(3), 'base64url').toString())
  } catch {}
  return Array.isArray(place) && place.length === 2 && typeof place[1] === 'string' ? place : invalid()
}

/**
 * @param {{index: any, universes?: ((view: any, asked: any) => any[])[],
 *   clips?: ((view: any, account: string, asked: any) => any[]) | null, isolation?: any,
 *   places: () => Record<string, {name: string, here: boolean, online: boolean}>}} parts
 */
export function createStorageCatalogue({index, universes = [], clips = null, isolation: usual = null, places}) {
  // Every item that this requester may read, in no order, each with the machine it lies on (null: this one).
  function gather(view, asked) {
    const {account, requester} = asked,
      isolation = asked.isolation ?? usual,
      rights = {account, isolation, requester}
    const standing = requester.account.standing,
      member = standing === 'member'
    const mine = row =>
      row.account === account &&
      (member ? row.author?.kind === 'member' && row.author.id === account : row.author?.kind !== 'member')
    const reads = row => !!row && mine(row) && isolation.mayRead(view, requester, row, ['none']) === true

    const held = new Map()
    const table = name => {
      if (!held.has(name)) held.set(name, new Map(view.rows(name).map(row => [row.id, row])))
      return held.get(name)
    }
    // A note without a title of its own has the name that its card shows.
    const noteTitle = row =>
      row.title ||
      noteName(
        row.body.text,
        (row.body.files ?? []).map(id => table('media').get(id)).find(file => file && file.status !== 'deleted')?.body
          .name
      )
    // The present owner of an item, with its title only where this reader may read that row.
    const from = (kind, id) => {
      const row = table(kind === 'note' ? 'notes' : 'chats').get(id)
      return row?.status === 'known' && reads(row)
        ? {kind, id, title: kind === 'note' ? noteTitle(row) : (row.title ?? '')}
        : null
    }

    const items = []
    let quota = 0
    const add = (kind, id, fields) =>
      items.push({
        id: kind + ':' + id,
        kind,
        title: '',
        from: null,
        state: 'saved',
        size: null,
        physical: null,
        at: null,
        machine: null,
        note: null,
        open: null,
        acts: [],
        ...fields
      })

    for (const row of table('media').values()) {
      if (row.status !== 'known' || !reads(row)) continue
      const {body} = row,
        title = row.title ?? body.name ?? ''
      add(fileKind(body.type, body.sound), row.id, {
        title,
        from: body.chat ? from('chat', body.chat) : from('note', body.note),
        size: body.size ?? null,
        physical: body.size ?? null,
        at: timeOf(body.createdAt),
        open: body.chat
          ? reference('media', row.workspace, row.id, null, title)
          : body.note
            ? reference('note', row.workspace, body.note, row.id, title)
            : null
      })
    }

    // An upload that was cut is its own item. It is judged by its note, and one whose note has no row counts as
    // withheld, because nothing says that it is not (Contract 4G).
    for (const row of table('uploads').values()) {
      // A file of a chat that was cut goes on from the message box, and goes with its chat.
      if (row.account !== account || row.chat || (row.state !== 'open' && row.state !== 'paused')) continue
      const note = table('notes').get(row.note)
      const judged = {
        kind: 'media',
        id: row.file,
        account: row.account,
        workspace: row.workspace,
        author: note?.author ?? (member ? {kind: 'member', id: account, label: 'none'} : {kind: 'owner', id: 'none'}),
        withheld: note ? note.withheld : true,
        restrictedTo: note?.restrictedTo ?? 'none',
        draftOf: 'none',
        ownerOfChat: 'none',
        universe: 'none',
        status: 'known',
        body: {}
      }
      if (!reads(judged)) continue
      const title = row.name ?? '',
        input = choice => ({upload: row.id, choice, note: row.note})
      add(fileKind(row.mime, row.sound), row.id, {
        title,
        from: from('note', row.note),
        state: 'recoverable',
        size: row.size,
        physical: (row.got ?? []).reduce(
          (sum, got, i) => (got === null ? sum : sum + Math.max(0, Math.min(pieceBytes, row.size - i * pieceBytes))),
          0
        ),
        acts: [
          {
            verb: 'recover',
            says: 'Attach "' + title + '" to its note again?',
            call: {door: 'notes.choose', input: input('attach')}
          },
          {
            verb: 'delete',
            says: 'Discard "' + title + '"? What was uploaded of it is deleted.',
            call: {door: 'notes.choose', input: input('discard')}
          }
        ]
      })
    }

    // Drawings and drawn workflows come from the one index, which judges each row for this requester.
    for (let cursor; ; ) {
      const page = index.page(view, {...rights, limit: most, ...(cursor === undefined ? {} : {cursor})})
      for (const row of page.items) {
        if (row.type !== 'drawing' && row.type !== 'workflow') continue
        const drawn = row.type === 'drawing',
          owner = table(row.kind === 'note' ? 'notes' : 'automations').get(row.owner),
          opened = index.open(view, {...rights, kind: row.kind, owner: row.owner, diagram: row.diagram})
        add(drawn ? 'diagram' : 'workflow', drawn ? row.owner + ':' + row.diagram : row.owner, {
          title: row.title,
          from: row.kind === 'note' ? from('note', row.owner) : null,
          size: opened ? bytes(opened.source) : null,
          at: timeOf(owner?.body.updatedAt ?? owner?.body.createdAt),
          open: drawn
            ? reference('diagram', row.workspace, row.diagram, null, row.title)
            : reference('automation', row.workspace, row.owner, null, row.title)
        })
      }
      if (page.cursor === null) break
      cursor = page.cursor
    }

    // Universes are the owner's alone.
    if (standing === 'owner')
      for (const list of universes)
        for (const row of list(view, {...asked, isolation})) {
          const files = table('universes').get(row.owner)?.body.files
          const size = Array.isArray(files) ? files.reduce((sum, file) => sum + file.size, 0) : null
          add('universe', row.owner, {
            title: row.title,
            size,
            physical: size,
            machine: row.machine ?? null,
            open: reference('universe', row.workspace, row.owner, null, row.title)
          })
        }

    for (const row of table('notes').values()) {
      if (row.status !== 'known' || row.body.draft !== true || !reads(row)) continue
      const title = noteTitle(row)
      add('draft', row.id, {
        title,
        state: 'draft',
        size: bytes(row.body.text),
        at: timeOf(row.body.updatedAt ?? row.body.createdAt),
        open: reference('note', row.workspace, row.id, null, title)
      })
    }

    // Only the app has the act of today for a clip.
    for (const clip of clips ? clips(view, account, {...asked, isolation}) : []) {
      if (clip.account !== account || !clip.file) continue
      quota += clip.file.size
      add('clip', clip.id, {
        title: clip.name ?? clip.file.name ?? '',
        size: clip.size ?? clip.file.size,
        physical: clip.file.size,
        at: timeOf(clip.createdAt),
        acts:
          requester.kind === 'coordinator'
            ? [{verb: 'delete', says: 'Delete this clip?', call: {today: 'clipboard', data: {delete: clip.id}}}]
            : []
      })
    }

    for (const row of table('files').values()) {
      if (row.status !== 'known' || !reads(row)) continue
      const title = row.body.name ?? row.title ?? ''
      add('chat file', row.id, {
        title,
        from: from('chat', row.body.chat),
        size: bytes(row.body.text),
        open: reference('file', row.workspace, row.id, null, title)
      })
    }
    return {items, quota, owner: standing === 'owner'}
  }

  function page(view, asked) {
    const {query = null, cursor = null, limit = most} = asked,
      wanted = asked.kinds ?? null,
      state = asked.state ?? null
    if (!Number.isInteger(limit) || limit < 1 || limit > most) invalid()
    if (wanted !== null && !(Array.isArray(wanted) && wanted.every(kind => kinds.includes(kind)))) invalid()
    if (state !== null && !states.includes(state)) invalid()
    const after = cursor === null ? null : fromCursor(cursor)

    const {items, quota, owner} = gather(view, asked)
    const known = places(),
      here = Object.keys(known).find(id => known[id].here) ?? 'none'
    const words = lowered(query ?? '')
      .split(/\s+/)
      .filter(Boolean)
    const all = items
      .map(({machine, ...item}) => {
        const id = machine ?? here,
          place = {machine: id, name: known[id]?.name ?? '', online: known[id]?.online === true}
        const blind = item.size === null
        return {
          ...item,
          // What lies on a machine that cannot be asked is unknown, and never 0.
          state: blind && !place.online ? 'unknown' : item.state,
          physical: owner ? item.physical : null,
          place,
          note: blind ? (place.online ? (item.kind === 'universe' ? 'locked' : 'unknown') : 'offline') : null
        }
      })
      .filter(item => {
        if (wanted !== null && !wanted.includes(item.kind)) return false
        if (state !== null && item.state !== state) return false
        const texts = [lowered(item.title), lowered(item.from?.title ?? '')]
        return words.every(word => texts.some(text => text.includes(word)))
      })
      .sort((a, b) => compare([a.at, a.id], [b.at, b.id]))

    const usage = {
      logical: 0,
      unknown: 0,
      physical: owner ? 0 : null,
      byKind: {},
      quota: {clips: {used: quota}}
    }
    for (const item of all) {
      const kind = (usage.byKind[item.kind] ??= {count: 0, logical: 0})
      kind.count++
      if (item.size === null) usage.unknown++
      else {
        usage.logical += item.size
        kind.logical += item.size
      }
      if (owner) usage.physical += item.physical ?? 0
    }

    const rest = after === null ? all : all.filter(item => compare([item.at, item.id], after) > 0)
    const given = rest.slice(0, limit)
    return {
      items: given,
      cursor: rest.length > given.length ? toCursor([given.at(-1).at, given.at(-1).id]) : null,
      total: all.length,
      usage
    }
  }

  return Object.freeze({page})
}

// ---- the door
const isText = (value, size) => typeof value === 'string' && value.length > 0 && value.length <= size
const fields = ['kinds', 'state', 'query', 'cursor', 'limit']

/** @param {{catalogue: {page: (view: any, asked: any) => any}}} parts */
export function storageDoors({catalogue}) {
  return Object.freeze({
    'storage.list': Object.freeze({
      read: true,
      lane: () => null,
      long: false,
      through: null,
      run: ({view, host, channel, requester, input}) => {
        // The catalogue is not there for a connection.
        if (fromConnection(requester)) fail('not_found', 404)
        if (!input || typeof input !== 'object' || !Object.keys(input).every(key => fields.includes(key))) invalid()
        const {kinds: wanted = null, state = null, query = null, cursor = null, limit} = input
        if (query !== null && query !== '' && !isText(query, 200)) invalid()
        if (cursor !== null && !isText(cursor, 2000)) invalid()
        // The answer is read on this machine, so this machine is its one reader. What is withheld is not there
        // for a relay (Contract 5.11): the portal's channel is the relay.
        const relay = channel.via === 'portal'
        const isolation = {
          mayRead: (seen, who, row) =>
            relay && row.withheld !== false ? 'not_found' : host.parts.isolation.mayRead(seen, who, row, [host.machine])
        }
        return catalogue.page(view, {
          account: channel.account.id,
          isolation,
          requester,
          kinds: wanted,
          state,
          query,
          cursor,
          limit: limit ?? most
        })
      }
    })
  })
}

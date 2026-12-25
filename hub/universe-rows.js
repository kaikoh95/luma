// @ts-check
// Contract 5.21, IDS and THE ROWS: the small rows that are made from a sealed graph, one for each Universe and entry.
// Pure: no store, no clock and no key. The caller hands in was, credential and digest.
import {createHash} from 'node:crypto'
import {parse} from '../web/references.js'
import {colourOf} from '../web/universe-colours.js'
import {universeId} from '../web/universe-crypto.js'
import {canonical} from './engine-identity.js'

// The words of today's field source that name an item, and the kind of that item.
const sourceKinds = new Map([
  ['notes', 'note'],
  ['chats', 'chat'],
  ['workflows', 'automation']
])

// What a Universe row says. A keeper writes anew every row of an older shape.
export const SHAPE = 2

const unique = list => [...new Set(list)]
const text = value => String(value ?? '')

// What a revision answers for. The version and the origin of a Universe row do not count. The keeper keeps
// digest(formOf(row)) as body.form of a row that it empties, and projectGraph compares with it.
export function formOf({title, restrictedTo, body}) {
  const {version, origin, form, at, arrow, ...rest} = body
  return {title, restrictedTo, body: rest}
}

function firstId(origin, scope) {
  if (origin === 'local') return scope.slice('luma-local:'.length)
  const hex = createHash('sha256').update(scope).digest('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
}

// The set that every part allows. No part: nothing is narrowed. Nothing left: nobody.
function intersection(parts) {
  if (!parts.length) return 'none'
  return unique(parts[0])
    .filter(id => parts.every(part => part.includes(id)))
    .sort()
}

function sourcesOf(source) {
  const found = []
  const [word, id, ...more] = text(source).split('/')
  if (sourceKinds.has(word) && !more.length && universeId.test(id)) found.push({kind: sourceKinds.get(word), id})
  for (const {reference} of parse(text(source))) if (reference?.id) found.push({kind: reference.kind, id: reference.id})
  const seen = new Map(found.map(one => [one.kind + ' ' + one.id, {kind: one.kind, id: one.id, revision: null}]))
  return [...seen.values()]
}

export function projectGraph({graph, version, origin, scope, account, workspace, machine, was, credential, digest}) {
  const rows = [],
    problems = [],
    used = new Set()
  const owner = {kind: 'owner', id: account, label: 'none'}
  const own = id => (id === 'mac' ? machine : id)
  const end = point => (point === 'machine:mac' ? 'machine:' + machine : point)

  // The origin of the row that stands under an ID, or null where no row of a graph does, or none says it.
  const originOf = row => {
    if (row?.kind === 'universe') return row.body.origin || null
    if (row?.kind === 'universe-entry') return was(row.universe)?.body.origin || null
    return null
  }
  // An ID goes to one row: the first of this document, and the local graph before the linked one.
  const take = id => {
    if (used.has(id) || (origin === 'linked' && originOf(was(id)) === 'local')) {
      problems.push({place: id, code: 'id_taken'})
      return false
    }
    used.add(id)
    return true
  }

  const row = ({kind, id, title, universe, restrictedTo, body, author = owner}) => {
    const made = {
      kind,
      id,
      revision: 1,
      title,
      account,
      workspace,
      author,
      draftedBy: null,
      withheld: false,
      restrictedTo,
      draftOf: 'none',
      ownerOfChat: 'none',
      universe,
      status: 'known',
      operation: null,
      digest: null,
      body
    }
    const old = was(id)
    if (old) {
      const form = formOf(made)
      const same =
        old.status === 'locked' && old.body.form !== undefined
          ? digest(form) === old.body.form
          : canonical(form) === canonical(formOf(old))
      made.revision = same ? old.revision : old.revision + 1
    }
    rows.push(made)
    return made
  }

  const all = [graph, ...(graph.universes || [])].map((space, i) => ({
    space,
    id: space.id || (i ? null : firstId(origin, scope))
  }))
  const spaces = all.filter(one => one.id && take(one.id))
  // The default is the one that the root names as home, else the first. Only the local document has one.
  const home = spaces.some(one => one.id === graph.home) ? graph.home : all[0].id

  for (const {space, id: universe} of spaces) {
    const entries = space.entries || []
    const themes = new Map((space.themes || []).map(theme => [theme.id, text(theme.title)]))
    const members = space.members ? unique(space.members.map(own)).sort() : null

    const incoming = new Map(),
      outgoing = new Map(),
      scoped = new Map()
    const add = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]))
    for (const edge of space.edges || []) {
      const from = end(edge.from),
        to = end(edge.to)
      if (edge.kind === 'arrow') {
        add(incoming, to, from)
        add(outgoing, from, to)
      }
      // A line narrows only with the field scope, whichever of its ends is the machine.
      if (edge.kind === 'line' && edge.scope === true) {
        for (const [point, other] of [
          [from, to],
          [to, from]
        ]) {
          if (other.startsWith('machine:')) add(scoped, point, other.slice('machine:'.length))
        }
      }
    }

    // First who has a row, so that next names those alone.
    const kept = []
    for (const entry of entries) {
      if (!entry.id || entry.id === 'system') continue
      const written = [entry.text, entry.words].filter(Boolean).join('\n\n')
      if ([entry.title, entry.text, entry.words, written].some(value => value && credential(text(value)))) {
        problems.push({place: entry.id, code: 'credential'})
        continue
      }
      if (take(entry.id)) kept.push({entry, written})
    }

    // What the walk reads upstream: an end is an entry, or a theme for all of its entries.
    const byId = new Map(kept.map(one => [one.entry.id, one.entry]))
    const groups = new Map()
    for (const entry of entries) for (const theme of entry.themes || []) add(groups, 'theme:' + theme, entry.id)

    const guidance = [],
      listed = []
    for (const {entry, written} of kept) {
      const themeIds = entry.themes || []
      const points = [entry.id, ...themeIds.map(theme => 'theme:' + theme)]
      const words = text(entry.scope)
        .split(',')
        .map(term => term.trim())
        .filter(term => /[\p{L}\p{N}]/u.test(term.normalize('NFKC')))

      const parts = []
      if (members) parts.push(members)
      if (entry.machine) parts.push([own(entry.machine)])
      for (const point of points) if (scoped.has(point)) parts.push(scoped.get(point))
      // Also an empty kept holds: what nobody read stays unread until the owner confirms.
      if (entry.kept) parts.push(entry.kept.map(own))
      const restrictedTo = intersection(parts)

      const ends = points.flatMap(point => outgoing.get(point) || [])
      const onMachines = unique(
        ends.filter(to => to.startsWith('machine:')).map(to => to.slice('machine:'.length))
      ).sort()
      const everywhere = entry.apply === 'relevant' || ends.includes('intelligence')
      const always =
        entry.use === 'instruction' && entry.apply === 'always' && (words.length > 0 || entry.global === true)
      const {learning, original} = entry
      // Every entry takes part unless the person says otherwise. A lesson whose source is gone, and that nobody
      // edited, stays out: its word was 'mention' before it was 'asked'.
      const asked = entry.apply === 'asked' || (learning && !learning.edited && entry.apply === 'mention')
      const apply = always ? 'always' : asked ? 'named' : 'found'
      const changed = entry.changedAt ?? entry.createdAt

      const next = unique(
        [...points.flatMap(point => incoming.get(point) || []), ...(entry.related || [])].flatMap(
          source => groups.get(source) || [source]
        )
      ).filter(id => id !== entry.id && byId.has(id) && byId.get(id).use !== 'instruction')

      const made = row({
        kind: 'universe-entry',
        id: entry.id,
        title: text(entry.title),
        universe,
        restrictedTo,
        author: learning && !learning.edited ? {kind: 'luma', id: 'learning', label: 'Luma'} : owner,
        body: {
          text: written,
          sources: sourcesOf(entry.source),
          next,
          apply,
          tags: (entry.tags || []).map(text),
          themes: themeIds.filter(theme => themes.has(theme)).map(theme => themes.get(theme)),
          scope: words,
          kind: text(entry.kind || 'Note'),
          learned: learning
            ? {
                event: learning.event ?? null,
                action: learning.action ?? null,
                at: learning.date ?? null,
                ...(learning.kind && {kind: learning.kind})
              }
            : null,
          original: original ? {id: original.id, name: text(original.name), type: text(original.type)} : null,
          foundOn: apply === 'found' && !everywhere && onMachines.length ? onMachines : null,
          ...(entry.everywhere === true && {everywhere: true}),
          ...(changed && {at: String(changed)}),
          ...(ends.includes('intelligence') && {arrow: true})
        }
      })
      listed.push(entry.id)
      if (apply === 'always')
        guidance.push({
          text: written,
          revision: made.revision,
          restrictedTo,
          scope: words,
          ...(entry.everywhere === true && {everywhere: true})
        })
    }

    const first = origin === 'local' && space === graph
    row({
      kind: 'universe',
      id: universe,
      title: text(space.name).trim() || (origin === 'linked' ? 'Linked Universe' : first ? 'Personal' : 'My Universe'),
      universe: 'none',
      restrictedTo: members || 'none',
      body: {
        entries: listed,
        links: spaces.filter(one => one.id !== universe).map(one => ({to: one.id, line: 'dotted'})),
        guidance: guidance.length ? guidance : null,
        origin,
        version,
        first,
        colour: colourOf(space.colour),
        shape: SHAPE,
        ...(origin === 'local' && universe === home && {default: true}),
        learning: space.settings?.learning !== false
      }
    })
  }

  // Gone: what this graph held before, by the rows of its Universes and its removed list, and has no row now.
  const present = new Set(rows.map(one => one.id))
  const candidates = new Set([
    ...all.flatMap(({space, id}) => [id, ...(space.entries || []).map(entry => entry.id)]),
    ...(graph.removed || []).map(removed => removed.id || all[0].id)
  ])
  const gone = []
  // A Set that grows while it is walked is walked to its new end.
  for (const id of candidates) {
    if (!id) continue
    const old = was(id)
    if (old?.kind !== 'universe' && old?.kind !== 'universe-entry') continue
    const from = originOf(old)
    if (from && from !== origin) continue
    if (old.kind === 'universe') {
      for (const entry of old.body.entries) candidates.add(entry)
      for (const link of old.body.links) candidates.add(link.to)
    }
    if (!present.has(id)) gone.push(id)
  }
  return {rows, gone, problems}
}

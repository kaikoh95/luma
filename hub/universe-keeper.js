// Contract 5.21, THE KEEPER: the rows of the table universes follow the sealed documents. A pass reads a document
// that moved on, projects it and writes what differs. When access ends the rows of that origin are emptied at once.
// The document is the truth and can always be read again, so nothing here is kept for a crash.
// No ts-check: hub/universe.js, which this file imports, holds model instructions.
import {canonical, sha} from './engine-identity.js'
import {credentialIn} from './universe.js'
import {formOf, projectGraph, SHAPE} from './universe-rows.js'

export const origins = Object.freeze(['local', 'linked'])
const ended = ['locked', 'paused', 'expired', 'none']
const every = 60_000
const earlier = 5

const uprev = (id, revision) => `uprev_${id}_${revision}`
const isEmptied = row => row.status === 'locked' && row.body.form !== undefined

// The rows of one origin as they stand: its Universes by body.origin, and the entries of those. THE DOCUMENT ROW
// names no origin and is never among them.
export function rowsOf(view, origin) {
  const rows = view.rows('universes')
  const spaces = new Set(rows.filter(row => row.kind === 'universe' && row.body.origin === origin).map(row => row.id))
  return rows.filter(row =>
    row.kind === 'universe' ? spaces.has(row.id) : row.kind === 'universe-entry' && spaces.has(row.universe)
  )
}

// The earlier texts that an entry row has, as changes that take them away. They lie just below its revision.
function withoutEarlier(view, row) {
  const changes = []
  if (row.kind !== 'universe-entry') return changes
  for (let revision = row.revision - 1; revision >= 1 && revision >= row.revision - earlier - 1; revision--)
    if (view.text(uprev(row.id, revision))) changes.push({table: 'texts', id: uprev(row.id, revision), value: null})
  return changes
}

export function createUniverseKeeper({
  journal,
  clock,
  account,
  workspace,
  machine,
  sources,
  digest = sha,
  forget = () => {}
}) {
  const {view} = journal
  const work = new Set()
  const lanes = {local: {running: false, again: false}, linked: {running: false, again: false}}
  const last = {local: {at: null, problems: []}, linked: {at: null, problems: []}}
  let closed = false,
    tick = null,
    armed = null

  const track = promise => {
    const done = promise.catch(() => {}).finally(() => work.delete(done))
    work.add(done)
    return done
  }

  // A row without its content. It keeps who it is, its revision and the digest of the form that it had, so that an
  // entry that did not change comes back under its old revision.
  function emptied(row) {
    const form = digest(formOf(row))
    if (row.kind === 'universe') {
      const {origin, version, learning, guidance, first, colour, shape, default: chosen} = row.body
      return {
        ...row,
        status: 'locked',
        // The names of a document cannot be read without its key.
        title: origin === 'linked' ? 'Linked Universe' : '',
        body: {
          entries: [],
          links: [],
          guidance: guidance ? [] : null,
          origin,
          version,
          learning,
          // Which one is the oldest, and its colour, are not content: where a thing belongs still needs them.
          first,
          colour,
          shape,
          ...(chosen && {default: true}),
          form
        }
      }
    }
    return {
      ...row,
      status: 'locked',
      title: '',
      body: {
        text: '',
        sources: [],
        next: [],
        apply: 'named',
        tags: [],
        themes: [],
        scope: [],
        kind: '',
        learned: null,
        original: null,
        foundOn: null,
        form
      }
    }
  }

  // ACCESS ENDS: one flushed transact, before any work that waits. A row that is emptied already stays as it is.
  // What was made from the rows for searching goes in the same moment.
  const end = origin => {
    forget()
    return journal.transact(
      now => {
        const changes = []
        for (const row of rowsOf(now, origin)) {
          if (isEmptied(row)) continue
          changes.push({table: 'universes', id: row.id, value: emptied(row)}, ...withoutEarlier(now, row))
        }
        return {entries: [], changes, value: null}
      },
      {flush: true, lane: 'owner'}
    )
  }

  // The words of the text originals of each entry, which the projection puts behind its text.
  async function withWords(source, graph) {
    const space = async one => ({
      ...one,
      entries: await Promise.all(
        (one.entries || []).map(async entry =>
          entry.original || entry.files?.length ? {...entry, words: await source.words(entry)} : entry
        )
      )
    })
    return {...(await space(graph)), universes: await Promise.all((graph.universes || []).map(space))}
  }

  // The rows of a document that was read: those that differ are written, and every row of this origin that the
  // document no longer has goes, with its earlier texts. The origin of a row is taken before anything changes.
  function write(origin, {scope, version, graph}) {
    return journal.transact(
      now => {
        // Access that ended while the document was read: its rows are empty, and stay so.
        if (sources[origin].state() !== 'open') return {entries: [], changes: [], value: null}
        const before = new Map(rowsOf(now, origin).map(row => [row.id, row]))
        const {rows, problems} = projectGraph({
          graph,
          version,
          origin,
          scope,
          account,
          workspace,
          machine,
          was: id => now.row('universes', id),
          credential: credentialIn,
          digest
        })
        const stands = new Set(rows.map(row => row.id))
        const changes = []
        for (const row of rows) {
          const old = now.row('universes', row.id)
          if (old && canonical(old) === canonical(row)) continue
          changes.push({table: 'universes', id: row.id, value: row})
          if (!old) continue
          const kept =
            before.has(old.id) &&
            old.kind === 'universe-entry' &&
            old.status === 'known' &&
            old.revision !== row.revision
          if (kept) {
            const text = JSON.stringify(old.body),
              bytes = Buffer.from(text),
              id = uprev(old.id, old.revision)
            changes.push({
              table: 'texts',
              id,
              value: {id, author: old.author, text, bytes: bytes.length, sha: sha(bytes)}
            })
            const oldest = uprev(old.id, old.revision - earlier)
            if (now.text(oldest)) changes.push({table: 'texts', id: oldest, value: null})
            // A row that another origin held, and an emptied one, have no earlier text that holds.
          } else if (!before.has(old.id)) changes.push(...withoutEarlier(now, old))
        }
        for (const old of before.values())
          if (!stands.has(old.id))
            changes.push({table: 'universes', id: old.id, value: null}, ...withoutEarlier(now, old))
        // Where an entry stands is told with each problem, so that a list can count them for a Universe.
        const home = new Map()
        for (const one of [graph, ...(graph.universes || [])])
          for (const entry of one.entries || []) if (one.id) home.set(entry.id, one.id)
        const first = rows.find(row => row.kind === 'universe')?.id ?? null
        return {
          entries: [],
          changes,
          value: problems.map(problem => ({...problem, universe: home.get(problem.place) ?? first}))
        }
      },
      {lane: 'background'}
    )
  }

  async function pass(origin) {
    const source = sources[origin]
    if (ended.includes(source.state())) return end(origin)
    try {
      const version = await source.version()
      if (version === null) return
      const spaces = rowsOf(view, origin).filter(row => row.kind === 'universe')
      if (
        spaces.length &&
        spaces.every(row => row.status === 'known' && row.body.version === version && row.body.shape === SHAPE)
      )
        return
      const read = await source.read()
      const problems = await write(origin, {...read, graph: await withWords(source, read.graph)})
      if (problems) last[origin] = {at: clock.now(), problems}
    } catch {
      // A read that failed takes nothing away. Access that ended meanwhile does.
      if (ended.includes(source.state())) await end(origin)
    }
  }

  // The end of the linked access comes by the clock, without a request.
  function arm() {
    armed?.abort()
    armed = null
    if (closed) return
    const until = sources.linked.until()
    if (typeof until !== 'number' || ended.includes(sources.linked.state())) return
    const mine = (armed = new AbortController())
    clock.sleep(Math.max(0, until - clock.now()), mine.signal).then(() => {
      if (!mine.signal.aborted) changed('linked')
    })
  }

  function changed(origin) {
    if (closed || !origins.includes(origin)) return
    // Nothing that still reads may hold back an end of access.
    if (ended.includes(sources[origin].state())) track(end(origin))
    const lane = lanes[origin]
    if (lane.running) {
      lane.again = true
      return
    }
    lane.running = true
    track(
      (async () => {
        try {
          do {
            lane.again = false
            await pass(origin).catch(() => {})
          } while (lane.again && !closed)
        } finally {
          lane.running = false
          if (origin === 'linked') arm()
        }
      })()
    )
  }

  return {
    // Until the first good read nothing is known of what happened to the linked access while the host was away.
    async start() {
      await end('linked')
      tick = clock.every(every, () => {
        if (!ended.includes(sources.linked.state())) changed('linked')
      })
      for (const origin of origins) changed(origin)
    },
    changed,
    async settled() {
      while (work.size) await Promise.all(work)
    },
    // For a pass that runs now, and at most this long. null where none runs, so that nothing waits a turn for it.
    waiting(most) {
      if (!work.size) return null
      const done = new AbortController()
      return Promise.race([this.settled(), clock.sleep(most, done.signal)]).then(() => done.abort())
    },
    state: origin => ({
      state: sources[origin].state(),
      until: sources[origin].until(),
      at: last[origin].at,
      problems: last[origin].problems
    }),
    sources,
    close() {
      closed = true
      tick?.()
      armed?.abort()
    }
  }
}

// @ts-check
// The built-in nodes of the map: Workflows (the layer around Luma), Notes, Goals and Schedules. They are drawn from
// the doors that their pages read and are stored nowhere, so there is nothing of them to delete or to rename.

export const BUILTINS = ['workflows', 'notes', 'goals', 'schedules']
export const FRAMES = BUILTINS.slice(1)

export const builtinTitles = {workflows: 'Workflows', notes: 'Notes', goals: 'Goals', schedules: 'Schedules'}
const doors = {
  workflows: 'workflows.list',
  notes: 'notes.heads',
  goals: 'workflows.goals',
  schedules: 'workflows.schedules'
}
const MORE = 24
const MOST = 96
// No door answers more rows than this at once.
const PAGE = 50

/**
 * @typedef {{items: {id: string, title?: string}[], total: number, limit: number, loaded: boolean, failed: boolean, turn: number}} Built
 * @param {{SHELL?: any, narrow?: () => boolean, universe?: string | null}} [ports] universe is that of the map
 */
export function createBuiltin({SHELL, narrow = () => false, universe = null} = {}) {
  const first = key => (key === 'workflows' ? (narrow() ? 5 : 8) : narrow() ? 6 : 12)
  /** @type {Record<string, Built>} */
  const nodes = Object.fromEntries(
    BUILTINS.map(key => [key, {items: [], total: 0, limit: 0, loaded: false, failed: false, turn: 0}])
  )
  const watchers = new Set()
  // A browser reads notes once it is enrolled, which the page of notes does at its first visit. The map does the
  // same, once, so that Notes is not out of reach before that visit.
  /** @type {Promise<void> | null} */
  let joining = null
  const join = () =>
    (joining ??= (async () => {
      const [{openNotes}, {pageClock}] = await Promise.all([import('./note-link.js'), import('./engine-client.js')])
      const found = await openNotes({shell: SHELL, client: SHELL.engine, clock: pageClock})
      found.dispose()
    })())
  const tell = key => {
    for (const run of watchers) run(key)
  }

  async function load(key, joined = false) {
    const engine = SHELL?.engine
    if (!engine) return
    const node = nodes[key]
    const turn = ++node.turn
    node.limit ||= first(key)
    try {
      const items = []
      let cursor = null,
        total = 0
      do {
        const found = await engine.call(doors[key], {
          limit: Math.min(PAGE, node.limit - items.length),
          ...(cursor ? {cursor} : {}),
          ...(universe && {universe})
        })
        items.push(...found.items)
        cursor = found.next
        total = found.total ?? items.length
      } while (cursor && items.length < node.limit)
      if (turn !== node.turn) return
      Object.assign(node, {items: items.slice(0, node.limit), total, loaded: true, failed: false})
    } catch {
      if (turn !== node.turn) return
      if (key === 'notes' && SHELL.surface === 'portal' && !joined) {
        // Whatever this cannot mend, the second read says.
        await join().catch(() => {})
        return load(key, true)
      }
      Object.assign(node, {loaded: true, failed: true})
    }
    tell(key)
  }

  return {
    node: key => nodes[key],
    /** True while "more" can still add rows to the map. */
    more: key => key !== 'workflows' && nodes[key].total > nodes[key].items.length && nodes[key].limit < MOST,
    watch(run) {
      watchers.add(run)
      return () => watchers.delete(run)
    },
    // Reads what was not read yet, and with again everything.
    start(again = false) {
      for (const key of BUILTINS) if (again || !nodes[key].limit) void load(key)
    },
    // What a press inside a node asks for: 'open:notes', 'star:notes:ID', 'more:notes' or 'retry:notes'.
    press(act) {
      const [what, key, id] = act.split(':')
      if (what === 'open') SHELL?.go?.(key)
      else if (what === 'star') SHELL?.go?.(key, key === 'goals' || key === 'schedules' ? {open: id} : id)
      else if (what === 'retry') void load(key)
      else if (what === 'more') {
        nodes[key].limit = Math.min(MOST, nodes[key].limit + MORE)
        void load(key)
      }
    }
  }
}

// The whole numbers of the four, for the sheet of System. One that cannot be read is left out.
export async function builtinTotals(SHELL) {
  const engine = SHELL?.engine
  if (!engine) return []
  const read = async key => {
    try {
      const found = await engine.call(doors[key], {limit: 1})
      return Number.isSafeInteger(found.total) ? found.total + ' ' + builtinTitles[key].toLowerCase() : ''
    } catch {
      return ''
    }
  }
  return (await Promise.all(BUILTINS.map(read))).filter(Boolean)
}

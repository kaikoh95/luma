// @ts-check
// What a product gets from the shell it is mounted in, the same in the app and in the portal (Contract 5.2).
import {createClient, pageClock} from './engine-client.js'
import {kindOf, loadingShell, sheets} from './loading-shell.js'
import {createUniverseNow} from './universe-now.js'

const CONTRACT = 1

export function createShell({
  surface,
  send,
  today,
  state,
  go,
  toast,
  modal,
  scope,
  online,
  doors,
  openTab,
  title,
  mood,
  clock,
  document = globalThis.document,
  uuid,
  keep
}) {
  const newClient = () => createClient({send, surface, clock, uuid})
  const engineOf = () => {
    const engine = state()?.engine
    return engine?.contract === CONTRACT ? engine : null
  }
  let client = newClient(),
    seen = scope(),
    disposed = false
  // The news of connected agents that this page has shown, and what takes each band away again.
  const told = new Set(),
    bands = []
  // The card of a program that asks to use Luma, made when the first one asks.
  /** @type {Promise<any> | null} */
  let requests = null
  // One record for each name, and for each host the record that is wanted in it.
  const records = new Map(),
    wanted = new Map()

  const kinds = new Map()
  const blocks = Object.freeze({
    add(kind, draw) {
      if (kinds.has(kind)) throw new Error('block_taken')
      kinds.set(kind, draw)
    },
    draw: (host, item, shell) => kinds.get(item.kind)?.(host, item, shell) ?? null
  })
  // The Universe of this window. Nothing is read until a label starts it.
  const universe = createUniverseNow({
    call: (entry, input) => client.call(entry, input),
    ready: () => !disposed && engineOf() !== null,
    member: () => state()?.engine?.role === 'member',
    key: keep ?? (() => scope() ?? null),
    online: () => online?.() !== false,
    clock: clock ?? pageClock,
    document
  })
  // A change of mood means that something began, waits or ended.
  let moodNow = 'idle'
  const felt = value => {
    mood?.(value)
    if (value === moodNow) return
    moodNow = value
    void universe.api.refresh()
  }
  const shell = Object.freeze({
    surface,
    today,
    state,
    go,
    toast,
    modal,
    scope,
    online,
    doors,
    ...(openTab && {openTab}),
    title,
    mood: felt,
    universe: universe.api,
    blocks,
    get engine() {
      return engineOf() && !disposed ? client : null
    }
  })

  // A product mounts into an element of the shell, so that its nodes can leave a host and come back, to the same
  // host or to one that was drawn anew. display:contents keeps that element out of the layout.
  function newRecord(name, host) {
    const element = document.createElement('div')
    element.style.display = 'contents'
    return {name, host, element, mount: null, pending: null, loading: null, failed: false, shown: false, dead: false}
  }
  function drop(record) {
    record.dead = true
    record.loading?.cancel()
    record.element.remove()
    records.delete(record.name)
    release(record)
  }
  // The host may be wanted by another name by now, and that one stays.
  function release(record) {
    if (wanted.get(record.host) === record) wanted.delete(record.host)
  }
  // Another name takes the host. A MOUNT is parked and keeps its state. What never mounted is forgotten.
  function leave(record) {
    if (!record.mount) return drop(record)
    release(record)
    if (!record.shown) return
    record.shown = false
    record.mount.park()
    record.element.remove()
  }
  function reset() {
    universe.reset()
    for (const record of [...records.values()]) {
      drop(record)
      // One product that fails to dispose must not keep the others of an account alive.
      try {
        record.mount?.dispose()
      } catch (error) {
        console.error(error)
      }
    }
    wanted.clear()
    for (const dispose of bands.splice(0))
      try {
        dispose()
      } catch (error) {
        console.error(error)
      }
    told.clear()
    requests?.then(made => made.dispose()).catch(() => {})
    requests = null
  }
  // Nothing of one account is seen by the next.
  function checkScope() {
    if (disposed || scope() === seen) return false
    seen = scope()
    reset()
    client.close()
    client = newClient()
    return true
  }

  // News of connected agents (Contract 5.2), each item once for a page.
  function ask(asking) {
    if (!requests && !asking.length) return
    const account = seen
    requests ??= Promise.all([import('./agent-request.js'), import('./connected-agents.js')]).then(
      async ([card, product]) => {
        await sheets(document, product.styles)
        return card.agentRequests(shell, {
          document,
          choose: connection => {
            product.choose(connection)
            go('pool')
          }
        })
      }
    )
    requests
      .then(made => {
        checkScope()
        if (!disposed && seen === account) made.update(asking)
      })
      .catch(error => {
        requests = null
        console.error(error)
      })
  }

  function tell(state) {
    const engine = state?.engine
    if (engine?.contract !== CONTRACT) return
    ask(engine.agents?.asking ?? [])
    const key = item => JSON.stringify([item.connection, item.what, item.at])
    const fresh = (engine.agents?.news ?? []).filter(item => !told.has(key(item)))
    if (!fresh.length) return
    for (const item of fresh) told.add(key(item))
    const account = seen
    import('./connected-agents.js')
      .then(async product => {
        await sheets(document, product.styles)
        checkScope()
        if (!disposed && seen === account) bands.push(product.news(shell, fresh))
      })
      .catch(error => {
        // Not shown, so the next state hands it over again.
        for (const item of fresh) told.delete(key(item))
        console.error(error)
      })
  }

  async function start(record, load) {
    record.loading = loadingShell(record.element, {label: 'Loading', kind: kindOf(record.name, record.seed), document})
    const skeleton = record.element.firstChild
    const gone = () => {
      checkScope()
      return record.dead
    }
    try {
      const product = await load()
      if (gone()) return null
      // The skeleton stands on until the sheets of the first view are there (styles of the product).
      if (product.styles) {
        await sheets(document, product.styles)
        if (gone()) return null
      }
      record.mount = product.mount(record.element, shell, record.seed)
      keepUntilContent(record, skeleton)
      return record.mount
    } catch (error) {
      if (gone()) return null
      console.error(error)
      record.failed = true
      // Whatever the product left in its element goes, its own loading state too, and the error stands alone.
      record.element.replaceChildren()
      loadingShell(record.element, {label: 'Loading', document}).fail('This page did not load.', () => {
        record.failed = false
        record.pending = start(record, load)
      })
      return null
    } finally {
      record.pending = null
    }
  }

  // The shape stays until the page has its first content. Where the product asked for a loading state of its own,
  // that one took this over and cancel does nothing.
  function keepUntilContent({element, loading}, skeleton) {
    const drawn = () => [...element.childNodes].some(node => node !== skeleton)
    if (drawn()) return loading.cancel()
    const Observer = document.defaultView?.MutationObserver
    if (!Observer) return
    const watch = new Observer(() => {
      if (!drawn()) return
      watch.disconnect()
      loading.cancel()
    })
    watch.observe(element, {childList: true})
  }

  function mount(name, host, load, seed) {
    if (disposed) return Promise.resolve(null)
    checkScope()
    const there = wanted.get(host)
    if (there && there.name !== name) leave(there)
    let record = records.get(name)
    if (!record) records.set(name, (record = newRecord(name, host)))
    else release(record)
    const came = !record.shown || record.host !== host || ![...host.childNodes].includes(record.element)
    record.host = host
    // Where the load is still out, the latest seed is the one to mount with.
    record.seed = seed
    wanted.set(host, record)
    if (came) host.replaceChildren(record.element)
    record.shown = true
    if (record.mount) {
      record.mount.update(state(), seed)
      return Promise.resolve(record.mount)
    }
    // A load that failed waits for Try again: a shell mounts at every draw, and that is no retry.
    if (record.failed) return Promise.resolve(null)
    record.pending ??= start(record, load)
    return record.pending
  }

  return {
    shell,
    universe,
    // Does this state have an engine? Every class runs on it, so the name decides nothing (Contract 6.3).
    on: () => engineOf() !== null,
    mount,
    // For a page of today that follows: no other name is then mounted in the host.
    park(name) {
      const record = records.get(name)
      if (record) leave(record)
    },
    update(next) {
      if (disposed || checkScope()) return
      for (const record of records.values()) if (record.shown) record.mount?.update(next)
      tell(next)
      universe.update()
    },
    dispose() {
      if (disposed) return
      disposed = true
      reset()
      universe.dispose()
      client.close()
    }
  }
}

/**
 * The seed that a shell mounts a page with (Contract 5.18): the page of workflows and that of notes get the ID that
 * go was given. The pages of goals and schedules get the {draft} that go was given, which opens their form, or the
 * {open} of one row, which opens that row.
 * A shell calls went in its go and seed where it mounts. arrived says that the page was not the mounted one before.
 * The ID stays while the page stays, and is gone once the page was left and is reached again without a go.
 */
export function pageSeeds() {
  /** @type {{page: string, id: any} | null} */
  let wanted = null
  let fresh = false
  /** @type {string | null} the address that was last followed */
  let followed = null
  /** @type {{id: any} | null} one object for each go, so that a page takes it once */
  let given = null
  return {
    /** @param {string} page @param {string | {draft: object}} [id] */
    went(page, id) {
      wanted = id ? {page, id} : null
      given = null
      fresh = true
    },
    // What an address names, of a goal, a schedule or a workflow. Followed once, also where the page is mounted
    // only after the computer has answered. Call it before seed.
    /** @param {string} page @param {string | null | undefined} id */
    linked(page, id) {
      const key = id ? page + '/' + id : null
      if (key === followed) return
      followed = key
      if (!id || (wanted?.page === page && (wanted.id.open ?? wanted.id) === id)) return
      this.went(page, page === 'workflows' ? id : /** @type {any} */ ({open: id}))
    },
    /** @param {string} page @param {boolean} arrived */
    seed(page, arrived) {
      if (arrived && !fresh) wanted = null
      fresh = false
      if (wanted?.page !== page) return null
      if (page === 'workflows' || page === 'notes') return (given ??= {id: wanted.id})
      return (page === 'goals' || page === 'schedules') && (wanted.id.draft || wanted.id.open) ? wanted.id : null
    }
  }
}

// @ts-check
// Contract 5.21, WHAT A DROP MEANS. The map draws and calls this at the release of a drag. No drawing and no
// pointer code is here, and nothing about rights is decided here: check and effect of the client do that.
import {universeId} from './universe-crypto.js'

/** @typedef {string[]|'none'} Readers the machines an entry is held to, or 'none' where it is not narrowed */
/** @typedef {Record<string, {before: Readers, after: Readers}>} Effect */

/** @param {string[]} names */
const list = names => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1))
/** @param {{before: Readers, after: Readers}} change the machines that could read it and could not before */
const added = ({before, after}) =>
  before === 'none' ? [] : after === 'none' ? ['*'] : after.filter(id => !before.includes(id))
/** @param {unknown} id */
const bare = id => (typeof id === 'string' && id.startsWith('theme:') ? id.slice(6) : id || null)
/** @param {any} error */
const oneLine = error =>
  String(error?.message || '')
    .split('\n')[0]
    .trim() || 'That change could not be saved.'
/** @param {string[]} parts @param {number} rest */
const some = (parts, rest) => [...parts, ...(rest > 0 ? [rest + ' more'] : [])]

/**
 * @param {{client: any, say: (text: string) => void, ask: (text: string) => Promise<boolean>, changed: () => void, name?: (machineId: string) => string}} ports
 */
export function createMapLines({client, say, ask, changed, name}) {
  // A machine is named by name(id), and by its ID where no name is handed in or it knows none.
  /** @param {string[]} machines */
  const named = machines => list(machines.map(id => (id === '*' ? 'every machine' : name?.(id) || id)))
  /** @param {Readers} readers */
  const where = readers =>
    readers === 'none' ? 'on every machine' : readers.length ? 'on ' + named(readers) : 'on no machine'

  /** @param {string} text */
  const refuse = text => {
    say(text)
    return false
  }

  // One change: its effect is said, a wider one is asked, and then it is written. A wider one is written with
  // what it was held to and confirmed at once, which the map takes as one undo step.
  /** @param {string} meaning @param {unknown} change @param {() => Promise<unknown>} write */
  async function commit(meaning, change, write) {
    let wrote = false
    try {
      /** @type {Effect} */
      const effect = await client.effect(change)
      const ids = Object.keys(effect)
      const wider = ids.filter(id => added(effect[id]).length)
      /** @type {Map<string, string>} */
      const titles = new Map()
      if (ids.length) for (const entry of (await client.snapshot()).entries) titles.set(entry.id, entry.title)
      /** @param {string} id */
      const title = id => '“' + (titles.get(id) || 'An entry') + '”'
      const then = some(
        ids.slice(0, 3).map(id => title(id) + ' can then be used ' + where(effect[id].after)),
        ids.length - 3
      )
      say(
        [meaning, ids.length ? then.join('. ') + '.' : ''].filter(Boolean).join(' ') ||
          'No entry changes where it can be used.'
      )
      if (wider.length) {
        const more = some(
          wider.slice(0, 3).map(id => title(id) + ' also on ' + named(added(effect[id]))),
          wider.length - 3
        )
        if (!(await ask('This widens where entries can be used: ' + more.join('; ') + '. Allow it?'))) return false
      }
      await write()
      wrote = true
      if (wider.length) await client.confirmWider(wider)
      changed()
      return true
    } catch (error) {
      say(oneLine(error))
      if (wrote) changed()
      return wrote
    }
  }

  return {
    /** @param {unknown} from @param {unknown} to */
    allowed: (from, to) => client.check({from, to}).ok === true,

    // A new line. One that ends at a machine holds its other end to that machine.
    /** @param {{from: string, to: string, arrow?: boolean}} ends */
    async add({from, to, arrow = false}) {
      const {ok, says} = client.check({from, to, arrow})
      if (!ok) return refuse(says)
      const line = arrow
        ? {from, to, arrow}
        : {from, to, ...([from, to].some(id => id.startsWith('machine:')) ? {scope: true} : {})}
      return commit(says, {line}, () => client.line(line))
    },

    /** @param {{edge: string|{id: string}, end: 'from'|'to', to: string}} drop */
    async move({edge, end, to}) {
      const id = typeof edge === 'object' ? edge?.id : edge
      let row
      try {
        row = (await client.snapshot()).edges?.find((/** @type {{id: string}} */ item) => item.id === id)
      } catch (error) {
        return refuse(oneLine(error))
      }
      if (!row || (end !== 'from' && end !== 'to')) return refuse('That line is no longer on the map.')
      const {ok, says} = client.check({from: row.from, to: row.to, [end]: to})
      if (!ok) return refuse(says)
      const meaning = row.kind === 'line' ? says : 'The arrow keeps its direction and its label.'
      return commit(meaning, {moveLine: [id, end, to]}, () => client.moveLine(id, end, to))
    },

    // A membership: into a theme (from null), out of one (to null), or from one into another, in one write.
    /** @param {{entry: string, from?: string|null, to?: string|null}} drop */
    async join({entry, from = null, to = null}) {
      const [out, into] = [bare(from), bare(to)]
      if (typeof entry !== 'string' || !universeId.test(entry))
        return refuse('Only an entry becomes a member of a theme.')
      if (out === into) return refuse('The entry stays where it is.')
      let meaning = ''
      if (into) {
        const {ok, says} = client.check({from: entry, to: 'theme:' + into})
        if (!ok) return refuse(says)
        meaning = says
      }
      /** @param {any} graph */
      const update = graph => {
        const row = graph.entries.find((/** @type {{id: string}} */ item) => item.id === entry)
        if (!row) throw Error('That entry is no longer on the map.')
        if (out && !row.themes.includes(out)) throw Error('The entry is no longer in that theme.')
        if (into && !graph.themes.some((/** @type {{id: string}} */ theme) => theme.id === into))
          throw Error('That theme is no longer on the map.')
        if (into && row.themes.includes(into)) throw Error('The entry is in that theme already.')
        row.themes = out
          ? row.themes.flatMap((/** @type {string} */ id) => (id !== out ? [id] : into ? [into] : []))
          : [...row.themes, into]
      }
      return commit(meaning, update, () => client.change(update))
    },

    /** @param {string|{id: string}} edge */
    remove(edge) {
      const id = typeof edge === 'object' ? edge?.id : edge
      return commit('', {removeLine: id}, () => client.removeLine(id))
    }
  }
}

// @ts-check
// The words of what can go along with a request, in SQLite's full text search, in memory alone. It is brought up to
// date from the rows before every search, so a row that was saved a moment ago is found in its new words.
import {DatabaseSync} from 'node:sqlite'
import {noteName, parse} from '../web/references.js'

const tables = ['universes', 'notes', 'goals', 'schedules', 'automations']
// What the background build reads at a time.
const AT_ONCE = 200
// At most this much of one text is indexed, and this many different words of one request are searched.
const MOST_TEXT = 65536
const MOST_WORDS = 100
const columns = ['title', 'tags', 'body']
const tokenize = "tokenize='porter unicode61 remove_diacritics 2'"

// Words that say nothing of what is meant: they are not searched and never make an item fit.
const common = new Set(
  'a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my not of on or our please should so than that the their them then there these they this to us was we were what when where which who why will with would you your'.split(
    ' '
  )
)

// Chinese and Japanese have no spaces between words: each run of them is cut into pairs of characters.
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu
const pairs = run => {
  const signs = [...run]
  if (signs.length < 2) return run
  return signs
    .slice(1)
    .map((sign, i) => signs[i] + sign)
    .join(' ')
}
export const cut = value =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(unspaced, run => ' ' + pairs(run) + ' ')
export const wordsOf = value => cut(value).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
export const termsOf = value => [...new Set(wordsOf(value))].filter(word => !common.has(word)).slice(0, MOST_WORDS)

const quoted = word => '"' + word.replaceAll('"', '""') + '"'
// A word of six or more characters is also looked for without its last two, for the endings that porter does not know.
const prefixOf = word => ([...word].length >= 6 ? quoted([...word].slice(0, -2).join('')) + '*' : null)

// A connection or an outside source wrote it, or asked for it: it is found when somebody searches, and it never goes
// along by itself.
const outsiders = ['connection', 'external']
export const fromOutside = row =>
  [row.author, row.draftedBy].some(author => outsiders.includes(author?.kind)) ||
  row.body?.requester?.kind === 'connection' ||
  !!row.body?.requester?.origin?.connection

// The recordings of a note whose transcript is the owner's own text.
export const transcriptsOf = (view, note) =>
  (note.body.files ?? [])
    .map(id => view.row('media', id))
    .filter(row => row && row.status !== 'deleted' && row.body.transcript && !fromOutside(row))

export const noteTitle = (view, row) => {
  if (row.title) return row.title
  const file = (row.body.files ?? []).map(id => view.row('media', id)).find(one => one && one.status !== 'deleted')
  return noteName(row.body.text, file?.title)
}

/** What is indexed of one row: its title, its tags, its text, and what the walk asks without reading the row. */
const forms = {
  notes: (row, view) =>
    row.kind === 'note' && row.author?.kind !== 'member'
      ? {
          title: noteTitle(view, row),
          tags: row.body.tags ?? [],
          text: [row.body.text, ...transcriptsOf(view, row).map(one => one.body.transcript)].join('\n'),
          files: row.body.files ?? [],
          at: row.body.updatedAt
        }
      : null,
  goals: row =>
    row.kind === 'goal'
      ? {
          title: row.title,
          tags: [],
          text: [row.body.brief, row.body.evidence].filter(Boolean).join('\n'),
          at: row.body.createdAt
        }
      : null,
  schedules: row =>
    row.kind === 'schedule'
      ? {title: row.title, tags: [], text: row.body.template?.input?.text ?? row.body.prompt ?? ''}
      : null,
  automations: row =>
    row.kind === 'automation'
      ? {
          title: row.title,
          tags: [],
          text: [row.body.shared, ...(row.body.nodes ?? []).flatMap(node => [node.title, node.instructions])]
            .filter(Boolean)
            .join('\n'),
          at: row.body.updatedAt
        }
      : null,
  universes: row =>
    row.kind === 'universe-entry'
      ? {
          title: row.title,
          tags: [...(row.body.tags ?? []), ...(row.body.themes ?? [])],
          text: row.body.text,
          standing: row.body.apply === 'always',
          preference: row.body.learned?.kind === 'preference',
          themes: row.body.themes ?? [],
          at: row.body.at
        }
      : null
}

/** The text that is indexed of one row. */
export const textOfRow = (table, row, view) => String(forms[table](row, view)?.text ?? '').slice(0, MOST_TEXT)

// What a row links or mentions: each by its ID, and a mention without one by the name that it says.
const refsOf = (row, text) => [
  ...parse(text).flatMap(({reference}) => {
    const named = reference?.id || reference?.label?.toLowerCase()
    return named ? [named] : []
  }),
  ...[row.body.sources, row.body.references, row.body.template?.input?.references].flatMap(list =>
    (Array.isArray(list) ? list : []).map(one => one.id)
  )
]

// A name of two words, or one long word, as it stands in a text: a short common word says nothing of which thing is
// meant.
const nameIn = title => {
  const words = wordsOf(title)
  return words.length > 1 || (words[0]?.length ?? 0) >= 8 ? ' ' + words.join(' ') + ' ' : null
}

export function createIndex() {
  let db = /** @type {any} */ (null),
    said = /** @type {any} */ (null),
    /** @type {Map<string, any>} key to {revision, status, at, form} */
    held = new Map(),
    keys = new Map(),
    next = 1

  function open() {
    if (db) return
    db = new DatabaseSync(':memory:')
    db.exec('PRAGMA temp_store=MEMORY')
    db.exec('CREATE VIRTUAL TABLE d USING fts5(title, tags, body, ' + tokenize + ')')
    db.exec('CREATE VIRTUAL TABLE r USING fts5(t, ' + tokenize + ')')
    said = {
      add: db.prepare('INSERT INTO d(rowid, title, tags, body) VALUES (?, ?, ?, ?)'),
      drop: db.prepare('DELETE FROM d WHERE rowid = ?'),
      match: db.prepare('SELECT rowid AS n FROM d WHERE d MATCH ?'),
      rank: db.prepare('SELECT rowid AS n, bm25(d, 8.0, 5.0, 1.0) AS score FROM d WHERE d MATCH ?'),
      forget: db.prepare('DELETE FROM r'),
      say: db.prepare('INSERT INTO r(t) VALUES (?)'),
      stands: db.prepare('SELECT 1 FROM r WHERE r MATCH ?')
    }
  }

  function remove(key) {
    const one = held.get(key)
    if (one?.n) {
      said.drop.run(one.n)
      keys.delete(one.n)
    }
    held.delete(key)
  }

  function put(view, key, table, head, heard) {
    remove(key)
    const row = view.row(table, head.id)
    const form = row && !['locked', 'deleted'].includes(row.status) ? forms[table](row, view) : null
    const one = {revision: head.revision, status: head.status, n: 0, form: null, files: form?.files, heard: ''}
    one.heard = heard(one.files)
    held.set(key, one)
    if (!form) return
    one.n = next++
    const {text, ...rest} = form
    one.form = {
      ...rest,
      table,
      id: head.id,
      name: nameIn(form.title),
      refs: refsOf(row, String(text ?? '').slice(0, MOST_TEXT))
    }
    keys.set(one.n, key)
    said.add.run(one.n, cut(form.title), cut(form.tags.join('\n')), cut(String(text ?? '').slice(0, MOST_TEXT)))
  }

  // Only what differs is written: a row is known by its revision and its status, and a note by those of its files too.
  // Answers whether rows are left, where at most so many were to be written.
  function fresh(view, most = Number.POSITIVE_INFINITY) {
    open()
    const seen = new Set()
    let media = /** @type {Map<string, string> | null} */ (null),
      left = false
    const heard = files => {
      if (!files?.length) return ''
      const map = (media ??= new Map(view.heads('media').map(one => [one.id, one.revision + one.status])))
      return files.map(id => map.get(id)).join()
    }
    db.exec('BEGIN')
    for (const table of tables)
      for (const head of view.heads(table)) {
        const key = table + '/' + head.id
        seen.add(key)
        const one = held.get(key)
        if (one && one.revision === head.revision && one.status === head.status && one.heard === heard(one.files))
          continue
        if (most-- > 0) put(view, key, table, head, heard)
        else left = true
      }
    for (const key of [...held.keys()]) if (!seen.has(key)) remove(key)
    db.exec('COMMIT')
    return left
  }

  // The first build, behind everything else. A search that comes before it ended writes the rest at once.
  let warming = /** @type {object | null} */ (null)
  function warm(view) {
    const mine = (warming = {})
    const step = () => {
      if (warming === mine && fresh(view, AT_ONCE)) setImmediate(step)
    }
    setImmediate(step)
  }

  // Every row that one of the terms is found in, with the terms of each column, and how many rows each term has.
  // partial: a term also stands for the words that begin with it, for a search that somebody typed.
  function search(terms, {partial = false} = {}) {
    const hits = new Map(),
      found = new Map()
    const total = keys.size
    if (!terms.length || !total) return {hits, found, total}
    const hit = n => {
      let one = hits.get(n)
      if (!one) hits.set(n, (one = {title: new Set(), tags: new Set(), body: new Set(), score: 0}))
      return one
    }
    for (const term of terms) {
      const prefix = partial ? quoted(term) + '*' : prefixOf(term)
      const any = new Set()
      for (const column of columns)
        for (const form of prefix ? [quoted(term), prefix] : [quoted(term)])
          for (const {n} of said.match.all('{' + column + '} : ' + form)) {
            hit(n)[column].add(term)
            any.add(n)
          }
      found.set(term, any.size)
    }
    const rank = (forms, share) => {
      if (!forms.length) return
      for (const {n, score} of said.rank.all(forms.join(' OR '))) {
        const one = hit(n)
        one.score = Math.max(one.score, -score * share)
      }
    }
    rank(terms.map(quoted), 1)
    rank(terms.map(term => (partial ? quoted(term) + '*' : prefixOf(term))).filter(Boolean), 0.5)
    return {
      hits: new Map([...hits].map(([n, one]) => [keys.get(n), one])),
      found,
      total
    }
  }

  // Whether a phrase stands in the request, in any form of its words.
  function phrases(request) {
    open()
    said.forget.run()
    said.say.run(cut(request))
    return sample => {
      const words = wordsOf(sample)
      return words.length > 0 && said.stands.get(quoted(words.join(' '))) !== undefined
    }
  }

  // The keys of the rows whose text holds these words, one after the other.
  function mentioning(name) {
    const words = wordsOf(name)
    if (!words.length || !db) return []
    return said.match.all('{body} : ' + quoted(words.join(' '))).map(({n}) => keys.get(n))
  }

  return Object.freeze({
    fresh,
    mentioning,
    warm,
    search,
    phrases,
    form: key => held.get(key)?.form ?? null,
    // Of every row that is indexed.
    forms: () => [...held.values()].flatMap(one => (one.form ? [one.form] : [])),
    // The words go with the access to them: everything is dropped at once, and built again at the next search.
    clear() {
      warming = null
      db?.close()
      db = said = null
      held = new Map()
      keys = new Map()
    }
  })
}

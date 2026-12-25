// @ts-check
// The words of what can go along with a request, in SQLite's full text search, in memory alone. It is brought up to
// date from the rows before every search, so a row that was saved a moment ago is found in its new words.
import {DatabaseSync} from 'node:sqlite'

const tables = ['universes']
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

/** What is indexed of one row: its title, its tags, its text, and what the walk asks without reading the row. */
const forms = {
  universes: row =>
    row.kind === 'universe-entry'
      ? {
          title: row.title,
          tags: [...(row.body.tags ?? []), ...(row.body.themes ?? [])],
          text: row.body.text,
          standing: row.body.apply === 'always'
        }
      : null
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

  function put(key, table, row, head) {
    remove(key)
    const form = row && !['locked', 'deleted'].includes(row.status) ? forms[table](row) : null
    const one = {revision: head.revision, status: head.status, n: 0, form: null}
    held.set(key, one)
    if (!form) return
    one.n = next++
    const {text, ...rest} = form
    one.form = {...rest, table, id: head.id}
    keys.set(one.n, key)
    said.add.run(one.n, cut(form.title), cut(form.tags.join('\n')), cut(String(text ?? '').slice(0, MOST_TEXT)))
  }

  // Only what differs is written: a row is known by its revision and its status.
  function fresh(view) {
    open()
    const seen = new Set()
    db.exec('BEGIN')
    for (const table of tables)
      for (const head of view.heads(table)) {
        const key = table + '/' + head.id
        seen.add(key)
        const one = held.get(key)
        if (!one || one.revision !== head.revision || one.status !== head.status)
          put(key, table, view.row(table, head.id), head)
      }
    for (const key of [...held.keys()]) if (!seen.has(key)) remove(key)
    db.exec('COMMIT')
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

  return Object.freeze({
    fresh,
    search,
    phrases,
    form: key => held.get(key)?.form ?? null,
    standing: () => [...held.values()].filter(one => one.form?.standing).map(one => one.form),
    // The words go with the access to them: everything is dropped at once, and built again at the next search.
    clear() {
      db?.close()
      db = said = null
      held = new Map()
      keys = new Map()
    }
  })
}

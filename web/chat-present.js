// @ts-check
// Contract 5.15, 3: a result in its fitting form. validate, choose and propose are pure. draw makes nodes and starts
// nothing: no request, no action, no model. Every text of a value is written with textContent, so markup in a cell
// is text. A fence of the language luma-view is a proposal like any other text: no model is told of the form.
import {cellText, drawChart, timeOf} from './chat-chart.js'
import {format, isReference} from './references.js'
import {button, element} from './request-card.js'

export const LIMITS = Object.freeze({columns: 12, rows: 500, bytes: 65536, marks: 200})
const FIELDS = ['v', 'component', 'title', 'columns', 'rows', 'sources', 'reference', 'revision', 'omitted']
const COMPONENTS = ['text', 'table', 'line', 'bar', 'diagram', 'session']
const TYPES = ['text', 'number', 'time']
const UNIT = /^[^\p{C}]{1,24}$/u

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exactly = (value, names) =>
  record(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
const whole = value => Number.isSafeInteger(value) && value >= 0
const charted = value => value.component === 'line' || value.component === 'bar'
const marks = value =>
  value.rows.length * value.columns.filter((column, index) => index && column.type === 'number').length
const fits = (cell, type) =>
  cell === null || (type === 'number' ? typeof cell === 'number' && Number.isFinite(cell) : typeof cell === 'string')

/**
 * Whether a value is a PRESENTATION that may be drawn. sources are the CITATIONs that its indexes count in.
 * @param {any} value
 * @param {{sources?: any[]}} [options]
 * @returns {{ok: true, value: any} | {ok: false, why: string}}
 */
export function validate(value, {sources} = {}) {
  const no = why => /** @type {const} */ ({ok: false, why})
  if (!record(value)) return no('malformed')
  if (value.v !== 1) return no('version')
  if (!COMPONENTS.includes(value.component)) return no('component')
  if (!exactly(value, FIELDS)) return no('field')
  const {component, title, columns, rows, reference, revision, omitted} = value
  if (typeof title !== 'string' || title.length > 200) return no('title')
  if (!Array.isArray(columns) || columns.length > LIMITS.columns) return no('columns')
  for (const column of columns) {
    if (!exactly(column, ['name', 'type', 'unit'])) return no('columns')
    if (typeof column.name !== 'string' || column.name.length > 96 || !TYPES.includes(column.type)) return no('columns')
    if (column.unit !== null && !(typeof column.unit === 'string' && UNIT.test(column.unit))) return no('unit')
  }
  if (!Array.isArray(rows) || rows.length > LIMITS.rows) return no('rows')
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns.length) return no('rows')
    if (!row.every((cell, index) => fits(cell, columns[index].type))) return no('cell')
  }
  const cited =
    Array.isArray(value.sources) && value.sources.every(index => whole(index) && !(sources && index >= sources.length))
  if (!cited || new Set(value.sources).size !== value.sources.length) return no('sources')
  if (reference !== null && !isReference(reference)) return no('reference')
  const revised =
    revision === null || (whole(revision) && revision > 0) || (typeof revision === 'string' && UNIT.test(revision))
  if (!revised) return no('revision')
  if (!whole(omitted)) return no('omitted')
  if (new TextEncoder().encode(JSON.stringify(value)).length > LIMITS.bytes) return no('bytes')
  if (charted(value)) {
    const others = columns.slice(1)
    if (columns[0]?.type !== (component === 'line' ? 'time' : 'text')) return no('columns')
    if (!others.length || others.some(column => column.type !== 'number')) return no('columns')
    if (others.some(column => column.unit === null)) return no('unit')
  }
  // A live session is a reference alone: no row is a place where a frame could be kept.
  if (component === 'session' && (columns.length || rows.length || reference === null)) return no('session')
  return {ok: true, value: structuredClone(value)}
}

const FENCE = /^(?:```|~~~)/
const VIEW = /^```luma-view[^\n]*\n[\s\S]*?(?:^```[ \t]*$|(?![\s\S]))/gm
const NUMBER = /(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g
const fold = text => text.replace(/\s+/g, ' ').trim().toLowerCase()

// What a value may stand in: the answer without its own proposals, what the results say, and the sources with the
// text that the page has read of them.
/** @param {{answer?: string, results?: any[], sources?: any[]}} from */
function evidence({answer = '', results = [], sources = []}) {
  const said = [
    String(answer).replace(VIEW, ''),
    ...results.flatMap(card => [card?.title, card?.line, card?.summary?.text]),
    ...sources.flatMap(source => [source?.title, source?.text])
  ]
  const text = fold(said.filter(part => typeof part === 'string').join('\n'))
  return {text, numbers: new Set((text.match(NUMBER) ?? []).map(found => Number(found.replaceAll(',', ''))))}
}
const stands = (cell, {text, numbers}) =>
  cell === null || (typeof cell === 'number' ? numbers.has(Math.abs(cell)) : text.includes(fold(cell)))

/**
 * A proposal, as the text between the fences of luma-view. Refused, it comes back as its table where it has one.
 * @param {string} source
 * @param {{answer?: string, results?: any[], sources?: any[]}} [from]
 * @returns {{ok: true, value: any} | {ok: false, why: string, value: any}}
 */
export function propose(source, from = {}) {
  /** @type {any} */
  let value = null
  let why = 'malformed'
  try {
    if (source.length <= LIMITS.bytes) value = JSON.parse(source)
  } catch {}
  if (value !== null) {
    const checked = validate(value, from)
    const held = evidence(from)
    if (!checked.ok) why = checked.why
    else if (charted(value) && marks(value) > LIMITS.marks) why = 'marks'
    else if (!value.rows.flat().every(cell => stands(cell, held))) why = 'untraced'
    else return checked
  }
  const table = record(value) ? validate({...value, component: 'table'}, from) : null
  return {ok: false, why, value: table?.ok ? table.value : null}
}

const cellsOf = line => {
  if (typeof line !== 'string' || !line.includes('|')) return null
  const inner = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
  return inner.split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'))
}
const HEADING = /^#{1,6}\s+(.*?)\s*#*$/
const NAMED = /^(.*\S)\s*\(([^()]{1,24})\)$/
const UNKNOWN = /^(?:|-|–|—|\?|n\/a|unknown)$/i
const AMOUNT = /^([$€£¥])?\s*([+\-−])?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|[A-Za-zµ°][A-Za-zµ°/²³]{0,11})?$/

function amount(cell) {
  const [, before, sign, digits, after] = AMOUNT.exec(cell) ?? []
  if (!digits || (before && after)) return null
  const value = Number(digits.replaceAll(',', ''))
  return {value: sign && sign !== '+' ? -value : value, unit: before ?? after ?? null}
}

// One column of a table of the answer. A number column is one whose every cell is a number or says that it is not
// known, with one unit or none. Cells whose units differ stay words, so no chart is drawn on them.
function column(head, cells, first) {
  const [, name = head, unit = null] = NAMED.exec(head) ?? []
  const known = cells.filter(cell => !UNKNOWN.test(cell))
  const words = {column: {name: head, type: 'text', unit: null}, cells}
  if (!known.length) return words
  if (first && known.every(cell => timeOf(cell) !== null))
    return {column: {name, type: 'time', unit}, cells: cells.map(cell => (UNKNOWN.test(cell) ? null : cell))}
  const amounts = cells.map(cell => (UNKNOWN.test(cell) ? null : amount(cell)))
  const units = new Set(amounts.filter(Boolean).map(found => found.unit))
  if (cells.some((cell, index) => !UNKNOWN.test(cell) && !amounts[index]) || units.size > 1) return words
  const [own] = units
  if (unit && own && unit !== own) return words
  return {column: {name, type: 'number', unit: unit ?? own}, cells: amounts.map(found => found?.value ?? null)}
}

function tabled(title, head, lines, sources) {
  const made = head.map((name, index) =>
    column(
      name,
      lines.map(line => line[index]),
      index === 0
    )
  )
  const columns = made.map(one => one.column)
  const rows = lines.slice(0, LIMITS.rows).map((_, row) => made.map(one => one.cells[row]))
  const others = columns.slice(1)
  const units = others.length > 0 && others.every(one => one.type === 'number' && one.unit !== null)
  const chart = units && rows.length * others.length <= LIMITS.marks && columns[0].type !== 'number'
  const component = chart ? (columns[0].type === 'time' ? 'line' : 'bar') : 'table'
  const all = sources.map((_, index) => index)
  const omitted = lines.length - rows.length
  return validate(
    {v: 1, component, title, columns, rows, sources: all, reference: null, revision: null, omitted},
    {sources}
  )
}

/**
 * The fixed rule, and no model: each table of the answer in the form that fits it. A plain answer gives none, and
 * stays the text that it is. A fence of luma-view is not read here: its panel hands it to view of viewer().
 * @param {string} text
 * @param {{results?: any[], sources?: any[]}} [from]
 * @returns {any[]}
 */
export function choose(text, {sources = []} = {}) {
  if (typeof text !== 'string' || !text.includes('|')) return []
  const lines = text.split(/\r\n?|\n/)
  const found = []
  let fenced = false
  let title = ''
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at].trim()
    if (FENCE.test(line)) fenced = !fenced
    if (fenced || !line) continue
    const head = cellsOf(line)
    const rule = cellsOf(lines[at + 1])
    if (!head || rule?.length !== head.length || !rule.every(cell => /^:?-+:?$/.test(cell))) {
      // The heading right above a table is its title.
      title = HEADING.exec(line)?.[1] ?? ''
      continue
    }
    const rows = []
    for (at += 2; cellsOf(lines[at])?.length === head.length; at++) rows.push(cellsOf(lines[at]))
    at--
    const made = tabled(title.slice(0, 200), head, rows, sources)
    if (made.ok) found.push(made.value)
    title = ''
  }
  return found
}

const header = column => (column.unit ? `${column.name} (${column.unit})` : column.name)
const tabular = value => ['table', 'line', 'bar'].includes(value.component)

/** The rows as a sheet reads them. A cell that is not known is empty, and one that a sheet would run is text. */
export function toCsv(value) {
  const field = cell => {
    const text = typeof cell === 'string' && /^[=+\-@\t\r]/.test(cell) ? `'${cell}` : String(cell ?? '')
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  return [value.columns.map(header), ...value.rows].map(row => `${row.map(field).join(',')}\r\n`).join('')
}

/** The rows as plain text for the clipboard, as the table shows them. */
export function toText(value) {
  const flat = text => text.replace(/\s+/g, ' ')
  return [value.columns.map(header), ...value.rows.map(row => row.map(cellText))]
    .map(row => row.map(flat).join('\t'))
    .join('\n')
}

const left = (omitted, where) =>
  `${omitted} more ${omitted === 1 ? 'row is' : 'rows are'} left out.${where ? ` They are in: ${where}.` : ''}`

/** What a saved result is in a note: its table in Markdown, and one line of its sources and revision. */
export function noteText(value) {
  const cell = text => text.replace(/\s+/g, ' ').replaceAll('|', '\\|')
  const parts = value.title ? [`**${value.title.replace(/\s+/g, ' ')}**`] : []
  if (tabular(value) && value.columns.length) {
    const rule = value.columns.map(one => (one.type === 'number' ? '---:' : '---'))
    const rows = [value.columns.map(header), rule, ...value.rows.map(row => row.map(cellText))]
    parts.push(rows.map((row, index) => `| ${row.map(index === 1 ? String : cell).join(' | ')} |`).join('\n'))
    if (value.omitted) parts.push(left(value.omitted, ''))
  } else parts.push(...value.rows.map(row => row.map(cellText).join(' ')))
  // A live session is kept as its reference alone, which opens only with a grant of then.
  if (value.reference) parts.push(format(value.reference))
  const cited = value.sources.length
    ? `Sources: ${value.sources.map(index => index + 1).join(', ')} of the answer.`
    : ''
  const revision = value.revision === null ? '' : `Revision ${value.revision}.`
  if (cited || revision) parts.push([cited, revision].filter(Boolean).join(' '))
  return parts.join('\n\n')
}

/**
 * Saves a result into a note: one append to the note that is given, or a new note. One send, and none again.
 * @param {{client: any, note: any, presentation: any, turn: {chat: string}}} given
 * @returns {Promise<any>} the REFERENCE of the note, or null for a new note, whose ID no RESULT names
 */
export async function saveToNote({client, note, presentation, turn}) {
  const text = noteText(presentation)
  const title = presentation.title || 'Saved result'
  const sent = note
    ? {
        action: 'notes.draft.change',
        input: {note: note.id, base_revision: note.revision, changes: [{op: 'append', text}]}
      }
    : {action: 'notes.draft.new', input: {title, content: text}}
  const result = await client.ask({...sent, chat: turn.chat, review: false}).result
  if (result.state !== 'done')
    throw Object.assign(Error(result.problem ?? result.state), {code: result.problem ?? result.state})
  if (!note) return null
  return {v: 1, kind: 'note', workspace: null, id: note.id, universe: null, revision: null, sub: null, label: title}
}

const WITHDRAWN = ['revoked', 'not_found']
const WHY = {
  malformed: 'This view could not be read.',
  version: 'This view has a version that Luma does not know.',
  component: 'Luma has no view of this kind.',
  field: 'This view has a field that Luma does not know.',
  unit: 'A unit is missing or wrong, so no chart is drawn.',
  marks: 'There are too many values for a chart.',
  untraced: 'A value of this view stands in no source and not in the answer.'
}
const refusal = (why, table) =>
  `${WHY[why] ?? 'This view did not pass its check.'} ${table ? 'The table is shown.' : 'Its text is shown.'}`

async function saveFile(document, name, text) {
  const view = /** @type {any} */ (document.defaultView)
  // The app saves through its host, as today's report does. A browser gets a download.
  const bridge = view?.webkit?.messageHandlers?.lumaMedia
  if (bridge) return (await bridge.postMessage({op: 'saveArtifact', name, text})) ? 'Saved' : ''
  const link = element(document, 'a')
  link.download = name
  link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(text)}`
  link.click()
  return 'Download started'
}

/**
 * Draws a valid PRESENTATION. sources are the CITATIONs of the turn, and states what chats.source last said of
 * each, by its ID: {state, newest}. update takes a new value, and any of the options anew.
 * @param {any} host
 * @param {any} presentation
 * @param {{shell?: any, preview?: (source: any) => unknown, sources?: any[], states?: Record<string, any>, refused?: string}} [options]
 */
export function draw(host, presentation, options = {}) {
  const document = host.ownerDocument
  const root = element(document, 'section', 'luma-view')
  root.setAttribute('role', 'group')
  host.append(root)
  let table = false
  /** @type {(() => void) | null} */
  let end = null
  const line = (text, name = 'note') => root.append(element(document, 'p', `luma-view-${name}`, text))

  function grid(value) {
    const wrap = element(document, 'div', 'chat-table')
    wrap.tabIndex = 0
    wrap.setAttribute('role', 'region')
    wrap.setAttribute('aria-label', 'Data table')
    const made = element(document, 'table')
    made.setAttribute('aria-label', `Table: ${value.title}`)
    const head = element(document, 'tr')
    for (const one of value.columns) {
      const cell = element(document, 'th', '', header(one))
      cell.scope = 'col'
      head.append(cell)
    }
    made.append(head)
    for (const cells of value.rows) {
      const row = element(document, 'tr')
      cells.forEach((cell, index) => {
        const made = element(
          document,
          index ? 'td' : 'th',
          value.columns[index].type === 'number' ? 'chat-right' : '',
          cellText(cell)
        )
        if (!index) made.scope = 'row'
        row.append(made)
      })
      made.append(row)
    }
    wrap.append(made)
    return wrap
  }

  function values(value, where) {
    if (!value.rows.length) return line('No data')
    const sheet = grid(value)
    if (charted(value) && marks(value) <= LIMITS.marks) {
      const chart = drawChart(document, value)
      const choice = element(document, 'div', 'luma-view-toggle')
      choice.setAttribute('role', 'group')
      choice.setAttribute('aria-label', 'Show as')
      const show = () => {
        chart.hidden = table
        sheet.hidden = !table
        asChart.setAttribute('aria-pressed', String(!table))
        asTable.setAttribute('aria-pressed', String(table))
      }
      const pick = next => () => {
        table = next
        show()
      }
      const asChart = button(document, 'Chart', pick(false))
      const asTable = button(document, 'Table', pick(true))
      choice.append(asChart, asTable)
      root.append(choice, chart)
      show()
    }
    root.append(sheet)
    if (value.omitted) line(left(value.omitted, where))
    const status = element(document, 'p', 'luma-view-status')
    status.setAttribute('role', 'status')
    const say = async work => {
      let said = 'That did not work. Try again.'
      try {
        said = await work()
      } catch {}
      status.textContent = said
    }
    const copy = button(document, 'Copy', () =>
      say(async () => {
        await /** @type {any} */ (document.defaultView).navigator.clipboard.writeText(toText(value))
        return 'Copied'
      })
    )
    copy.setAttribute('aria-label', `Copy the table: ${value.title}`)
    const name = `${
      value.title
        .replace(/[^\p{L}\p{N} _-]+/gu, ' ')
        .trim()
        .slice(0, 60) || 'table'
    }.csv`
    const csv = button(document, 'Download CSV', () => say(() => saveFile(document, name, toCsv(value))))
    csv.setAttribute('aria-label', `Download CSV: ${value.title}`)
    const tools = element(document, 'div', 'luma-view-tools')
    tools.append(copy, csv)
    root.append(tools, status)
  }

  function render(value) {
    const {shell, preview, sources = [], states = {}, refused} = options
    end?.()
    end = null
    root.replaceChildren()
    root.setAttribute('aria-label', value.title || 'Result')
    if (value.title) line(value.title, 'title')
    if (refused) line(refused, 'refused')
    const cited = value.sources.map(index => ({index, source: sources[index]}))
    const state = ({source}) => states[source?.id]?.state
    const withdrawn = cited.some(one => WITHDRAWN.includes(state(one)))
    if (withdrawn) line('A source of this result was withdrawn, so its values are not shown.')
    else {
      const moved = cited.find(one => state(one) === 'changed')
      const revision = value.revision ?? moved?.source.revision ?? null
      if (moved) line(`Made from an earlier version${revision === null ? '' : `: revision ${revision}`}.`)
      const body = element(document, 'div', 'luma-view-body')
      if (value.component === 'session') {
        root.append(body)
        end =
          shell?.blocks?.draw(
            body,
            {kind: 'session', id: value.reference.id, value: {reference: value.reference}},
            shell
          ) ?? null
        if (!end) line('A live session. It opens only while you have access to it.')
      } else if (value.component === 'diagram') {
        root.append(body)
        const source = value.rows.flat().find(cell => typeof cell === 'string') ?? ''
        const item = {
          kind: 'diagram',
          id: value.reference?.id ?? null,
          value: {source, reference: value.reference, revision: value.revision}
        }
        end = shell?.blocks?.draw(body, item, shell) ?? null
        if (!end) body.append(element(document, 'pre', '', source))
      } else if (value.component === 'text') for (const row of value.rows) line(row.map(cellText).join(' '), 'text')
      else
        values(
          value,
          cited
            .map(one => one.source?.title)
            .filter(Boolean)
            .join(', ')
        )
    }
    if (!cited.length) return
    const list = element(document, 'div', 'luma-view-sources')
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', 'Sources')
    for (const {index, source} of cited) {
      const word = `Source ${index + 1}${source?.title ? `: ${source.title}` : ''}`
      list.append(
        source && preview ? button(document, word, () => preview(source)) : element(document, 'span', '', word)
      )
    }
    root.append(list)
  }

  render(presentation)
  return {
    update(next, more = {}) {
      options = {...options, ...more}
      render(next)
    },
    dispose() {
      end?.()
      root.remove()
    }
  }
}

/**
 * The view of createText (Contract 5.14, 4): each closed fence of luma-view is checked and drawn in its own panel.
 * A proposal that is refused shows its table, or stays the text that it is, with one line that says so. answer is
 * the text of the answer, or a function that gives it as it stands when the fence closes.
 * @param {{answer?: string | (() => string), results?: any[], sources?: any[], shell?: any, preview?: (source: any) => unknown, states?: Record<string, any>}} [options]
 */
export function viewer({answer = '', results, sources, shell, preview, states} = {}) {
  const drawn = []
  return {
    view(panel, source) {
      const text = typeof answer === 'function' ? answer() : answer
      const made = propose(source, {answer: text, results, sources})
      const refused = made.ok ? '' : refusal(made.why, made.value)
      if (!made.value) return void panel.append(element(panel.ownerDocument, 'p', 'luma-view-refused', refused))
      panel.replaceChildren()
      drawn.push(draw(panel, made.value, {shell, preview, sources, states, refused}))
    },
    dispose() {
      for (const one of drawn.splice(0)) one.dispose()
    }
  }
}

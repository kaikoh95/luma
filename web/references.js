// The one form of a reference and the one reading of today's markers (Contract 5.3). It runs in the browser and in Node
// and imports nothing. The middle of this file is the marker code of web/workflows.js, moved here: only the naming of a
// note became a function of its own. What that code took from around it is handed in through markerTools.
let workflowPlan
let showDrawings = async () => {}
export function markerTools(tools) {
  ;({workflowPlan, showDrawings} = tools)
}

function element(tag, text, cls) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (cls) node.className = cls
  return node
}

const blockPattern = /^```luma-diagram\r?\n[\s\S]*?^```[ \t]*\r?$/gm

// Mentions are explicitly selected, immutable copies. No name lookup at send
// time, no resolution of pasted text, no recursive expansion of notes or AI output.
// Keep the snapshot readable in plain text receipts and older clients.
const separator = '\n\nLuma references\n'
export const referenceMarker = /@(Workflow|Goal|Schedule|Note|Chat|Machine|Tool|Diagram|Beam)\[([^\]\r\n]{1,96})\]/gu
const headline = value =>
  Array.from(
    String(value || '')
      .trim()
      .split(/\r?\n/)[0]
      .replace(/\p{C}/gu, ' ')
      .replaceAll('[', '(')
      .replaceAll(']', ')')
      .replace(/\s+/g, ' ')
      .trim()
  )
    .slice(0, 46)
    .join('')
// What today's marker takes as the name of a note, which has no title of its own.
export function noteName(text, attachment) {
  return (
    headline(
      String(text ?? '')
        .replace(universeReference, (...parts) => referenceLabel(parts))
        .replace(referenceMarker, '@$2')
        .replace(/^\s*\x60{3}luma-diagram/, 'Diagram')
    ) ||
    headline(attachment) ||
    'Untitled note'
  )
}
export const universeReference =
  /@Universe\[([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|system)(?:;([^;\]\r\n]{1,960});([^;\]\r\n]{1,960}))?\]/gu
export const universeReferences = text => {
  const value = String(text || '')
  const ids = [...value.matchAll(universeReference)].map(match => match[1])
  if (/(^|\s)@System(?:$|[\s.,!?])/i.test(value)) ids.push('system')
  return [...new Set(ids)]
}
function decodeLabel(value) {
  try {
    return decodeURIComponent(value || '')
  } catch {
    return ''
  }
}
const revisionSuffix = /;v=([a-zA-Z0-9_-]{43})$/
export const noteRevisions = text => [
  ...new Set(
    [...requestText(String(text || '')).matchAll(referenceMarker)]
      .filter(match => match[1] === 'Note')
      .map(match => revisionSuffix.exec(match[2])?.[1])
      .filter(Boolean)
  )
]
function byRevision(item) {
  return (
    item.kind === 'Note' &&
    /^[a-zA-Z0-9_-]{43}$/.test(item.version) &&
    (item.text.length > 10000 || item.attachments?.length)
  )
}
export function referenceLabel(match) {
  if (match[1] === 'Note') return '@' + match[2].replace(revisionSuffix, '').replace(/^@/, '')
  if (!match[0].startsWith('@Universe[')) return '@' + match[2]
  return (
    '@' +
    (decodeLabel(match[2]) || (match[1] === 'system' ? 'System' : 'Universe entry')) +
    (match[3] ? ' · ' + decodeLabel(match[3]) : '')
  )
}
export function universeReferenceHref(match) {
  const scope = / · ([a-z0-9]{8})$/i.exec(decodeLabel(match[3]))?.[1]
  return (
    (location.pathname.startsWith('/workspace') ? '/workspace' : '') +
    '/universes/' +
    match[1] +
    (scope ? '?space=' + scope : '')
  )
}
const referencePart = value =>
  encodeURIComponent(Array.from(String(value).toWellFormed().trim()).slice(0, 80).join('')).replace(
    /[!*'()_~]/g,
    char => '%' + char.charCodeAt(0).toString(16)
  )
function token(row) {
  if (byRevision(row)) return '@Note[' + row.name.slice(0, 49) + ';v=' + row.version + ']'
  if (row.kind === 'Beam') return '@Beam[' + row.name + ']'
  if (row.kind === 'Universe') {
    const label = row.universe && [row.name, row.universe].map(referencePart)
    return '@Universe[' + row.id + (label && label.every(Boolean) ? ';' + label.join(';') : '') + ']'
  }
  return '@' + row.kind + '[' + row.name + ']'
}
export function referencePrompt(text) {
  if (typeof text !== 'string') return false
  const i = text.indexOf(separator)
  if (i < 1) return false
  const first = text.slice(i + separator.length).split('\n', 1)[0]
  return (
    first.endsWith(' →') &&
    /^@(Workflow|Goal|Schedule|Note|Chat|Machine|Tool|Diagram)\[[^\]\r\n]{1,96}\] →$/u.test(first) &&
    text.slice(0, i).includes(first.slice(0, -2))
  )
}
export const requestText = text => (referencePrompt(text) ? text.slice(0, text.indexOf(separator)) : text)
export const promptLimit = text => (referencePrompt(text) ? 48 * 1024 : 2000)

function diagramDevices(state) {
  return (state?.devices || []).filter(d => d.platform !== 'web' && !d.shared && d.accountId === 'owner')
}

let workspaceReferences
// Only the two authenticated shells install this handler. Keep private deep
// links in the current history so the dashboard keeps its in-memory session.
export function bindReferenceNavigation(references) {
  workspaceReferences = references
  document.addEventListener(
    'click',
    event => {
      const link = event.target.closest?.('a.ne-reference,a.lm-mark,.lm-inspect a,.lm-preview a')
      if (!link || event.defaultPrevented || event.button !== 0) return
      const url = new URL(link.href)
      if (
        url.origin !== location.origin ||
        !/^\/(workspace\/)?(universes\/[a-z0-9-]+|notes\/[a-f0-9-]+|remotes\/beams)$/.test(url.pathname)
      )
        return
      event.preventDefault()
      event.stopPropagation()
      for (const panel of document.querySelectorAll('dialog[open]:is(.nl-preview,.lm-inspect,.lm-preview)'))
        panel.close()
      history.pushState(null, '', url.pathname + url.search)
      window.dispatchEvent(new PopStateEvent('popstate'))
    },
    true
  )
}

export function referenceSource(state, loadNotes, searchUniverse) {
  const source = () => {
    const s = state()
    if (!s || s.account?.id !== 'owner' || !s.agent?.canConfigure) return []
    const rows = []
    function add(kind, item, title, text, detail = '') {
      const name = headline(title)
      if (!name || !text?.trim() || !item.id) return
      rows.push({kind, id: item.id, name, text, detail})
    }
    rows.push({
      kind: 'Beam',
      id: 'beam',
      name: 'Beam',
      text: 'Use the connected Beam profile.',
      detail: 'Browser capability'
    })
    for (const beam of s.beams || [])
      add('Beam', beam, beam.name, 'Use this Beam profile.', 'Connected browser profile')
    for (const w of s.workflows || []) {
      let prompt = w.prompt || ''
      if (w.graph)
        try {
          const {route} = workflowPlan(w.graph)
          prompt = [
            prompt,
            ...route.map(node => [node.label, node.text, node.instructions].filter(Boolean).join(' · '))
          ]
            .filter(Boolean)
            .join('\n')
        } catch {}
      add('Workflow', w, w.name, prompt)
    }
    for (const chat of source.chats?.() || []) {
      const text = chat.items
        .map(item =>
          [(item.role || 'User') + ' · ' + requestText(item.text || ''), item.reply ? 'Luma · ' + item.reply : '']
            .filter(Boolean)
            .join('\n')
        )
        .join('\n')
      add('Chat', chat, chat.title || text, text, s.archivedChatIds?.includes(chat.id) ? 'Archived' : 'Conversation')
    }
    for (const d of s.devices || []) {
      if (d.online && d.platform !== 'web' && d.capabilities?.length)
        add(
          'Machine',
          d,
          d.name,
          'Use this selected machine for device actions.',
          'Run on ' + [d.shared && d.accountName, d.name, d.platform].filter(Boolean).join(' · ')
        )
    }
    for (const g of s.goals || [])
      if (g.owner === s.self && g.mode === 'agent')
        add('Goal', g, g.brief, 'Status · ' + g.state + '\n' + g.brief, g.state)
    for (const s1 of s.schedules || [])
      if (s1.owner === s.self && s1.template?.mode === 'agent') {
        const detail = [s1.status, s1.cadence, s1.timeZone].filter(Boolean).join(' · ')
        add('Schedule', s1, s1.name || s1.template.brief, detail + '\n' + s1.template.brief, detail)
      }
    if (s.agent.enabled)
      for (const id of s.agent.tools || []) {
        const label = s.agent.toolNames?.[id] || id.replace(/[._-]/g, ' ')
        add('Tool', {id}, label, 'Use ' + id + ' if available and appropriate for this task.', id)
      }
    return rows
  }
  // Diagrams can show an offline machine. Only the owner can add paired
  // machines, and only the label and artwork belong in the saved drawing.
  source.devices = () => {
    const s = state()
    return s?.account?.id === 'owner' ? diagramDevices(s).map(({name, platform}) => ({name, platform})) : []
  }
  source.allowed = () => state()?.account?.id === 'owner' && !!state()?.agent?.canConfigure
  if (loadNotes) {
    source.notes = async (query, signal, diagrams = false) => {
      if (!source.allowed()) return []
      const rows = [],
        seen = new Set()
      for (let page = 0; ; page++) {
        const result = await loadNotes(
          {op: 'list', noteQuery: diagrams ? 'luma-diagram' : query, notePage: page},
          signal
        )
        if (!source.allowed() || signal.aborted) return []
        const before = seen.size
        for (const n of result.notes || []) {
          if (!n.id || seen.has(n.id)) continue
          seen.add(n.id)
          const name = noteName(n.text, n.attachments?.[0]?.name)
          const detail = [
            n.draft ? 'Draft' : 'Published',
            n.excerpt ? '' : n.text.length.toLocaleString() + ' characters',
            (n.updatedAt || n.createdAt || '').slice(0, 10)
          ]
            .filter(Boolean)
            .join(' · ')
          const row = {
            kind: 'Note',
            id: n.id,
            name,
            text: n.text,
            detail,
            version: n.version,
            excerpt: n.excerpt,
            attachments: n.attachments
          }
          if (!diagrams) {
            rows.push(row)
            continue
          }
          const full = await source.resolve(row, signal)
          for (const [i, match] of [...full.text.matchAll(blockPattern)].entries()) {
            const label = name + ' · Diagram ' + (i + 1)
            if ((label + ' ' + match[0]).toLowerCase().includes(query.toLowerCase()))
              rows.push({kind: 'Diagram', id: n.id, name: label, text: match[0], detail})
          }
        }
        if (seen.size === before || !result.totalNotes || seen.size >= result.totalNotes) break
      }
      return rows
    }
    source.resolve = async (item, signal) => {
      if (!source.allowed()) throw Error('Reopen your workspace to use this note.')
      if (item.excerpt) {
        const {note} = await loadNotes({op: 'draft', id: item.id}, signal)
        if (!source.allowed() || !note || note.id !== item.id || note.version !== item.version)
          throw Error('This note changed. Select its latest version.')
        item = {...item, text: note.text, excerpt: false}
      }
      if (!item.text && item.attachments?.length)
        return {...item, text: 'Attached files: ' + item.attachments.map(file => file.name).join(', ')}
      return item
    }
  }
  if (searchUniverse)
    source.universe = async (query, signal) => {
      if (!source.allowed()) return []
      const entries = await searchUniverse(query, signal)
      if (signal.aborted || !source.allowed()) return []
      return entries.map(row => ({
        kind: 'Universe',
        id: row.id,
        name: headline(row.title),
        universe: row.universe,
        detail: [row.kind, row.universe].filter(Boolean).join(' · '),
        text: ''
      }))
    }
  return source
}

// Keep a long note out of the conversation flow. The exact same plain text
// sent to the provider remains available in the transcript on demand.
export function referenceReceipt(node) {
  if (!node || !referencePrompt(node.textContent)) return markReferences(node)
  const full = node.textContent,
    brief = requestText(full)
  node.textContent = brief
  markReferences(node)
  const panel = element('details', null, 'lm-receipt')
  panel.append(element('summary', 'Included references'), element('div', full.slice(brief.length + separator.length)))
  panel.lastChild.tabIndex = 0
  void showDrawings(panel.lastChild)
  node.append(panel)
  return node
}
function activeTokens(raw) {
  // A saved snapshot may itself be the starting point of a new schedule.
  // Its existing prompt and all quoted text remain literal.
  if (referencePrompt(raw)) return []
  return [...new Set([...raw.matchAll(referenceMarker), ...raw.matchAll(universeReference)].map(m => m[0]))]
}

export function expandReferences(raw, bindings, checkLength = true) {
  const selected = activeTokens(raw).filter(key => !key.startsWith('@Universe[') && !key.startsWith('@Beam['))
  if (!selected.length) return raw
  const contents = selected.map(key => {
    const item = bindings.get(key)
    if (!item || token(item) !== key)
      throw Error('Choose ' + key + ' from the @ menu to include it, or remove the marker.')
    return key + ' →\n' + (byRevision(item) ? 'Read the selected note revision and its attachments.' : item.text)
  })
  const prompt = raw.trimEnd() + separator + contents.join('\n\n')
  const over = checkLength ? prompt.length - promptLimit(prompt) : 0
  if (over > 0)
    throw Error(
      'Shorten the prompt or remove a reference. It is ' + over.toLocaleString() + ' characters over the limit.'
    )
  return prompt
}

// Only decorate literal text. Never turn a prompt, note, or model reply into HTML.
export function markReferences(node) {
  if (!node || node.childElementCount || !node.textContent.includes('@')) return node
  const value = node.textContent,
    parts = []
  let cursor = 0
  for (const match of [...value.matchAll(referenceMarker), ...value.matchAll(universeReference)].sort(
    (a, b) => a.index - b.index
  )) {
    const id = match[0].startsWith('@Universe[') ? match[1] : ''
    const link = element(id ? 'a' : 'strong', referenceLabel(match), 'lm-mark')
    if (id) link.href = universeReferenceHref(match)
    parts.push(value.slice(cursor, match.index), link)
    cursor = match.index + match[0].length
  }
  if (cursor) node.replaceChildren(...parts, value.slice(cursor))
  return node
}

function referenceDestination(row) {
  const prefix = location.pathname.startsWith('/workspace') ? '/workspace' : ''
  if (row.kind === 'Universe') return universeReferenceHref([...token(row).matchAll(universeReference)][0])
  if (row.kind === 'Beam') return prefix + '/remotes/beams'
  if (row.kind === 'Note' && /^[a-f0-9-]{36}$/i.test(row.id)) return prefix + '/notes/' + row.id
}

export async function inspectReference(match, references = workspaceReferences) {
  const dialog = element('dialog', null, 'lm-refs lm-inspect')
  const body = element('p', 'Loading…')
  window.LumaModal.header(dialog, referenceLabel(match))
  const controller = new AbortController()
  dialog.append(body)
  document.body.append(dialog)
  dialog.onclose = () => {
    controller.abort()
    dialog.remove()
  }
  dialog.showModal()
  try {
    let href
    if (match[0].startsWith('@Universe[')) {
      href = universeReferenceHref(match)
      body.textContent =
        match[1] === 'system'
          ? 'Luma Intelligence guidance on features and how to use them.'
          : 'Open the entry to view its contents.'
    } else {
      const revision = match[1] === 'Note' && revisionSuffix.exec(match[2])?.[1]
      const rows =
        match[1] === 'Note' ? await references?.notes?.(revision ? '' : match[2], controller.signal) : references?.()
      const matches =
        rows?.filter(row => row.kind === match[1] && (revision ? row.version === revision : row.name === match[2])) ||
        []
      const row = matches.length === 1 ? matches[0] : undefined
      if (row) {
        href = referenceDestination(row)
        body.textContent = (row.excerpt ? await references.resolve(row, controller.signal) : row).text
      } else
        body.textContent = matches.length
          ? 'Multiple matches. Choose the original again.'
          : 'This reference is unavailable.'
    }
    if (href) {
      const link = element('a', 'Open original')
      link.href = href
      dialog.append(link)
    }
  } catch {
    body.textContent = 'This reference is unavailable.'
  }
}

// ---- the form of v1

export const referenceKinds = Object.freeze([
  'note',
  'draft',
  'media',
  'universe',
  'universe-entry',
  'automation',
  'chat',
  'file',
  'schedule',
  'goal',
  'diagram',
  'machine',
  'tool',
  'beam'
])
export const cutTitle = headline
// What the rest of web/workflows.js still uses of the moved code.
export {byRevision, token, diagramDevices, activeTokens, referenceDestination}
const fields = ['v', 'kind', 'workspace', 'id', 'universe', 'revision', 'sub', 'label']
const opaque = /^[A-Za-z0-9._:-]{1,128}$/
const hashed = /^version:[A-Za-z0-9_-]{43}$/
const formLimit = 1200
const absentOr = (value, test) => value === null || test(value)
const id = value => typeof value === 'string' && opaque.test(value)

export function isReference(r) {
  return (
    !!r &&
    typeof r === 'object' &&
    Object.keys(r).length === fields.length &&
    fields.every(f => Object.hasOwn(r, f)) &&
    r.v === 1 &&
    referenceKinds.includes(r.kind) &&
    absentOr(r.workspace, id) &&
    absentOr(r.id, id) &&
    absentOr(r.universe, id) &&
    absentOr(r.revision, x => (Number.isSafeInteger(x) && x >= 1) || (typeof x === 'string' && hashed.test(x))) &&
    absentOr(r.sub, x => typeof x === 'string' && x.length > 0 && x.length <= 128 && !/\p{C}/u.test(x)) &&
    absentOr(r.label, x => typeof x === 'string' && Array.from(x).length <= 200)
  )
}

const encode = text =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
const decode = text =>
  new TextDecoder('utf-8', {fatal: true}).decode(
    Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
  )
// The canonical JSON of Contract I for a flat record of strings, whole numbers and nulls, the label left out.
const payload = r =>
  JSON.stringify(
    Object.fromEntries(
      fields
        .filter(f => f !== 'label')
        .sort()
        .map(f => [f, typeof r[f] === 'string' ? r[f].normalize('NFC') : r[f]])
    )
  )

export function format(reference) {
  if (!isReference(reference)) throw Error('invalid_reference')
  const label = Array.from((reference.label ?? '').replace(/[\r\n\u2028\u2029]+/g, ' '))
  const target = '](luma:ref/1/' + encode(payload(reference)) + ')'
  // The label is a hint: it gives way to the limit, and an ID never does.
  for (;;) {
    const written = '[' + label.join('').replace(/[\\[\]]/g, '\\$&') + target
    if (written.length <= formLimit || !label.length) return written
    label.pop()
  }
}

const written = /\[((?:\\[\\[\]]|[^\\[\]\r\n])*)\]\(luma:ref\/([^\s()]*)\)/gu
const bareSystem = /(?<=^|\s)@System(?=$|[\s.,!?])/gi
const unescaped = label => label.replace(/\\([\\[\]])/g, '$1')

function readForm(label, rest) {
  const match = /^1\/([A-Za-z0-9_-]+)$/.exec(rest)
  if (!match) return null
  try {
    const data = JSON.parse(decode(match[1]))
    const reference = Object.fromEntries(fields.map(f => [f, f === 'label' ? unescaped(label) : data[f]]))
    // Exactly the seven fields, in their canonical order.
    return isReference(reference) && payload(reference) === JSON.stringify(data) ? reference : null
  } catch {
    return null
  }
}

const wordKinds = {
  Workflow: 'automation',
  Goal: 'goal',
  Schedule: 'schedule',
  Note: 'note',
  Chat: 'chat',
  Machine: 'machine',
  Tool: 'tool',
  Diagram: 'diagram',
  Beam: 'beam'
}
const blank = {v: 1, workspace: null, id: null, universe: null, revision: null, sub: null}

function readMarker(match) {
  // The name as the marker holds it. referenceLabel drops an @ that a note's name begins with, for show.
  const name = match[1] === 'Note' ? match[2].replace(revisionSuffix, '') : match[2]
  const reference = {...blank, kind: wordKinds[match[1]], label: name}
  const revision = match[1] === 'Note' && revisionSuffix.exec(match[2])?.[1]
  if (revision) reference.revision = 'version:' + revision
  return reference
}
const readUniverse = match => ({
  ...blank,
  kind: 'universe-entry',
  id: match[1],
  label: decodeLabel(match[2]) || (match[1] === 'system' ? 'System' : 'Universe entry')
})

export function parse(text) {
  const value = String(text ?? ''),
    found = []
  const take = (match, form, reference, label) =>
    found.push({start: match.index, end: match.index + match[0].length, raw: match[0], form, reference, label})
  for (const match of value.matchAll(written)) {
    const reference = readForm(match[1], match[2])
    take(match, reference ? 'v1' : 'unknown', reference, unescaped(match[1]))
  }
  for (const match of value.matchAll(referenceMarker)) take(match, 'today', readMarker(match))
  for (const match of value.matchAll(universeReference)) take(match, 'today', readUniverse(match))
  for (const match of value.matchAll(bareSystem))
    take(match, 'today', {...blank, kind: 'universe-entry', id: 'system', label: 'System'})
  let end = 0
  return found
    .sort((a, b) => a.start - b.start)
    .filter(one => one.start >= end && (end = one.end))
    .map(({label, ...one}) => one)
}

export function plain(text) {
  const value = String(text ?? '')
  let out = '',
    at = 0
  for (const {start, end, raw, reference} of parse(value)) {
    const label = reference ? (reference.label ?? '') : unescaped(/^\[(.*)\]\(/s.exec(raw)[1])
    out += value.slice(at, start) + label
    at = end
  }
  return out + value.slice(at)
}

export function replace(text, start, reference) {
  const old = parse(text).find(one => one.start === start)
  return old ? text.slice(0, start) + format(reference) + text.slice(old.end) : text
}

const words = Object.fromEntries(Object.entries(wordKinds).map(([word, kind]) => [kind, word]))
// item is the row of the item, or a HIT of the resolver, which names the title of a Universe.
export function toToday(reference, item) {
  const {kind, revision, sub} = reference
  if (sub !== null || typeof revision === 'number' || (typeof revision === 'string' && kind !== 'note')) return null
  if (kind === 'universe-entry') {
    const label = item?.reference && item.universe ? [item.title, item.universe] : null
    const marker =
      '@Universe[' +
      reference.id +
      (label && label.map(referencePart).every(Boolean) ? ';' + label.map(referencePart).join(';') : '') +
      ']'
    return marker.match(universeReference)?.[0] === marker ? marker : null
  }
  if (!Object.hasOwn(words, kind)) return null
  // A diagram, a machine, a tool and a Beam are named by the label: the row of a diagram is its note.
  const name = ['diagram', 'machine', 'tool', 'beam'].includes(kind)
    ? Array.from(
        String(reference.label ?? '')
          .replace(/[\]\r\n]/g, ' ')
          .trim()
      )
        .slice(0, 96)
        .join('')
    : headline(item?.title ?? reference.label)
  if (!name) return null
  const marker = '@' + words[kind] + '[' + (revision ? name.slice(0, 49) + ';v=' + revision.slice(8) : name) + ']'
  return marker.match(referenceMarker)?.[0] === marker ? marker : null
}

const runKinds = ['note', 'draft', 'media', 'universe-entry', 'automation', 'chat', 'file']
// at is the resolver's answer for the reference.
export function toInput(reference, at) {
  const diagram = reference.kind === 'diagram'
  const kind = diagram ? 'note' : reference.kind
  if (!runKinds.includes(kind)) return null
  const target = diagram ? at.note : at.reference.id
  return target ? {kind, id: target, revision: at.reference.revision} : null
}

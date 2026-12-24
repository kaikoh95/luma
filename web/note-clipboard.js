// @ts-check
// What a copied range of a note puts on the clipboard, and what a paste takes from it (Contract 5.11, 6). Pure but
// for DOMParser. The text of a note is the one truth: the private fragment carries it as it is, and html is only
// what other programs show.
import {noteRows} from './note-lines.js'
import {plain as unreferenced} from './references.js'

/** @typedef {{id:string, name:string|null, kind:string, anchor:number|null}} File a FILE row of notes.open */
/** @typedef {{kind:string, name:string|null}} Missing */
/** @typedef {{id:string, anchor:number, kind:string, name:string|null}} Placed anchor counts from the copied text */

const site = 'luma.kaikoh.io'
const tick = '\x60'
const prefixes = /^([ \t]*)(?:((?:[-*][ \t]+)?\[[ xX]\])|(#{1,6})|([-*+]|\d{1,5}[.)])|(>))[ \t]+/

const escaped = text =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

// An http address without credentials, safe to write as Markdown.
function webAddress(value) {
  if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\<>"|\p{Cc}\p{Cf}]/u.test(value)) return
  try {
    const url = new URL(value)
    if (url.username || url.password) return
    return {host: url.hostname.replace(/\.$/, ''), text: value.replaceAll('(', '%28').replaceAll(')', '%29')}
  } catch {}
}

// Luma's own site, this machine and a private network are addresses that a copy tells nobody.
const privateHost = host =>
  host === site ||
  host.endsWith('.' + site) ||
  host.startsWith('[') ||
  !host.includes('.') ||
  /\.(local|localhost|internal)$/.test(host) ||
  /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host)

const inlineSyntax =
  /(?<!\\)(?:\[([^[\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|<u>(?!\s)(.+?)(?<!\s)<\/u>|(\x60{1,2}|\*\*|~~|(?<!\*)\*(?!\*)|(?<![\p{L}\p{N}])_)(?!\s)(.+?)(?<!\s)\4(?!\*))/giu
const inlineTags = {'**': 'strong', '~~': 's', '*': 'em', _: 'em', [tick]: 'code', [tick + tick]: 'code'}

/** @returns {string} */
function inline(text, depth = 0) {
  if (depth >= 3) return escaped(text)
  let made = '',
    last = 0
  for (const match of text.matchAll(inlineSyntax)) {
    const [full, label, address, underlined, mark, content] = match
    if (mark === '_' && /[\p{L}\p{N}]/u.test(text[match.index + full.length] || '')) continue
    made += escaped(text.slice(last, match.index))
    last = match.index + full.length
    if (address) {
      const to = webAddress(address)
      const shown = inline(label, depth + 1)
      made += to && !privateHost(to.host) ? `<a href="${escaped(to.text)}">${shown}</a>` : shown
    } else {
      const tag = underlined ? 'u' : inlineTags[mark]
      const body = underlined ?? content
      made += `<${tag}>${tag === 'code' ? escaped(body) : inline(body, depth + 1)}</${tag}>`
    }
  }
  return made + escaped(text.slice(last))
}

// A reference goes out as its label and an image as its description.
const shown = text => inline(unreferenced(text).replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1'))

function cells(row) {
  if (!row || row.fenced || !/^[ \t]*\|.*\|[ \t]*$/.test(row.raw) || row.raw.includes('\\|')) return
  return row.raw
    .trim()
    .slice(1, -1)
    .split('|')
    .map(cell => cell.trim())
}

// The rows of the range, each with its fence. A block of the index starts outside every fence, so the reading
// starts at the block that holds `from`.
function rowsOfRange(text, index, from, to) {
  const base = index?.blocks.findLast(block => block.start <= from)?.start ?? 0
  const rows = []
  let language = ''
  for (const row of noteRows(text.slice(base, to))) {
    const start = base + row.offset
    if (row.opensFence) language = /^[ \t]*(?:\x60{3,}|~{3,})[ \t]*([\w-]*)/.exec(row.raw)?.[1] ?? ''
    if (start + row.raw.length < from || start >= to) continue
    rows.push({...row, language, whole: start >= from, raw: row.raw.slice(Math.max(0, from - start))})
  }
  return rows
}

function render(rows) {
  let made = '',
    paragraph = [],
    lists = []
  const closeText = () => {
    if (paragraph.length) made += `<p>${paragraph.join('<br>')}</p>`
    paragraph = []
    while (lists.length) made += `</li></${lists.pop().tag}>`
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row.fenced) {
      closeText()
      const code = []
      for (; i < rows.length; i++) {
        const {opensFence, closesFence, raw} = rows[i]
        if (!opensFence && !closesFence) code.push(raw)
        if (closesFence) break
      }
      const language = row.language ? ` class="language-${row.language}"` : ''
      made += `<pre><code${language}>${escaped(code.join('\n'))}</code></pre>`
      continue
    }
    const head = cells(row)
    const divider = cells(rows[i + 1])
    if (head && divider?.length === head.length && divider.every(cell => /^:?-{3,}:?$/.test(cell))) {
      closeText()
      const line = (values, tag) => `<tr>${values.map(value => `<${tag}>${shown(value)}</${tag}>`).join('')}</tr>`
      made += `<table><thead>${line(head, 'th')}</thead><tbody>`
      for (i += 2; cells(rows[i])?.length === head.length; i++) made += line(cells(rows[i]), 'td')
      made += '</tbody></table>'
      i--
      continue
    }
    const [lead = '', indent = '', task, heading, bullet, quote] = (row.whole && prefixes.exec(row.raw)) || []
    const body = shown(row.raw.slice(lead.length))
    if (task || bullet) {
      if (paragraph.length) closeText()
      const depth = indent.replaceAll('\t', '  ').length
      const tag = bullet && /\d/.test(bullet) ? 'ol' : 'ul'
      while (lists.length && depth < lists.at(-1).depth) made += `</li></${lists.pop().tag}>`
      const open = lists.at(-1)
      if (open && depth === open.depth && tag === open.tag) made += '</li><li>'
      else {
        if (open && depth === open.depth) made += `</li></${lists.pop().tag}>`
        const start = tag === 'ol' && parseInt(bullet, 10) !== 1 ? ` start="${parseInt(bullet, 10)}"` : ''
        lists.push({depth, tag})
        made += `<${tag}${start}><li>`
      }
      made += task ? (/x/i.test(task) ? '☑ ' : '☐ ') + body : body
    } else if (heading || quote) {
      closeText()
      made += heading ? `<h${heading.length}>${body}</h${heading.length}>` : `<blockquote><p>${body}</p></blockquote>`
    } else if (!row.raw.trim()) closeText()
    else {
      if (lists.length) closeText()
      paragraph.push(body)
    }
  }
  closeText()
  return made
}

/**
 * @param {{text:string, INDEX?:{blocks:{start:number}[]}|null, from:number, to:number, workspace:string|null,
 *   files?:File[]}} range
 */
export function toClipboard({text, INDEX = null, from, to, workspace, files = []}) {
  const source = text.slice(from, to)
  const held = files.flatMap(({id, anchor, kind, name}) =>
    anchor !== null && anchor >= from && anchor <= to ? [{id, anchor: anchor - from, kind, name}] : []
  )
  const figures = held.map(file => `<figure><figcaption>${escaped(file.name ?? '')}</figcaption></figure>`)
  return {
    plain: source,
    html: `<div data-luma-note>${render(rowsOfRange(text, INDEX, from, to))}${figures.join('')}</div>`,
    luma: JSON.stringify({v: 1, workspace, text: source, files: held})
  }
}

// ---- The way back ----

const dropped = new Set(['head', 'script', 'style', 'meta', 'title', 'noscript', 'template'])
// What a note cannot hold, with the word for it. Its text stays.
const unheld = new Map(
  Object.entries({img: 'picture', video: 'video', audio: 'audio', iframe: 'frame', object: 'frame', embed: 'frame'})
    .concat(Object.entries({canvas: 'drawing', svg: 'drawing', math: 'formula'}))
    .concat(Object.entries({input: 'form', button: 'form', select: 'form', textarea: 'form'}))
)
// With one of these, html from outside says more than its plain text.
const structure = new Set('h1 h2 h3 h4 h5 h6 ul ol table pre code blockquote strong b em i u s del strike'.split(' '))
const blocky = new Set(
  'html body div p section article main header footer nav aside figure figcaption h1 h2 h3 h4 h5 h6 ul ol li table pre blockquote hr'.split(
    ' '
  )
)
const marks = {strong: '**', b: '**', em: '*', i: '*', s: '~~', del: '~~', strike: '~~', code: tick}

const children = node => Array.from(node.childNodes)
const isBlock = node => node.nodeType === 1 && (blocky.has(node.localName) || children(node).some(isBlock))
const find = (node, test) =>
  children(node).flatMap(child => (child.nodeType !== 1 ? [] : test(child) ? [child] : find(child, test)))

// A mark stands against its words, so the white space goes outside it.
function wrapped(open, text, close = open) {
  const [, before, body, after] = /** @type {RegExpExecArray} */ (/^(\s*)([\s\S]*?)(\s*)$/.exec(text))
  return body ? before + open + body + close + after : text
}

/** @param {Missing[]} missing */
function reader(missing) {
  const lose = node => {
    const kind = node.localName === 'a' ? 'link' : unheld.get(node.localName)
    const name = node.getAttribute('alt') || node.getAttribute('title') || node.getAttribute('aria-label')
    missing.push({kind: /** @type {string} */ (kind), name: name?.trim() || null})
  }

  /** @returns {string} */
  function words(node) {
    if (node.nodeType === 3) return node.textContent.replace(/\s+/g, ' ')
    if (node.nodeType !== 1 || dropped.has(node.localName)) return ''
    const tag = node.localName
    if (tag === 'br') return '\n'
    if (tag === 'input' && node.getAttribute('type') === 'checkbox')
      return node.getAttribute('checked') === null ? '☐ ' : '☑ '
    if (unheld.has(tag)) lose(node)
    const inner = children(node).map(words).join('')
    if (tag === 'a') {
      const href = node.getAttribute('href')
      const to = href && webAddress(href)
      if (to) return wrapped('[', inner, `](${to.text})`)
      if (href && inner.trim()) lose(node)
      return inner
    }
    if (tag === 'u') return wrapped('<u>', inner, '</u>')
    return Object.hasOwn(marks, tag) ? wrapped(marks[tag], inner) : inner
  }

  function list(node, depth) {
    let number = Number(node.getAttribute('start') ?? 1)
    const lines = []
    for (const item of children(node)) {
      if (item.nodeType !== 1) continue
      const nested = child => child.localName === 'ul' || child.localName === 'ol'
      if (nested(item)) {
        lines.push(...list(item, depth + 1))
        continue
      }
      const own = blocks({childNodes: children(item).filter(child => !nested(child))}).join(' ')
      const task = /^([☐☑])\s*/.exec(own)
      const marker = task ? (task[1] === '☑' ? '[x] ' : '[ ] ') : node.localName === 'ol' ? `${number++}. ` : '- '
      lines.push('  '.repeat(depth) + marker + own.slice(task?.[0].length ?? 0))
      for (const child of children(item))
        if (child.nodeType === 1 && nested(child)) lines.push(...list(child, depth + 1))
    }
    return lines
  }

  function block(node) {
    const tag = node.localName
    if (unheld.has(tag)) lose(node)
    if (tag === 'ul' || tag === 'ol') return [list(node, 0).join('\n')]
    if (tag === 'hr') return ['---']
    if (tag === 'pre') {
      const code = node.textContent.replace(/\n$/, '')
      const inner = find(node, child => child.localName === 'code')[0]
      const language = /(?:^| )language-([\w-]+)/.exec(inner?.getAttribute('class') ?? '')?.[1] ?? ''
      const fence = tick.repeat(Math.max(3, ...Array.from(code.matchAll(/\x60+/g), found => found[0].length + 1)))
      return [`${fence}${language}\n${code}\n${fence}`]
    }
    if (tag === 'table') {
      const rows = find(node, child => child.localName === 'tr').map(row =>
        find(row, child => child.localName === 'td' || child.localName === 'th').map(cell =>
          blocks(cell).join(' ').replaceAll('\n', ' ').replaceAll('|', '\\|')
        )
      )
      const width = Math.max(0, ...rows.map(row => row.length))
      if (!width) return []
      const line = row => `| ${Array.from({length: width}, (_, at) => row[at] ?? '').join(' | ')} |`
      return [[line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n')]
    }
    const inner = blocks(node)
    if (/^h[1-6]$/.test(tag)) return inner.length ? ['#'.repeat(Number(tag[1])) + ' ' + inner.join(' ')] : []
    if (tag === 'blockquote') return inner.length ? [inner.join('\n\n').replace(/^(?=.)/gm, '> ')] : []
    return inner
  }

  /** @returns {string[]} */
  function blocks(node) {
    const made = []
    let run = ''
    const close = () => {
      const text = run
        .replace(/ *\n */g, '\n')
        .replace(/ {2,}/g, ' ')
        .trim()
      if (text) made.push(text)
      run = ''
    }
    for (const child of children(node)) {
      if (child.nodeType === 1 && dropped.has(child.localName)) continue
      if (!isBlock(child)) run += words(child)
      else {
        close()
        made.push(...block(child).filter(Boolean))
      }
    }
    close()
    return made
  }

  return blocks
}

/** The private fragment, or null. Any page can write one, so what is not exactly right counts as absent. */
function fragment(luma) {
  try {
    const {v, workspace, text, files} = JSON.parse(luma)
    if (v !== 1 || typeof text !== 'string' || (workspace !== null && typeof workspace !== 'string')) return null
    const placed = ({id, anchor, kind, name}) =>
      typeof id === 'string' &&
      Number.isSafeInteger(anchor) &&
      anchor >= 0 &&
      anchor <= text.length &&
      typeof kind === 'string' &&
      (name === null || typeof name === 'string')
    return files.every(placed) ? {workspace, text, files} : null
  } catch {
    return null
  }
}

/**
 * @param {{plain?:string, html?:string, luma?:string, workspace:string|null|undefined,
 *   fits:(file:Placed) => boolean, DOMParser?:any}} data
 * @returns {{text:string, files:Placed[], missing:Missing[]}}
 */
export function fromClipboard({plain = '', html = '', luma = '', workspace, fits, DOMParser = globalThis.DOMParser}) {
  /** @type {Placed[]} */
  const files = []
  /** @type {Missing[]} */
  const missing = []
  const own = fragment(luma)
  if (own) {
    const here = typeof workspace === 'string' && own.workspace === workspace
    for (const {id, anchor, kind, name} of own.files)
      if (here && fits({id, anchor, kind, name})) files.push({id, anchor, kind, name})
      else missing.push({kind, name})
    return {text: own.text, files, missing}
  }
  const body = html ? new DOMParser().parseFromString(html, 'text/html').body : null
  if (!body) return {text: plain, files, missing}
  // Luma's own html: the plain text beside it is the exact source, with its drawings and references.
  const note = find(body, node => node.getAttribute('data-luma-note') !== null)[0]
  if (note) {
    for (const figure of find(note, node => node.localName === 'figure'))
      missing.push({kind: 'file', name: figure.textContent || null})
    return {text: plain, files, missing}
  }
  const made = reader(missing)(body).join('\n\n')
  const structured = find(
    body,
    node => structure.has(node.localName) || (node.localName === 'a' && node.getAttribute('href') !== null)
  ).length
  return {text: structured ? made : plain, files, missing}
}

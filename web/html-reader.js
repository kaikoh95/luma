// @ts-check
// Contract 5.15, part 4: an HTML document as an inert reader. The text is parsed into a document that is never
// attached, its words and their structure are taken as plain values, and the page draws nodes of its own from
// those. No script, style, form, frame, event, image or address is taken over, and nothing is fetched.
//
// BLOCK is one of
//   {kind:'heading', level, runs}      {kind:'paragraph', runs}      {kind:'code', text}
//   {kind:'list', ordered, items:[[BLOCK]]}      {kind:'quote', blocks:[BLOCK]}
//   {kind:'table', caption:[RUN]|null, head:[[RUN]]|null, rows:[[[RUN]]]}
//   {kind:'figure', caption:[RUN]|null, blocks:[BLOCK], lost:boolean}
// RUN = {text, strong, em, code, host}: every field but text only where it is set. host is that of a link.

// What says nothing as text: it runs, it draws, it asks or it is a control.
const SKIP = new Set(
  (
    'script style template head title meta link base iframe frame frameset object embed applet svg math canvas ' +
    'audio video source track map area input button select option optgroup datalist textarea output progress meter'
  ).split(' ')
)
const BLOCK = new Set(
  (
    'address article aside blockquote body caption center dd details div dl dt fieldset figcaption figure footer ' +
    'form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li main menu nav ol p pre section summary table tbody td ' +
    'tfoot th thead tr ul'
  ).split(' ')
)
// What a figure draws with. A class or a style on a part of it is a drawing with CSS.
const DRAWN = new Set('img picture svg canvas video object embed iframe math'.split(' '))
const LOST = 'The drawing of this figure cannot be shown here. Its words are kept.'

const strong = () => ({strong: true})
const em = () => ({em: true})
const code = () => ({code: true})
const MARKS = {strong, b: strong, em, i: em, code, kbd: code, samp: code, a: node => linkOf(node)}

const kids = node => [...(node.childNodes ?? [])]
const tag = node => (node.nodeType === 1 ? String(node.localName).toLowerCase() : '')

function linkOf(node) {
  try {
    const url = new URL(node.getAttribute('href') ?? '')
    return /^https?:$/.test(url.protocol) && url.hostname ? {host: url.hostname} : {}
  } catch {
    return {}
  }
}

// The words of a node in one line, with the marks of what stands around them.
function runsOf(node, marks, out) {
  for (const child of kids(node)) {
    if (child.nodeType === 3) out.push({...marks, text: String(child.textContent).replace(/\s+/g, ' ')})
    if (child.nodeType !== 1) continue
    const name = tag(child)
    if (name === 'br') out.push({...marks, text: '\n'})
    else if (name === 'img') {
      const alt = child.getAttribute('alt')
      if (alt) out.push({...marks, text: alt})
    } else if (!SKIP.has(name)) {
      if (BLOCK.has(name)) out.push({...marks, text: ' '})
      runsOf(child, {...marks, ...MARKS[name]?.(child)}, out)
      if (BLOCK.has(name)) out.push({...marks, text: ' '})
    }
  }
  return out
}

const alike = (a, b) =>
  !a.strong === !b.strong && !a.em === !b.em && !a.code === !b.code && (a.host ?? null) === (b.host ?? null)

// One space between words, none at either end or beside a line break, and neighbours of one kind as one run.
function tidy(runs) {
  const out = []
  for (const run of runs) {
    const last = out.at(-1)
    let words = run.text
    if (words.startsWith(' ') && (!last || /[ \n]$/.test(last.text))) words = words.slice(1)
    if (!words) continue
    if (words.startsWith('\n') && last?.text.endsWith(' ')) last.text = last.text.slice(0, -1)
    if (last && alike(last, run)) last.text += words
    else out.push({...run, text: words})
  }
  while (out.length && !out[0].text.trim()) out.shift()
  while (out.length && !out.at(-1).text.trim()) out.pop()
  if (out.length) {
    out[0].text = out[0].text.replace(/^\s+/, '')
    out.at(-1).text = out.at(-1).text.replace(/\s+$/, '')
  }
  return out.filter(run => run.text)
}

const lineOf = node => tidy(runsOf(node, {}, []))
const holdsBlock = node => kids(node).some(child => BLOCK.has(tag(child)))
const drawn = node =>
  kids(node).some(
    child =>
      child.nodeType === 1 &&
      (DRAWN.has(tag(child)) ||
        child.getAttribute('style') !== null ||
        child.getAttribute('class') !== null ||
        drawn(child))
  )

function tableOf(node) {
  const rows = []
  /** @type {any} */
  let caption = null
  const take = (part, head) => {
    for (const child of kids(part)) {
      const name = tag(child)
      if (name === 'caption') caption = lineOf(child)
      else if (name === 'thead' || name === 'tbody' || name === 'tfoot') take(child, name === 'thead')
      else if (name === 'tr') {
        const cells = kids(child).filter(cell => tag(cell) === 'th' || tag(cell) === 'td')
        if (cells.length) rows.push({head: head || cells.every(cell => tag(cell) === 'th'), cells: cells.map(lineOf)})
      }
    }
  }
  take(node, false)
  if (!rows.length) return []
  const head = rows[0].head ? rows.shift().cells : null
  return [{kind: 'table', caption: caption?.length ? caption : null, head, rows: rows.map(row => row.cells)}]
}

function figureOf(node) {
  const captions = kids(node).filter(child => tag(child) === 'figcaption')
  const caption = captions.flatMap(lineOf)
  const blocks = blocksOf({childNodes: kids(node).filter(child => !captions.includes(child))})
  return [{kind: 'figure', caption: caption.length ? caption : null, blocks, lost: drawn(node)}]
}

function blockOf(node, name) {
  if (/^h[1-6]$/.test(name)) {
    const runs = lineOf(node)
    return runs.length ? [{kind: 'heading', level: Number(name[1]), runs}] : []
  }
  if (name === 'ul' || name === 'ol' || name === 'menu') {
    const items = kids(node)
      .filter(child => tag(child) === 'li')
      .map(blocksOf)
      .filter(item => item.length)
    return items.length ? [{kind: 'list', ordered: name === 'ol', items}] : []
  }
  if (name === 'table') return tableOf(node)
  if (name === 'figure') return figureOf(node)
  if (name === 'hr') return []
  if (name === 'pre') {
    const text = String(node.textContent).replace(/\n$/, '')
    return text.trim() ? [{kind: 'code', text}] : []
  }
  const blocks = blocksOf(node)
  if (name === 'blockquote') return blocks.length ? [{kind: 'quote', blocks}] : []
  return blocks
}

function blocksOf(node) {
  const blocks = []
  let line = []
  const flush = () => {
    const runs = tidy(line)
    line = []
    if (runs.length) blocks.push({kind: 'paragraph', runs})
  }
  for (const child of kids(node)) {
    const name = tag(child)
    if (child.nodeType === 1 && (BLOCK.has(name) || (!SKIP.has(name) && holdsBlock(child)))) {
      flush()
      blocks.push(...blockOf(child, name))
    } else runsOf({childNodes: [child]}, {}, line)
  }
  flush()
  return blocks
}

// A range that starts inside a tag or inside a script begins after it.
function cutHead(markup) {
  const open = markup.indexOf('<'),
    close = markup.indexOf('>')
  let rest = close !== -1 && (open === -1 || close < open) ? markup.slice(close + 1) : markup
  const end = /<\/(script|style)\s*>/i.exec(rest)
  if (end && !new RegExp(`<${end[1]}\\b`, 'i').test(rest.slice(0, end.index)))
    rest = rest.slice(end.index + end[0].length)
  return rest
}

/**
 * partial: the text is a range of the document and may be cut at either end. A cut gives blocks and never an error.
 * @param {string} text
 * @param {{partial?: boolean, DOMParser?: any}} [options]
 * @returns {any[]}
 */
export function readHtml(text, {partial = false, DOMParser = globalThis.DOMParser} = {}) {
  const markup = partial ? cutHead(String(text)) : String(text)
  return blocksOf(new DOMParser().parseFromString(markup, 'text/html').body)
}

const words = runs => runs.map(run => (run.host ? `${run.text} (${run.host})` : run.text)).join('')

/** @param {any[]} blocks @returns {string} */
export function plainText(blocks) {
  const said = block => {
    if (block.kind === 'heading' || block.kind === 'paragraph') return words(block.runs)
    if (block.kind === 'code') return block.text
    if (block.kind === 'quote') return plainText(block.blocks).replace(/^/gm, '> ')
    if (block.kind === 'list')
      return block.items
        .map((item, index) => (block.ordered ? `${index + 1}. ` : '- ') + plainText(item).replace(/\n+/g, '\n  '))
        .join('\n')
    if (block.kind === 'table')
      return [
        block.caption && words(block.caption),
        ...[block.head, ...block.rows].map(row => row?.map(words).join('\t'))
      ]
        .filter(Boolean)
        .join('\n')
    const caption = block.caption ? `Figure: ${words(block.caption)}` : 'Figure'
    return [caption, block.lost && LOST, plainText(block.blocks)].filter(Boolean).join('\n')
  }
  return blocks.map(said).filter(Boolean).join('\n\n')
}

/** @param {any} host @param {any[]} blocks */
export function drawHtml(host, blocks) {
  const document = host.ownerDocument
  const make = (name, children = []) => {
    const node = document.createElement(name)
    node.append(...children)
    return node
  }
  const line = runs =>
    runs.flatMap(run => {
      let node = document.createTextNode(run.text)
      for (const [mark, name] of [
        ['code', 'code'],
        ['em', 'em'],
        ['strong', 'strong']
      ])
        if (run[mark]) node = make(name, [node])
      if (!run.host) return [node]
      // The words of a link and where it leads. It is no link here.
      const link = make('span', [node])
      link.className = 'luma-html-link'
      link.style.textDecoration = 'underline'
      return [link, document.createTextNode(` (${run.host})`)]
    })
  const cell = (name, runs) => {
    const node = make(name, line(runs))
    Object.assign(node.style, {padding: '2px 10px 2px 0', textAlign: 'left', verticalAlign: 'top'})
    if (name === 'th') node.setAttribute('scope', 'col')
    return node
  }
  const draw = block => {
    if (block.kind === 'heading') return make(`h${block.level}`, line(block.runs))
    if (block.kind === 'paragraph') {
      const node = make('p', line(block.runs))
      node.style.whiteSpace = 'pre-line'
      return node
    }
    if (block.kind === 'code') {
      const inner = make('code')
      inner.textContent = block.text
      const node = make('pre', [inner])
      node.style.whiteSpace = 'pre-wrap'
      return node
    }
    if (block.kind === 'quote') return make('blockquote', block.blocks.map(draw))
    if (block.kind === 'list')
      return make(
        block.ordered ? 'ol' : 'ul',
        block.items.map(item =>
          // A line alone stands in its item without a paragraph around it.
          make('li', item.length === 1 && item[0].kind === 'paragraph' ? line(item[0].runs) : item.map(draw))
        )
      )
    if (block.kind === 'table') {
      const parts = []
      if (block.caption) parts.push(make('caption', line(block.caption)))
      if (block.head)
        parts.push(
          make('thead', [
            make(
              'tr',
              block.head.map(runs => cell('th', runs))
            )
          ])
        )
      parts.push(
        make(
          'tbody',
          block.rows.map(row =>
            make(
              'tr',
              row.map(runs => cell('td', runs))
            )
          )
        )
      )
      return make('table', parts)
    }
    const parts = block.blocks.map(draw)
    if (block.lost) {
      const note = make('p')
      note.className = 'luma-html-note'
      note.textContent = LOST
      parts.unshift(note)
    }
    if (block.caption) parts.push(make('figcaption', line(block.caption)))
    return make('figure', parts)
  }
  host.replaceChildren(...blocks.map(draw))
}

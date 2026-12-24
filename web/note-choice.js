// @ts-check
// Contract 5.11, 6: the question that a held or refused change asks. It draws, and the caller acts.

const element = (tag, className, text) => {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

// The lines of each side that differ, without the equal head and the equal tail.
function changedLines(mine, theirs) {
  const one = mine.split('\n'),
    other = theirs.split('\n')
  let head = 0,
    tail = 0
  while (head < one.length && head < other.length && one[head] === other[head]) head++
  while (tail < one.length - head && tail < other.length - head && one.at(-1 - tail) === other.at(-1 - tail)) tail++
  return [one, other].map(lines => lines.slice(head, lines.length - tail).join('\n'))
}

function comparison(mine, theirs) {
  // The two sides wrap under each other where there is no room beside.
  const both = element('div', 'nc-compare')
  both.style.display = 'flex'
  both.style.flexWrap = 'wrap'
  both.style.gap = '1rem'
  const [one, other] = changedLines(mine, theirs)
  for (const [label, text] of [
    ['Mine', one],
    ['Theirs', other]
  ]) {
    const side = element('section', 'nc-side')
    side.style.flex = '1 1 16rem'
    side.style.minWidth = '0'
    const lines = element('pre', 'nc-lines', text)
    lines.style.whiteSpace = 'pre-wrap'
    side.append(element('strong', 'nc-label', label), lines)
    both.append(side)
  }
  return both
}

/**
 * @param {any} host
 * @param {{kind: string, mine: string|null, theirs: string|null, base: string|null, reason?: string,
 *   file?: {name: string}|null}} choice
 * @param {{keep?: () => unknown, compare?: () => unknown, both?: () => unknown, discard?: () => unknown}} actions
 * @returns {() => void} dispose
 */
export function choiceCard(host, {kind, mine, theirs, reason, file}, actions) {
  const card = element('div', 'nc-card')
  card.setAttribute('role', 'group')
  card.setAttribute('aria-label', 'Choose what to keep')
  const refused = kind === 'refused'
  const said = refused
    ? reason
    : kind === 'delete'
      ? 'This note was to be deleted, and it changed elsewhere. Nothing was lost.'
      : 'This changed in two places. Nothing was lost.'
  card.append(element('p', 'nc-said', said))
  if (file) card.append(element('p', 'nc-file', file.name))
  // What a delete carries is shown with the question.
  if (kind === 'delete' && mine !== null) card.append(element('pre', 'nc-carried', mine))

  const buttons = element('div', 'nc-actions')
  const button = (label, run) => {
    const made = element('button', 'nc-button', label)
    made.type = 'button'
    made.onclick = () => run(made)
    buttons.append(made)
  }
  if (refused) {
    if (mine !== null) {
      button('Save as a new note', () => actions.both?.())
      button('Copy the text', () => actions.keep?.())
    }
    let armed = false
    button('Drop this change', made => {
      if (armed) return actions.discard?.()
      armed = true
      made.textContent = 'Press again to drop it'
    })
  } else if (kind === 'delete') {
    if (mine !== null) button('Keep both', () => actions.both?.())
    button('Delete anyway', () => actions.keep?.())
    button('Keep the note', () => actions.discard?.())
  } else {
    // A recording cannot be made twice from its words.
    if (!file) button('Keep both', () => actions.both?.())
    button('Use mine', () => actions.keep?.())
    button('Keep theirs', () => actions.discard?.())
  }

  let compared = /** @type {HTMLElement|null} */ (null)
  if (!refused && mine !== null && theirs !== null) {
    button('Compare', made => {
      if (compared) {
        compared.remove()
        compared = null
      } else {
        compared = comparison(mine, theirs)
        card.append(compared)
        actions.compare?.()
      }
      made.setAttribute('aria-expanded', String(!!compared))
    })
  }
  card.append(buttons)
  host.append(card)
  return () => card.remove()
}

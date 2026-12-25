// @ts-check
// The dialog of one more Universe. The page of Universes and the switcher open it.
import {sheets} from './loading-shell.js'
import {newUniverse, suggestedName, universeName} from './universe-client.js'
import {COLOURS, nextColour} from './universe-colours.js'

export const styles = ['/universe-list.css', '/universe.css']

/** @param {any} document the parts of a form that the dialog is made of */
function parts(document) {
  /** @returns {any} */
  function el(tag, text = '', attrs = {}) {
    const node = document.createElement(tag)
    node.textContent = text
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
    return node
  }
  // A tick box stands before its words.
  /** @returns {any} */
  function field(title, input) {
    const tick = input.type === 'checkbox' || input.type === 'radio'
    const label = el('label', '', {class: tick ? 'check' : 'field'})
    input.setAttribute('aria-label', title)
    const words = el('span', title)
    label.append(...(tick ? [input, words] : [words, input]))
    return label
  }
  function group(title) {
    const set = el('fieldset')
    set.append(el('legend', title))
    return set
  }
  return {el, field, group}
}

/**
 * Opens the dialog over the local graph. Hand in graphs of Contract 5.21, or the OPENED of the local one.
 * Throws where that graph cannot be opened.
 * @param {{graphs?: any, opened?: any, from?: any, made?: (id: string, shown: boolean) => unknown, closed?: () => void, still?: () => boolean, document?: any}} ports
 * made gets the ID of the new Universe, and shown false where the dialog was closed while it was written.
 * @returns {Promise<any>} the dialog, or null where still() said no
 */
export async function openNewUniverse(ports) {
  const {graphs, opened, from, made, closed, still = () => true, document = globalThis.document} = ports
  const {el, field, group} = parts(document)
  const own = opened ?? (await graphs.open('local'))
  const client = own.client
  if (client && !client.unlocked() && own.runtime?.unlock) await client.unlockWithDataKey(own.runtime.unlock)
  if (!client?.unlocked()) throw Error('locked')
  const spaces = await client.universes()
  if (!still()) return null
  void sheets(document, styles)

  let shown = true
  const sheet = /** @type {any} */ (window).LumaModal.open({
    title: 'New Universe',
    from: from ?? undefined,
    form: true,
    closed: () => {
      shown = false
      closed?.()
    }
  })
  sheet.dialog.classList.add('universe-list-sheet')

  // The first has no name of its own, and is about to stop being the only one.
  /** @type {any} */
  let rename = null
  if (spaces.length === 1 && !spaces[0].name) {
    rename = el('input', '', {maxlength: '120'})
    rename.value = 'Personal'
    sheet.body.append(el('p', 'Your current Universe is called Personal'), field('Rename it', rename))
  }
  const name = el('input', '', {maxlength: '120', required: ''})
  name.value = suggestedName(spaces.length)

  const colours = group('Colour')
  colours.className = 'universe-colours'
  const free = nextColour(spaces.map(space => space.colour))
  const swatches = COLOURS.map(colour => {
    const radio = el('input', '', {type: 'radio', name: 'universe-colour'})
    radio.checked = colour.id === free
    const label = field(colour.label, radio)
    label.append(el('span', '', {class: 'universe-colour-dot', 'data-colour': colour.id, 'aria-hidden': 'true'}))
    colours.append(label)
    return {id: colour.id, radio}
  })
  sheet.body.append(field('Universe name', name), colours)

  const devices = own.devices()
  const computers = devices.map(device => {
    const box = el('input', '', {type: 'checkbox'})
    box.checked = true
    return {id: device.id, box, label: field(device.name, box)}
  })
  if (computers.length > 1) {
    const fold = el('details')
    fold.append(el('summary', 'Leave out a computer'), ...computers.map(one => one.label))
    sheet.body.append(fold)
  }

  // Standing instructions of the only Universe so far would stop applying in the new one.
  const standing =
    spaces.length === 1
      ? spaces[0].entries.filter(entry => entry.use === 'instruction' && entry.apply === 'always')
      : []
  const offered = standing.map(entry => {
    const box = el('input', '', {type: 'checkbox'})
    return {id: entry.id, box, label: field(entry.title, box)}
  })
  if (offered.length) {
    const set = group('Use these in every Universe?')
    set.append(...offered.map(one => one.label))
    sheet.body.append(set)
  }

  const cancel = el('button', 'Cancel', {type: 'button', class: 'luma-modal-action'})
  cancel.onclick = () => sheet.close()
  const submit = el('button', 'Create Universe', {type: 'submit', class: 'luma-modal-action primary'})
  sheet.footer.append(cancel, submit)

  sheet.form.addEventListener('submit', async event => {
    event.preventDefault()
    if (submit.disabled) return
    const title = universeName(name.value)
    const members = computers.filter(one => one.box.checked).map(one => one.id)
    sheet.issue.textContent = !title
      ? 'Enter a Universe name.'
      : computers.length && !members.length
        ? 'Choose at least one computer.'
        : ''
    if (sheet.issue.textContent) return
    submit.disabled = true
    const id = crypto.randomUUID()
    const colour = swatches.find(one => one.radio.checked)?.id ?? free
    const wanted = rename ? universeName(rename.value) : ''
    const ticked = new Set(offered.filter(one => one.box.checked).map(one => one.id))
    try {
      await client.change(root => {
        if (wanted && wanted !== 'Personal' && !root.name) root.name = wanted
        for (const entry of root.entries) if (ticked.has(entry.id)) entry.everywhere = true
        root.universes ??= []
        root.universes.push({
          ...newUniverse(),
          id,
          name: title,
          colour,
          // A list is written only where a computer is left out: all of them includes later ones.
          ...(members.length < computers.length && {members})
        })
      })
    } catch (error) {
      sheet.issue.textContent = error.message
      submit.disabled = false
      return
    }
    const was = shown
    if (was) sheet.close()
    await made?.(id, was)
  })
  name.focus()
  name.select?.()
  return sheet
}

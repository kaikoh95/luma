// @ts-check
// Move to… and Copy to… for a chat, note, workflow, goal or schedule: one dialog, whose last choice makes a
// Universe. A member is offered none of it.

const NEW = 'new'
const WAIT_MS = 250
const WAITS = 20
const WHY = {
  busy: 'Something is running in it. Try again when that has ended.',
  stale_revision: 'It changed meanwhile. Try again.',
  not_found: 'It is not there anymore.',
  invalid_input: 'That Universe is not there.'
}
export const why = code => WHY[code] ?? 'That did not work. Try again.'

// What New Universe is made over. The label of the shell hands it in (web/universe-label.js).
let graphsOfShell = /** @type {any} */ (null)
export const useGraphs = graphs => {
  graphsOfShell = graphs
}

const nameOf = one => one.name || (one.first ? 'Personal' : 'Universe')
// The short ID tells two Universes of one name apart, and stands nowhere else.
export function titled(one, all) {
  const name = nameOf(one)
  return all.some(other => other.id !== one.id && nameOf(other) === name) ? name + ' · ' + one.id.slice(0, 8) : name
}

/**
 * Where a thing of this Universe can go: null where nothing of this is offered, [] where only a new one can be made.
 * @param {any} shell @param {string | null} [home]
 * @returns {{id: string, name: string}[] | null}
 */
export function places(shell, home) {
  if (!shell?.universe || !shell.engine || shell.state?.()?.engine?.role === 'member') return null
  const all = shell.universe.all()
  const from = home ?? shell.universe.id()
  return all.filter(one => one.id !== from && one.id !== 'away').map(one => ({id: one.id, name: titled(one, all)}))
}

/** The words of the two entries of a menu, or null where there are none.
 * @param {any} shell @param {string | null} [home] */
export function words(shell, home) {
  const to = places(shell, home)
  if (!to) return null
  const where = to.length ? ' to…' : ' to New Universe…'
  return {move: 'Move' + where, copy: 'Copy' + where}
}

/** @returns {Promise<string | null>} why it did not move, or null */
export async function moveItem(shell, kind, id, base, universe) {
  try {
    const result = await shell.engine.call('knowledge.move', {kind, id, base, universe})
    return result?.ok === false ? why(result.code) : null
  } catch (/** @type {any} */ error) {
    return why(error?.code)
  }
}

const pause = ms => new Promise(done => setTimeout(done, ms))

// One that was just made is used once the list of the window has it.
async function listed(shell, id, wait) {
  for (let at = 0; at < WAITS; at++) {
    await shell.universe.refresh?.()
    if (shell.universe.all().some(one => one.id === id)) return true
    await wait(WAIT_MS)
  }
  return false
}

/**
 * @param {object} given
 * @param {any} given.shell
 * @param {'Move' | 'Copy'} given.verb
 * @param {string} given.name what goes, for the title
 * @param {string | null} [given.home] its Universe
 * @param {string[]} [given.lines] what the person has to know
 * @param {string | null} [given.take] the words of a tick box that takes more along
 * @param {(to: string, take: boolean) => Promise<string | null | void>} given.run answers why it did not work
 * @param {(to: string) => void} [given.done] after it worked and the dialog is gone
 * @param {string | null} [given.said] what is told then; null tells nothing
 * @param {any} [given.from] @param {any} [given.document]
 * @param {(ports: any) => Promise<any>} [given.openNew] @param {(ms: number) => Promise<any>} [given.wait]
 */
export function openTransfer({
  shell,
  verb,
  name,
  home = null,
  lines = [],
  take = null,
  run,
  done,
  said,
  from,
  document = globalThis.document,
  openNew,
  wait = pause
}) {
  const to = places(shell, home)
  if (!to) return null
  const el = (tag, text = '', attrs = {}) => {
    const node = document.createElement(tag)
    node.textContent = text
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
    return node
  }
  const sheet = /** @type {any} */ (window).LumaModal.open({
    title: verb + ' “' + name + '”',
    from: from ?? undefined,
    form: true
  })
  const choice = /** @type {any} */ (el('select', '', {'aria-label': verb + ' to'}))
  for (const one of [...to, {id: NEW, name: 'New Universe…'}]) {
    const option = /** @type {any} */ (el('option', one.name))
    option.value = one.id
    choice.append(option)
  }
  choice.value = to[0]?.id ?? NEW
  const field = el('label', '', {class: 'field'})
  field.append(el('span', verb + ' to'), choice)
  sheet.body.append(field, ...lines.map(line => el('p', line)))
  let tick = /** @type {any} */ (null)
  if (take) {
    tick = el('input', '', {type: 'checkbox', 'aria-label': take})
    tick.checked = true
    const label = el('label', '', {class: 'check'})
    label.append(tick, el('span', take))
    sheet.body.append(label)
  }
  const cancel = /** @type {any} */ (el('button', 'Cancel', {type: 'button', class: 'luma-modal-action'}))
  cancel.onclick = () => sheet.close()
  const submit = /** @type {any} */ (el('button', verb, {type: 'submit', class: 'luma-modal-action primary'}))
  sheet.footer.append(cancel, submit)

  async function transfer(id) {
    const failed = await run(id, !!tick?.checked)
    if (failed) return failed
    void shell.universe.refresh?.()
    const found = shell.universe.all()
    const at = found.find(one => one.id === id)
    if (said !== null)
      shell.toast?.(said ?? (verb === 'Move' ? 'Moved' : 'Copied') + (at ? ' to ' + titled(at, found) : '') + '.')
    return null
  }

  async function intoNew() {
    sheet.close()
    try {
      const open = openNew ?? (await import('./universe-new.js')).openNewUniverse
      await open({
        graphs: graphsOfShell,
        from,
        document,
        made: async id => {
          const failed = (await listed(shell, id, wait)) ? await transfer(id) : why('invalid_input')
          if (failed) shell.toast?.(failed, true)
          else done?.(id)
        }
      })
    } catch {
      shell.toast?.(why(null), true)
    }
  }

  sheet.form.addEventListener('submit', async event => {
    event.preventDefault()
    if (submit.disabled) return
    const id = choice.value
    if (id === NEW) return intoNew()
    submit.disabled = true
    sheet.issue.textContent = ''
    let failed
    try {
      failed = await transfer(id)
    } catch (/** @type {any} */ error) {
      failed = why(error?.code)
    }
    if (!failed) {
      sheet.close()
      return done?.(id)
    }
    sheet.issue.textContent = failed
    submit.disabled = false
  })
  return sheet
}

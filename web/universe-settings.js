// @ts-check
// The sheets of the Universe page that are not the dialogs of one item (web/universe-dialog.js): its settings, the
// review of a learning proposal and the sheet of a machine, with the small helpers the page shares with them.
// Where a SHELL was handed in, the settings of a linked graph also show until when the coordinator holds access,
// with Pause sync and Resume sync as far as the runtime of that surface has them.
import icons from './icons.js'
import {universeName} from './universe-client.js'
import {colourOf, colourRow} from './universe-colours.js'

// All computers as they were ticked: nothing about them is written.
const SAME = Symbol('same')
/** @param {string[]} names */
const listed = names => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1))

/**
 * Which computers a Universe has: a list, or undefined for all of them, later ones too. Entries that could then be
 * read on more computers are named and the person is asked first. false: nothing was written.
 * @param {{client: any, members: string[]|undefined, name: (id: string) => string, ask: (lines: string[]) => Promise<boolean>, more?: (data: any) => void}} given
 */
export async function changeMembers({client, members, name, ask, more}) {
  /** @param {any} data */
  const update = data => {
    if (members) data.members = members
    else delete data.members
    more?.(data)
  }
  const effect = await client.effect(update)
  const {entries} = await client.snapshot()
  // What was held back before stays held: only what this change would open is asked, and lifted after.
  const wide = entries.flatMap(entry => {
    const change = effect[entry.id]
    if (entry.kept || !change || change.before === 'none') return []
    const added = change.after === 'none' ? ['*'] : change.after.filter(id => !change.before.includes(id))
    return added.length ? [{id: entry.id, title: entry.title, added}] : []
  })
  if (wide.length) {
    const lines = wide.map(
      one =>
        '“' +
        one.title +
        '” can then also be used on ' +
        listed(one.added.map(id => (id === '*' ? 'every computer' : name(id)))) +
        '.'
    )
    if (!(await ask(lines))) return false
  }
  await client.change(update)
  if (wide.length) await client.confirmWider(wide.map(one => one.id))
  return true
}

/** @returns {any} */
export function el(tag, text = '', attrs = {}) {
  const node = document.createElement(tag)
  node.textContent = text
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}
/** @returns {any} */
export function button(name, run) {
  const node = el('button', name, {type: 'button'})
  node.onclick = run
  return node
}
/** @returns {any} */
export function control(title, field) {
  const label = el('label')
  label.append(el('span', title), field)
  field.setAttribute('aria-label', title)
  return label
}
// The window, with what the two shells put on it.
/** @returns {any} */
const shell = () => window
/** @param {any} button @param {string} name */
export function addIcon(button, name) {
  const icon = el('span', '', {'aria-hidden': 'true'})
  icon.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
    icons[name] +
    '</svg>'
  button.prepend(icon)
}

/** @param {any} page */
export function universeSettings(page) {
  const {runtime, devices, navigate, load, availableMachines} = page
  function close() {
    const sheet = page.dialog
    page.dialog = undefined
    sheet?.close()
  }
  // The one sheet of the page: it takes the place of the one before it.
  function modal(title, form = false) {
    close()
    const sheet = shell().LumaModal.open({
      title,
      form,
      closed: () => {
        if (page.dialog === sheet) page.dialog = undefined
      }
    })
    return (page.dialog = sheet)
  }
  // A button of a sheet: what it throws stands in the sheet.
  function action(sheet, title, run, variant = '') {
    const node = button(title, sheet.act(run))
    node.className = ('luma-modal-action ' + variant).trim()
    return node
  }
  function editMachine(id) {
    const machine = page.graph.machines.find(m => m.id === id)
    const sheet = modal(machine?.name || 'Unavailable machine')
    sheet.body.append(el('p', 'These entries apply only to tasks on this machine.'))
    for (const entry of page.graph.entries.filter(e => e.machine === id))
      sheet.body.append(action(sheet, entry.title, () => navigate(entry.id)))
    if (page.mode !== 'view' && availableMachines().some(m => m.id === id))
      sheet.footer.append(
        action(
          sheet,
          'Add entry',
          () => {
            close()
            page.addEntry(id)
          },
          'primary'
        )
      )
  }
  function withForm(title, fields, save) {
    const sheet = modal(title, true)
    const submit = el('button', 'Save', {type: 'submit', class: 'luma-modal-action primary'})
    const cancel = action(sheet, 'Cancel', () => sheet.close())
    sheet.body.append(...fields)
    sheet.footer.append(cancel, submit)
    // An unsaved field: what dirty() of the mount answers for.
    for (const type of ['input', 'change'])
      sheet.form.addEventListener(type, () => {
        sheet.touched = true
      })
    const run = sheet.act(async () => {
      await save()
      if (page.dialog === sheet) close()
    })
    sheet.form.onsubmit = event => {
      event.preventDefault()
      return run()
    }
    return sheet
  }
  function membership(members) {
    const group = el('fieldset', '', {class: 'universe-members'})
    group.append(
      el('legend', 'Computers'),
      el('small', 'With all of them ticked, computers that you add later are in this Universe too.')
    )
    const choices = devices().map(device => {
      const box = el('input', '', {type: 'checkbox'})
      box.checked = !members || members.includes(device.id)
      const label = control(device.name, box)
      label.className = 'check'
      label.prepend(box)
      group.append(label)
      return {id: device.id, box, before: box.checked}
    })
    return {
      group,
      read() {
        const ids = choices.filter(item => item.box.checked).map(item => item.id)
        if (ids.length && choices.every(item => item.box.checked === item.before)) return SAME
        if (!ids.length) throw Error('Choose at least one paired machine.')
        if (ids.length === choices.length) return undefined
        return [...ids, ...(members || []).filter(id => !choices.some(item => item.id === id))]
      }
    }
  }
  function settings() {
    const machines = runtime?.local && devices().length ? membership(page.graph.members) : null
    const name = el('input', '', {maxlength: '120'})
    const unnamed = page.first ? 'Personal' : 'My Universe'
    const before = page.graph.name || unnamed
    name.value = before
    const was = colourOf(page.graph.colour)
    const colours = colourRow(document, was)
    const home = el('input', '', {type: 'checkbox'})
    home.checked = !!page.isDefault
    home.disabled = !!page.isDefault
    const homeControl = control('Default Universe', home)
    homeControl.className = 'check'
    homeControl.prepend(home)
    const current = page.graph.settings,
      learning = el('input', '', {type: 'checkbox'})
    const provider = el('select'),
      model = el('select'),
      effort = el('select')
    const defaultProvider = new Option('Use Luma Intelligence provider', '')
    provider.append(defaultProvider)
    if (current.provider) provider.append(new Option('Saved provider', current.provider))
    provider.value = current.provider
    const engine = page.SHELL?.engine
    // The coordinator's own machine and its providers that can learn, once providers.list has said them.
    let own = null,
      offered = []
    function fill(names, selected) {
      model.replaceChildren(new Option('Automatic', ''), ...names.map(name => new Option(name, name)))
      if (selected && !names.includes(selected)) model.append(new Option(selected, selected))
      model.value = selected
    }
    async function models(selected = current.model) {
      const picked = provider.value
      fill([], selected)
      if (!offered.includes(picked)) return
      const names = []
      let cursor = null
      do {
        const got = await engine.call('providers.models', {machine: own, provider: picked, cursor, query: null})
        if (provider.value !== picked) return
        names.push(...got.items.map(item => item.model).filter(name => name !== 'undisclosed'))
        cursor = got.next
      } while (cursor)
      fill(names, model.value)
    }
    void models()
    provider.onchange = () => void models('').catch(() => {})
    effort.append(
      ...[
        ['Automatic', ''],
        ['Low', 'low'],
        ['Medium', 'medium'],
        ['High', 'high']
      ].map(([name, value]) => new Option(name, value))
    )
    learning.checked = current.learning !== false
    effort.value = current.effort
    const learningControl = control('Self-improvement', learning)
    learningControl.className = 'check'
    learningControl.prepend(learning)
    // A Universe follows Luma's default. Another AI for it is one folded row.
    const another = el('details', '', {class: 'universe-ai'})
    another.append(
      el('summary', current.provider || current.model || current.effort ? 'Uses another AI' : 'Use another AI'),
      control('AI provider', provider),
      control('Model', model),
      control('Effort', effort)
    )
    const sheet = withForm(
      'Universe settings',
      [
        control('Universe name', name),
        colours.element,
        ...(runtime?.local && page.makeDefault ? [homeControl] : []),
        ...(machines ? [machines.group] : []),
        learningControl,
        another
      ],
      async () => {
        const members = machines ? machines.read() : SAME
        /** @param {any} data */
        const rest = data => {
          // The name that stands in for none is not stored as one.
          if (name.value !== before) data.name = universeName(name.value)
          if (colours.value() !== was) data.colour = colours.value()
          data.settings = {
            learning: learning.checked,
            provider: provider.value,
            model: model.value,
            effort: effort.value
          }
        }
        if (members === SAME) await page.client.change(rest)
        else if (
          !(await changeMembers({
            client: page.client,
            members,
            more: rest,
            name: id => devices().find(device => device.id === id)?.name || id,
            ask: page.askWider
          }))
        )
          throw Error('Nothing was changed.')
        if (home.checked && !page.isDefault) await page.makeDefault()
        await load()
        // The label under the circle takes a new name and colour at once.
        await page.SHELL?.universe?.refresh?.()
      }
    )
    // What acts on the whole Universe stands at the start of the row, as today's destructive actions do.
    for (const [word, run] of [
      ['Delete Universe', page.remove],
      ['Disconnect', page.disconnect]
    ]) {
      if (!run) continue
      const away = action(
        sheet,
        word,
        () => {
          close()
          run(null)
        },
        'danger'
      )
      sheet.footer.prepend(away)
    }
    if (page.SHELL && runtime?.status) {
      const sync = el('section', '', {class: 'universe-sync'})
      sheet.body.append(sync)
      const show = async () => {
        const {expires, paused} = await runtime.status()
        if (page.dialog !== sheet) return
        sync.replaceChildren(
          el('strong', 'Coordinator sync'),
          el(
            'p',
            paused
              ? 'Sync is paused.'
              : expires
                ? 'Linked access until ' + new Date(expires).toLocaleString()
                : 'Not synced with the coordinator.'
          )
        )
        const turn = (name, run) =>
          button(name, async () => {
            try {
              await run()
              await show()
            } catch (err) {
              sync.append(el('p', err.message, {role: 'alert'}))
            }
          })
        // Pause ends linked access alone: it asks the runtime of the linked graph and writes no graph.
        if (!paused && runtime.pause) sync.append(turn('Pause sync', runtime.pause))
        if (paused && runtime.resume) sync.append(turn('Resume sync', runtime.resume))
      }
      void show().catch(() => {})
    }
    if (engine)
      void engine
        .call('providers.list', {})
        .then(result => {
          if (page.dialog !== sheet) return
          own = result.own
          const rows = (result.machines.find(machine => machine.id === own)?.providers ?? []).filter(row =>
            row.holds.includes('reasoning-only')
          )
          offered = rows.map(row => row.provider)
          const saved = provider.value
          provider.replaceChildren(defaultProvider, ...rows.map(row => new Option(row.label, row.provider)))
          if (saved && !offered.includes(saved)) provider.append(new Option('Saved provider · unavailable', saved))
          provider.value = saved
          return models(model.value)
        })
        .catch(() => {})
  }

  function proposal(row) {
    const sheet = modal(row.title)
    sheet.body.append(el('p', row.text))
    if (row.evidence) sheet.body.append(el('p', row.evidence))
    if (row.theme) sheet.body.append(el('p', 'Suggested theme · ' + row.theme))
    if (page.mode === 'view') return
    sheet.footer.append(
      action(sheet, 'Dismiss', async () => {
        await page.client.change(current => {
          current.proposals = current.proposals.filter(p => p.id !== row.id)
        })
        close()
        await load()
      }),
      action(
        sheet,
        'Review and edit',
        () => {
          close()
          page.review(row.id)
        },
        'primary'
      )
    )
  }
  return {close, settings, proposal, editMachine}
}

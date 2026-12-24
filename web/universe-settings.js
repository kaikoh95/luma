// @ts-check
// The sheets of the Universe page that are not the dialogs of one item (web/universe-dialog.js): its settings, the
// review of a learning proposal and the sheet of a machine, with the small helpers the page shares with them.
// Where a SHELL was handed in, the settings of a linked graph also show until when the coordinator holds access,
// with Pause sync and Resume sync as far as the runtime of that surface has them.
import icons from './icons.js'
import {universeName} from './universe-client.js'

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
  const {root, runtime, devices, navigate, load, perform, availableMachines} = page
  function close() {
    if (page.dialog?.open) page.dialog.close()
    page.dialog?.remove()
    page.dialog = undefined
  }
  function modal(title, cancel) {
    close()
    const element = (page.dialog = el('dialog', '', {class: 'universe-modal', 'aria-label': title}))
    shell().LumaModal.header(element, title)
    element.addEventListener(
      'close',
      () => {
        if (page.dialog !== element) return
        page.dialog = undefined
        element.remove()
        if (cancel) cancel()
      },
      {once: true}
    )
    root.append(element)
    element.showModal()
    return element
  }
  function action(title, run) {
    const control = button(title, perform(run))
    return control
  }
  function editMachine(id) {
    const machine = page.graph.machines.find(m => m.id === id)
    const sheet = modal(machine?.name || 'Unavailable machine')
    sheet.append(el('p', 'These entries apply only to tasks on this machine.'))
    for (const entry of page.graph.entries.filter(e => e.machine === id))
      sheet.append(button(entry.title, () => navigate(entry.id)))
    if (page.mode !== 'view' && availableMachines().some(m => m.id === id))
      sheet.append(
        button('Add entry', () => {
          close()
          page.addEntry(id)
        })
      )
  }
  function withForm(title, fields, save) {
    const sheet = modal(title),
      form = el('form'),
      issue = el('p', '', {role: 'alert'})
    const submit = el('button', 'Save', {type: 'submit', class: 'universe-primary'})
    const actions = el('footer', '', {class: 'universe-form-actions'})
    const cancel = button('Cancel', () => sheet.close())
    cancel.className = 'universe-secondary'
    actions.append(cancel, submit)
    form.append(...fields, issue, actions)
    // An unsaved field: what dirty() of the mount answers for.
    for (const type of ['input', 'change'])
      form.addEventListener(type, () => {
        sheet.touched = true
      })
    form.onsubmit = async event => {
      event.preventDefault()
      if (submit.disabled) return
      submit.disabled = true
      issue.textContent = ''
      try {
        await save()
        if (page.dialog === sheet) close()
      } catch (err) {
        issue.textContent = err.message
      } finally {
        submit.disabled = false
      }
    }
    sheet.append(form)
    return sheet
  }
  function membership(members) {
    const group = el('fieldset', '', {class: 'universe-members'})
    group.append(
      el('legend', 'Machines'),
      el('small', 'Luma uses this Universe for tasks and learning on the selected machines.')
    )
    const choices = devices().map(device => {
      const box = el('input', '', {type: 'checkbox'})
      box.checked = !members || members.includes(device.id)
      const label = control(device.name, box)
      label.className = 'universe-toggle'
      group.append(label)
      return {id: device.id, box}
    })
    return {
      group,
      read() {
        const ids = choices.filter(item => item.box.checked).map(item => item.id)
        if (!ids.length) throw Error('Choose at least one paired machine.')
        return [...ids, ...(members || []).filter(id => !choices.some(item => item.id === id))]
      }
    }
  }
  function settings() {
    const machines = runtime?.local && devices().length ? membership(page.graph.members) : null
    const name = el('input', '', {maxlength: '120'})
    name.value = page.graph.name || 'My Universe'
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
    learningControl.className = 'universe-toggle'
    const sheet = withForm(
      'Universe settings',
      [
        control('Universe name', name),
        ...(machines ? [machines.group] : []),
        learningControl,
        control('AI provider', provider),
        control('Model', model),
        control('Effort', effort)
      ],
      async () => {
        await page.client.change(data => {
          if (machines) data.members = machines.read()
          data.name = universeName(name.value)
          data.settings = {
            learning: learning.checked,
            provider: provider.value,
            model: model.value,
            effort: effort.value
          }
        })
        await load()
      }
    )
    // What acts on the whole Universe stands at the start of the row, as today's destructive actions do.
    for (const [word, run] of [
      ['Delete Universe', page.remove],
      ['Disconnect', page.disconnect]
    ]) {
      if (!run) continue
      const away = button(word, () => {
        close()
        run(null)
      })
      away.className = 'universe-danger'
      sheet.querySelector('footer').prepend(away)
    }
    if (page.SHELL && runtime?.status) {
      const sync = el('section', '', {class: 'universe-sync'})
      sheet.querySelector('[role=alert]').before(sync)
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
    sheet.append(el('p', row.text))
    if (row.evidence) sheet.append(el('p', row.evidence))
    if (row.theme) sheet.append(el('p', 'Suggested theme · ' + row.theme))
    if (page.mode === 'view') return
    sheet.append(
      button('Review and edit', () => {
        close()
        page.review(row.id)
      }),
      action('Dismiss', async () => {
        await page.client.change(current => {
          current.proposals = current.proposals.filter(p => p.id !== row.id)
        })
        close()
        await load()
      })
    )
  }
  return {close, modal, settings, proposal, editMachine}
}

// @ts-check
// Today's settings and learning proposals of the Universe page (Contract 5.21, THE PAGE), as they stood in
// web/universe-page.js. Where a SHELL was handed in, the settings of a linked graph also show until when the
// coordinator holds access, with Pause sync and Resume sync as far as the runtime of that surface has them.
import {universeName} from './universe-client.js'
import {button, control, el} from './universe-forms.js'

/** @param {any} page @param {any} forms */
export function universeSettings(page, forms) {
  const {runtime, devices, load} = page
  const {close, modal, action, withForm, membership, edit} = forms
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
      button('Review and edit', () => edit(undefined, row)),
      action('Dismiss', async () => {
        await page.client.change(current => {
          current.proposals = current.proposals.filter(p => p.id !== row.id)
        })
        close()
        await load()
      })
    )
  }
  return {settings, proposal}
}

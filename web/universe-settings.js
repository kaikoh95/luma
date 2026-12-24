// @ts-check
// Today's settings and learning proposals of the Universe page (Contract 5.21, THE PAGE), as they stood in
// web/universe-page.js. Where a SHELL was handed in, the settings of a linked graph also show until when the
// coordinator holds access, with Pause sync and Resume sync as far as the runtime of that surface has them.
import {universeName} from './universe-client.js'
import {button, control, el} from './universe-forms.js'

/** @param {any} page @param {any} forms */
export function universeSettings(page, forms) {
  const {runtime, devices, discover, load} = page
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
    let choices = []
    function models(selected = current.model) {
      const picked = choices.find(row => row.id === provider.value)
      const variants = picked?.kind === 'saved' ? choices.filter(row => row.service === picked.service) : []
      model.replaceChildren(
        new Option('Automatic', ''),
        ...variants.map(row => {
          const name = row.name.replace(row.serviceName + ' · ', '')
          return new Option(name, name)
        })
      )
      if (selected && !Array.from(model.options).some(option => option.value === selected))
        model.append(new Option(selected, selected))
      model.value = selected
    }
    models()
    provider.onchange = () => models('')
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
    if (discover) {
      const controller = new AbortController()
      sheet.addEventListener('close', () => controller.abort(), {once: true})
      void discover({op: 'chatProviders', target: 'mac'}, controller.signal)
        .then(result => {
          if (page.dialog !== sheet || controller.signal.aborted) return
          choices = (result.providers || []).filter(row => ['current', 'saved', 'model'].includes(row.kind))
          const grouped = choices.filter(row => row.kind !== 'saved' || row.id === row.service)
          const saved = provider.value
          provider.replaceChildren(
            defaultProvider,
            ...grouped.map(row => new Option(row.serviceName || row.name, row.id))
          )
          if (saved && !grouped.some(row => row.id === saved)) {
            const previous = choices.find(row => row.id === saved)
            provider.append(new Option(previous?.name || 'Saved provider · unavailable', saved))
          }
          provider.value = saved
          models()
        })
        .catch(() => {})
    }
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

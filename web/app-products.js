// @ts-check
// Where the pages of v1 take the place of today's in the app (Contracts 5.2, 5.6 and 5.10).

/** Today's form for keys and addresses with the app's icons, as the page of Luma intelligence asks for it.
 * @param {(options: any) => any} modelPicker
 * @param {Function} icon */
export const keyForm = (modelPicker, icon) => async () => ({
  modelPicker: options => modelPicker({...options, icon})
})

// The shell mounts an entry only while its class stands at v1, so nothing of it loads before.
export function appPages({icon, modelPicker}) {
  return {
    usage: {class: 'providers', load: () => import('./usage-page.js').then(page => page.load())},
    'agent-setup': {
      class: 'providers',
      load: () => import('./provider-settings.js').then(page => page.load({keyForm: keyForm(modelPicker, icon)}))
    },
    goals: {class: 'workflows', load: () => import('./plan-page.js').then(page => page.load({route: 'goals'}))},
    schedules: {
      class: 'workflows',
      load: () => import('./plan-page.js').then(page => page.load({route: 'schedules'}))
    },
    notes: {
      class: 'notes',
      // Another part adds this file, so the type check does not follow the address.
      load: () => import(/** @type {string} */ ('./note-page.js'))
    },
    workflows: {class: 'workflows', load: () => import('./workflow-page.js').then(page => page.load())}
  }
}

// Luma intelligence is no page of the app's own: the shell draws it in a dialog, so its host stays out of the page.
export function openSetup(shell, page, {host, document = globalThis.document}) {
  if (!shell?.on(page.class)) return false
  // Parking shuts a dialog that is still counted as open, and only then does a mount open it again. Shutting
  // moves the focus to where it was opened from the last time, so the focus is put back.
  const from = /** @type {HTMLElement | null} */ (document.activeElement)
  shell.park('agent-setup')
  from?.focus?.()
  void shell.mount('agent-setup', host, page.load, null)
  return true
}

// The People page draws the element of connected agents only where the state offers them.
export function peopleAgents(shell, {view, engine, element}) {
  if (view === 'pool' && engine?.agents && element)
    void shell.mount('connected-agents', element, () => import('./connected-agents.js'), null)
  else shell.park('connected-agents')
}

// @ts-check
// Where the pages of v1 take the place of today's in the portal (Contracts 5.2, 5.6 and 5.10).

// The shell mounts an entry only while its class stands at v1, so nothing of it loads before.
export function productPages() {
  return {
    usage: {class: 'providers', load: () => import('/usage-page.js').then(page => page.load())},
    goals: {class: 'workflows', load: () => import('/plan-page.js').then(page => page.load({route: 'goals'}))},
    schedules: {
      class: 'workflows',
      load: () => import('/plan-page.js').then(page => page.load({route: 'schedules'}))
    },
    // No form for keys is handed in: a key is typed on the coordinator alone.
    'agent-setup': {class: 'providers', load: () => import('/provider-settings.js').then(page => page.load())},
    notes: {class: 'notes', load: () => import('/note-page.js')},
    workflows: {class: 'workflows', load: () => import('/workflow-page.js').then(page => page.load())}
  }
}

// Luma intelligence is no page of the portal's own: the shell draws it in a dialog, so its host stays out of the page.
// False where today's dialog is the one to open.
export function openSetup(shell, page, {allowed, host, document = globalThis.document}) {
  if (!allowed || !shell?.on(page.class)) return false
  // Parking shuts a dialog that is still counted as open, and only then does a mount open it again. Shutting
  // moves the focus to where it was opened from the last time, so the focus is put back.
  const from = /** @type {HTMLElement | null} */ (document.activeElement)
  shell.park('agent-setup')
  from?.focus?.()
  void shell.mount('agent-setup', host, page.load, null)
  return true
}

// The People page draws the element of connected agents. It is shown while the page around it is, also with the
// last state of a computer that went off: the element goes with the state.
// record is the portal's own way to the connections of the record, which also answers while the computer is off.
export function peopleAgents(shell, {element, record = null}) {
  if (element && !element.closest('[data-page]')?.hidden)
    void shell.mount('connected-agents', element, () => import('/connected-agents.js'), record && {record})
  else shell.park('connected-agents')
}

// @ts-check
// What the app's page does for work on a machine, where the class browser stands at v1 (Contracts 3D and 5.20).

export const words = Object.freeze({
  ready: 'This Mac is ready. You are at it.',
  grant: 'Your screen access to this Mac is not set up. Turn it on here, on this card.',
  system:
    'macOS does not let Luma see or control this Mac yet. Turn it on in System Settings, under Privacy & Security: Screen & System Audio Recording, and Accessibility.',
  waiting: 'Luma is still checking this Mac.',
  failed: 'This Mac could not be opened right now.',
  draft: 'Your draft is kept, so nothing opens by itself. Send it or clear it, and Connect opens this desktop.'
})

/** The block of a session is drawn by the chat's frame once a part has added it. Nothing is loaded at today.
 * @param {{blocks: {add: Function}}} shell
 * @param {(name: string) => boolean} on
 * @param {() => Promise<{drawSession: Function}>} load */
export async function sessionBlocks(shell, on, load = () => import('./run-preview.js')) {
  if (!on('browser')) return false
  const {drawSession} = await load()
  shell.blocks.add('session', drawSession)
  return true
}

/** The three functions that the browsers dialog asks of a page. A refusal keeps its code and leaves the words to
 * the dialog.
 * @param {{engine: any}} shell */
export function pageDoors(shell) {
  const call = async (entry, input, options) => {
    const client = shell.engine
    if (!client) throw Object.assign(new Error(''), {code: 'coordinator_offline'})
    try {
      return await client.call(entry, input, options)
    } catch (error) {
      throw Object.assign(new Error(''), {code: /** @type {any} */ (error)?.code ?? null})
    }
  }
  return {
    // One try: a tab that was opened and not answered is not opened twice.
    openPage: address => call('browser.open', {address}, {once: true}),
    openPages: async () =>
      (await call('browser.tabs', {})).tabs.map(({tab, origin, working}) => ({tab, origin, working})),
    closePage: async tab => ({closed: (await call('browser.close', {tab})).closed === true})
  }
}

/** Open desktop on the card of this Mac: one screens.control for the machine of the host, and its outcome in words.
 * No session and no picture is made for it (Contract 3D, THIS MAC FROM ITS OWN APP).
 * @param {{engine: any}} shell
 * @returns {Promise<{ready: boolean, text: string}>} */
export async function openDesktop(shell) {
  const client = shell.engine
  if (!client) return {ready: false, text: words.failed}
  try {
    const {own} = await client.call('providers.list', {})
    const result = await client.ask({action: 'screens.control', input: {machine: own}, wait: 20}).result
    if (result.state === 'done') return {ready: true, text: words.ready}
    const code = result.problem ?? result.steps?.findLast(step => step.problem)?.problem ?? null
    const text =
      code === 'target_not_granted'
        ? words.grant
        : code === 'unsupported'
          ? words.system
          : result.state === 'running' || result.state === 'waiting'
            ? words.waiting
            : words.failed
    return {ready: false, text}
  } catch {
    return {ready: false, text: words.failed}
  }
}

const beside = action => ({...action, kind: action.kind === 'danger' ? 'danger' : 'soft'})

/** The card of this Mac in its own app. With the owner's screen access and the permissions of the system it has
 * Open desktop first and its management beside it. Without one of them the card names it and offers no opening.
 * @param {{message: string, actions: any[]}} card
 * @param {{online: boolean, busy: boolean, system: boolean, grant: boolean, said: {ready: boolean, text: string}|null, pending: boolean, permissions?: () => void, open: () => void, back: () => void}} facts */
export function localCard(card, {online, busy, system, grant, said, pending, permissions, open, back}) {
  if (!online || busy) return card
  if (!system) return {...card, message: words.system}
  if (!grant) return {...card, message: words.grant}
  const first = said?.ready
    ? {key: 'back-chat', text: 'Back to chat', kind: 'primary', run: back}
    : {key: 'open-desktop', text: 'Open desktop', kind: 'primary', disabled: pending, run: open}
  const rest = card.actions.map(beside)
  // A press that met a permission of macOS has the button that helps beside it.
  if (said?.text === words.system && permissions && !rest.some(action => action.key.startsWith('mac-permissions'))) {
    rest.unshift({key: 'mac-permissions-', text: 'Mac permissions…', kind: 'soft', run: permissions})
  }
  return {...card, message: said?.text ?? card.message, actions: [first, ...rest]}
}

/** A card of another computer that a draft holds back says why, and keeps its own control.
 * @param {{message: string, actions: any[]}} card
 * @param {boolean} draft */
export function heldCard(card, draft) {
  const held = draft && card.actions.some(action => action.key === 'request' && action.disabled)
  return held ? {...card, message: words.draft} : card
}

/** Open setup of a session block: the Beams dialog of the chat, or the page of Beams where the chat has none.
 * @param {{disabled: boolean, click: () => void}|null} trigger
 * @param {(page: string) => void} navigate */
export function goBeams(trigger, navigate) {
  if (trigger && !trigger.disabled) trigger.click()
  else navigate('beams')
}

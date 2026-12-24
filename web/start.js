// @ts-check
// The page while Luma prepares, and when it cannot open (Contract 6.2). It asks /v1/start once a second, says
// what happens and how far it is, and goes to Home by itself when the hub is ready.

// The words of Contract 6.2. `next` is the one next step.
const FAULTS = {
  space: {says: 'Luma needs {n} more free on this disk.', next: 'Make room, then open Luma again'},
  copy: {says: 'The copy of your data could not be made. Nothing was changed.', next: 'Try again'},
  import_differs: {
    says: 'Your data could not be brought in whole. Nothing was changed.',
    next: 'Try again, and keep this message if it comes back'
  },
  old_data_unreadable: {
    says: 'Luma cannot read the file of the earlier version. It was left as it is.',
    next: 'Open a backup, or put an earlier copy of the file back (docs/install.md)'
  },
  store_damaged: {
    says: "Luma's data is damaged and was left untouched.",
    next: 'Open a backup, or put the earlier data back (docs/install.md)'
  },
  store_newer: {says: 'This data was written by a newer Luma.', next: 'Install the newest version'},
  store_missing: {says: "Luma's data is not in its folder.", next: 'Put the folder back, or open a backup'},
  keys_locked: {
    says: 'Your data is whole.',
    next: 'Unlock this computer and open Luma again',
    more: 'Where the key is gone, as after a restore to another computer: a backup and its recovery key open it'
  },
  moved: {says: 'Luma was moved to another computer from here.', next: 'Choose which computer stays'},
  unknown: {says: 'Luma could not open.', next: 'Open Luma again'}
}

// Rounded up, so that the room a person makes is enough.
function room(bytes) {
  const gib = bytes / 1024 ** 3
  if (gib >= 1) return Math.ceil(gib * 10) / 10 + ' GB'
  return Math.max(1, Math.ceil(bytes / 1024 ** 2)) + ' MB'
}

const happening = step =>
  step?.startsWith('copy')
    ? 'Luma is keeping a copy of your data as it was.'
    : step?.startsWith('import')
      ? 'Luma is bringing your data in.'
      : 'Luma is getting your data ready.'

function draw(document, choose) {
  const make = (tag, name, role) => {
    const node = document.createElement(tag)
    node.className = name
    if (role) node.setAttribute('role', role)
    return node
  }
  const main = make('main', 'start')
  const title = make('h1', 'start-title')
  const step = make('p', 'start-step', 'status')
  const bar = make('progress', 'start-bar')
  const far = make('p', 'start-far')
  const safe = make('p', 'start-safe')
  const fault = make('div', 'start-fault', 'alert')
  const says = make('p', 'fault-says')
  const next = make('p', 'fault-next')
  const more = make('p', 'fault-more')
  bar.setAttribute('aria-label', 'How far Luma is')
  safe.textContent = 'You can close Luma at any time. Nothing is lost, and it goes on where it stopped.'
  fault.append(says, next, more)
  fault.hidden = bar.hidden = true
  // Contract 6.6, THE OLD MARK: the two answers, and what the owner has to know before either.
  const stays = make('div', 'start-stays')
  const warning = make('p', 'stays-warning')
  const told = make('p', 'stays-told', 'status')
  warning.textContent =
    'If this computer stays, the other one must not be started again. A move that the other computer has already taken over cannot be called off.'
  const button = (name, text, sent) => {
    const node = make('button', name)
    node.type = 'button'
    node.textContent = text
    node.addEventListener('click', async () => {
      told.textContent = ''
      const said = await choose(sent(node))
      if (said?.ok) told.textContent = 'Done. Close Luma and open it again.'
      else if (said?.code === 'not_confirmed' && said.locked?.length) {
        node.dataset.accept = 'yes'
        told.textContent =
          'The new computer cannot open ' + said.locked.length + ' of your Universes. Press again to move without them.'
      } else if (said?.code === 'transfer_promoted')
        told.textContent = 'The other computer has already taken over. It stays.'
      else if (said?.code === 'not_confirmed')
        told.textContent = 'The other computer has not taken over yet. Finish the move there first.'
      else told.textContent = 'That did not work. Try again when this computer is online.'
    })
    return node
  }
  stays.append(
    warning,
    button('stays-this', 'This computer stays', () => ({answer: 'this'})),
    button('stays-other', 'The other computer stays', node => ({
      answer: 'other',
      accept: node.dataset.accept === 'yes'
    })),
    told
  )
  stays.hidden = true
  main.append(title, step, bar, far, safe, fault, stays)
  document.body.append(main)
  // A text that did not change is not set again, so that it is announced once.
  const put = (node, text) => {
    if (node.textContent !== text) node.textContent = text
    node.hidden = !text
  }
  return state => {
    const words = state.fault && (FAULTS[state.fault.code] ?? FAULTS.unknown)
    put(title, words ? 'Luma could not open' : 'Luma is getting ready')
    put(step, words ? '' : happening(state.step))
    put(far, !words && state.of > 0 ? `Step ${Math.min(state.done, state.of)} of ${state.of}` : '')
    bar.hidden = far.hidden
    if (!bar.hidden) Object.assign(bar, {max: state.of, value: Math.min(state.done, state.of)})
    safe.hidden = !!words
    fault.hidden = !words
    stays.hidden = state.fault?.code !== 'moved'
    if (!words) return
    put(says, words.says.replace('{n}', room(Math.max(0, state.fault.needed - state.fault.free))))
    put(next, words.next)
    put(more, words.more ?? '')
  }
}

// key and go are those of local-key.js. The key is taken at once, because the code in the address is short-lived.
export function watch({document, fetch, key, go, sleep}) {
  const show = draw(document, async sent => {
    try {
      const response = await fetch('/v1/start/stays', {
        method: 'POST',
        cache: 'no-store',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + (await key())},
        body: JSON.stringify(sent)
      })
      return await response.json()
    } catch {
      return null
    }
  })
  let on = true
  const asked = () =>
    fetch('/v1/start', {cache: 'no-store'}).then(
      response => (response.ok ? response.json() : null),
      () => null
    )
  key().catch(() => {})
  ;(async () => {
    while (on) {
      // No answer, as while Luma is opened again: what stands stays, and it asks again.
      const state = await asked()
      if (!on) return
      if (state?.ready) {
        const left = await go('/', {replace: true}).then(
          () => true,
          () => false
        )
        if (left) return
      } else if (state) show(state)
      await sleep(1000)
    }
  })()
  return {stop: () => (on = false)}
}

if (globalThis.window)
  import('./local-key.js').then(({key, go}) =>
    watch({
      document,
      fetch: (path, options) => fetch(path, options),
      key,
      go,
      sleep: ms => new Promise(done => setTimeout(done, ms))
    })
  )

// @ts-check
// The line of the account menu that tells of a newer Luma and updates to it, in the app and in the portal.

const AGAIN = 5000
const FAILED = 'The update didn’t work. Luma is as it was.'

/**
 * @param {{element: HTMLElement, call: (entry: string, input: object) => Promise<any>, draft?: () => boolean}} given
 */
export function updateLine({element, call, draft = () => false}) {
  const text = document.createElement('span')
  text.setAttribute('role', 'status')
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Update'
  element.append(text, button)
  element.hidden = true
  /** @type {any} */
  let state = null
  let updating = false
  let timer

  function show() {
    element.hidden = !updating && !state?.version
    const line = updating
      ? 'Updating…'
      : state?.failed
        ? FAILED
        : state?.version
          ? `Luma v${state?.version} is out`
          : ''
    if (text.textContent !== line) text.textContent = line
    button.hidden = updating
    clearTimeout(timer)
    if (updating) timer = setTimeout(ask, AGAIN)
  }

  async function ask() {
    try {
      state = await call('update.state', {})
      updating = state.updating
    } catch {
      // Luma is closed while it updates.
      state = null
    }
    show()
  }

  button.addEventListener('click', async event => {
    // The menu stays open.
    event.stopPropagation()
    await ask()
    const version = state?.version
    if (!version || updating) return
    const stop = state.running || draft()
    if (
      stop &&
      !(await /** @type {any} */ (window).LumaModal.confirm({
        title: 'Luma is busy',
        intro: 'Something is still running or not sent yet. To update, Luma closes and opens again.',
        action: 'Stop and update',
        cancel: 'Later',
        from: button
      }))
    )
      return
    try {
      state = await call('update.start', {version, stop})
      updating = state.updating
      show()
    } catch {
      await ask()
    }
  })

  return ask
}

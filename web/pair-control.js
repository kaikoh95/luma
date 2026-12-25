// @ts-check
// The full-control tick beside a code that this Mac shows. The code stays hidden until the coordinator says what it
// gives, so that the sheet never claims more or less than the code does.
const none = 'This code gives no full control.'

/**
 * @param {any} document
 * @param {object} given
 * @param {any} given.at where the code stands, and where the tick goes
 * @param {any[]} [given.also] what else holds the code, such as the buttons of the foot
 * @param {() => void} given.post asks the Mac app to set the tick
 * @param {(change: {off?: true, final?: boolean}) => Promise<any>} given.ask answers what the code gives
 * @param {() => Promise<unknown>} given.withdraw cancels the code
 * @param {() => boolean} given.current whether this code still stands
 * @param {() => Promise<unknown>} given.ready the app takes a post only from its front window
 * @param {(held: boolean) => void} given.held while true, the code must not be copied
 * @param {(ms: number) => Promise<unknown>} [given.wait]
 */
export function offerControl(
  document,
  {at, also = [], post, ask, withdraw, current, ready, held, wait = ms => new Promise(done => setTimeout(done, ms))}
) {
  const make = (/** @type {string} */ tag, words = '') => {
    const node = document.createElement(tag)
    node.textContent = words
    return node
  }
  const behind = [...at.children, ...also]
  const choice = make('div')
  const sentence = make('p')
  const label = make('label')
  const box = document.createElement('input')
  const said = make('p')
  sentence.append(
    make('strong', 'The browser or computer that uses this code gets full control of this Mac.'),
    make('span', ' It can see and use the screen without asking again, until you unpair it or stop full control.')
  )
  label.className = 'check'
  box.type = 'checkbox'
  box.checked = true
  box.id = 'invite-control'
  label.append(box, make('span', 'Give full control'))
  said.setAttribute('role', 'status')
  choice.append(sentence, label, said)
  at.append(choice)

  /** @type {any[]} */
  let concealed = []
  function conceal() {
    if (concealed.length) return
    concealed = behind.filter(node => !node.hidden)
    for (const node of concealed) node.hidden = true
    held(true)
  }
  function reveal() {
    for (const node of concealed) node.hidden = false
    concealed = []
    held(false)
  }
  const off = async (/** @type {boolean} */ final) =>
    (await ask({off: true, final}).catch(() => null))?.control === false

  async function cancel() {
    box.disabled = true
    sentence.hidden = label.hidden = true
    try {
      await withdraw()
      said.textContent = 'This code was withdrawn. Make a new one.'
    } catch {
      said.textContent = 'This code could not be withdrawn. Quit Luma to cancel it.'
    }
  }

  async function give() {
    box.disabled = true
    conceal()
    said.textContent = 'Preparing the code…'
    await ready()
    if (!current()) return
    post()
    for (let turn = 0; turn < 10; turn++) {
      const reply = await ask({}).catch(() => null)
      if (!current()) return
      if (reply?.control === true) {
        box.disabled = false
        said.textContent = ''
        return reveal()
      }
      await wait(500)
    }
    box.checked = false
    sentence.hidden = label.hidden = true
    if (!(await off(true))) return cancel()
    said.textContent = none
    reveal()
  }

  async function clear() {
    box.disabled = true
    conceal()
    if (!(await off(false))) return cancel()
    box.disabled = false
    said.textContent = none
    reveal()
  }

  box.onchange = () => (box.checked ? give() : clear())
  return give()
}

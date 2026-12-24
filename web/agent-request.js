// @ts-check
// "Allow … to use Luma?": the card of a program that asks, over whatever page is open. In the app it answers, and the
// portal says where to answer.
import {proofFlow} from './connector-proof.js'

/**
 * @param {any} shell
 * @param {{document?: Document, choose: (connection: string) => unknown}} options
 */
export function agentRequests(shell, {document = globalThis.document, choose}) {
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {{id: string, node: HTMLDialogElement, cancel: AbortController} | null} */
  let open = null
  /** @type {{connection: string}[]} */
  let waiting = []
  let opening = false

  /** @param {string} name @param {Record<string, any>} [props] @param {(Node | string | null | false)[]} children */
  const h = (name, props = {}, ...children) => {
    const node = document.createElement(name)
    for (const [key, value] of Object.entries(props)) {
      if (key === 'text') node.textContent = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      /** @type {any} */ else node[key] = value
    }
    node.append(...children.filter(child => child !== null && child !== false))
    return node
  }

  function close() {
    open?.cancel.abort()
    open?.node.remove()
    open = null
  }

  /** @param {any} row @param {string} computer */
  function draw(row, computer) {
    const {connection: id, asked} = row
    const cancel = new AbortController()
    const problem = h('p', {className: 'luma-agents-problem', role: 'alert'})
    /** @type {HTMLButtonElement[]} */
    const buttons = []
    const button = (/** @type {string} */ text, /** @type {() => unknown} */ run) => {
      const made = /** @type {HTMLButtonElement} */ (h('button', {type: 'button', text, onclick: run}))
      buttons.push(made)
      return made
    }
    const done = () => {
      close()
      next()
    }
    /** @param {() => Promise<boolean>} work */
    const answer = async work => {
      problem.textContent = ''
      for (const one of buttons) one.disabled = true
      let answered = false
      try {
        answered = await work()
      } catch {}
      if (cancel.signal.aborted) return
      if (answered) return done()
      problem.textContent = 'That did not work. Try again.'
      for (const one of buttons) one.disabled = false
    }
    const allow = () =>
      answer(async () => {
        const job = await shell.engine.call('agents.allow', {connection: id})
        const flow = proofFlow({client: shell.engine, surface: shell.surface})
        return (await flow.run(job, {signal: cancel.signal})).state === 'done'
      })
    const app = shell.surface === 'app'
    const node = /** @type {HTMLDialogElement} */ (
      h(
        'dialog',
        {className: 'luma-agents luma-ask'},
        h('h2', {text: `Allow ${asked.name} to use Luma?`}),
        app ? h('p', {text: asked.words}) : h('p', {text: `Allow this in the Luma app on ${computer}`}),
        app &&
          asked.path &&
          h('details', {}, h('summary', {text: 'Details'}), h('p', {className: 'luma-ask-file', text: asked.path})),
        problem,
        h(
          'div',
          {className: 'luma-agents-actions'},
          app && Object.assign(button('Allow', allow), {className: 'primary'}),
          app &&
            button('Choose…', () => {
              done()
              choose(id)
            }),
          app &&
            button('No', () =>
              answer(async () => {
                await shell.engine.call('agents.refuse', {connection: id})
                return true
              })
            ),
          !app && button('Close', done)
        )
      )
    )
    // Escape answers nothing: the request stays in Connected agents.
    node.addEventListener('cancel', event => {
      event.preventDefault()
      done()
    })
    document.body.append(node)
    node.showModal?.()
    open = {id, node, cancel}
  }

  async function next() {
    if (open || opening || !shell.engine) return
    const wanted = waiting.find(one => !seen.has(one.connection))
    if (!wanted) return
    opening = true
    try {
      const data = await shell.engine.call('agents.list', {})
      const row = data.rows.find((/** @type {any} */ one) => one.connection === wanted.connection)
      if (!row?.asked || row.asked.refused) return
      seen.add(wanted.connection)
      draw(row, data.machines.find((/** @type {any} */ one) => one.here)?.name ?? 'your computer')
    } catch (error) {
      // Not shown, so the next state asks for it again.
      console.error(error)
    } finally {
      opening = false
    }
  }

  return {
    /** @param {{connection: string}[]} asking */
    update(asking) {
      waiting = asking
      // Answered somewhere else: the card goes.
      if (open && !asking.some(one => one.connection === open?.id)) close()
      void next()
    },
    dispose() {
      close()
      waiting = []
    }
  }
}

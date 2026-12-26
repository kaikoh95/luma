// @ts-check
// The one Pair sheet, the same in the app and in the portal: it shows a code and takes the code that the other
// device shows. The page around it says how a code is made and taken; this only draws and asks.
const careful =
  'Only type a code that you can see on your own device right now. If somebody sent you one or reads one to you, do not type it.'

/**
 * @typedef {{state: string, code?: string, expires?: number, email?: string, message?: string,
 *   result?: {name: string, deviceId?: string, joined?: boolean, own?: boolean}}} Open
 * @typedef {{label: string, run: () => unknown}} Choice
 * @typedef {{
 *   where: 'mac' | 'portal', document: Document,
 *   show: () => Promise<{code: string, expires: number}>,
 *   type: (text: string) => Promise<Partial<Open> | void>,
 *   confirm?: () => Promise<unknown>,
 *   status: () => Promise<Open | null | undefined> | Open | null | undefined,
 *   cancel: () => unknown,
 *   unpair?: (result: NonNullable<Open['result']>) => unknown,
 *   note?: () => {text: string, choice?: Choice} | undefined,
 *   more?: () => Choice[],
 *   paired?: () => unknown
 * }} Sides
 */

/** @param {Sides} sides */
export function pairSheet(sides) {
  const {document} = sides
  /**
   * @param {string} tag
   * @param {Record<string, any>} [props]
   * @param {(Node | string)[]} children
   * @returns {any}
   */
  const el = (tag, props = {}, ...children) => {
    const made = Object.assign(document.createElement(tag), props)
    made.append(...children)
    return made
  }
  const button = (label, run, className = 'btn') => el('button', {type: 'button', className, onclick: run}, label)

  const dialog = el('dialog', {id: 'pair-sheet', className: 'luma-modal luma-sheet'})
  dialog.dataset.size = 'small'
  dialog.setAttribute('aria-labelledby', 'pair-title')
  const title = el('h2', {id: 'pair-title', tabIndex: -1}, 'Pair')
  const body = el('div', {className: 'luma-modal-body pair-body'})
  const foot = el('footer', {className: 'luma-modal-foot'})
  dialog.append(el('header', {className: 'luma-modal-head'}, title), body, foot)
  document.body.append(dialog)

  let turn = 0,
    timer,
    code,
    expires,
    stage = '',
    codeArea,
    reply,
    field

  const say = (text, warn = false) => {
    if (!reply) return
    reply.textContent = text
    reply.classList.toggle('warn', warn)
  }
  const sentence = error =>
    error?.name === 'BrowserStorageError'
      ? 'This browser cannot keep its key. Leave the private window and try again.'
      : error?.message || 'That did not work. Try again.'
  const footer = (...items) => foot.replaceChildren(...items)
  const action = (label, run, primary = false) => button(label, run, 'luma-modal-action' + (primary ? ' primary' : ''))

  function close() {
    const open = stage === 'main' || stage === 'confirm'
    const paired = stage === 'done'
    turn++
    clearTimeout(timer)
    stage = ''
    code = undefined
    body.replaceChildren()
    foot.replaceChildren()
    if (dialog.open) dialog.close()
    if (open) sides.cancel()
    if (paired) sides.paired?.()
  }
  dialog.oncancel = event => {
    event.preventDefault()
    close()
  }

  function drawCode() {
    if (!codeArea) return
    if (!code) return void codeArea.replaceChildren(el('p', {className: 'pair-wait'}, 'Making a code…'))
    const left = Math.max(0, Math.round((expires - Date.now()) / 1000))
    if (!left)
      return void codeArea.replaceChildren(
        el('p', {}, 'That code has run out.'),
        button('New code', () => void newCode())
      )
    const time = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
    let clock = codeArea.querySelector('time')
    if (!clock) {
      const groups = code.split('-')
      const line = from => el('span', {}, groups.slice(from, from + 3).join('-'))
      const shown = code
      const copy = button('Copy', async () => {
        try {
          await document.defaultView?.navigator.clipboard.writeText(shown)
          say('Code copied.')
        } catch {
          say('Select the code and copy it.')
        }
      })
      clock = el('time')
      codeArea.replaceChildren(
        el('output', {className: 'pair-code'}, line(0), el('i', {}, '-'), line(3)),
        el('p', {className: 'pair-once'}, copy, el('span', {}, 'Works once · ', clock))
      )
    }
    clock.textContent = time
  }

  async function newCode() {
    const mine = turn
    code = undefined
    drawCode()
    try {
      const made = await sides.show()
      if (mine !== turn) return
      code = made.code
      expires = made.expires
      drawCode()
    } catch (error) {
      if (mine !== turn) return
      codeArea.replaceChildren(button('New code', () => void newCode()))
      say(sentence(error), true)
    }
  }

  function main() {
    stage = 'main'
    title.textContent = 'Pair'
    codeArea = el('div', {className: 'pair-shown'})
    reply = el('p', {className: 'pair-reply'})
    reply.setAttribute('role', 'status')
    field = el('input', {
      type: 'text',
      placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX',
      autocomplete: 'off',
      autocapitalize: 'characters',
      spellcheck: false,
      maxLength: 1024
    })
    field.setAttribute('aria-label', 'Code from the other device')
    const send = el('button', {type: 'submit', className: 'btn primary'}, 'Pair')
    const form = el(
      'form',
      {className: 'pair-type'},
      el('strong', {}, 'Or type the code from the other device'),
      el('div', {className: 'row'}, el('div', {className: 'field grow'}, field), send)
    )
    form.onsubmit = event => {
      event.preventDefault()
      void typed(send)
    }
    const note = sides.note?.()
    const more = sides.more?.() ?? []
    body.replaceChildren(
      el(
        'p',
        {},
        'Type this code on your other device. ',
        sides.where === 'mac'
          ? 'Open luma.kaikoh.io there, or Luma on another computer, and press Pair.'
          : 'Open Luma on your computer and press Pair.'
      ),
      ...(note
        ? [
            el(
              'p',
              {className: 'pair-note'},
              note.text + ' ',
              ...(note.choice ? [button(note.choice.label, () => void note.choice?.run(), 'btn quiet')] : [])
            )
          ]
        : []),
      codeArea,
      form,
      el('p', {className: 'pair-care'}, careful),
      reply,
      el('small', {}, 'Devices you pair can see and use your computer until you stop them.'),
      ...(more.length
        ? [
            el(
              'details',
              {className: 'pair-more'},
              el('summary', {}, 'More options'),
              el(
                'div',
                {className: 'row'},
                ...more.map(choice =>
                  button(choice.label, () => {
                    close()
                    choice.run()
                  })
                )
              )
            )
          ]
        : [])
    )
    footer(action('Close', close))
  }

  async function typed(send) {
    const value = field.value.trim()
    if (!value || send.disabled) return void field.focus()
    const mine = turn
    send.disabled = true
    say('Pairing…')
    // The code that was shown here gives way to the one that is typed.
    code = undefined
    codeArea.replaceChildren()
    try {
      const answer = await sides.type(value)
      if (mine !== turn) return
      if (answer) draw(/** @type {Open} */ (answer))
    } catch (error) {
      if (mine !== turn) return
      say(sentence(error), true)
      codeArea.replaceChildren(button('New code', () => void newCode()))
    } finally {
      send.disabled = false
    }
  }

  function confirm(email) {
    stage = 'confirm'
    title.textContent = 'Is this your account?'
    reply = el('p', {className: 'pair-reply'})
    reply.setAttribute('role', 'status')
    body.replaceChildren(
      el('p', {}, 'This code belongs to ', el('strong', {dir: 'auto'}, email), '.'),
      el(
        'p',
        {},
        'If you continue, that account can see and use everything on this Mac at any time. If somebody gave you this code, press Cancel: they would control your Mac.'
      ),
      reply
    )
    const no = action('Cancel', close)
    const yes = action(
      'This is my account, pair',
      async () => {
        const mine = turn
        yes.disabled = true
        say('Pairing…')
        try {
          await sides.confirm?.()
        } catch (error) {
          if (mine === turn) say(sentence(error), true)
        }
      },
      true
    )
    footer(no, yes)
    // Enter does not confirm.
    no.focus()
  }

  function done(result) {
    stage = 'done'
    clearTimeout(timer)
    title.textContent = 'Paired'
    reply = el('p', {className: 'pair-reply'})
    body.replaceChildren(
      el('p', {}, 'Paired with ' + result.name + '.'),
      ...(result.joined ? [el('p', {}, result.name + ' keeps your chats and notes.')] : []),
      reply
    )
    const unpair =
      sides.unpair &&
      (result.deviceId || result.own) &&
      action('Unpair', async () => {
        try {
          await sides.unpair?.(result)
          stage = ''
          close()
        } catch (error) {
          say(sentence(error), true)
        }
      })
    const ok = action('Done', close, true)
    footer(...(unpair ? [unpair] : []), ok)
    ok.focus()
  }

  /** @param {Open} open */
  function draw(open) {
    if (open.state === 'done' && open.result) return done(open.result)
    if (open.state === 'confirm' && stage !== 'confirm') return confirm(open.email)
    if (open.state === 'linking' && stage === 'main') say('Pairing…')
    if (open.state === 'error') say(open.message || 'That did not work. Try again.', true)
  }

  async function tick() {
    const mine = turn
    drawCode()
    try {
      const open = await sides.status()
      if (mine !== turn) return
      if (open) draw(open)
    } catch {
      /* The next look asks again. */
    }
    if (mine === turn && stage !== 'done') timer = setTimeout(tick, 1000)
  }

  return {
    get open() {
      return dialog.open
    },
    close,
    show() {
      if (dialog.open) return
      turn++
      main()
      dialog.showModal()
      title.focus()
      void newCode()
      timer = setTimeout(tick, 1000)
    }
  }
}

/**
 * A device of the account that is open and not paired. It shows its name and nothing else.
 * @param {Document} document
 * @param {{id: string, name: string, later?: boolean}[]} rows
 * @param {{pair: () => unknown, notNow: (id: string) => unknown}} act
 */
export function foundRows(document, rows, {pair, notNow}) {
  return rows
    .filter(row => !row.later)
    .map(row => {
      const made = document.createElement('div')
      made.className = 'pair-found'
      made.setAttribute('role', 'group')
      const text = document.createElement('p')
      const name = document.createElement('strong')
      name.dir = 'auto'
      name.textContent = row.name
      text.append(name, ' is signed in to your account but not paired.')
      const yes = document.createElement('button'),
        no = document.createElement('button')
      yes.type = no.type = 'button'
      yes.className = 'btn primary'
      no.className = 'btn'
      yes.textContent = 'Pair'
      no.textContent = 'Not now'
      yes.onclick = () => void pair()
      no.onclick = () => void notNow(row.id)
      made.append(text, yes, no)
      return made
    })
}

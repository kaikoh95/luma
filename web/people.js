// @ts-check
// Who else uses the owner's machines: the list, the invitation and the page of one person, in the app and in the portal.
import icons from './icons.js'

const LEVELS = [
  ['off', 'Off'],
  ['view', 'Can view'],
  ['edit', 'Can edit']
]
const MACHINES = ['macos', 'linux', 'windows']
const LINE = 'AI on a machine can read files on that machine.'
const ASKS = 'They ask, and someone at the machine allows it.'
const REMOVE = 'They lose access now. Their own chats and notes here are deleted.'
const RESENT = 'New invitation sent. The earlier link no longer works.'

/** @type {WeakMap<object, string>} */
const drawn = new WeakMap()

const make = (document, tag, className = '', ...children) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children)
  return node
}

const press = (document, className, label, run) => {
  const node = make(document, 'button', className, label)
  node.type = 'button'
  if (run) node.onclick = run
  return node
}

/** @param {any} state */
export const ownerMachines = state =>
  (state.devices ?? [])
    .filter(d => MACHINES.includes(d.platform) && !d.shared && d.accountId === state.account?.id)
    .sort((a, b) => Number(b.id === state.pool?.coordinatorId) - Number(a.id === state.pool?.coordinatorId))

const ticked = (state, id) => (state.shares ?? []).filter(s => s.accountId === id).map(s => s.deviceId)

// undefined where this state does not say, so that a save does not take the screen away unasked.
const screenOf = (state, person) =>
  person.screen ?? (state.assistance?.accounts ? state.assistance.accounts.includes(person.id) : undefined)

// Why a mail did not go out, where waiting helps.
const WHY = {
  soon: 'Wait 30 seconds, then send again.',
  day: 'You have sent 20 invitations today. Try again tomorrow.',
  busy: 'Too many invitations right now. Try again later.'
}

export const day = at => new Date(at).toLocaleDateString('en-GB', {day: 'numeric', month: 'long'})

/** The second line of a person's row. @param {any} state @param {any} person @param {number} [now] */
export function personLine(state, person, now = Date.now()) {
  if (person.invited)
    return person.invited.expires <= now ? 'Invitation ended' : 'Invited · ends ' + day(person.invited.expires)
  if (person.access?.on === false) return 'Off'
  const own = new Set(ownerMachines(state).map(d => d.id))
  const count = ticked(state, person.id).filter(id => own.has(id)).length
  const level = LEVELS.find(([value]) => value === person.access?.level && value !== 'off')?.[1]
  return [count === 1 ? '1 machine' : count ? count + ' machines' : 'No machines', level].filter(Boolean).join(' · ')
}

export const isEmail = text => text.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)

/** Whether the person has the pieces that this page shows. @param {any} state */
export const othersOf = state => (state.accounts ?? []).filter(a => a.id !== state.account?.id && a.role !== 'owner')

/**
 * @typedef {object} Given
 * @property {any} state
 * @property {(op: any) => Promise<any>} send runs one operation of the people record and reads the state again
 * @property {(text: string) => void} toast
 * @property {boolean} [linked] false where no invitation can be sent, for want of a sign-in
 * @property {() => void} [signIn]
 * @property {string} [email] the owner's own address
 * @property {(id: string) => Array<{id: string, name: string, platform: string}> | null} [devices]
 * @property {(accountId: string, deviceId: string) => void} [disconnect]
 * @property {(accountId: string) => void} [addApp]
 * @property {() => void} [invited] after an invitation was made and its sheet is closed
 */

// The sheets that are open go on with the caller's newest state and doors.
/** @type {WeakMap<object, Given>} */
const latest = new WeakMap()
/** What a list on this host was last drawn with; a sheet is only opened from a drawn list.
 * @returns {Given} */
const held = host => /** @type {Given} */ (latest.get(host))

/** @param {any} host @param {Given} given */
export function peopleList(host, given) {
  const document = host.ownerDocument
  latest.set(host, given)
  const {state} = given
  host.classList.add('people-host')
  const others = othersOf(state)
  const own = given.devices?.(state.account.id) ?? []
  const rows = [
    {
      id: state.account.id,
      name: 'You',
      line: given.email || (state.account.name === 'You' ? '' : state.account.name),
      own
    },
    ...others.map(person => ({
      id: person.id,
      name: person.name,
      line: [person.email === person.name ? '' : person.email, personLine(state, person)].filter(Boolean).join(' · ')
    }))
  ]
  const signature = JSON.stringify([rows, others.length])
  if (drawn.get(host) === signature && host.querySelector('.people-list')) return
  drawn.set(host, signature)
  const held = document.activeElement?.closest?.('[data-person]')?.getAttribute('data-person')
  const invite = press(document, 'btn primary people-invite', 'Invite', () => inviteSheet(host, invite))
  invite.setAttribute('aria-haspopup', 'dialog')
  const mark = make(document, 'span', 'people-plus')
  mark.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icons.Plus}</svg>`
  invite.prepend(mark)
  const list = make(document, 'div', 'people-list')
  for (const row of rows) {
    const you = row.id === state.account.id
    const words = make(document, 'span', 'people-words', make(document, 'span', 'people-name', row.name))
    if (row.line) words.append(make(document, 'span', 'meta', row.line))
    const face = make(
      document,
      'span',
      'people-face',
      (you ? row.line || 'Y' : row.name).trim().charAt(0).toUpperCase()
    )
    face.setAttribute('aria-hidden', 'true')
    const opens = !you || row.own.length > 0
    const node = opens
      ? press(document, 'people-open', '', () => (you ? ownSheet(host, node) : personSheet(host, row.id, node)))
      : make(document, 'div', 'people-open')
    node.append(face, words)
    node.dataset.person = row.id
    list.append(node)
  }
  const title = make(document, 'div', 'list-title', make(document, 'h2', '', 'People'), invite)
  host.replaceChildren(title, list)
  if (!others.length) host.append(make(document, 'p', 'meta', 'Nobody else yet. Invite someone to use your machines.'))
  if (held) host.querySelector(`button[data-person="${CSS.escape(held)}"]`)?.focus({preventScroll: true})
}

const dialogs = () => /** @type {any} */ (window).LumaModal

// The list may have been drawn anew while a sheet was open: focus goes back to the row that stands for the same one.
function open(host, from, title, key, /** @type {Record<string, any>} */ {after, ...more} = {}) {
  const sheet = dialogs().open({
    title,
    size: 'small',
    from,
    ...more,
    closed: () => {
      if (after) queueMicrotask(after)
      if (from.isConnected) return
      const row = key && host.querySelector(`button[data-person="${CSS.escape(key)}"]`)
      ;(row || host.querySelector('.people-invite'))?.focus({preventScroll: true})
    }
  })
  sheet.dialog.classList.add('people-sheet')
  return sheet
}

function foot(sheet, ...buttons) {
  const document = sheet.dialog.ownerDocument
  sheet.footer.replaceChildren(
    ...buttons.map(([label, kind, run, submit]) => {
      const node = press(document, ('luma-modal-action ' + kind).trim(), label, run)
      if (submit) node.type = 'submit'
      return node
    })
  )
}

function tick(document, type, name, value, label, checked) {
  const input = make(document, 'input')
  Object.assign(input, {type, name, value, checked})
  return make(document, 'label', 'check', input, make(document, 'span', '', label))
}

function group(document, legend, ...children) {
  return make(document, 'fieldset', 'people-group', make(document, 'legend', '', legend), ...children)
}

export function flip(document, label, on, changed) {
  const name = make(document, 'span', '', label)
  const node = press(document, 'btn', '', () => {
    set(node.getAttribute('aria-checked') !== 'true')
    changed?.(node.getAttribute('aria-checked') === 'true', set)
  })
  const set = value => {
    node.setAttribute('aria-checked', String(value))
    node.textContent = value ? 'On' : 'Off'
    node.classList.toggle('primary', value)
  }
  node.setAttribute('role', 'switch')
  node.setAttribute('aria-label', label)
  set(on)
  return {
    row: make(document, 'div', 'people-switch', name, node),
    node,
    set,
    on: () => node.getAttribute('aria-checked') === 'true'
  }
}

// Machines, the plain line, the choice and the screen switch, the same for an invitation and for a person.
function choices(document, state, {machines, level, screen}) {
  const own = ownerMachines(state)
  const boxes = own.map(d => tick(document, 'checkbox', 'machine', d.id, d.name, machines.includes(d.id)))
  const note = make(document, 'p', 'people-note', LINE)
  const radios = LEVELS.map(([value, label]) => tick(document, 'radio', 'level', value, label, value === level))
  const terminal = flip(document, 'Screen and terminal', !!screen)
  let touched = false
  terminal.node.addEventListener('click', () => (touched = true))
  const parts = [
    group(
      document,
      'Machines',
      ...(boxes.length ? boxes : [make(document, 'p', 'people-note', 'No machine is connected yet.')]),
      note
    ),
    group(document, 'My notes, Universes and workflows', make(document, 'div', 'people-levels', ...radios)),
    make(document, 'div', '', terminal.row, make(document, 'p', 'people-note', ASKS))
  ]
  const checked = list => list.map(label => label.querySelector('input')).filter(input => input.checked)
  return {
    parts,
    read: () => ({
      machines: checked(boxes).map(input => input.value),
      level: checked(radios)[0]?.value ?? 'off',
      ...(screen !== undefined || touched ? {screen: terminal.on()} : {})
    })
  }
}

// The mail did not leave: the owner sends the link.
function showLink(sheet, email, link, more = '') {
  const document = sheet.dialog.ownerDocument
  const said = make(
    document,
    'p',
    '',
    `Luma could not send the email. Send this link yourself. It works only for ${email}.`
  )
  const field = make(document, 'input')
  Object.assign(field, {type: 'text', readOnly: true, value: link})
  field.setAttribute('aria-label', 'Invitation link')
  const reply = make(document, 'p', 'people-note', more)
  reply.setAttribute('role', 'status')
  sheet.body.replaceChildren(said, make(document, 'div', 'field', field), reply)
  sheet.issue.textContent = ''
  foot(
    sheet,
    ['Done', '', () => sheet.close()],
    [
      'Copy link',
      'primary',
      async () => {
        try {
          await navigator.clipboard.writeText(link)
          reply.textContent = 'Link copied.'
        } catch {
          field.focus()
          field.select()
          reply.textContent = 'Press Command-C to copy.'
        }
      }
    ]
  )
  sheet.footer.querySelector('.primary').focus()
}

function inviteSheet(host, from) {
  const given = held(host)
  const document = host.ownerDocument
  let sent = false
  const after = () => sent && held(host).invited?.()
  const sheet = open(host, from, 'Invite someone', '', {form: true, after})
  if (given.linked === false) {
    sheet.body.append(make(document, 'p', '', 'To invite people, sign in to kaikoh.io first.'))
    foot(
      sheet,
      ['Cancel', '', () => sheet.close()],
      [
        'Sign in',
        'primary',
        () => {
          sheet.close()
          held(host).signIn?.()
        }
      ]
    )
    return
  }
  const email = make(document, 'input')
  Object.assign(email, {type: 'email', name: 'email', autocomplete: 'off', inputMode: 'email', spellcheck: false})
  email.setAttribute('autocapitalize', 'off')
  email.oninput = () => {
    email.removeAttribute('aria-invalid')
    sheet.issue.textContent = ''
  }
  const made = choices(document, given.state, {machines: [], level: 'view', screen: false})
  sheet.body.append(make(document, 'label', 'field', 'Email', email), ...made.parts)
  foot(sheet, ['Cancel', '', () => sheet.close()], ['Send invitation', 'primary', null, true])
  const submit = sheet.act(async () => {
    const address = email.value.trim()
    email.setAttribute('aria-invalid', String(!isEmail(address)))
    if (!isEmail(address)) {
      email.focus()
      throw Error('Enter an email address.')
    }
    const button = sheet.footer.querySelector('.primary')
    button.disabled = true
    try {
      const answer = await held(host).send({op: 'invite', email: address, ...made.read()})
      sent = true
      if (answer?.sent === false && answer.link) return showLink(sheet, address, answer.link, WHY[answer.reason])
      sheet.close()
      held(host).toast(`Invitation sent to ${address}.`)
    } finally {
      button.disabled = false
    }
  })
  sheet.form.noValidate = true
  sheet.form.onsubmit = event => {
    event.preventDefault()
    // Past the link there is nothing left to send.
    if (email.isConnected) void submit()
  }
  email.focus()
}

function linkedDevices(host, sheet, accountId, devices) {
  const document = host.ownerDocument
  const {disconnect} = held(host)
  return devices.map(device => {
    const row = make(document, 'div', 'people-device', make(document, 'span', '', device.name))
    if (disconnect)
      row.append(
        press(document, 'btn', 'Disconnect', () => {
          sheet.close()
          disconnect(accountId, device.id)
        })
      )
    return row
  })
}

function ownSheet(host, from) {
  const given = held(host)
  const id = given.state.account.id
  const sheet = open(host, from, 'You', id)
  sheet.body.append(...linkedDevices(host, sheet, id, given.devices?.(id) ?? []))
  foot(sheet, ['Done', 'primary', () => sheet.close()])
}

function personSheet(host, id, from) {
  const given = held(host)
  const document = host.ownerDocument
  const person = given.state.accounts.find(a => a.id === id)
  if (!person) return
  const sheet = open(host, from, person.name, id)
  const invited = !!person.invited
  const reply = make(document, 'p', 'people-note')
  reply.setAttribute('role', 'status')
  const off = make(document, 'p', 'people-note', 'Access is off. Your choices are kept.')
  off.hidden = person.access?.on !== false
  const access = flip(
    document,
    'Access',
    person.access?.on !== false,
    (on, set) =>
      void sheet.act(async () => {
        access.node.disabled = true
        try {
          await held(host).send({op: 'access', id, on})
          off.hidden = on
        } catch (error) {
          set(!on)
          throw error
        } finally {
          access.node.disabled = false
        }
      })()
  )
  const made = choices(document, given.state, {
    machines: ticked(given.state, id),
    level: person.access?.level ?? 'off',
    screen: screenOf(given.state, person)
  })
  const who = [person.email === person.name ? '' : person.email, invited ? personLine(given.state, person) : '']
    .filter(Boolean)
    .join(' · ')
  if (who) sheet.body.append(make(document, 'p', 'people-note', who))
  sheet.body.append(make(document, 'div', '', access.row, off), ...made.parts, reply)

  const resend = sheet.act(async () => {
    const answer = await held(host).send({op: 'resend', id})
    if (answer?.sent === false && answer.link) return showLink(sheet, person.email, answer.link, WHY[answer.reason])
    reply.textContent = RESENT
    reply.scrollIntoView({block: 'nearest'})
  })
  const devices = given.devices?.(id)
  const more = []
  // One who has joined and then lost every browser gets a new link.
  if (!invited && person.email && person.linked === false)
    more.push(press(document, 'btn', 'Invite again', () => void resend()))
  if (given.addApp)
    more.push(
      press(document, 'btn', 'Add an installed app', () => {
        sheet.close()
        held(host).addApp?.(id)
      })
    )
  const rows = devices?.length ? linkedDevices(host, sheet, id, devices) : []
  if (more.length || rows.length) {
    const extra = make(document, 'details', 'people-more', make(document, 'summary', '', 'More'))
    extra.append(...rows, ...more)
    sheet.body.append(extra)
  }

  const remove = () =>
    dialogs().confirm({
      title: invited ? 'Cancel the invitation?' : `Remove ${person.name}?`,
      intro: invited ? 'The link that was sent stops working.' : REMOVE,
      action: invited ? 'Cancel invitation' : 'Remove',
      cancel: invited ? 'Keep it' : 'Cancel',
      danger: true,
      run: async () => {
        await held(host).send({op: 'remove', id})
      }
    })
  const save = sheet.act(async () => {
    await held(host).send({op: 'access', id, ...made.read()})
    sheet.close()
    held(host).toast('Saved')
  })
  foot(
    sheet,
    [
      invited ? 'Cancel invitation' : 'Remove',
      'danger',
      async () => {
        if (await remove()) sheet.close()
      }
    ],
    ...(invited ? [['Resend', '', () => void resend()]] : []),
    ['Save', 'primary', () => void save()]
  )
}

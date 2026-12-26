// @ts-check
// Pairing in the portal. A browser that has a main Mac open shows and takes codes for that Mac, over the encrypted
// link. Any other browser offers or takes the code at the portal itself and pairs with the Mac alone. It also says
// every minute that it is here, and draws the devices of the account that are open and not paired.
import {foundRows, pairSheet} from '/pair-sheet.js'
import {joinComputer, newPairingCode, pairingCode} from '/workspace-pools.js'

const dead = 'That code did not work. Check it, or press Pair on the other device for a new one.'
const otherBrowser = 'That code is from another browser. Press Pair in Luma on your computer.'
const laterName = 'luma.found.later.v1'
const browserName = 'luma.browser.id.v1'

// "Safari on iPhone": what the row of a paired browser says on the Mac.
export function deviceName(agent = navigator.userAgent) {
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /Firefox|FxiOS/.test(agent)
      ? 'Firefox'
      : /Chrome|CriOS/.test(agent)
        ? 'Chrome'
        : /Safari/.test(agent)
          ? 'Safari'
          : 'Browser'
  const device = /iPhone/.test(agent)
    ? 'iPhone'
    : /iPad/.test(agent)
      ? 'iPad'
      : /Android/.test(agent)
        ? 'Android'
        : /Mac OS/.test(agent)
          ? 'Mac'
          : /Windows/.test(agent)
            ? 'Windows'
            : 'Linux'
  return browser + ' on ' + device
}
export function browserId(store = globalThis.localStorage) {
  try {
    let id = store.getItem(browserName)
    if (!/^[a-f0-9]{32}$/.test(id || '')) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
      store.setItem(browserName, id)
    }
    return id
  } catch {
    return null
  }
}
const laterRows = () => {
  try {
    const rows = JSON.parse(localStorage.getItem(laterName) || '[]')
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}
const keepLater = rows => {
  try {
    localStorage.setItem(laterName, JSON.stringify(rows.slice(-64)))
  } catch {
    /* Not now then lasts as long as the page. */
  }
}

/**
 * @param {{
 *   send: (payload: any) => Promise<any>, task: (op: string, data: any) => Promise<any>,
 *   link: (invited: {pin: string, code: string}) => Promise<unknown>,
 *   main: () => {name: string, ready: boolean, old: boolean} | null,
 *   signedIn: () => boolean, visible: () => boolean, macs: () => string[],
 *   unpair: () => Promise<unknown>, more: () => {label: string, run: () => unknown}[],
 *   places: () => Element[], paired?: () => unknown, document?: Document
 * }} workspace
 */
export function portalPairing(workspace) {
  const document = workspace.document ?? globalThis.document
  let alone = false,
    offer,
    found = [],
    seen = ''

  // The computer of this code is here: link this browser with it, as soon as its invitation is made.
  const join = (target, claim) => joinComputer(target, {claim, link: workspace.link})
  const main = () => (alone ? null : workspace.main())
  const acting = () => !!main()?.ready

  async function show() {
    offer = null
    if (acting()) return workspace.task('devicePairing', {op: 'show'})
    const code = await newPairingCode()
    await workspace.send({op: 'offerPair', challenge: code.challenge, name: deviceName()})
    offer = {...code, state: 'shown', expires: Date.now() + 5 * 60000, asked: Date.now()}
    return {code: code.shortCode, expires: offer.expires}
  }
  async function type(text) {
    offer = null
    if (acting()) {
      await workspace.task('devicePairing', {op: 'type', code: text})
      return
    }
    const target = await pairingCode(text)
    let name = ''
    await join(target, async challenge => {
      try {
        const taken = await workspace.send({op: 'takePair', challenge})
        name = taken.peerName || ''
        return taken
      } catch (error) {
        if (error.code === 'other_browser') throw Error(otherBrowser)
        if (error.status === 403) throw Error(dead)
        throw error
      }
    })
    return {state: 'done', result: {name: name || 'your computer', own: true}}
  }
  async function status() {
    if (acting()) return (await workspace.task('devicePairing', {op: 'status'})).open
    const open = offer
    if (!open || open.state !== 'shown' || Date.now() - open.asked < 2000) return open?.shown
    open.asked = Date.now()
    const answer = await workspace.send({op: 'waitPair', verifier: open.verifier})
    if (offer !== open || !answer.done) return
    open.state = 'linking'
    open.shown = {state: 'linking'}
    // The computer took the code. It is the main one and makes the invitation now.
    void join(open, async () => ({ok: true})).then(
      () => {
        open.shown = {state: 'done', result: {name: answer.peerName || 'your computer', own: true}}
      },
      error => {
        open.shown = {state: 'error', message: error.message}
      }
    )
    return open.shown
  }
  function cancel() {
    const open = offer
    offer = null
    if (acting()) return void workspace.task('devicePairing', {op: 'stop'}).catch(() => {})
    if (open?.state === 'shown') workspace.send({op: 'cancelPair', verifier: open.verifier}).catch(() => {})
  }

  const sheet = pairSheet({
    where: 'portal',
    document,
    show,
    type,
    status,
    cancel,
    unpair: result =>
      result.own ? workspace.unpair() : workspace.task('devicePairing', {op: 'unpair', id: result.deviceId}),
    more: () => workspace.more(),
    paired: () => workspace.paired?.(),
    note() {
      const mac = workspace.main()
      if (!mac) return
      const only = {
        label: 'Pair this browser only',
        run() {
          sheet.close()
          alone = true
          sheet.show()
        }
      }
      if (alone) return {text: 'This pairs this browser with the new computer only.'}
      if (mac.old) return {text: 'Update Luma on ' + mac.name + ' to pair from here.', choice: only}
      if (!mac.ready)
        return {
          text: mac.name + ' is off. Turn it on, or pair this browser with the new computer only.',
          choice: only
        }
      return {text: 'The new device joins ' + mac.name + '.', choice: only}
    }
  })

  function draw() {
    const later = laterRows()
    const rows = found.map(row => ({...row, later: later.includes(row.id)}))
    const key = JSON.stringify(rows)
    const places = workspace.places()
    if (key === seen && places.every(place => place.childElementCount === rows.filter(r => !r.later).length)) return
    seen = key
    for (const place of places)
      place.replaceChildren(
        ...foundRows(document, rows, {
          pair: () => open(),
          notNow(id) {
            keepLater([...later, id])
            draw()
          }
        })
      )
  }
  function open(only = false) {
    alone = only
    sheet.show()
  }
  return {
    open,
    close: () => sheet.close(),
    get isOpen() {
      return sheet.open
    },
    // Every minute, while the page is visible and somebody is signed in.
    async report(gone = false) {
      const id = browserId()
      if (!id || !workspace.signedIn() || (!gone && !workspace.visible())) return
      const answer = await workspace
        .send({op: 'near', id, name: deviceName(), ids: workspace.macs(), ...(gone ? {gone} : {})})
        .catch(() => null)
      if (!answer) return
      found = Array.isArray(answer.found) ? answer.found : []
      draw()
    },
    // What is unpaired is shown as found again.
    unpaired(id) {
      keepLater(laterRows().filter(one => one !== id))
    },
    reset() {
      offer = null
      found = []
      seen = ''
      sheet.close()
      draw()
    }
  }
}

// @ts-check
// One way to pair, on the Mac's side: show a code, or take the code that the other side shows. The portal puts both
// sides into one account and says which computer is the main one. The main one makes the invitation from the code,
// as before, and the other one redeems it. Nobody is paired by signing in: what else is signed in is only shown.
import {createHash} from 'node:crypto'
import {hostname} from 'node:os'
import {Problem, requireThat} from './core.js'
import {appInvitation, pairingSecrets} from './pairing-code.js'

const lifetime = 5 * 60000
const pollDelay = 2200
export const deadCode = 'That code did not work. Check it, or press Pair on the other device for a new one.'
const watched = 'Somebody else can see this screen. Stop sharing, then press Pair.'
const sentences = {
  no_proof: 'Open the portal once on any device, then try again.',
  no_account: 'Neither Mac is signed in yet. Type one of their codes into the portal first.',
  update_needed: 'Update Luma on the other Mac, then press Pair there.'
}
export const deviceName = () =>
  hostname()
    .replace(/\.local$/i, '')
    .replace(/-/g, ' ')
    .slice(0, 60) || 'Mac'

// Letters that look like digits are read as the digits they stand in for.
const typedSecrets = text =>
  pairingSecrets(
    String(text ?? '')
      .toUpperCase()
      .replaceAll('O', '0')
      .replace(/[IL]/g, '1')
  )
const hashed = text => createHash('sha256').update(text).digest('hex')
const said = error => {
  if (error.relayStatus === 429) return new Problem(429, 'Too many tries. Wait a minute, then try again.')
  if (error.relayStatus)
    return new Problem(409, sentences[error.portalCode] || (error.relayStatus < 500 ? deadCode : error.message))
  return error
}

export class Pairing {
  /**
   * @param {any} hub
   * @param {any} cloud
   * @param {{linked?: any, now?: () => number, later?: (run: () => void, ms: number) => void, name?: () => string}} [parts]
   */
  constructor(hub, cloud, {linked, now = Date.now, later, name = deviceName} = {}) {
    this.hub = hub
    this.cloud = cloud
    this.linked = linked
    this.now = now
    this.later = later ?? ((run, ms) => void setTimeout(run, ms).unref())
    this.name = name
    /** @type {any} */
    this.open = null
    /** @type {any[]} */
    this.found = []
  }

  get account() {
    return this.hub.data.cloud?.machineId
  }
  // What the pages of this Mac draw. A code stands here until it is used, cancelled or out of time.
  get status() {
    const open = this.open
    /** @type {any} */
    let now = null
    if (open) {
      const device = open.pin && this.hub.data.devices.find(d => d.cloudPin === open.pin)
      if (device) Object.assign(open, {state: 'done', result: {name: device.name, deviceId: device.id}})
      if (open.state === 'shown' && open.invitation.expires <= this.now()) open.state = 'expired'
      const message = open.message ?? (open.state === 'linking' && this.cloud.pairingError) ?? undefined
      now = {
        state: message ? 'error' : open.state,
        ...(open.state === 'shown' ? {code: open.invitation.shortCode, expires: open.invitation.expires} : {}),
        ...(open.state === 'confirm' ? {email: open.email} : {}),
        ...(open.result ? {result: open.result} : {}),
        ...(message ? {message} : {}),
        ...(open.issuer ? {issuer: open.issuer} : {})
      }
    }
    const later = this.hub.data.foundLater ?? []
    return {
      ...(now ? {open: now} : {}),
      found: this.found.map(row => ({...row, ...(later.includes(row.id) ? {later: true} : {})}))
    }
  }

  // Drops the code that is open. The portal forgets it where nobody took it yet.
  reset() {
    const open = this.open
    this.open = null
    if (open?.state === 'shown') this.send({op: 'cancelPair', verifier: open.invitation.verifier}).catch(() => {})
  }
  cancel() {
    const pin = this.open?.pin ?? this.open?.invitation.pin
    this.reset()
    if (pin && this.hub.invite?.cloudPin === pin) this.hub.invite = null
    this.cloud.cancelPairing()
    this.cloud.maintain()
    return {ok: true}
  }

  send(payload) {
    return this.cloud.send(payload, {signal: this.cloud.controller.signal, timeout: 12000})
  }
  // What this Mac says about itself where it offers or takes a code.
  self() {
    const {cloud} = this.hub.data
    requireThat(!cloud || this.cloud.active, 409, 'Connect this Mac to its portal again.')
    requireThat(
      this.hub.hostPlatform === 'macos' || ['windows', 'linux'].includes(this.hub.hostPlatform),
      400,
      'Use the desktop app.'
    )
    return {
      label: this.hub.hostPlatform,
      name: this.name(),
      paired: this.hub.data.devices.some(d => d.accountId === 'owner'),
      joined: !!this.linked?.link.connected,
      ...(cloud?.key ? {key: cloud.key} : {}),
      ...(cloud?.proof ? {proof: cloud.proof} : {})
    }
  }
  // A code of a paired browser counts as that browser's. A code made here counts as whoever drives the screen.
  begin(invitation, issuer) {
    requireThat(!this.cloud.signIn, 409, 'Finish the sign-in that is open first.')
    requireThat(!this.hub.assistance?.othersWatching?.(), 409, watched)
    this.reset()
    const issuers = [...(issuer ? [issuer] : []), ...this.hub.driving('owner')]
    if (issuers.length) invitation.issuers = issuers
    this.open = {state: 'shown', invitation, issuer, old: this.hub.data.cloud, pool: this.cloud.ownerPool()}
    return this.open
  }

  /** @param {{issuer?: string}} [from] */
  async show({issuer} = {}) {
    const invitation = {...appInvitation(), expires: this.now() + lifetime}
    const open = this.begin(invitation, issuer)
    open.challenge = hashed(invitation.verifier)
    try {
      await this.send({op: 'offerPair', challenge: open.challenge, ...this.self()})
    } catch (error) {
      if (this.open === open) this.open = null
      throw said(error)
    }
    requireThat(this.open === open, 409, 'This code was cancelled.')
    this.later(() => this.wait(open), pollDelay)
    return {code: invitation.shortCode, expires: invitation.expires}
  }
  async wait(open) {
    if (this.open !== open || open.state !== 'shown') return
    if (open.invitation.expires <= this.now()) return void (open.state = 'expired')
    let result
    try {
      result = await this.send({op: 'waitPair', verifier: open.invitation.verifier})
    } catch (error) {
      if (this.open !== open) return
      if (error.relayStatus && error.relayStatus < 500 && error.relayStatus !== 429) return this.fail(open, said(error))
      return this.later(() => this.wait(open), pollDelay)
    }
    if (this.open !== open) return
    if (result?.pending === true) return this.later(() => this.wait(open), pollDelay)
    await this.apply(open, result).catch(error => this.fail(open, error))
  }
  fail(open, error) {
    open.message = error instanceof Problem ? error.message : deadCode
  }

  /**
   * @param {unknown} text
   * @param {{issuer?: string}} [from]
   */
  async type(text, {issuer} = {}) {
    const secrets = typedSecrets(text)
    if (!secrets) throw new Problem(400, deadCode)
    const open = this.begin({...secrets, expires: this.now() + lifetime}, issuer)
    open.state = 'typed'
    open.challenge = hashed(secrets.verifier)
    try {
      // A Mac with no account asks once, with the address that the code belongs to, before it registers anywhere.
      if (!this.account) {
        const key = this.hub.data.cloud?.key
        const seen = await this.send({op: 'lookPair', challenge: open.challenge, ...(key ? {key} : {})})
        if (seen.email) {
          requireThat(this.open === open, 409, 'This code was cancelled.')
          open.state = 'confirm'
          open.email = seen.email
          return {confirm: {email: seen.email}}
        }
      }
    } catch (error) {
      if (this.open === open) this.open = null
      throw said(error)
    }
    return this.take(open)
  }
  confirm() {
    const open = this.open
    requireThat(open?.state === 'confirm', 409, deadCode)
    return this.take(open)
  }
  async take(open) {
    open.state = 'linking'
    try {
      requireThat(!this.hub.assistance?.othersWatching?.(), 409, watched)
      const result = await this.send({op: 'takePair', challenge: open.challenge, ...this.self()}).catch(error => {
        throw said(error)
      })
      requireThat(this.open === open, 409, 'This code was cancelled.')
      await this.apply(open, result)
    } catch (error) {
      if (this.open === open) this.open = null
      throw error
    }
    return {ok: true}
  }

  // The portal has put both sides into one account. This Mac keeps whose it is, then makes or redeems the invitation.
  async apply(open, result) {
    const {hub, cloud} = this
    requireThat(!hub.assistance?.othersWatching?.(), 409, watched)
    requireThat(['main', 'join'].includes(result?.role) && ['mac', 'browser'].includes(result.peer), 502, deadCode)
    requireThat(!open.issuer || cloud.pairingOwner(open.issuer), 409, 'Pairing changed.')
    cloud.adopt(open.old, result, open.pool)
    open.state = 'linking'
    const invitation = open.invitation
    if (result.role === 'main') {
      if (result.peer === 'mac') open.pin = invitation.pin
      await cloud.pairWith(invitation, result.peer === 'mac' ? {challenge: open.challenge} : {})
      if (result.peer === 'browser') open.pin = invitation.pin
      return
    }
    requireThat(
      !this.linked.link.connected,
      409,
      'This Mac already works with ' + this.linked.link.info?.name + '. Unpair it there first.'
    )
    const relay = payload =>
      this.send(payload.op === 'send' ? {...payload, op: 'joinMac', key: hub.data.cloud.key} : payload)
    const driven = !!invitation.issuers?.length
    const name = await this.linked.joinByCode(invitation, {
      relay,
      name: this.name(),
      // Full control both ways, with the switches that are there. A code of a driven screen leaves them off.
      control: !driven,
      current: () => this.open === open
    })
    Object.assign(open, {state: 'done', result: {name: name || result.peerName || 'your other Mac', joined: true}})
  }

  // A device that starts to drive this screen may have seen an open code: the code counts as its own too.
  addIssuers(ids) {
    const invitation = this.open?.invitation
    if (invitation && ids.length) invitation.issuers = [...new Set([...(invitation.issuers ?? []), ...ids])]
  }
  dropIssuer(id) {
    if (this.open?.invitation.issuers?.includes(id) || this.open?.issuer === id) this.cancel()
  }

  // Every minute, from a signed-in Mac: its name and what it is paired with. The answer is what else is near.
  async report(gone = false) {
    const {cloud} = this.hub.data
    if (!this.cloud.signedIn) return void (this.found = [])
    const ids = [
      ...this.hub.data.devices.map(d => d.browserId || d.portalId),
      this.linked?.link.connected && this.hub.data.linkedPortal?.peer === this.linked.link.info?.id
        ? this.hub.data.linkedPortal?.id
        : undefined
    ].filter(Boolean)
    let answer
    try {
      answer = await this.send({
        op: 'near',
        key: cloud.key,
        name: this.name(),
        ids: ids.slice(0, 64),
        ...(gone ? {gone} : {})
      })
    } catch {
      return
    }
    if (this.hub.data.cloud !== cloud) return
    this.found = Array.isArray(answer?.found) ? answer.found.slice(0, 32) : []
    if (typeof answer?.proof === 'string' && answer.proof !== cloud.proof) {
      cloud.proof = answer.proof
      this.hub.save()
    }
  }
  notNow(id) {
    requireThat(
      this.found.some(row => row.id === id),
      404,
      'That device is no longer there.'
    )
    this.hub.data.foundLater = [...new Set([...(this.hub.data.foundLater ?? []), id])].slice(-64)
    this.hub.save()
    return {ok: true}
  }

  async privateLink(text) {
    requireThat(!this.hub.assistance?.othersWatching?.(), 409, watched)
    requireThat(
      !this.linked.link.connected,
      409,
      'This Mac already works with another computer. Unpair it there first.'
    )
    await this.linked.handle('pair', {link: String(text).trim(), name: deviceName()})
    this.reset()
    const info = this.linked.link.info
    this.open = {state: 'done', result: {name: info?.accountName || info?.name || 'that computer', joined: true}}
    return this.status.open
  }

  // POST /v1/pairing, for the app on this Mac alone.
  handle(data) {
    switch (data?.op) {
      case 'status':
        return this.status
      case 'show':
        return this.show()
      case 'type':
        // Somebody else's private link, typed where a code is.
        return String(data.code).trim().startsWith('luma://pair?') ? this.privateLink(data.code) : this.type(data.code)
      case 'confirm':
        return this.confirm()
      case 'cancel':
        return this.cancel()
      case 'notNow':
        return this.notNow(data.id)
      default:
        throw new Problem(400, 'Invalid pairing request.')
    }
  }
}

// @ts-check
// Contract 5.22, THE WAY OF TODAY and THE DOOR: today's clipboard of the hub over the one clip store of the host. The
// hub asks this ADAPTER as hub.adapters.clipboard. Each check of a device and each word of a refusal stays in
// hub/core.js, hub/files.js and hub/remote-clips.js, which call it after them.
import {createReadStream} from 'node:fs'
import {clipsOf} from './clip-store.js'
import {baseId} from './coordinator.js'
import {notesRefused as offlineProblem, Problem} from './core.js'
import {chunkSize} from './workspace-uploads.js'

const pageSize = 50
const coded = (status, code) => Object.assign(new Problem(status, code), {code})
const down = () => {
  throw offlineProblem()
}
const nothing = () => ({clips: [], revision: 0, days: 90, cursor: null})

// The hub that last asked the adapter of a host, for the door, which gets the host alone.
const hubs = new WeakMap()

// With a host in fault: every call is refused and state gives no clips.
const offline = () =>
  Object.freeze({
    offline: true,
    state: nothing,
    page: down,
    send: down,
    file: down,
    begin: down,
    transfer: down,
    download: down,
    remove: down,
    clear: down,
    retention: down,
    forget: async () => down()
  })

// A view that shows only the clips of the devices that still share.
const narrowed = (view, senders) => ({
  row: (table, id) => view.row(table, id),
  rows: table => view.rows(table).filter(row => table !== 'clips' || row.form !== 'clip' || senders.has(row.device))
})

/** @param {{host: any}} given */
export function clipsToday({host}) {
  if (!host) return offline()
  const owner = host.inside.account
  const view = host.view
  const inside = mine => (mine === 'owner' ? owner : mine)

  // A clip as today's clients read it.
  function shown(clip) {
    const {id, device: from, kind, text, name, mime, size, fingerprint, createdAt} = clip
    const accountId = clip.account === owner ? 'owner' : clip.account
    return kind === 'text'
      ? {id, from, accountId, kind, text, createdAt}
      : {id, name, text: name, from, accountId, kind, mime, size, fingerprint, createdAt}
  }

  // Today's rights, asked at each call: who it is, and the store of the host.
  function asked(hub, self) {
    hubs.set(host, hub)
    const mine = hub.identity(self).id
    const store = clipsOf(host)
    if (!store) throw offlineProblem()
    return {store, mine, account: inside(mine), device: hub.clipOwner(self)}
  }
  function sharing(hub, self) {
    const found = asked(hub, self)
    if (!found.device?.clipSync) throw coded(403, 'forbidden')
    return found
  }
  const settled = answer => {
    if (answer?.ok !== false) return {ok: true}
    throw answer.code === 'coordinator_offline' ? offlineProblem() : coded(400, answer.code)
  }
  const echoOf = (hub, self) => latest => hub.clipEcho(self, shown(latest))

  // Readers keep a history by its revision, and what they may see changes with the devices that share.
  const shifts = new Map()
  function revisionOf(hub, mine, revision) {
    const now = [...hub.clipSenders(mine)].sort().join(' ')
    const seen = shifts.get(mine) ?? {now, count: 0}
    shifts.set(mine, seen)
    if (seen.now !== now) {
      seen.now = now
      seen.count++
    }
    return revision + seen.count
  }

  /** @type {any} */
  const adapter = {
    get offline() {
      return !clipsOf(host)
    },

    state(hub, self) {
      hubs.set(host, hub)
      const store = clipsOf(host)
      if (!store) return nothing()
      const mine = hub.identity(self).id,
        account = inside(mine)
      const {revision, days} = store.page(view, account, {limit: 1})
      const all = hub.clipOwner(self)?.clipSync ? store.all(view, account) : []
      return {
        clips: all.slice(0, pageSize).map(shown),
        revision: revisionOf(hub, mine, revision),
        days,
        cursor: all.length > pageSize ? all[pageSize - 1].id : null
      }
    },

    // {before}: today's page after that clip, or null where it is gone. {whole: true}: every clip that a reader
    // outside this computer may see, which are those of the devices that still share.
    page(hub, self, {before, whole = false} = /** @type {any} */ ({})) {
      if (whole) {
        const {store, mine, account} = asked(hub, self)
        return {clips: store.all(narrowed(view, hub.clipSenders(mine)), account).map(shown)}
      }
      const {store, account} = sharing(hub, self)
      const all = store.all(view, account)
      const from = before === undefined ? 0 : all.findIndex(clip => clip.id === before) + 1
      if (before !== undefined && !from) return null
      const clips = all.slice(from, from + pageSize).map(shown)
      return from + pageSize < all.length ? {clips, clipCursor: clips.at(-1).id} : {clips}
    },

    async send(hub, self, text) {
      const {store, account, device} = sharing(hub, self)
      const web = device.platform === 'web'
      return settled(await store.add(account, {device: self, web, echo: echoOf(hub, self), kind: 'text', text}))
    },

    // A file that is whole and lies at path. quota is answered, because the words for it are the caller's.
    async file(hub, self, {name, kind, mime, size, fingerprint, path}) {
      const {store, account} = sharing(hub, self)
      const file = {name, mime, size, fingerprint, read: () => createReadStream(path)}
      const answer = await store.add(account, {device: self, echo: echoOf(hub, self), kind, file})
      if (answer.ok) return {ok: true, clip: shown(answer.clip)}
      if (answer.code === 'quota') return answer
      return settled(answer)
    },

    // The bytes that the account holds, for the limit of an upload that begins.
    begin(hub, self) {
      const {store, account} = sharing(hub, self)
      return store.all(view, account).reduce((sum, clip) => sum + (clip.size ?? 0), 0)
    },

    // The file itself to res, or with a number the piece of today that begins there: null where there is none.
    async download(hub, self, id, to) {
      if (typeof to === 'number') {
        const {store, mine, account} = asked(hub, self)
        const clip = store.get(narrowed(view, hub.clipSenders(mine)), account, id)
        if (!clip?.file) return null
        if (!Number.isSafeInteger(to) || to < 0 || to >= clip.size) throw new Problem(400, 'Invalid attachment offset.')
        const part = await store.bytes(account, id, to, chunkSize)
        return part && {id, offset: to, bytes: part.bytes.toString('base64url')}
      }
      const {store, account} = sharing(hub, self)
      const clip = store.get(view, account, id)
      if (!clip?.file) throw new Problem(404, 'Attachment is unavailable.')
      const safe = encodeURIComponent(clip.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))
      to.writeHead(200, {
        'Content-Type': clip.mime,
        'Content-Length': clip.size,
        'Content-Disposition': "attachment; filename*=UTF-8''" + safe,
        'Content-Security-Policy': "default-src 'none'; sandbox"
      })
      try {
        for (let offset = 0; offset < clip.size && !to.destroyed; offset += chunkSize) {
          const part = await store.bytes(account, id, offset, chunkSize)
          if (!part) throw Error('gone')
          if (!to.write(part.bytes)) await new Promise(next => to.once('drain', next).once('close', next))
        }
        to.end()
      } catch {
        to.destroy()
      }
    },

    async remove(hub, self, id) {
      const {store, account} = sharing(hub, self)
      return settled(typeof id === 'string' ? await store.remove(account, id) : null)
    },

    async clear(hub, self) {
      const {store, account} = sharing(hub, self)
      return settled(await store.clear(account))
    },

    async retention(hub, self, days) {
      const {store, account} = asked(hub, self)
      return settled(await store.keep(account, days))
    },

    // The end of an account. A device that goes changes no clip: the clips are the account's.
    async forget(hub, accountId) {
      hubs.set(host, hub)
      const store = clipsOf(host)
      if (!store) throw offlineProblem()
      await store.drop(inside(accountId))
      shifts.delete(accountId)
    }
  }
  // transfer: a file that came in pieces is whole when it is handed over.
  adapter.transfer = adapter.file

  // For the door: the page of the store with the same revision as state gives.
  pages.set(host, (hub, requester, input) => {
    const self = requester.kind === 'coordinator' ? baseId : requester.id
    const device = hub.clipOwner(self)
    const web = device?.platform === 'web' && Date.parse(device.expiresAt) > Date.now()
    if (!device || !(web || device.clipSync === true)) throw refusedAt('forbidden', 403)
    const mine = hub.identity(self).id
    const seen = self === baseId ? view : narrowed(view, hub.clipSenders(mine))
    const page = clipsOf(host).page(seen, inside(mine), input)
    if (page.ok === false) return page
    const clips = page.clips.map(({fingerprint, file, ...clip}) => {
      const {raw, ...kept} = file ?? {}
      return {...clip, file: file && kept}
    })
    return {...page, clips, revision: revisionOf(hub, mine, page.revision)}
  })
  return Object.freeze(adapter)
}

const pages = new WeakMap()
// The kinds that the door filters by: those of the filter of today's panel.
const KINDS = ['text', 'image', 'audio', 'video', 'file']
const refusedAt = (code, status) => Object.assign(Error(code), {code, status})

/** The door entry clipboard.page: a read of the page of the store, for whom today's clipboard answers. */
export function clipDoors() {
  return Object.freeze({
    'clipboard.page': Object.freeze({
      read: true,
      long: false,
      through: null,
      lane: () => null,
      run: async ({host, requester, input}) => {
        if (!['coordinator', 'web', 'device'].includes(requester.kind)) throw refusedAt('not_found', 404)
        const fields = input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : null
        const text = value =>
          value === undefined || value === null || (typeof value === 'string' && value.length <= 240)
        if (
          !fields?.every(name => ['query', 'kind', 'before', 'limit'].includes(name)) ||
          !text(input.query) ||
          !(input.kind === undefined || input.kind === null || KINDS.includes(input.kind)) ||
          !text(input.before) ||
          !(input.limit === undefined || Number.isInteger(input.limit))
        )
          throw refusedAt('invalid_input', 400)
        const hub = hubs.get(host),
          page = pages.get(host)
        if (!hub || !page || !clipsOf(host)) throw refusedAt('coordinator_offline', 503)
        const {query = null, kind = null, before = null, limit} = input
        return page(hub, requester, {query, kind, before, limit})
      }
    })
  })
}

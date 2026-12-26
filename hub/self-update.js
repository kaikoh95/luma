// @ts-check
import {execFile, spawn as spawnChild} from 'node:child_process'
import {createHash} from 'node:crypto'
import {accessSync, constants, existsSync, realpathSync, rmSync} from 'node:fs'
import {copyFile, lstat, mkdir, open, rm} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {releaseTag} from '../web/release.js'
import {baseId} from './coordinator.js'
import {fromConnection} from './engine-contract.js'

const DMG = 'Luma-macOS-arm64.dmg'
const BUNDLE = 'local.luma.mac'
const LATEST = 'https://api.github.com/repos/kaikoh95/luma/releases/latest'
const DOWNLOADS = 'https://github.com/kaikoh95/luma/releases/download/'
const HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']
const VERSION = /^\d+\.\d+\.\d+$/
const HOUR = 60 * 60 * 1000
const STALL = 60 * 1000
const MENU = 5 * 1000

const refused = (code, status = 409) => Object.assign(Error(code), {code, status})

/** @param {unknown} a @param {unknown} b */
export function newer(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !VERSION.test(a) || !VERSION.test(b)) return false
  const [left, right] = [a, b].map(one => one.split('.').map(Number))
  const at = left.findIndex((part, index) => part !== right[index])
  return at >= 0 && left[at] > right[at]
}

/** @param {any} release @param {string} mine */
export function pick(release, mine) {
  if (release?.draft !== false || release.prerelease !== false) return null
  const tag = release.tag_name
  if (typeof tag !== 'string' || !tag.startsWith('v') || !newer(tag.slice(1), mine)) return null
  const assets = Array.isArray(release.assets) ? release.assets.filter(one => one?.name === DMG) : []
  if (assets.length !== 1) return null
  const [{digest, size}] = assets
  const sha = /^sha256:([0-9a-f]{64})$/.exec(digest)?.[1]
  return sha && Number.isSafeInteger(size) && size > 0 ? {version: tag.slice(1), sha, size} : null
}

/** @param {string} file @param {string[]} args */
const execute = (file, args) => promisify(execFile)(file, args, {timeout: 10 * 60 * 1000})

/**
 * @param {{hub: any, dir: string, port: number, view?: any, busy?: () => boolean, fetcher?: any, run?: (file: string, args: string[]) => Promise<any>,
 *   spawn?: any, system?: {platform: string, arch: string, env: Record<string, string|undefined>, root: string}}} given
 */
export function createUpdater({
  hub,
  view = null,
  busy = () => false,
  dir,
  port,
  fetcher = fetch,
  run = execute,
  spawn = spawnChild,
  system = {
    platform: process.platform,
    arch: process.arch,
    env: process.env,
    root: fileURLToPath(new URL('../', import.meta.url))
  }
}) {
  const app = /^(.+\.app)\/Contents\/Resources$/.exec(resolve(system.root))?.[1] ?? ''
  const work = join(dirname(app), '.Luma-update')
  const mine = releaseTag.slice(1)
  const flag = join(dir, 'update-failed')
  const closing = new AbortController()
  /** @type {Promise<string|null>|undefined} the signing requirement of the running app, where an update is offered */
  let signed
  let can = false
  let elsewhere = () => false
  /** @type {ReturnType<typeof pick>} */
  let found = null
  let answered = 0
  let asked = 0
  let seen = view
  let timer
  let updating = false
  let failed = false
  let quitting = false
  let recording = false

  async function requirement() {
    const {platform, arch, env} = system
    if (platform !== 'darwin' || arch !== 'arm64' || env.LUMA_MAC !== '1' || env.LUMA_HOME || !app) return null
    try {
      accessSync(dirname(app), constants.W_OK)
      const {stdout} = await run('/usr/bin/codesign', ['-d', '-r-', app])
      const text = /^(?:# )?designated => (.+)$/m.exec(stdout)?.[1]
      return text && !text.startsWith('cdhash') ? text : null
    } catch {
      return null
    }
  }

  async function look(patience = STALL) {
    can = !!(await (signed ??= requirement()))
    if (!can) return
    asked = Date.now()
    try {
      const reply = await fetcher(LATEST, {
        headers: {'User-Agent': 'Luma'},
        signal: AbortSignal.any([closing.signal, AbortSignal.timeout(patience)])
      })
      if (!reply.ok) return
      found = pick(await reply.json(), mine)
      answered = Date.now()
    } catch {
      // Asked again in an hour.
    }
  }

  const running = () =>
    recording ||
    busy() ||
    elsewhere() ||
    !!hub.assistance?.session?.active ||
    [...(hub.sessions?.active?.values() ?? [])].some(row => row.state === 'running' || row.state === 'queued') ||
    !!seen?.recent(null, null).some(row => seen.run(row.run)?.state === 'running')

  const state = () => ({
    version: found?.version ?? null,
    running: running(),
    updating,
    failed: failed || existsSync(flag)
  })

  async function download({version, sha, size}, file) {
    const stalled = new AbortController()
    let stall
    const alive = () => {
      clearTimeout(stall)
      stall = setTimeout(() => stalled.abort(), STALL)
    }
    try {
      const signal = AbortSignal.any([stalled.signal, closing.signal])
      let url = new URL(DOWNLOADS + 'v' + version + '/' + DMG)
      let reply
      for (let hop = 0; ; hop++) {
        if (hop > 5 || url.protocol !== 'https:' || !HOSTS.includes(url.host)) throw refused('update_address')
        alive()
        reply = await fetcher(url.href, {redirect: 'manual', headers: {'User-Agent': 'Luma'}, signal})
        if (reply.status < 300 || reply.status >= 400) break
        url = new URL(reply.headers.get('location'), url)
      }
      if (reply.status !== 200) throw refused('update_download')
      const hash = createHash('sha256')
      let got = 0
      const out = await open(file, 'wx')
      try {
        for await (const part of reply.body) {
          alive()
          got += part.length
          if (got > size) throw refused('update_size')
          hash.update(part)
          await out.writeFile(part)
        }
      } finally {
        await out.close()
      }
      if (got !== size || hash.digest('hex') !== sha) throw refused('update_checksum')
    } finally {
      clearTimeout(stall)
    }
  }

  async function end(bad) {
    quitting = false
    await rm(work, {recursive: true, force: true}).catch(() => {})
    failed = bad
    updating = false
  }

  async function swap(want, stop) {
    const signer = await signed
    await rm(work, {recursive: true, force: true})
    await mkdir(work)
    const [image, disk, copy] = [join(work, DMG), join(work, 'disk'), join(work, 'Luma.app')]
    await download(want, image)
    await run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', disk, image])
    try {
      await run('/usr/bin/ditto', [join(disk, 'Luma.app'), copy])
    } finally {
      await run('/usr/bin/hdiutil', ['detach', disk]).catch(() =>
        run('/usr/bin/hdiutil', ['detach', disk, '-force']).catch(() => {})
      )
    }
    if (!(await lstat(copy)).isDirectory()) throw refused('update_app')
    for (const [key, value] of [
      ['CFBundleIdentifier', BUNDLE],
      ['CFBundleShortVersionString', want.version]
    ]) {
      const {stdout} = await run('/usr/bin/plutil', [
        '-extract',
        key,
        'raw',
        '-o',
        '-',
        join(copy, 'Contents/Info.plist')
      ])
      if (stdout.trim() !== value) throw refused('update_app')
    }
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + signer, copy])
    if (closing.signal.aborted) throw refused('update_closed')
    if (!stop && running()) return end(false)
    const script = join(work, 'self-update.sh')
    await copyFile(join(system.root, 'mac/self-update.sh'), script)
    const child = spawn(
      '/usr/bin/caffeinate',
      [
        '-i',
        '/bin/bash',
        script,
        app,
        work,
        realpathSync(dir),
        String(port),
        String(process.ppid),
        String(process.pid)
      ],
      {detached: true, stdio: 'ignore'}
    )
    // The script waits for this hub to go: one that ends before that has failed.
    child.once('error', () => end(true))
    child.once('exit', () => end(true))
    child.unref()
    quitting = true
  }

  function update({version, stop}) {
    if (!found || version !== found.version) throw refused('update_not_offered')
    if (updating) throw refused('update_running')
    if (stop !== true && running()) throw refused('luma_running')
    updating = true
    failed = false
    rmSync(flag, {force: true})
    void swap(found, stop === true).catch(() => end(true))
    return state()
  }

  return {
    start() {
      timer = setInterval(() => {
        if (Date.now() - answered >= 24 * HOUR) void look()
      }, HOUR)
      timer.unref()
      return look()
    },
    close() {
      clearInterval(timer)
      closing.abort()
    },
    watch(next, far = elsewhere) {
      seen = next
      elsewhere = far
    },
    recording(now) {
      recording = now
    },
    state,
    // What a paired machine tells its coordinator.
    told: () => ({version: mine, can, running: running(), updating, failed: state().failed}),
    latest: () => found?.version ?? mine,
    // The coordinator's word to update. Every check of the person's own press stands.
    async asked({version, stop}) {
      if (found?.version !== version) await look(MENU)
      return update({version, stop: stop === true})
    },
    // A page was opened or came to the front. Several that ask within a minute ask GitHub once.
    async fresh() {
      if (!updating && Date.now() - asked >= STALL) await look(MENU)
      return state()
    },
    update,
    quit: () => quitting
  }
}

export function updateDoors(updater, updates) {
  const owner = ({channel, requester}) => {
    if (
      !['app', 'portal'].includes(channel?.via) ||
      requester?.account?.standing !== 'owner' ||
      fromConnection(requester)
    )
      throw refused('not_owner', 403)
  }
  return Object.freeze({
    'update.state': Object.freeze({
      read: true,
      long: false,
      through: null,
      lane: () => null,
      run: async call => {
        owner(call)
        return updater.fresh()
      }
    }),
    'update.start': Object.freeze({
      read: false,
      long: false,
      through: 'live',
      lane: () => 'update',
      run: async call => {
        owner(call)
        const {machine, version, stop} = call.input ?? {}
        if (!machine || machine === baseId) return updater.update({version, stop})
        if (!updates) throw refused('update_not_offered')
        return updates.ask(machine, {version, stop})
      }
    }),
    'login.set': Object.freeze({
      read: false,
      long: false,
      through: 'live',
      lane: () => 'login',
      run: async call => {
        owner(call)
        const {machine, on} = call.input ?? {}
        if (typeof machine !== 'string' || typeof on !== 'boolean') throw refused('invalid_input', 400)
        if (!updates) throw refused('login_not_offered')
        return updates.loginSet(machine, on)
      }
    })
  })
}

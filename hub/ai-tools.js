// @ts-check
// The AI tools of this computer: those of hub/ai-tools.json, found by the name of their command, and those that the
// owner added by their file. A scan starts no program. The first start is after the yes (introduce).
import {spawn as nodeSpawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {access, readFile, realpath, rename, stat, writeFile} from 'node:fs/promises'
import {userInfo} from 'node:os'
import {dirname, isAbsolute, join} from 'node:path'
import list from './ai-tools.json' with {type: 'json'}
import {realClock} from './engine-clock.js'
import {sha} from './engine-identity.js'
import {acp, initialize} from './program-acp.js'
import {environment} from './program-run.js'
import {nameTool} from './provider-catalogue.js'

const KEPT = 'ai-tools-own.json'
const ANSWER_MS = 10_000
const ANSWER_BYTES = 1_048_576
const files = {access, readFile, realpath, rename, stat, writeFile}
// The groups of the system and of the administrators, whose members can change this computer anyway.
const TRUSTED_GROUPS = [0, 80]

const short = value => (typeof value === 'string' && /^[^\p{C}]{1,64}$/u.test(value) ? value : null)
const refused = (code, message) => Object.assign(Error(message), {code, status: 400})

/** Whether an account other than the owner, the system and an administrator can change the entry. */
const changeable = (entry, uid) =>
  (entry.uid !== uid && entry.uid !== 0) ||
  ((entry.mode & 0o002) !== 0 && !(entry.isDirectory() && entry.mode & 0o1000)) ||
  ((entry.mode & 0o020) !== 0 && !TRUSTED_GROUPS.includes(entry.gid))

/**
 * The program file that a person chose, in the answer of findFile of hub/program-places.js, or null where it is no
 * program. What is found out about who can change it is a note, and never a refusal.
 * @param {string} chosen
 * @param {{uid?: number, home?: string, fs?: typeof files}} [system]
 */
export async function checkFile(chosen, {uid = userInfo().uid, home = userInfo().homedir, fs = files} = {}) {
  if (!isAbsolute(chosen)) return null
  try {
    const file = await fs.realpath(chosen)
    const found = await fs.stat(file)
    if (!found.isFile()) return null
    await fs.access(file, constants.X_OK)
    let note = changeable(found, uid) ? 'changeable' : null
    for (let folder = dirname(file); !note; folder = dirname(folder)) {
      if (changeable(await fs.stat(folder), uid)) note = 'changeable'
      if (folder === dirname(folder)) break
    }
    return {file, stamp: [found.dev, found.ino, found.size, found.mtimeMs].join(':'), home, note}
  } catch {
    return null
  }
}

/**
 * findFile is that of hub/program-places.js: a name in, {file, stamp, home, note} or null out.
 * @param {{findFile?: ((name: string) => Promise<any>) | null, check?: typeof checkFile, spawn?: any, clock?: any,
 *   platform?: string, home?: string, fs?: typeof files}} [given]
 */
export function createTools({
  findFile = null,
  check = checkFile,
  spawn = nodeSpawn,
  clock = realClock(),
  platform = process.platform,
  home = userInfo().homedir,
  fs = files
} = {}) {
  const listed = new Map(list.map(tool => [tool.id, tool]))
  const own = new Map()
  const adapters = Object.fromEntries(list.map(tool => [tool.id, acp(tool)]))
  const seen = new Map() // id -> what the last look found
  const told = new Map() // id -> what the tool said of itself
  /** @type {string} */
  let dir = ''

  const entryOf = id => listed.get(id) ?? own.get(id) ?? null

  function take(tool) {
    own.set(tool.id, tool)
    adapters[tool.id] = acp(tool)
    nameTool(tool.id, tool.name)
  }

  // A look at one tool. The yes is for this command, these arguments and this note: an update asks nothing.
  async function look(id) {
    const tool = entryOf(id)
    /** @type {any} */
    let found = null
    // The runs need process groups, which Windows has not.
    if (tool && platform !== 'win32')
      found = tool.file ? await check(tool.file) : findFile ? await findFile(tool.command) : null
    if (!found) {
      seen.delete(id)
      return null
    }
    const note = found.note ?? null
    const to = sha([tool.file ?? tool.command, tool.args, note]).slice('sha256:'.length, 'sha256:'.length + 24)
    const made = {file: found.file, note, to}
    seen.set(id, made)
    return made
  }

  const launchOf = (id, found) => ({
    file: found.file,
    args: entryOf(id).args,
    env: {...environment(found.file, home), ...entryOf(id).env}
  })

  // initialize, and nothing after it: no session, no goal and no sign-in.
  function ask(id, found) {
    const {file, args, env} = launchOf(id, found)
    return new Promise(resolve => {
      const over = new AbortController()
      /** @type {any} */
      let child = null
      let text = ''
      const end = answer => {
        if (over.signal.aborted) return
        over.abort()
        try {
          if (child?.pid) process.kill(-child.pid, 'SIGKILL')
        } catch {}
        resolve(answer)
      }
      try {
        child = spawn(file, args, {cwd: home, env, stdio: ['pipe', 'pipe', 'ignore'], detached: true})
        child.on('error', () => end(null))
        child.on('exit', () => end(null))
        child.stdin.on('error', () => {})
        child.stdout.on('data', chunk => {
          text += chunk
          if (text.length > ANSWER_BYTES) return end(null)
          for (const line of text.split('\n').slice(0, -1)) {
            try {
              const got = JSON.parse(line)
              if (got.id === 1) return end(got.result ?? null)
            } catch {}
          }
        })
        child.stdin.write(initialize(1) + '\n')
      } catch {
        return end(null)
      }
      clock.sleep(ANSWER_MS, over.signal).then(() => end(null))
    })
  }

  async function save() {
    await fs.writeFile(join(dir, KEPT + '.next'), JSON.stringify([...own.values()]), {mode: 0o600})
    await fs.rename(join(dir, KEPT + '.next'), join(dir, KEPT))
  }

  return {
    adapters,
    ids: () => [...listed.keys(), ...own.keys()],
    has: id => entryOf(id) !== null,
    /** The tools that were added are kept in the folder of the hub. */
    async load(folder) {
      dir = folder
      try {
        for (const tool of JSON.parse(String(await fs.readFile(join(dir, KEPT), 'utf8')))) take(tool)
      } catch (error) {
        if (error.code !== 'ENOENT') console.error('The added AI tools could not be read.')
      }
    },
    /** The state of each tool for the catalogue, as the scan of the three programs says it. */
    async states() {
      return Object.fromEntries(
        await Promise.all(
          this.ids().map(async id => {
            const found = await look(id)
            return [id, found ? {found: true, ready: 'unknown', holds: true, to: found.to} : {found: false}]
          })
        )
      )
    },
    /** What a run starts, or null: also where it is no longer what the yes named. */
    async program(id, to) {
      const found = await look(id)
      return found && found.to === to ? {...launchOf(id, found), script: null, help: ''} : null
    },
    /** After the yes: the tool's own word of its name, its version and how one signs in. Asked once. */
    async introduce(id, to) {
      if (told.get(id)?.to === to) return
      const found = await look(id)
      if (!found || found.to !== to) return
      told.set(id, {to})
      const answer = await ask(id, found)
      if (!answer) return void told.delete(id)
      told.set(id, {
        to,
        name: short(answer.agentInfo?.title ?? answer.agentInfo?.name),
        version: short(answer.agentInfo?.version),
        signIn: (Array.isArray(answer.authMethods) ? answer.authMethods : [])
          .map(method => short(method?.name))
          .filter(Boolean)
          .slice(0, 4)
      })
    },
    /** What the owner's page says of a tool that was found. */
    info(id) {
      const found = seen.get(id)
      if (!found) return null
      const {to, ...said} = told.get(id) ?? {}
      return {
        file: found.file.startsWith(home + '/') ? '~' + found.file.slice(home.length) : found.file,
        args: entryOf(id).args,
        note: found.note,
        own: own.has(id),
        ...(to === found.to && said)
      }
    },
    async add({name, file, args}) {
      const label = short(name?.trim())
      const usable = Array.isArray(args) && args.length <= 16 && args.every(arg => typeof arg === 'string')
      if (!label || !usable || typeof file !== 'string') throw refused('invalid_input', 'invalid_input')
      const path = file.startsWith('~/') ? join(home, file.slice(2)) : file
      if (!dir || !(await check(path))) throw refused('not_found', 'This is no program file.')
      const tool = {id: 'own-' + randomUUID().slice(0, 8), name: label, file: path, args}
      take(tool)
      await save()
      return {id: tool.id}
    },
    async remove(id) {
      if (!own.delete(id)) throw refused('not_found', 'not_found')
      delete adapters[id]
      seen.delete(id)
      await save()
      return {}
    }
  }
}

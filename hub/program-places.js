// @ts-check
// Where programs live on this system, and the first program of a name there. Nothing found out about the file refuses
// it: what the person can start, Luma can start after the yes, and the note is one sentence of that yes. No shell is
// started and no PATH of a shell is read.
import {access, constants, readdir, readFile, realpath, stat} from 'node:fs/promises'
import {userInfo} from 'node:os'
import {posix, win32} from 'node:path'

const files = {access, readdir, readFile, realpath, stat}
// A version manager's shim leads to the manager and not to the program. The program is in its own folder below.
const managers = ['volta-shim', 'volta', 'mise', 'asdf', 'snap']
const most = 32
// The groups of a computer's administrators.
const admins = {darwin: [0, 80], linux: [0]}

/**
 * @typedef {typeof files} Files
 * @typedef {{platform?: string, home?: string, uid?: number, gid?: number, fs?: Files}} System
 * @typedef {'changeable' | 'unsigned' | null} Note
 */

/**
 * The folders inside one folder, newest version first, at most 32.
 * @param {Files} fs
 * @param {string} folder
 */
async function inside(fs, folder) {
  try {
    const entries = await fs.readdir(folder, {withFileTypes: true})
    return entries
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
      .slice(0, most)
  } catch {
    return []
  }
}

/**
 * @param {System} [system]
 * @returns {Promise<string[]>}
 */
export async function places({platform = process.platform, home = userInfo().homedir, fs = files} = {}) {
  const windows = platform === 'win32'
  const {join} = windows ? win32 : posix
  const at = (/** @type {string[]} */ ...parts) => join(home, ...parts)
  if (windows) {
    const local = at('AppData', 'Local'),
      roaming = at('AppData', 'Roaming')
    const nvm = join(roaming, 'nvm')
    return [
      at('.local', 'bin'),
      at('bin'),
      join(local, 'Programs', 'Claude'),
      join(roaming, 'npm'),
      join(local, 'Microsoft', 'WindowsApps'),
      join(local, 'Microsoft', 'WinGet', 'Links'),
      at('.opencode', 'bin'),
      at('.cargo', 'bin'),
      at('go', 'bin'),
      at('.bun', 'bin'),
      join(local, 'Volta', 'bin'),
      join(local, 'pnpm'),
      at('scoop', 'shims'),
      join(win32.parse(home).root, 'Program Files', 'nodejs'),
      ...(await inside(fs, nvm)).map(version => join(nvm, version))
    ]
  }
  const found = [
    at('.local', 'bin'),
    at('bin'),
    '/usr/bin',
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/opt/local/bin',
    at('.opencode', 'bin'),
    at('.cargo', 'bin'),
    at('go', 'bin'),
    at('.bun', 'bin'),
    at('.npm-global', 'bin'),
    at('.npm-packages', 'bin'),
    at('.local', 'share', 'pnpm'),
    at('Library', 'pnpm'),
    '/snap/bin'
  ]
  const versions = async (/** @type {string} */ root, /** @type {string[]} */ ...below) =>
    (await inside(fs, root)).map(name => join(root, name, ...below))
  found.push(...(await versions(at('.nvm', 'versions', 'node'), 'bin')))
  const volta = at('.volta', 'tools', 'image')
  found.push(...(await versions(join(volta, 'node'), 'bin')))
  for (const name of await inside(fs, join(volta, 'packages'))) {
    const root = join(volta, 'packages', name)
    found.push(...(name.startsWith('@') ? await versions(root, 'bin') : [join(root, 'bin')]))
  }
  for (const root of [at('.asdf', 'installs'), at('.local', 'share', 'mise', 'installs')])
    for (const tool of await inside(fs, root)) found.push(...(await versions(join(root, tool), 'bin')))
  found.push(at('.volta', 'bin'), at('.asdf', 'shims'), at('.local', 'share', 'mise', 'shims'))
  if (platform === 'darwin') {
    const lists = ['/etc/paths']
    try {
      for (const name of (await fs.readdir('/etc/paths.d')).slice(0, most)) lists.push(join('/etc/paths.d', name))
    } catch {}
    for (const list of lists) {
      try {
        const lines = String(await fs.readFile(list, 'utf8')).split('\n')
        found.push(
          ...lines
            .map(line => line.trim())
            .filter(line => line.startsWith('/'))
            .slice(0, most)
        )
      } catch {}
    }
  }
  return [...new Set(found)]
}

/**
 * Whether an account other than the person's, the system's and an administrator's can change the file or a folder
 * above it.
 * @param {string} file
 * @param {System} system
 */
async function changeable(file, {platform = process.platform, uid, gid, fs = files}) {
  if (platform === 'win32') return false
  const groups = platform === 'darwin' ? admins.darwin : [...admins.linux, gid]
  for (let path = file; ; path = posix.dirname(path)) {
    const entry = await fs.stat(path)
    const mode = Number(entry.mode)
    if (![0, uid].includes(Number(entry.uid))) return true
    // In a sticky folder an account cannot replace what another one owns.
    const shared = path !== file && mode & 0o1000
    if (!shared && (mode & 0o002 || (mode & 0o020 && !groups.includes(Number(entry.gid))))) return true
    if (path === posix.dirname(path)) return false
  }
}

/**
 * The stamp of a file, which an update changes, and the note of the yes. Null where it is no file to start.
 * @param {string} file the real path
 * @param {System} [system]
 * @returns {Promise<{stamp: string, note: Note} | null>}
 */
export async function inspected(file, system = {}) {
  const {uid = userInfo().uid, gid = userInfo().gid, fs = files} = system
  const found = await fs.stat(file, {bigint: true})
  if (!found.isFile()) return null
  await fs.access(file, constants.X_OK)
  const stamp = [found.dev, found.ino, found.size, found.ctimeNs, found.mtimeNs].join(':')
  return {stamp, note: (await changeable(file, {...system, uid, gid, fs})) ? 'changeable' : null}
}

/**
 * The first program of that name, or null. Its maker's signature is checked by whoever knows the maker.
 * @param {string} name
 * @param {System} [system]
 * @returns {Promise<{file: string, stamp: string, home: string, note: Note} | null>}
 */
export async function findFile(name, system = {}) {
  const {platform = process.platform, home = userInfo().homedir, fs = files} = system
  const windows = platform === 'win32'
  if (!(windows ? /^[a-z]:[\\/]/i : /^\//).test(home)) return null
  const {basename, join} = windows ? win32 : posix
  for (const folder of await places({platform, home, fs}))
    for (const suffix of windows ? ['.exe', '.cmd'] : ['']) {
      try {
        const file = await fs.realpath(join(folder, name + suffix))
        if (basename(file) !== name && managers.includes(basename(file))) continue
        const about = await inspected(file, system)
        if (about) return {file, home, ...about}
      } catch {
        /* Do not disclose locations, permissions or host errors. */
      }
    }
  return null
}
